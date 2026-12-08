// deno-lint-ignore-file no-explicit-any
// Mensajes 1:1 que llegan al número de la operación por Kapso (API oficial, coexistencia).
// Cada persona que escribe queda en el CRM (contacto nuevo o nota en el existente) y sale un
// aviso en el TMS. Si el interruptor wa_kapso_agent está prendido, el agente de IA contesta,
// pero SOLO a contactos nuevos (no estaban en el CRM) y por la API oficial (nunca por Whapi).
// Lo que Fran escribe desde el teléfono llega como eco (origin business_app): el agente se calla.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const TENANT_ID = "7b4e906b-3d75-44ba-a8b0-64bc923a3c36";
const NOTIFY_GAP_MS = 2 * 3600_000; // un aviso por contacto cada 2 h si sigue escribiendo
const STALE_LEAD_MS = 30 * 86400_000; // chat del agente sin mensajes en 30 días = se empieza de cero

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const last10 = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-10);

async function hmacHex(secret: string, raw: Uint8Array) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, raw));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** Texto legible del mensaje (texto, o tipo de archivo si no trae texto) */
function messageText(m: any): string {
  const k = m?.kapso ?? {};
  // Botón o lista: el id trae la opción completa ("opt_2::Leasing (nuestro MC#)"); el título viene cortado
  const reply = m?.interactive?.button_reply ?? m?.interactive?.list_reply;
  if (reply) {
    const full = String(reply.id ?? "").split("::")[1];
    return `Eligió: ${(full || reply.title || "").trim()}`;
  }
  const t = (k.content || m?.text?.body || m?.button?.text || "").replace(/^Selected:\s*/i, "") || m?.image?.caption || m?.video?.caption || m?.document?.caption || k.transcript?.text || "";
  if (t) return String(t).slice(0, 2000);
  const labels: Record<string, string> = { image: "📷 Imagen", audio: "🎤 Audio", video: "🎥 Video", document: "📄 Documento", sticker: "Sticker", location: "📍 Ubicación", contacts: "👤 Contacto" };
  return labels[m?.type] ?? `[${m?.type ?? "mensaje"}]`;
}

