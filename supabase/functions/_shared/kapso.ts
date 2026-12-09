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

export type KapsoOption = { id: string; title: string; description?: string };

/**
 * Pregunta con opciones para tocar: hasta 3 → botones; hasta 10 → lista ("Ver opciones").
 * Títulos: botones máx. 20 caracteres, filas de lista máx. 24 (WhatsApp corta o rechaza si no).
 */
export function sendKapsoOptions(phoneNumberId: string, to: string, body: string, options: KapsoOption[]) {
  const opts = options.slice(0, 10);
  const interactive = opts.length <= 3
    ? {
      type: "button",
      body: { text: body.slice(0, 1024) },
      action: { buttons: opts.map((o) => ({ type: "reply", reply: { id: o.id.slice(0, 256), title: o.title.slice(0, 20) } })) },
    }
    : {
      type: "list",
      body: { text: body.slice(0, 1024) },
      action: {
        button: "Ver opciones",
        sections: [{
          title: "Opciones",
          rows: opts.map((o) => ({
            id: o.id.slice(0, 200), title: o.title.slice(0, 24),
            ...(o.description ? { description: o.description.slice(0, 72) } : {}),
          })),
        }],
      },
    };
  return post(phoneNumberId, { to: to.replace(/\D/g, ""), type: "interactive", interactive });
}

/** Marca el mensaje como leído y muestra "escribiendo…" (dura hasta que llega la respuesta o ~25 s) */
export async function kapsoTyping(phoneNumberId: string, messageId: string) {
  try {
    await post(phoneNumberId, { status: "read", message_id: messageId, typing_indicator: { type: "text" } });
  } catch {
    // solo es cosmético
  }
}

/** Plantilla aprobada por Meta (para escribir fuera de la ventana de 24 h). Parámetros con nombre. */
export function sendKapsoTemplate(phoneNumberId: string, to: string, name: string, language: string, params: Record<string, string>) {
  return post(phoneNumberId, {
    to: to.replace(/\D/g, ""),
    type: "template",
    template: {
      name,
      language: { code: language },
      components: [{
        type: "body",
        parameters: Object.entries(params).map(([k, v]) => ({ type: "text", parameter_name: k, text: v })),
      }],
    },
  });
}
