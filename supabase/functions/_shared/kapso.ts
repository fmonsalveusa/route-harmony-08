// Envíos por Kapso (API oficial de WhatsApp, número en coexistencia).
// Solo se usa para contestar a quien escribió primero (ventana de 24 h de Meta).
const KAPSO = "https://api.kapso.ai/meta/whatsapp/v24.0";

function headers() {
  const key = Deno.env.get("KAPSO_API_KEY");
  if (!key) throw new Error("KAPSO_API_KEY not configured");
  return { "X-API-Key": key, "Content-Type": "application/json" };
}

async function post(phoneNumberId: string, body: Record<string, unknown>) {
  const res = await fetch(`${KAPSO}/${phoneNumberId}/messages`, {
    method: "POST", headers: headers(), body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
  });
  if (!res.ok) throw new Error(`Kapso HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json().catch(() => ({}));
}

export function sendKapsoText(phoneNumberId: string, to: string, text: string) {
  return post(phoneNumberId, { to: to.replace(/\D/g, ""), type: "text", text: { body: text, preview_url: false } });
}

/** Marca el mensaje como leído y muestra "escribiendo…" (dura hasta que llega la respuesta o ~25 s) */
export async function kapsoTyping(phoneNumberId: string, messageId: string) {
  try {
    await post(phoneNumberId, { status: "read", message_id: messageId, typing_indicator: { type: "text" } });
  } catch {
    // solo es cosmético
  }
}