/** Le pasa el mensaje al agente de IA (whatsapp-agent), que contesta en segundo plano */
async function forwardToAgent(msg: Record<string, unknown>) {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/whatsapp-agent?key=${Deno.env.get("CRON_SECRET")}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [msg] }),
  });
  if (!res.ok) console.error(`whatsapp-agent HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/** Eco de lo que se escribió desde el teléfono: si el agente tenía ese chat, deja de contestar */
async function handleEcho(supabase: any, ev: any) {
  const m = ev?.message;
  const k = m?.kapso ?? {};
  if (!m?.id || k.direction !== "outbound" || k.origin !== "business_app") return "skipped";
  const phone = String(ev?.conversation?.phone_number || m.to || "").replace(/\D/g, "");
  if (phone.length < 10) return "skipped";
  const { data: lead } = await supabase.from("whatsapp_leads").select("phone").eq("phone", phone).maybeSingle();
  if (!lead) return "skipped";
  await forwardToAgent({
    id: m.id, channel: "kapso", phone_number_id: ev.phone_number_id ?? ev?.conversation?.phone_number_id,
    from_me: true, source: "app", chat_id: `${phone}@s.whatsapp.net`, from: phone, type: "text",
    text: { body: messageText(m) },
  });
  return "echo";
}

async function handleMessage(supabase: any, ev: any) {
  const m = ev?.message;
  const conv = ev?.conversation ?? {};
  const k = m?.kapso ?? {};
  // Solo lo que escribe la persona: ni lo que se manda desde el teléfono/API ni el historial importado
  if (!m?.id || k.direction !== "inbound" || k.origin === "history_sync") return "skipped";
  const phone = String(conv.phone_number || m.from || "");
  const key = last10(phone);
  if (key.length < 10) return "skipped";

  // Una sola vez por mensaje (Kapso reintenta si tardamos)
  const { error: dupErr } = await supabase.from("whatsapp_message_log")
    .insert({ tenant_id: TENANT_ID, message_key: `kapso:in:${m.id}` });
  if (dupErr) return "duplicate";

  // Drivers, investors y dispatchers no van al CRM
  const [{ data: drivers }, { data: investors }, { data: dispatchers }] = await Promise.all([
    supabase.from("drivers").select("phone").eq("tenant_id", TENANT_ID).not("phone", "is", null),
    supabase.from("investors").select("phone").eq("tenant_id", TENANT_ID).not("phone", "is", null),
    supabase.from("dispatchers").select("phone").eq("tenant_id", TENANT_ID).not("phone", "is", null),
  ]);
  const team = [...(drivers || []), ...(investors || []), ...(dispatchers || [])].some((p: any) => last10(p.phone) === key);
  if (team) return "team";

  const text = messageText(m);
  const name = String(conv.kapso?.contact_name || "").trim();
  const now = new Date().toISOString();

  const { data: existing } = await supabase.from("crm_contacts")
    .select("id, name, updated_at").eq("tenant_id", TENANT_ID).eq("phone_key", key).limit(1).maybeSingle();

  let contactId: string;
  let isNew = false;
  let lastActivity: string | null = null;
  if (existing) {
    contactId = existing.id;
    lastActivity = existing.updated_at;
    await supabase.from("crm_contacts").update({ updated_at: now }).eq("id", contactId);
  } else {
    const { data: created, error } = await supabase.from("crm_contacts").insert({
      tenant_id: TENANT_ID, name: name || `+${phone.replace(/\D/g, "")}`, phone: `+${phone.replace(/\D/g, "")}`,
      source: "whatsapp", stage: "new",
    }).select("id").single();
    if (error) throw new Error(`crm insert: ${error.message}`);
    contactId = created.id;
    isNew = true;
  }

  await supabase.from("crm_notes").insert({
    tenant_id: TENANT_ID, contact_id: contactId, kind: "whatsapp", body: `💬 WhatsApp: ${text}`,
  });

  // Agente de IA: solo contactos nuevos (creados ahora) o conversaciones que el agente ya empezó
  const { data: tenant } = await supabase.from("tenants").select("wa_kapso_agent").eq("id", TENANT_ID).maybeSingle();
  if (tenant?.wa_kapso_agent === true && m.type !== "reaction") {
    const digitsPhone = phone.replace(/\D/g, "");
    const { data: lead } = await supabase.from("whatsapp_leads")
      .select("source, last_message_at").eq("phone", digitsPhone).maybeSingle();
    // Chat viejo (más de 30 días sin escribir) de alguien que no estaba en el CRM: el agente empieza de cero
    const stale = !!lead && (!lead.last_message_at || Date.now() - new Date(lead.last_message_at).getTime() > STALE_LEAD_MS);
    if (isNew && stale) {
      await supabase.from("whatsapp_leads").update({
        source: "kapso", handoff: false, history: [], profile: {}, summary: null,
        meeting_booked_at: null, replies_today: 0, updated_at: now,
      }).eq("phone", digitsPhone);
    }
    if (isNew || lead?.source === "kapso") {
      await forwardToAgent({
        id: m.id, channel: "kapso", phone_number_id: ev.phone_number_id ?? conv.phone_number_id,
        chat_id: `${digitsPhone}@s.whatsapp.net`, from: digitsPhone, from_name: name, type: m.type,
        text: { body: messageText(m) },
        image: m.image, video: m.video, document: m.document,
      });
    }
  }

  const quiet = !isNew && lastActivity && Date.now() - new Date(lastActivity).getTime() < NOTIFY_GAP_MS;
  if (!quiet) {
    const who = isNew ? (name || `+${phone.replace(/\D/g, "")}`) : (existing?.name || name);
    await supabase.from("notifications").insert({
      tenant_id: TENANT_ID, type: "whatsapp_message",
      title: isNew ? "Nuevo contacto por WhatsApp" : "Mensaje de WhatsApp",
      message: `${who}: ${text.slice(0, 160)}`,
    });
  }
  return isNew ? "created" : "noted";
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: true });
  const secret = Deno.env.get("KAPSO_WEBHOOK_SECRET");
  if (!secret) return json({ error: "KAPSO_WEBHOOK_SECRET not configured" }, 500);

  const raw = new Uint8Array(await req.arrayBuffer());
  const sig = (req.headers.get("x-webhook-signature") || "").replace(/^sha256=/, "").toLowerCase();
  if (!sig || !safeEqual(sig, await hmacHex(secret, raw))) return json({ error: "invalid signature" }, 401);

  const event = req.headers.get("x-webhook-event") || "";
  if (event !== "whatsapp.message.received" && event !== "whatsapp.message.sent") return json({ ok: true, ignored: event });

  let body: any;
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return json({ error: "bad json" }, 400); }
  const events: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [body];

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const results: string[] = [];
  for (const ev of events) {
    try {
      results.push(event === "whatsapp.message.sent" ? await handleEcho(supabase, ev) : await handleMessage(supabase, ev));
    } catch (e) {
      console.error("kapso-inbound error:", e);
      results.push("error");
    }
  }
  return json({ ok: true, results });
});
