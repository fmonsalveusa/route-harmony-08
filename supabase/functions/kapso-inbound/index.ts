// deno-lint-ignore-file no-explicit-any
// Mensajes 1:1 que llegan al número de la operación por Kapso (API oficial, coexistencia).
// Cada persona que escribe queda en el CRM (contacto nuevo o nota en el existente) y sale un
// aviso en el TMS. No contesta nada: las respuestas las da Fran desde el teléfono.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const TENANT_ID = "7b4e906b-3d75-44ba-a8b0-64bc923a3c36";
const NOTIFY_GAP_MS = 2 * 3600_000; // un aviso por contacto cada 2 h si sigue escribiendo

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
  const t = k.content || m?.text?.body || m?.image?.caption || m?.video?.caption || m?.document?.caption || k.transcript?.text || "";
  if (t) return String(t).slice(0, 2000);
  const labels: Record<string, string> = { image: "📷 Imagen", audio: "🎤 Audio", video: "🎥 Video", document: "📄 Documento", sticker: "Sticker", location: "📍 Ubicación", contacts: "👤 Contacto" };
  return labels[m?.type] ?? `[${m?.type ?? "mensaje"}]`;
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
  if (event !== "whatsapp.message.received") return json({ ok: true, ignored: event });

  let body: any;
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return json({ error: "bad json" }, 400); }
  const events: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [body];

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const results: string[] = [];
  for (const ev of events) {
    try {
      results.push(await handleMessage(supabase, ev));
    } catch (e) {
      console.error("kapso-inbound error:", e);
      results.push("error");
    }
  }
  return json({ ok: true, results });
});
