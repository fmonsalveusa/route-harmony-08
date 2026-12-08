// deno-lint-ignore-file no-explicit-any
// Email al broker desde la extensión de DAT ("✉ Email" en el detalle de la carga): se envía
// directo por Gmail (SMTP con App Password) desde la cuenta de brokers de 58 Logistics.
// Autenticación: la clave del tenant (integration_keys, kind 'rts_assistant' o 'dat_extension')
// en el header x-assistant-key — la misma clave del asistente de RTS.
//  • { action: "send", to, subject, body, posting_id?, broker?, broker_mc?, origin?, destination? }
//  • { action: "check" }  → si la cuenta de envío está configurada
//  • { action: "sent", posting_ids }  → cuáles de esas cargas ya tienen email enviado (últimos 7 días)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { backupSender, sendMail, useBackupNow } from "../_shared/smtp.ts";
import { gmailAccounts } from "../_shared/gmail.ts";

// Un solo correo (2026-12-01): DAT y el TMS envían desde la oficial. Las demás cuentas configuradas
// (BROKER_/EXTRA_GMAIL_ACCOUNTS) son solo respaldo: entran si la oficial llegó al tope o Gmail la frenó.
const REPLY_TO = "58logisticsllc@gmail.com";
const FROM = REPLY_TO;
const KNOWN_NAMES: Record<string, string> = { "58logisticsllc@gmail.com": "58 Logistics LLC", "58logistics.loads@gmail.com": "58 Logistics LLC" };
const datAccounts = () => gmailAccounts();

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-assistant-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// Topes por cuenta para no caer en el filtro antispam / límite diario de Gmail (cuenta @gmail.com
// personal: ~500 en 24 h en total, pero envíos en ráfaga a muchos destinatarios se bloquean mucho antes).
const HOUR_MAX = 40;
const DAY_MAX = 250;
// Mínimo entre envíos de una misma cuenta: el bloqueo de Gmail vino de una ráfaga, no del total
const GAP_MS = 20_000;
// Si Gmail rechazó por límite/spam, esa cuenta descansa estas horas
const PAUSE_HOURS = 6;
const LIMIT_ERR = /limit|5\.4\.5|4\.7\.0|5\.7\.0|suspicious|spam|too many/i;

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const key = req.headers.get("x-assistant-key")?.trim();
    if (!key) return json({ error: "Falta la clave de Dispatch Up (configúrala en ⚙ de la extensión)" }, 401);
    const { data: k } = await supabase.from("integration_keys").select("tenant_id")
      .in("kind", ["rts_assistant", "dat_extension"]).eq("key", key).maybeSingle();
    if (!k) return json({ error: "Clave inválida. Cópiala de nuevo desde el TMS (Companies → Asistente RTS)." }, 401);
    const tenantId = k.tenant_id;
    const body = await req.json().catch(() => ({}));

    if (body.action === "sent") {
      const ids = (Array.isArray(body.posting_ids) ? body.posting_ids : []).map(String).slice(0, 300);
      if (!ids.length) return json({ sent: {} });
      const { data } = await supabase.from("dat_broker_emails").select("posting_id, created_at")
        .eq("tenant_id", tenantId).eq("status", "sent").in("posting_id", ids)
        .gte("created_at", new Date(Date.now() - 7 * 86400_000).toISOString());
      const sent: Record<string, string> = {};
      for (const r of (data as any[]) || []) if (!sent[r.posting_id] || r.created_at > sent[r.posting_id]) sent[r.posting_id] = r.created_at;
      return json({ sent });
    }

    // La extensión revisa al guardar la configuración que la cuenta esté lista
    if (body.action === "check") {
      const accounts = datAccounts().map((a) => a.user);
      const from = accounts.includes(FROM) ? FROM : accounts[0];
      return json({ ok: true, from, ready: !!from, accounts });
    }

    if (body.action !== "send") return json({ error: "Acción desconocida" }, 400);

    const to = String(body.to || "").trim().toLowerCase();
    const subject = String(body.subject || "").trim().slice(0, 300);
    const text = String(body.body || "").trim().slice(0, 10000);
    if (!EMAIL_RE.test(to)) return json({ error: "Email del broker no válido" }, 400);
    if (!subject || !text) return json({ error: "Falta el asunto o el mensaje" }, 400);

    const all = datAccounts();
    // Modo respaldo (GMAIL_USE_BACKUP): sale de la cuenta de respaldo
    const backupUser = useBackupNow() ? backupSender(all.find((a) => a.user === FROM) ?? { user: "", pass: "" })?.account.user : undefined;
    const def = backupUser && all.some((a) => a.user === backupUser) ? backupUser
      : all.some((a) => a.user === FROM) ? FROM : all[0]?.user;
    if (!def) return json({ error: "No hay ninguna cuenta de Gmail configurada para enviar" }, 400);
    // Siempre desde la oficial (lo que la extensión tenga guardado en "Enviar desde" ya no cuenta)
    const wanted = def;

    // Uso de cada cuenta (todo el tenant): última hora, últimas 24 h y si Gmail la frenó hace poco
    const since = new Date(Date.now() - 86400_000).toISOString();
    const { data: recent } = await supabase.from("dat_broker_emails").select("from_email, status, error, created_at")
      .gte("created_at", since).in("from_email", all.map((a) => a.user)).limit(5000);
    const hourAgo = Date.now() - 3600_000, pauseAgo = Date.now() - PAUSE_HOURS * 3600_000;
    const usage = (user: string) => {
      const rows = ((recent as any[]) || []).filter((r) => r.from_email === user);
      const sent = rows.filter((r) => r.status === "sent");
      const hour = sent.filter((r) => Date.parse(r.created_at) > hourAgo);
      const blocked = rows.filter((r) => r.status === "failed" && LIMIT_ERR.test(r.error || "") && Date.parse(r.created_at) > pauseAgo);
      const oldestHour = hour.map((r) => Date.parse(r.created_at)).sort()[0];
      return { day: sent.length, hour: hour.length, blocked: blocked.length > 0, freeInMin: oldestHour ? Math.ceil((oldestHour + 3600_000 - Date.now()) / 60000) : 0 };
    };
    const ok = (u: ReturnType<typeof usage>) => !u.blocked && u.hour < HOUR_MAX && u.day < DAY_MAX;
    // La cuenta elegida si tiene cupo; si no, la otra cuenta configurada con menos envíos hoy
    let account = all.find((a) => a.user === wanted)!;
    const mine = usage(account.user);
    if (!ok(mine)) {
      const alt = all.filter((a) => a.user !== wanted).map((a) => ({ a, u: usage(a.user) })).filter((x) => ok(x.u))
        .sort((x, y) => x.u.day - y.u.day)[0];
      if (!alt) {
        const why = mine.blocked ? `Gmail frenó ${wanted} hace poco (spam/límite). Espera unas horas`
          : mine.day >= DAY_MAX ? `${wanted} ya mandó ${mine.day} emails en 24 h (tope ${DAY_MAX}). Sigue mañana`
          : `${wanted} ya mandó ${mine.hour} emails en la última hora (tope ${HOUR_MAX}). Espera ${mine.freeInMin} min`;
        return json({ error: `${why} o agrega otra cuenta de Gmail para repartir los envíos.` }, 429);
      }
      account = alt.a;
    }
    // Espaciado: si la cuenta envió hace menos de 20 s, se espera (+ algo al azar por si llegan varios juntos)
    const lastAt = ((recent as any[]) || []).filter((r) => r.from_email === account.user && r.status === "sent")
      .reduce((m, r) => Math.max(m, Date.parse(r.created_at)), 0);
    const waitMs = Math.max(0, lastAt + GAP_MS - Date.now()) ;
    const jitter = waitMs > 0 ? Math.floor(Math.random() * 8000) : 0;
    if (waitMs > 0) await new Promise((ok) => setTimeout(ok, Math.min(waitMs + jitter, 30_000)));
    const fromName = String(body.fromName || "").trim().slice(0, 80) || KNOWN_NAMES[account.user] || "";

    const row = {
      tenant_id: tenantId, to_email: to, from_email: account.user, subject, body: text,
      posting_id: body.posting_id ? String(body.posting_id) : null,
      broker: body.broker ? String(body.broker).slice(0, 200) : null,
      broker_mc: body.broker_mc ? String(body.broker_mc).slice(0, 20) : null,
      origin: body.origin ? String(body.origin).slice(0, 120) : null,
      destination: body.destination ? String(body.destination).slice(0, 120) : null,
    };

    // Versión HTML con los mismos saltos de línea de la plantilla (Gmail muestra esta)
    const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f1f1f">${
      esc(text).replace(/\r?\n/g, "<br>")
    }</div>`;
    const trySend = async (acc: typeof account) => {
      // Desde otra cuenta, los brokers responden igual al correo oficial (REPLY_TO)
      const replyTo = acc.user !== REPLY_TO && !useBackupNow() ? REPLY_TO : undefined;
      const name = String(body.fromName || "").trim().slice(0, 80) || KNOWN_NAMES[acc.user] || "";
      // Modo respaldo: la oficial va en copia para que quede en la cadena
      const cc = useBackupNow() && acc.user !== REPLY_TO ? [REPLY_TO] : undefined;
      await sendMail(acc, { fromName: name, to: [to], cc, subject, text, html, replyTo }, { noBackup: true });
    };
    try {
      await trySend(account);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await supabase.from("dat_broker_emails").insert({ ...row, status: "failed", error: error.slice(0, 500) });
      // Gmail frenó esta cuenta por límite: un intento por otra con cupo
      const alt = LIMIT_ERR.test(error)
        ? all.filter((a) => a.user !== account.user).map((a) => ({ a, u: usage(a.user) })).filter((x) => ok(x.u)).sort((x, y) => x.u.day - y.u.day)[0]
        : undefined;
      if (!alt) return json({ error: `Gmail no lo envió: ${error.slice(0, 200)}` }, 502);
      try {
        await trySend(alt.a);
      } catch (e2) {
        const error2 = e2 instanceof Error ? e2.message : String(e2);
        await supabase.from("dat_broker_emails").insert({ ...row, from_email: alt.a.user, status: "failed", error: error2.slice(0, 500) });
        return json({ error: `Gmail no lo envió: ${error2.slice(0, 200)}` }, 502);
      }
      account = alt.a;
      row.from_email = alt.a.user;
    }
    await supabase.from("dat_broker_emails").insert(row);
    return json({ ok: true, from: account.user, rotated: account.user !== wanted });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
