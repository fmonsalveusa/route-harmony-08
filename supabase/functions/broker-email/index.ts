// deno-lint-ignore-file no-explicit-any
// Emails automáticos al broker, como respuesta dentro del hilo de Gmail de la carga.
//  • arrival: el driver llegó a una parada (GPS o manual) → "llegó y espera"
//  • docs: se subieron fotos/BOL/POD a una parada → email con los archivos adjuntos
//  • process: cron cada 5 min (docs pendientes y reintentos)
//  • search / link / retry: acciones desde el TMS (usuario autenticado)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { PDFDocument } from "https://esm.sh/pdf-lib@1.17.1";
import { sendMail } from "../_shared/smtp.ts";
import { cityState } from "../_shared/loadHelpers.ts";
import { isEnabled, renderMessage } from "../_shared/messaging.ts";
import { buildSignedRc, storagePath } from "./rcSign.ts";
import { checkAccounts, findLoadThreads, gmailAccounts, replyTarget, searchThreads, setThreadLabels, type GmailAccount } from "../_shared/gmail.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const ARRIVAL_MAX_AGE_H = 3;      // "llegó y espera" ya no sirve después
const DOCS_MAX_AGE_H = 72;
const RESEARCH_EVERY_MIN = 30;    // volver a buscar el hilo si no estaba
const MAX_THREAD_TRIES = 4;       // después de esto se deja de insistir con el hilo
const MAX_ATTACH_BYTES = 12 * 1024 * 1024;   // tope de adjuntos: más que esto agota la memoria de la función
const TOGGLES: Record<string, string> = { arrival: "email_broker_arrival", docs: "email_broker_docs" };

const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

/**
 * Las cargas de Dispatch Service quedan fuera de todo lo automático del email:
 * ni avisos al broker, ni etiquetas en Gmail, ni popups pidiendo enlazar el hilo.
 */
async function isDispatchService(supabase: any, load: any): Promise<boolean> {
  if (load?.service_type === "dispatch_service") return true;
  if (!load?.driver_id) return false;
  const { data: driver } = await supabase
    .from("drivers").select("service_type").eq("id", load.driver_id).maybeSingle();
  return driver?.service_type === "dispatch_service";
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ─── Encolar ───

/** manual: lo pidió alguien del TMS con el botón (no aplica el freno de "recién enviado") */
async function enqueue(supabase: any, kind: "arrival" | "docs", stopId: string, manual = false) {
  const { data: stop } = await supabase
    .from("load_stops").select("id, load_id, stop_type, stop_order, address").eq("id", stopId).maybeSingle();
  if (!stop) return { skipped: "stop not found" };

  const { data: load } = await supabase
    .from("loads").select("id, tenant_id, status, driver_id, service_type").eq("id", stop.load_id).maybeSingle();
  if (!load || load.status === "cancelled") return { skipped: "no load or cancelled" };
  if (await isDispatchService(supabase, load)) return { skipped: "carga de Dispatch Service" };
  if (!(await isEnabled(supabase, load.tenant_id, TOGGLES[kind]))) return { skipped: "disabled" };

  // Uno por parada. La clave va por número de parada: los ids cambian al editar la carga.
  const key = `${kind}:${load.id}:${stop.stop_type}:${stop.stop_order ?? 0}`;
  const { data: existing } = await supabase
    .from("broker_email_queue").select("*").eq("message_key", key).maybeSingle();

  if (existing) {
    // Ya se mandó y lo vuelven a pedir: segundo email con todo lo de la parada
    // Recién enviado (p. ej. por el respaldo al cambiar el estado): no mandar un segundo email
    if (!manual && kind === "docs" && existing.status === "sent" && existing.sent_at &&
        Date.parse(existing.sent_at) > Date.now() - 10 * 60_000) return { skipped: "ya se envió hace un momento" };
    if (kind === "docs" && existing.status === "sent") return await enqueueUpdate(supabase, existing);
    // Una fila "pending" recién creada la está procesando otra llamada (el botón del driver y el
    // cambio de estado llegan casi juntos): reabrirla la devolvía a "pending" mientras se enviaba
    // y el email salía dos veces. Solo se reabre lo que quedó sin enviar.
    if (existing.status === "pending" && Date.parse(existing.send_after) <= Date.now() + 1000) {
      return { skipped: "ya está en cola" };
    }
    if (["skipped", "failed", "pending", "waiting_thread"].includes(existing.status)) {
      const { data: reopened } = await supabase.from("broker_email_queue")
        .update({
          status: "pending", attempts: 0, error: null, sent_at: null,
          created_at: new Date().toISOString(), send_after: new Date().toISOString(),
        })
        .eq("id", existing.id).eq("status", existing.status).select("*").maybeSingle();
      if (!reopened) return { skipped: "otra llamada ya la está enviando" };
      return await processRow(supabase, reopened);
    }
    return { skipped: `already ${existing.status}` };
  }

  const { data: row, error } = await supabase.from("broker_email_queue").insert({
    tenant_id: load.tenant_id,
    load_id: load.id,
    kind,
    stop_type: stop.stop_type,
    stop_order: stop.stop_order ?? 0,
    city: cityState(stop.address),
    message_key: key,
    send_after: new Date().toISOString(),
  }).select("*").single();
  if (error) return { skipped: "already queued" };

  return await processRow(supabase, row);
}

/**
 * Respaldo del trigger de llegada: si la llamada desde la base falló (timeout de red), la parada
 * queda marcada pero sin email. La cola (cada 10 min) encola las llegadas recientes que no tienen fila.
 */
async function arrivalsWithoutEmail(supabase: any) {
  const since = new Date(Date.now() - ARRIVAL_MAX_AGE_H * 3600_000).toISOString();
  const { data: stops } = await supabase
    .from("load_stops").select("id, load_id, stop_type, stop_order").gte("arrived_at", since);
  const out = [];
  for (const s of (stops as any[]) || []) {
    const key = `arrival:${s.load_id}:${s.stop_type}:${s.stop_order ?? 0}`;
    const { data: existing } = await supabase.from("broker_email_queue").select("id").eq("message_key", key).maybeSingle();
    if (existing) continue;
    out.push({ stop: s.id, result: await enqueue(supabase, "arrival", s.id) });
  }
  return out;
}

/** Email de actualización de documentos (uno pendiente a la vez por parada) */
/**
 * Respaldo del botón del driver: al pasar la carga a Picked Up / Delivered, si la parada ya tiene
 * fotos o BOL/POD y nunca se le mandaron al broker, se mandan ahora. Cubre apps con versión vieja
 * en caché, donde el botón solo cambiaba el estado.
 */
async function docsOnStatusChange(supabase: any, load: any) {
  const type = load.status === "picked_up" ? "pickup" : load.status === "delivered" ? "delivery" : null;
  if (!type) return null;
  const { data: stops } = await supabase
    .from("load_stops").select("id, stop_type, stop_order").eq("load_id", load.id).eq("stop_type", type).order("stop_order");
  // En la entrega solo la última parada (las intermedias no cambian el estado de la carga)
  const targets = type === "delivery" ? ((stops as any[]) || []).slice(-1) : ((stops as any[]) || []);
  const out = [];
  for (const s of targets) {
    const key = `docs:${load.id}:${s.stop_type}:${s.stop_order ?? 0}`;
    const { data: existing } = await supabase.from("broker_email_queue").select("id").eq("message_key", key).maybeSingle();
    if (existing) continue; // ya se pidió (enviado, en cola o fallido): no duplicar
    const { count } = await supabase.from("pod_documents").select("id", { count: "exact", head: true }).eq("stop_id", s.id);
    if (!count) continue;
    out.push(await enqueue(supabase, "docs", s.id));
  }
  return out;
}

async function enqueueUpdate(supabase: any, base: any) {
  const { data: updates } = await supabase
    .from("broker_email_queue").select("id, status")
    .like("message_key", `${base.message_key}:update:%`)
    .order("created_at", { ascending: false });
  const list = (updates as any[]) || [];
  const open = list.find((u) => ["pending", "waiting_thread"].includes(u.status));
  if (open) {
    const { data: reopened } = await supabase.from("broker_email_queue")
      .update({ status: "pending", attempts: 0, error: null, send_after: new Date().toISOString() })
      .eq("id", open.id).in("status", ["pending", "waiting_thread"]).select("*").maybeSingle();
    return reopened ? await processRow(supabase, reopened) : { skipped: "update already queued" };
  }
  const { data: row, error } = await supabase.from("broker_email_queue").insert({
    tenant_id: base.tenant_id,
    load_id: base.load_id,
    kind: "docs",
    stop_type: base.stop_type,
    stop_order: base.stop_order,
    city: base.city,
    message_key: `${base.message_key}:update:${list.length + 1}`,
    send_after: new Date().toISOString(),
  }).select("*").single();
  if (error) return { skipped: "update already queued" };
  return await processRow(supabase, row);
}

const isUpdateRow = (row: any) => String(row.message_key ?? "").includes(":update:");

/** Momento del último email de documentos enviado para la parada de esta fila */
async function lastDocsSentAt(supabase: any, row: any): Promise<string | null> {
  const base = String(row.message_key).split(":update:")[0];
  const { data } = await supabase
    .from("broker_email_queue").select("sent_at")
    .or(`message_key.eq."${base}",message_key.like."${base}:update:*"`)
    .eq("status", "sent").not("sent_at", "is", null)
    .order("sent_at", { ascending: false }).limit(1);
  return (data as any[])?.[0]?.sent_at ?? null;
}

// ─── Etiquetas del hilo en Gmail ───

const STATUS_LABELS = {
  pending: "3PENDING",
  active: "1ACTIVE",
  delivered: "2DELIVERED",
  cancelled: "4CANCELED",
  detention: "5DETENTION",
  tonu: "6TONU",
} as const;
/** Nombres viejos en español: se quitan si quedaron en algún hilo */
const LEGACY_STATUS_LABELS = ["3PENDIENTE", "2ENTREGADA", "4CANCELADA"];
/** Detention convive con la etiqueta de estado, no la reemplaza */
const EXCLUSIVE_STATUS_LABELS = Object.entries(STATUS_LABELS)
  .filter(([k]) => k !== "detention").map(([, v]) => v);

/** Etiqueta que le toca a la carga según su estado */
function labelForStatus(status: string): string {
  if (status === "cancelled") return STATUS_LABELS.cancelled;
  if (status === "tonu") return STATUS_LABELS.tonu;
  if (["delivered", "paid"].includes(status)) return STATUS_LABELS.delivered;
  if (status === "planned") return STATUS_LABELS.pending;
  return STATUS_LABELS.active;
}

/**
 * Deja el hilo con la etiqueta de estado que corresponde y la del driver asignado.
 * Las demás etiquetas del hilo no se tocan.
 */
async function syncThreadLabels(supabase: any, load: any, accounts: GmailAccount[]) {
  try {
    if (await isDispatchService(supabase, load)) return { skipped: "carga de Dispatch Service" };
    const { data: thread } = await supabase
      .from("load_email_threads").select("account, thread_id, status, labels, extra_threads").eq("load_id", load.id).maybeSingle();
    if (!thread || thread.status !== "linked" || !thread.thread_id) return { skipped: "sin hilo enlazado" };
    const account = accounts.find((a) => a.user === String(thread.account).toLowerCase());
    if (!account) return { skipped: "cuenta no configurada" };

    let driverName = "";
    if (load.driver_id) {
      const { data: driver } = await supabase.from("drivers").select("name").eq("id", load.driver_id).maybeSingle();
      driverName = (driver?.name ?? "").trim();
    }

    const statusLabel = labelForStatus(load.status);
    const add = [statusLabel, load.has_detention ? STATUS_LABELS.detention : "", driverName].filter(Boolean);
    // Solo se quitan etiquetas que puso el sistema: los otros estados y el driver anterior
    const previous = ((thread.labels as string[]) ?? []).filter((l) => !add.includes(l));
    const remove = [...EXCLUSIVE_STATUS_LABELS.filter((l) => l !== statusLabel), ...LEGACY_STATUS_LABELS, ...previous];

    if (thread.labels && (thread.labels as string[]).join("|") === add.join("|")) {
      return { skipped: "sin cambios" };
    }

    await setThreadLabels(account, String(thread.thread_id), add, [...new Set(remove)]);
    // Hilos adicionales enlazados a mano: mismas etiquetas
    for (const extra of (thread.extra_threads as any[]) ?? []) {
      const acc = accounts.find((a) => a.user === String(extra.account).toLowerCase());
      if (!acc || !extra.thread_id) continue;
      try {
        await setThreadLabels(acc, String(extra.thread_id), add, [...new Set(remove)]);
      } catch (e) {
        console.error("syncThreadLabels extra failed:", errMsg(e));
      }
    }
    await supabase.from("load_email_threads").update({ labels: add }).eq("load_id", load.id);
    return { labels: add };
  } catch (e) {
    console.error("syncThreadLabels failed:", errMsg(e));
    return { error: errMsg(e) };
  }
}

// ─── Hilo de Gmail de la carga ───

async function ensureThread(supabase: any, load: any, accounts: GmailAccount[]) {
  const { data: existing } = await supabase.from("load_email_threads").select("*").eq("load_id", load.id).maybeSingle();
  if (existing?.status === "linked") return existing;
  if (existing?.searched_at && Date.parse(existing.searched_at) > Date.now() - RESEARCH_EVERY_MIN * 60_000) return existing;

  const candidates = await findLoadThreads(accounts, load.reference_number);
  const single = candidates.length === 1 ? candidates[0] : null;
  const row = {
    load_id: load.id,
    tenant_id: load.tenant_id,
    status: single ? "linked" : candidates.length === 0 ? "not_found" : "ambiguous",
    link_mode: single ? "auto" : null,
    account: single?.account ?? null,
    thread_id: single?.threadId ?? null,
    subject: single?.subject ?? null,
    candidates,
    searched_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  await supabase.from("load_email_threads").upsert(row, { onConflict: "load_id" });
  return row;
}

/** Aviso en el TMS para enlazar el hilo (uno por carga cada 12 horas) */
async function notifyThreadNeeded(supabase: any, load: any, thread: any) {
  const since = new Date(Date.now() - 12 * 3600_000).toISOString();
  const { data: recent } = await supabase
    .from("notifications").select("id")
    .eq("load_id", load.id).eq("type", "broker_email_thread").gte("created_at", since).limit(1);
  if (recent && recent.length > 0) return;

  const message = thread.status === "ambiguous"
    ? `Hay ${thread.candidates?.length ?? 2} hilos de Gmail con el número de la carga #${load.reference_number}. Elige el correcto en "Email al broker", dentro del detalle de la carga.`
    : `No encontré el hilo de Gmail del broker para la carga #${load.reference_number}. Enlázalo en "Email al broker", dentro del detalle de la carga.`;
  await supabase.from("notifications").insert({
    tenant_id: load.tenant_id,
    type: "broker_email_thread",
    title: "Email al broker pendiente",
    message,
    load_id: load.id,
  });
}

/** Aviso en el TMS del email de la parada (enviado o fallido) */
async function notifyStopEmail(
  supabase: any,
  load: any,
  row: any,
  ok: boolean,
  detail: string,
  driverName?: string | null,
) {
  if (row.kind !== "docs") return;
  if (!ok) {
    // Los fallos se avisan una sola vez por carga cada 12 horas: el reintento no vuelve a avisar
    const since = new Date(Date.now() - 12 * 3600_000).toISOString();
    const { data: recent } = await supabase
      .from("notifications").select("id")
      .eq("load_id", load.id).eq("type", "broker_email_failed").gte("created_at", since).limit(1);
    if (recent && recent.length > 0) return;
  }
  const parada = `${row.stop_type === "pickup" ? "pickup" : "entrega"}${row.city ? ` de ${row.city}` : ""}`;
  await supabase.from("notifications").insert({
    tenant_id: load.tenant_id,
    type: ok ? "broker_email_sent" : "broker_email_failed",
    title: ok ? "Email enviado al broker" : "No se pudo enviar el email al broker",
    message: ok
      ? `${driverName ? `${driverName}: ` : ""}se envió el ${parada} de la carga #${load.reference_number} al broker. ${detail}`
      : `Quedó sin enviar el ${parada} de la carga #${load.reference_number}. ${detail}`,
    load_id: load.id,
  });
}

// ─── Archivos de la parada ───

async function stopDocuments(supabase: any, row: { load_id: string; stop_type: string; stop_order: number }) {
  const { data: stops } = await supabase
    .from("load_stops").select("id").eq("load_id", row.load_id).eq("stop_type", row.stop_type).eq("stop_order", row.stop_order);
  const stopIds = ((stops as any[]) || []).map((s) => s.id);
  if (stopIds.length === 0) return [];
  const { data: docs } = await supabase
    .from("pod_documents").select("id, file_url, file_name, file_type, created_at").in("stop_id", stopIds).order("created_at");
  return ((docs as any[]) || []).filter((d) => d.file_url);
}

// ─── Adjuntos ───

async function downloadStorageFile(supabase: any, fileUrl: string): Promise<Uint8Array | null> {
  let filePath = fileUrl;
  const m = fileUrl.match(/\/object\/(?:sign|public)\/([^?]+)/);
  if (m) filePath = decodeURIComponent(m[1]);
  const bucket = "driver-documents";
  const path = filePath.startsWith(`${bucket}/`) ? filePath.substring(bucket.length + 1) : filePath;
  // Los BOL/POD escaneados se subían con "#" en la ruta, y Storage los guardó cortados en el "#"
  // ("..._BOL "). Se prueba la ruta completa, la cortada, y una segunda vuelta por si falla la red.
  const candidates = path.includes("#") ? [path, path.split("#")[0]] : [path];
  for (let round = 0; round < 2; round++) {
    for (const p of candidates) {
      try {
        const { data, error } = await supabase.storage.from(bucket).download(p);
        if (!error && data) return new Uint8Array(await data.arrayBuffer());
      } catch { /* siguiente intento */ }
    }
    if (round === 0) await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

function contentTypeOf(name: string, fileType: string | null): string {
  if (/\.pdf$/i.test(name)) return "application/pdf";
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.(jpe?g)$/i.test(name) || fileType === "image") return "image/jpeg";
  return "application/octet-stream";
}

type Attachment = { filename: string; content: Uint8Array; encoding: "binary"; contentType: string };

const isImageDoc = (d: any) => d.file_type === "image" || /\.(jpe?g|png|gif|webp|heic)$/i.test(d.file_name || "");


const MAX_ATTACHMENTS = 12;

/**
 * Adjuntos de la parada: un solo BOL/POD en PDF (los PDF y las fotos del papel, en una
 * sola pasada) más las fotos de la carga. En un email de actualización (since) el PDF
 * solo va si llegó un documento nuevo, y las fotos solo si son nuevas.
 */
/** En cargas que repiten parada (pickup A, entrega B, pickup A otra vez) el archivo lleva el número de visita */
async function stopOrdinal(supabase: any, row: any): Promise<number> {
  const { data } = await supabase
    .from("load_stops").select("stop_order").eq("load_id", row.load_id).eq("stop_type", row.stop_type).order("stop_order");
  const orders = ((data as any[]) || []).map((s) => s.stop_order ?? 0);
  if (orders.length < 2) return 1;
  return Math.max(1, orders.indexOf(row.stop_order) + 1);
}

async function stopAttachments(supabase: any, row: any, reference: string, since: string | null) {
  const all = await stopDocuments(supabase, row);
  if (all.length === 0) return { files: [] as Attachment[], skippedNames: [] as string[] };
  void since; // el reenvío lleva todo lo de la parada, no solo lo nuevo
  const isNew = (_d: any) => true;

  const docParts = all.filter((d) => !isImageDoc(d));
  const includeDoc = docParts.length > 0;
  const photos = all.filter((d) => isImageDoc(d) && isNew(d)).slice(0, MAX_ATTACHMENTS);

  const files: Attachment[] = [];
  const skippedNames: string[] = [];
  let total = 0;
  const fits = (name: string, size: number) => {
    if (total + size > MAX_ATTACH_BYTES) { skippedNames.push(name); return false; }
    total += size;
    return true;
  };

  // El BOL/POD completo, armado de una sola vez
  if (includeDoc) {
    const doc = await PDFDocument.create();
    let pages = 0;
    for (const d of docParts) {
      const name = d.file_name || "documento";
      const bytes = await downloadStorageFile(supabase, d.file_url);
      if (!bytes) { skippedNames.push(name); continue; }
      try {
        if (isImageDoc(d)) {
          const img = /\.png$/i.test(name) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
          doc.addPage([img.width, img.height]).drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
          pages++;
        } else {
          const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
          (await doc.copyPages(src, src.getPageIndices())).forEach((pg) => doc.addPage(pg));
          pages += src.getPageCount();
        }
      } catch {
        // El archivo que no se pueda leer va adjunto tal cual
        if (fits(name, bytes.length)) {
          files.push({ filename: name, content: bytes, encoding: "binary", contentType: contentTypeOf(name, d.file_type) });
        }
      }
    }
    if (pages > 0) {
      const label = row.stop_type === "pickup" ? "BOL" : "POD";
      const safeRef = String(reference || "load").replace(/[^A-Za-z0-9_-]/g, "");
      const nth = await stopOrdinal(supabase, row);
      const name = `${label}_${safeRef}${nth > 1 ? `_${nth}` : ""}.pdf`;
      const bytes = await doc.save();
      if (fits(name, bytes.length)) {
        files.unshift({ filename: name, content: bytes, encoding: "binary", contentType: "application/pdf" });
      }
    }
  }

  for (const d of photos) {
    const name = d.file_name || `photo_${files.length + 1}.jpg`;
    const bytes = await downloadStorageFile(supabase, d.file_url);
    if (!bytes) { skippedNames.push(name); continue; }
    if (files.length >= MAX_ATTACHMENTS) { skippedNames.push(name); continue; }
    if (fits(name, bytes.length)) {
      files.push({ filename: name, content: bytes, encoding: "binary", contentType: contentTypeOf(name, d.file_type) });
    }
  }
  // Las fotos suelen llegar con el mismo nombre: se numeran para que el broker las distinga
  const seen = new Map<string, number>();
  for (const f of files) {
    const n = (seen.get(f.filename) ?? 0) + 1;
    seen.set(f.filename, n);
    if (n > 1) {
      const dot = f.filename.lastIndexOf(".");
      f.filename = dot > 0 ? `${f.filename.slice(0, dot)} (${n})${f.filename.slice(dot)}` : `${f.filename} (${n})`;
    }
  }
  return { files, skippedNames };
}

// ─── Envío ───

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function processRow(supabase: any, row: any): Promise<Record<string, unknown>> {
  const finish = async (changes: Record<string, unknown>) => {
    await supabase.from("broker_email_queue").update(changes).eq("id", row.id);
    return { id: row.id, ...changes };
  };

  const ageH = (Date.now() - Date.parse(row.created_at)) / 3600_000;
  if (ageH > (row.kind === "arrival" ? ARRIVAL_MAX_AGE_H : DOCS_MAX_AGE_H)) {
    return await finish({ status: "skipped", error: "Venció sin enviarse (no había hilo de Gmail enlazado a tiempo)" });
  }
  if (!(await isEnabled(supabase, row.tenant_id, TOGGLES[row.kind]))) {
    return await finish({ status: "skipped", error: "Aviso apagado" });
  }
  // Si las fotos/BOL de la parada ya salieron, "llegó y espera" quedaría fuera de orden
  if (row.kind === "arrival") {
    const { data: docsSent } = await supabase.from("broker_email_queue").select("id")
      .eq("message_key", `docs:${row.load_id}:${row.stop_type}:${row.stop_order ?? 0}`).eq("status", "sent").maybeSingle();
    if (docsSent) return await finish({ status: "skipped", error: "La parada ya se completó (se enviaron las fotos/BOL)" });
  }

  const { data: load } = await supabase
    .from("loads").select("id, tenant_id, reference_number, status, driver_id, truck_id, has_detention, service_type").eq("id", row.load_id).maybeSingle();
  if (!load || load.status === "cancelled") return await finish({ status: "skipped", error: "Carga cancelada o borrada" });
  if (await isDispatchService(supabase, load)) {
    return await finish({ status: "skipped", error: "Carga de Dispatch Service: sin avisos automáticos al broker" });
  }

  const accounts = gmailAccounts();
  if (accounts.length === 0) return await finish({ status: "failed", error: "Falta configurar la cuenta de Gmail (GMAIL_USER)" });

  // Reservar la fila para que dos ejecuciones simultáneas no manden el email dos veces
  // Una fila en "sending" es un intento que se cortó (ej. la función se quedó sin memoria)
  const attemptsNow = row.status === "sending" ? (row.attempts ?? 0) + 1 : (row.attempts ?? 0);
  if (row.status === "sending" && attemptsNow >= 3) {
    return await finish({ status: "failed", attempts: attemptsNow, error: "El envío falló 3 veces (archivos demasiado pesados)" });
  }
  const { data: claimed } = await supabase
    .from("broker_email_queue")
    .update({ status: "sending", attempts: attemptsNow, send_after: minutesFromNow(15) })
    .eq("id", row.id).in("status", ["pending", "waiting_thread", "sending"]).lte("send_after", new Date().toISOString())
    .select("id");
  if (!claimed || claimed.length === 0) return { id: row.id, skipped: "claimed by another run" };

  const step = async (name: string) => {
    const mb = Math.round((Deno.memoryUsage().rss ?? 0) / 1048576);
    await supabase.from("broker_email_queue").update({ error: `en curso: ${name} (${mb} MB)` }).eq("id", row.id);
  };

  try {
    await step("buscando el hilo de Gmail");
    const thread = await ensureThread(supabase, load, accounts);
    if (thread.status !== "linked") {
      if (attemptsNow + 1 >= MAX_THREAD_TRIES) {
        return await finish({
          status: "skipped",
          attempts: attemptsNow + 1,
          error: thread.status === "ambiguous"
            ? "Varios hilos posibles: elige el hilo y usa Reenviar"
            : "No se encontró el hilo de Gmail: enlázalo y usa Reenviar",
        });
      }
      await notifyThreadNeeded(supabase, load, thread);
      const motivo = thread.status === "ambiguous"
        ? "Hay varios hilos de Gmail posibles: elige el correcto en el detalle de la carga."
        : "No se encontró el hilo de Gmail del broker: enlázalo en el detalle de la carga.";
      await notifyStopEmail(supabase, load, row, false, motivo);
      return await finish({
        status: "waiting_thread",
        attempts: attemptsNow + 1,
        send_after: minutesFromNow(RESEARCH_EVERY_MIN),
        error: thread.status === "ambiguous" ? "Varios hilos posibles: elige el correcto" : "No se encontró el hilo de Gmail",
      });
    }
    const account = accounts.find((a) => a.user === String(thread.account).toLowerCase());
    if (!account) return await finish({ status: "failed", error: `La cuenta ${thread.account} ya no está configurada` });

    const [{ data: driver }, { data: truck }] = await Promise.all([
      load.driver_id ? supabase.from("drivers").select("name").eq("id", load.driver_id).maybeSingle() : Promise.resolve({ data: null }),
      load.truck_id ? supabase.from("trucks").select("unit_number").eq("id", load.truck_id).maybeSingle() : Promise.resolve({ data: null }),
    ]);

    const isUpdate = isUpdateRow(row);
    const templateKey = `email_${row.kind}${isUpdate ? "_update" : ""}_${row.stop_type === "pickup" ? "pickup" : "delivery"}`;
    const body = await renderMessage(supabase, load.tenant_id, templateKey, {
      carga: load.reference_number,
      ciudad: row.city,
      driver: driver?.name ?? "",
      unidad: truck?.unit_number ?? "",
      hora: new Date().toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }),
    });

    let attachments: Attachment[] = [];
    let skippedNames: string[] = [];
    if (row.kind === "docs") {
      await step("preparando los adjuntos");
      const since = isUpdate ? await lastDocsSentAt(supabase, row) : null;
      ({ files: attachments, skippedNames } = await stopAttachments(supabase, row, load.reference_number, since));
      if (attachments.length === 0) {
        return await finish({ status: "skipped", error: isUpdate ? "No hay fotos ni documentos nuevos desde el último envío" : "La parada no tiene fotos ni documentos" });
      }
    }

    await step("leyendo el hilo para responder");
    const target = await replyTarget(account, thread.thread_id, accounts.map((a) => a.user));
    await step(`armando el email (${attachments.length} adjuntos, ${Math.round(attachments.reduce((n, a) => n + a.content.length, 0) / 1024)} KB)`);

    await sendMail(account, {
      to: target.to,
      cc: target.cc,
      subject: target.subject,
      inReplyTo: target.inReplyTo || undefined,
      references: target.references || undefined,
      text: body,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px">${escapeHtml(body).replace(/\n/g, "<br>")}</div>`,
      attachments: attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
    });

    // Hilos adicionales de la carga (enlazados a mano): la misma respuesta en cada uno
    const extraSent: string[] = [];
    const extraErrors: string[] = [];
    for (const extra of (thread.extra_threads as any[]) ?? []) {
      const acc = accounts.find((a) => a.user === String(extra.account).toLowerCase());
      if (!acc || !extra.thread_id) { extraErrors.push(`${extra.subject ?? extra.thread_id}: cuenta no configurada`); continue; }
      try {
        await step(`respondiendo en el hilo adicional: ${extra.subject ?? extra.thread_id}`);
        const t2 = await replyTarget(acc, String(extra.thread_id), accounts.map((a) => a.user));
        await sendMail(acc, {
          to: t2.to,
          cc: t2.cc,
          subject: t2.subject,
          inReplyTo: t2.inReplyTo || undefined,
          references: t2.references || undefined,
          text: body,
          html: `<div style="font-family:Arial,sans-serif;font-size:14px">${escapeHtml(body).replace(/\n/g, "<br>")}</div>`,
          attachments: attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
        });
        extraSent.push([...t2.to, ...t2.cc.map((c) => `cc: ${c}`)].join(", "));
      } catch (e) {
        extraErrors.push(`${extra.subject ?? extra.thread_id}: ${errMsg(e).slice(0, 150)}`);
      }
    }

    await syncThreadLabels(supabase, load, accounts);
    await notifyStopEmail(
      supabase, load, row, true,
      `${attachments.length} archivo(s) adjunto(s).${extraSent.length ? ` También en ${extraSent.length} hilo(s) adicional(es).` : ""}`,
      driver?.name,
    );
    const problems = [
      skippedNames.length > 0 ? `No se adjuntaron (tamaño o error): ${skippedNames.join(", ")}` : "",
      extraErrors.length > 0 ? `Hilos adicionales con error: ${extraErrors.join(" | ")}` : "",
    ].filter(Boolean).join(" · ");
    return await finish({
      status: "sent",
      sent_at: new Date().toISOString(),
      body,
      recipients: [[...target.to, ...target.cc.map((c) => `cc: ${c}`)].join(", "), ...extraSent].join(" | "),
      attachments: attachments.map((a) => a.filename).join(", ") || null,
      error: problems || null,
    });
  } catch (e) {
    const attempts = attemptsNow + 1;
    if (attempts >= 3) await notifyStopEmail(supabase, load, row, false, errMsg(e).slice(0, 200));
    return await finish({
      status: attempts >= 3 ? "failed" : "pending",
      attempts,
      send_after: minutesFromNow(10),
      error: errMsg(e).slice(0, 500),
    });
  }
}

async function processDue(supabase: any, loadId?: string) {
  // Pocas filas por corrida: cada una busca en Gmail, analiza fotos y arma adjuntos.
  // Lo que quede sale en la siguiente pasada del cron (cada 2 minutos).
  let q = supabase
    .from("broker_email_queue").select("*")
    .in("status", ["pending", "waiting_thread", "sending"])
    .lte("send_after", new Date().toISOString())
    .order("created_at").limit(4);
  if (loadId) q = q.eq("load_id", loadId);
  const { data: rows } = await q;
  const started = Date.now();
  const results = [];
  for (const row of (rows as any[]) || []) {
    if (results.length > 0 && Date.now() - started > 45_000) {
      results.push({ id: row.id, skipped: "queda para la próxima pasada" });
      break;
    }
    try {
      results.push(await processRow(supabase, row));
    } catch (e) {
      results.push({ id: row.id, error: errMsg(e) });
    }
  }
  return results;
}

/** Mensaje de gracias al grupo del driver, con las fotos y el BOL/POD ya recibidos */
async function thankDriver(stopId: string) {
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret) return;
  await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/load-whatsapp-notify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-cron-secret": secret },
    body: JSON.stringify({ event: "stop_document", stop_id: stopId }),
  });
}

/** "Crear y firmar RC": el WhatsApp de carga asignada esperaba al RC; ahora sí se le avisa al driver */
async function releaseAssignedWhatsapp(supabase: any, loadId: string) {
  const { data: released } = await supabase
    .from("loads").update({ whatsapp_wait_rc: false })
    .eq("id", loadId).eq("whatsapp_wait_rc", true).select("id");
  if (!released?.length) return;
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret) return;
  await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/load-whatsapp-notify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-cron-secret": secret },
    body: JSON.stringify({ event: "assigned", load_id: loadId }),
  }).catch((e) => console.error("releaseAssignedWhatsapp:", e));
}

// ─── Acciones del TMS ───

async function authUser(req: Request) {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) throw new Error("Unauthorized");
  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  return user;
}

async function userLoad(req: Request, supabase: any, loadId: string) {
  const user = await authUser(req);

  const { data: load } = await supabase.from("loads").select("id, tenant_id, reference_number").eq("id", loadId).maybeSingle();
  if (!load) throw new Error("Carga no encontrada");
  const { data: tenantId } = await supabase.rpc("get_user_tenant_id", { _user_id: user.id });
  if (tenantId !== load.tenant_id) {
    const { data: isMaster } = await supabase.rpc("is_master_admin", { _user_id: user.id });
    if (!isMaster) throw new Error("Unauthorized");
  }
  return load;
}

const fmtPhone = (p: string | null | undefined) => {
  const d = String(p ?? "").replace(/\D/g, "").slice(-10);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(p ?? "");
};

/** Arma el RC firmado y lo deja como borrador para revisar. No reemplaza uno ya enviado salvo force. */
/** preview: solo arma el PDF en una ruta aparte, sin tocar el registro (para probar con un RC ya enviado) */
async function rcPrepare(supabase: any, loadId: string, force = false, preview = false) {
  const { data: existing } = await supabase.from("load_rc_signed").select("status, source_path").eq("load_id", loadId).maybeSingle();
  if (existing?.status === "sent" && !force && !preview) return json({ error: "El RC firmado ya se envió al broker" }, 400);

  const { data: load } = await supabase
    .from("loads").select("id, tenant_id, reference_number, driver_id, truck_id, pdf_url").eq("id", loadId).maybeSingle();
  if (!load) return json({ error: "Carga no encontrada" }, 404);
  if (!load.driver_id) return json({ error: "Asigna un driver a la carga primero" }, 400);
  // Los clientes de Dispatch Service firman con su propio MC: nunca se firma por ellos
  if (await isDispatchService(supabase, load)) return json({ error: "Carga de Dispatch Service: el RC lo firma el cliente" }, 400);

  // RC original del broker (el que se sube con la tarifa real); si no hay, el PDF de la carga.
  // Una vez firmado, la carga apunta al RC firmado: para volver a preparar se usa el original
  // sin firmar que quedó guardado en load_rc_signed.source_path (nunca se firma sobre lo firmado).
  const isSigned = (p: string | null) => !!p && p.startsWith("loads/rc_signed/");
  let meta: Record<string, unknown> | null = null;
  const { data: metaBlob } = await supabase.storage.from("driver-documents").download(`rc_metadata/${load.id}.json`);
  if (metaBlob) {
    try { meta = JSON.parse(await metaBlob.text()); } catch { /* sin metadata */ }
  }
  // Si después subieron un RC nuevo (sin firmar) a la carga, ese manda sobre el original guardado
  let source: string | null = null;
  for (const candidate of [storagePath(meta?.rc_original_url as string), storagePath(load.pdf_url), existing?.source_path ?? null]) {
    if (!source && candidate && !isSigned(candidate)) source = candidate;
  }
  if (!source) return json({ error: "La carga no tiene rate confirmation en PDF" }, 400);

  const [{ data: pdfBlob }, { data: sigBlob }, { data: driver }, { data: tenant }] = await Promise.all([
    supabase.storage.from("driver-documents").download(source),
    supabase.storage.from("company-private").download("rc_signature.png"),
    supabase.from("drivers").select("name, phone, truck_id").eq("id", load.driver_id).maybeSingle(),
    supabase.from("tenants").select("rc_signer_name, rc_signer_title").eq("id", load.tenant_id).maybeSingle(),
  ]);
  if (!pdfBlob) return json({ error: "No se pudo descargar el rate confirmation" }, 400);
  if (!sigBlob) return json({ error: "Falta la firma de la empresa" }, 400);
  const truckId = load.truck_id || driver?.truck_id;
  const { data: truck } = truckId
    ? await supabase.from("trucks").select("unit_number").eq("id", truckId).maybeSingle()
    : { data: null };

  const rcData = {
    signerName: tenant?.rc_signer_name || "Francisco Monsalve",
    signerTitle: tenant?.rc_signer_title || "Owner",
    driverName: driver?.name ?? "",
    driverPhone: fmtPhone(driver?.phone),
    truckNumber: truck?.unit_number ? String(truck.unit_number) : "",
    date: new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", month: "2-digit", day: "2-digit", year: "numeric" }),
    reference: load.reference_number,
  };

  try {
    const { bytes, placements, skipped, alreadySigned } = await buildSignedRc(new Uint8Array(await pdfBlob.arrayBuffer()), new Uint8Array(await sigBlob.arrayBuffer()), rcData);
    const path = preview ? `loads/rc_signed/preview_${load.id}.pdf` : `loads/rc_signed/${load.id}.pdf`;
    const { error: upErr } = await supabase.storage.from("driver-documents")
      .upload(path, bytes, { contentType: "application/pdf", upsert: true });
    if (upErr) throw upErr;
    if (preview) return json({ preview: path, placements, skipped, already_signed: alreadySigned });
    await supabase.from("load_rc_signed").upsert({
      load_id: load.id, tenant_id: load.tenant_id, status: "draft", file_path: path, source_path: source,
      placement: { placed: placements, skipped, already_signed: alreadySigned }, driver_name: rcData.driverName, driver_phone: rcData.driverPhone, truck_number: rcData.truckNumber,
      error: null, sent_to: null, sent_at: null, prepared_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }, { onConflict: "load_id" });
    // El RC firmado reemplaza al sin firmar como "Rate Confirmation - PDF" (el RC original no se toca)
    await supabase.from("loads").update({ pdf_url: path }).eq("id", load.id);
    return json({ prepared: true, placements, skipped, already_signed: alreadySigned });
  } catch (e) {
    if (preview) return json({ error: `No se pudo preparar el RC firmado: ${errMsg(e)}` }, 500);
    await supabase.from("load_rc_signed").upsert({
      load_id: load.id, tenant_id: load.tenant_id, status: "failed", error: errMsg(e).slice(0, 500), updated_at: new Date().toISOString(),
    }, { onConflict: "load_id" });
    return json({ error: `No se pudo preparar el RC firmado: ${errMsg(e)}` }, 500);
  }
}

/** Responde en el hilo de Gmail de la carga con el RC firmado */
async function rcSend(supabase: any, loadId: string, accounts: GmailAccount[]) {
  const { data: rc } = await supabase.from("load_rc_signed").select("*").eq("load_id", loadId).maybeSingle();
  if (!rc?.file_path || rc.status === "failed") return json({ error: "Primero prepara el RC firmado" }, 400);
  if (rc.status === "sent") return json({ error: "Ya se envió al broker" }, 400);

  const { data: load } = await supabase.from("loads").select("id, tenant_id, reference_number").eq("id", loadId).maybeSingle();
  if (!(await isEnabled(supabase, load.tenant_id, "email_rc_signed"))) return json({ error: "El envío del RC firmado está apagado" }, 400);
  const thread = await ensureThread(supabase, load, accounts);
  if (thread?.status !== "linked" || !thread.thread_id) {
    return json({ error: "No encontré el hilo de Gmail del broker. Enlázalo en \"Email al broker\" y vuelve a enviar." }, 400);
  }
  const account = accounts.find((a) => a.user === String(thread.account).toLowerCase());
  if (!account) return json({ error: `La cuenta ${thread.account} ya no está configurada` }, 400);

  const { data: pdf } = await supabase.storage.from("driver-documents").download(rc.file_path);
  if (!pdf) return json({ error: "No se encontró el PDF firmado" }, 400);

  const body = await renderMessage(supabase, load.tenant_id, "email_rc_signed", {
    carga: load.reference_number, driver: rc.driver_name ?? "", telefono: rc.driver_phone ?? "", unidad: rc.truck_number ?? "",
  });
  try {
    const target = await replyTarget(account, thread.thread_id, accounts.map((a) => a.user));
    await sendMail(account, {
      to: target.to, cc: target.cc, subject: target.subject,
      inReplyTo: target.inReplyTo || undefined, references: target.references || undefined,
      text: body,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px">${escapeHtml(body).replace(/\n/g, "<br>")}</div>`,
      attachments: [{ filename: `Signed RC - ${load.reference_number}.pdf`, content: new Uint8Array(await pdf.arrayBuffer()), contentType: "application/pdf" }],
    });
    const sentTo = [...target.to, ...target.cc.map((c: string) => `cc: ${c}`)].join(", ");
    await supabase.from("load_rc_signed").update({
      status: "sent", sent_at: new Date().toISOString(), sent_to: sentTo, error: null, updated_at: new Date().toISOString(),
    }).eq("load_id", loadId);
    return json({ sent: true, to: sentTo });
  } catch (e) {
    await supabase.from("load_rc_signed").update({ error: errMsg(e).slice(0, 500), updated_at: new Date().toISOString() }).eq("load_id", loadId);
    return json({ error: `No se pudo enviar: ${errMsg(e)}` }, 500);
  }
}

async function handleUserAction(req: Request, supabase: any, body: any) {
  const { action, load_id } = body;

  // Panel de estado: entra y sale de cada cuenta de Gmail para ver si la App Password sigue viva
  if (action === "gmail_check") {
    await authUser(req);
    const accounts = gmailAccounts();
    if (accounts.length === 0) return json({ accounts: [], error: "No hay cuentas de Gmail configuradas" });
    return json({ accounts: await checkAccounts(accounts) });
  }

  if (!load_id) return json({ error: "Falta load_id" }, 400);
  const load = await userLoad(req, supabase, load_id);
  const accounts = gmailAccounts();
  if (accounts.length === 0) return json({ error: "Falta configurar la cuenta de Gmail" }, 400);

  if (action === "search") {
    const text = String(body.query ?? "").trim();
    const errors: string[] = [];
    const candidates = text
      ? await searchThreads(accounts, /newer_than:|after:/.test(text) ? text : `${text} newer_than:120d`, errors)
      : await findLoadThreads(accounts, load.reference_number, errors);
    return json({ candidates, accounts: accounts.map((a) => a.user), errors });
  }

  if (action === "link") {
    const account = accounts.find((a) => a.user === String(body.account ?? "").toLowerCase());
    if (!account || !body.thread_id) return json({ error: "Hilo inválido" }, 400);

    // Cambio de hilo: quitarle al hilo anterior las etiquetas que le puso el sistema,
    // salvo que ese hilo también sea el de otra carga
    const { data: prev } = await supabase
      .from("load_email_threads").select("account, thread_id, status, labels").eq("load_id", load.id).maybeSingle();
    let previousCleanup: unknown = null;
    if (prev?.status === "linked" && prev.thread_id && String(prev.thread_id) !== String(body.thread_id)) {
      const { count: shared } = await supabase
        .from("load_email_threads").select("load_id", { count: "exact", head: true })
        .eq("thread_id", prev.thread_id).neq("load_id", load.id);
      const prevAccount = accounts.find((a) => a.user === String(prev.account ?? "").toLowerCase());
      const prevLabels = ((prev.labels as string[]) ?? []).filter(Boolean);
      if (!shared && prevAccount && prevLabels.length > 0) {
        try {
          await setThreadLabels(prevAccount, String(prev.thread_id), [], prevLabels);
          previousCleanup = { removed: prevLabels };
        } catch (e) {
          previousCleanup = { error: errMsg(e) };
        }
      }
    }

    await supabase.from("load_email_threads").upsert({
      load_id: load.id,
      tenant_id: load.tenant_id,
      status: "linked",
      link_mode: "manual",
      account: account.user,
      thread_id: String(body.thread_id),
      subject: body.subject ?? null,
      candidates: [],
      // Las etiquetas guardadas eran del hilo anterior: sin vaciarlas, el hilo nuevo
      // parecía "ya etiquetado" y nunca recibía las suyas
      labels: [],
      searched_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, { onConflict: "load_id" });
    // Si el hilo nuevo estaba como adicional, ya no lo es (es el principal)
    const { data: afterLink } = await supabase.from("load_email_threads").select("extra_threads").eq("load_id", load.id).maybeSingle();
    const extrasLeft = ((afterLink?.extra_threads as any[]) ?? []).filter((x) => String(x.thread_id) !== String(body.thread_id));
    if (extrasLeft.length !== ((afterLink?.extra_threads as any[]) ?? []).length) {
      await supabase.from("load_email_threads").update({ extra_threads: extrasLeft }).eq("load_id", load.id);
    }
    const { data: full } = await supabase
      .from("loads").select("id, tenant_id, reference_number, status, driver_id, has_detention, service_type").eq("id", load.id).maybeSingle();
    const labels = full ? await syncThreadLabels(supabase, full, accounts) : null;

    // Mandar lo que estaba esperando por el hilo
    await supabase.from("broker_email_queue")
      .update({ send_after: new Date().toISOString() })
      .eq("load_id", load.id).eq("status", "waiting_thread");
    return json({ linked: true, labels, previous: previousCleanup, sent: await processDue(supabase, load.id) });
  }

  // Hilo adicional (además del principal): los avisos se responden también ahí
  if (action === "add_thread") {
    const account = accounts.find((a) => a.user === String(body.account ?? "").toLowerCase());
    if (!account || !body.thread_id) return json({ error: "Hilo inválido" }, 400);
    const { data: cur } = await supabase.from("load_email_threads").select("*").eq("load_id", load.id).maybeSingle();
    if (!cur || cur.status !== "linked") return json({ error: "Primero enlaza el hilo principal" }, 400);
    const tid = String(body.thread_id);
    if (String(cur.thread_id) === tid) return json({ error: "Ese ya es el hilo principal" }, 400);
    const extras = ((cur.extra_threads as any[]) ?? []).filter((x) => String(x.thread_id) !== tid);
    extras.push({ account: account.user, thread_id: tid, subject: body.subject ?? null, added_at: new Date().toISOString() });
    await supabase.from("load_email_threads").update({ extra_threads: extras, updated_at: new Date().toISOString() }).eq("load_id", load.id);
    // Que el hilo nuevo reciba las etiquetas de la carga
    await supabase.from("load_email_threads").update({ labels: [] }).eq("load_id", load.id);
    const { data: full } = await supabase
      .from("loads").select("id, tenant_id, reference_number, status, driver_id, has_detention, service_type").eq("id", load.id).maybeSingle();
    // El hilo ya quedó agregado: si Gmail falla al poner las etiquetas no se reporta como error
    let labels: unknown = null;
    try {
      labels = full ? await syncThreadLabels(supabase, full, accounts) : null;
    } catch (e) {
      console.error("add_thread labels:", e);
    }
    return json({ added: true, extra_threads: extras, labels });
  }

  if (action === "remove_thread") {
    const tid = String(body.thread_id ?? "");
    const { data: cur } = await supabase.from("load_email_threads").select("*").eq("load_id", load.id).maybeSingle();
    if (!cur) return json({ error: "La carga no tiene hilos" }, 400);
    const all = (cur.extra_threads as any[]) ?? [];
    const gone = all.find((x) => String(x.thread_id) === tid);
    const extras = all.filter((x) => String(x.thread_id) !== tid);
    await supabase.from("load_email_threads").update({ extra_threads: extras, updated_at: new Date().toISOString() }).eq("load_id", load.id);
    // Quitarle al hilo las etiquetas que le puso el sistema
    let cleanup: unknown = null;
    const acc = gone ? accounts.find((a) => a.user === String(gone.account).toLowerCase()) : null;
    const sysLabels = ((cur.labels as string[]) ?? []).filter(Boolean);
    if (acc && sysLabels.length > 0) {
      try { await setThreadLabels(acc, tid, [], sysLabels); cleanup = { removed: sysLabels }; }
      catch (e) { cleanup = { error: errMsg(e) }; }
    }
    return json({ removed: true, extra_threads: extras, cleanup });
  }

  // Botón "Pickup/Delivery Completed" del driver y "Enviar al broker" del TMS
  if (action === "send_stop") {
    if (!body.stop_id) return json({ error: "Falta stop_id" }, 400);
    const { data: stop } = await supabase
      .from("load_stops").select("id, load_id").eq("id", body.stop_id).maybeSingle();
    if (!stop || stop.load_id !== load.id) return json({ error: "La parada no es de esta carga" }, 400);
    // Gracias al driver por WhatsApp (su propio control de duplicados, uno por parada)
    thankDriver(stop.id).catch((e) => console.error("thankDriver failed:", e));
    return json({ result: await enqueue(supabase, "docs", stop.id, true) });
  }

  // Rate confirmation firmado: preparar (borrador para revisar) y enviar en el hilo del broker
  if (action === "rc_prepare" || action === "rc_send" || action === "rc_release") {
    const user = await authUser(req);
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", user.id);
    const staff = ((roles as any[]) || []).some((r) => ["admin", "accounting", "dispatcher", "master_admin"].includes(r.role));
    if (!staff) return json({ error: "Unauthorized" }, 403);
    if (action === "rc_prepare") return await rcPrepare(supabase, load.id, !!body.force);
    if (action === "rc_release") {
      await releaseAssignedWhatsapp(supabase, load.id);
      return json({ released: true });
    }
    const res = await rcSend(supabase, load.id, accounts);
    if (res.ok) await releaseAssignedWhatsapp(supabase, load.id);
    return res;
  }

  // Reclamo de detention: respuesta en el hilo del broker con el texto revisado en el TMS
  if (action === "detention_claim") {
    const user = await authUser(req);
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", user.id);
    const staff = ((roles as any[]) || []).some((r) => ["admin", "accounting", "dispatcher", "master_admin"].includes(r.role));
    if (!staff) return json({ error: "Unauthorized" }, 403);
    const text = String(body.text ?? "").trim();
    if (!text) return json({ error: "Falta el texto del reclamo" }, 400);
    const thread = await ensureThread(supabase, load, accounts);
    if (thread?.status !== "linked" || !thread.thread_id) {
      return json({ error: "No encontré el hilo de Gmail del broker. Enlázalo en \"Email al broker\" y vuelve a enviar." }, 400);
    }
    const account = accounts.find((a) => a.user === String(thread.account).toLowerCase());
    if (!account) return json({ error: `La cuenta ${thread.account} ya no está configurada` }, 400);
    try {
      const target = await replyTarget(account, thread.thread_id, accounts.map((a) => a.user));
      await sendMail(account, {
        to: target.to, cc: target.cc, subject: target.subject,
        inReplyTo: target.inReplyTo || undefined, references: target.references || undefined,
        text,
        html: `<div style="font-family:Arial,sans-serif;font-size:14px">${escapeHtml(text).replace(/\n/g, "<br>")}</div>`,
      });
      const sentTo = [...target.to, ...target.cc.map((c: string) => `cc: ${c}`)].join(", ");
      const amount = Number(body.amount) || 0;
      const minutes = Number(body.minutes) || 0;
      const when = new Date().toLocaleString("en-US", { timeZone: "America/New_York", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
      await supabase.from("loads").update({
        detention_claimed_at: new Date().toISOString(),
        detention_claim_note: `Enviado ${when} ET a ${sentTo} · ${Math.floor(minutes / 60)}h ${minutes % 60}m · $${amount.toFixed(2)}`,
      }).eq("id", load.id);
      return json({ sent: true, to: sentTo });
    } catch (e) {
      return json({ error: `No se pudo enviar: ${errMsg(e)}` }, 500);
    }
  }

  // Actualización de ubicación/ETA desde Tracking: respuesta en el hilo del broker con el texto revisado
  if (action === "broker_update") {
    const user = await authUser(req);
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", user.id);
    const staff = ((roles as any[]) || []).some((r) => ["admin", "accounting", "dispatcher", "master_admin"].includes(r.role));
    if (!staff) return json({ error: "Unauthorized" }, 403);
    const text = String(body.text ?? "").trim();
    if (!text) return json({ error: "Falta el texto" }, 400);
    const thread = await ensureThread(supabase, load, accounts);
    if (thread?.status !== "linked" || !thread.thread_id) {
      return json({ error: "No encontré el hilo de Gmail del broker. Enlázalo en \"Email al broker\" de la carga." }, 400);
    }
    const account = accounts.find((a) => a.user === String(thread.account).toLowerCase());
    if (!account) return json({ error: `La cuenta ${thread.account} ya no está configurada` }, 400);
    try {
      const target = await replyTarget(account, thread.thread_id, accounts.map((a) => a.user));
      await sendMail(account, {
        to: target.to, cc: target.cc, subject: target.subject,
        inReplyTo: target.inReplyTo || undefined, references: target.references || undefined,
        text,
        html: `<div style="font-family:Arial,sans-serif;font-size:14px">${escapeHtml(text).replace(/\n/g, "<br>")}</div>`,
      });
      const sentTo = [...target.to, ...target.cc.map((c: string) => `cc: ${c}`)].join(", ");
      await supabase.from("loads").update({
        broker_update_at: new Date().toISOString(), broker_update_note: `${sentTo}\n${text}`.slice(0, 2000),
      }).eq("id", load.id);
      return json({ sent: true, to: sentTo });
    } catch (e) {
      return json({ error: `No se pudo enviar: ${errMsg(e)}` }, 500);
    }
  }

  if (action === "send_now") {
    await supabase.from("broker_email_queue")
      .update({ status: "pending", attempts: 0, send_after: new Date().toISOString() })
      .eq("id", body.id).eq("load_id", load.id).in("status", ["pending", "waiting_thread"]);
    return json({ sent: await processDue(supabase, load.id) });
  }

  if (action === "retry") {
    await supabase.from("broker_email_queue")
      .update({ status: "pending", attempts: 0, send_after: new Date().toISOString(), created_at: new Date().toISOString() })
      .eq("id", body.id).eq("load_id", load.id).in("status", ["failed", "skipped"]);
    return json({ sent: await processDue(supabase, load.id) });
  }

  return json({ error: "Acción desconocida" }, 400);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  try {
    const body = await req.json();

    if (body.action) return await handleUserAction(req, supabase, body);

    const secret = Deno.env.get("CRON_SECRET");
    if (!secret || req.headers.get("x-cron-secret") !== secret) return json({ error: "Unauthorized" }, 401);

    if (body.event === "arrival" || body.event === "docs") {
      if (!body.stop_id) return json({ error: "Bad request" }, 400);
      return json(await enqueue(supabase, body.event, body.stop_id));
    }
    // Al crear la carga: buscar su hilo de Gmail y avisar si no se pudo enlazar
    // Estado de la carga cambiado: poner la etiqueta que corresponde en el hilo
    if (body.event === "labels" && body.load_id) {
      const { data: load } = await supabase
        .from("loads").select("id, tenant_id, reference_number, status, driver_id, has_detention, service_type").eq("id", body.load_id).maybeSingle();
      if (!load) return json({ skipped: "carga no encontrada" });
      const accounts = gmailAccounts();
      if (accounts.length === 0) return json({ skipped: "sin cuenta de Gmail" });
      const labels = await syncThreadLabels(supabase, load, accounts);
      return json({ labels, docs: await docsOnStatusChange(supabase, load) });
    }
    if (body.event === "link_check" && body.load_id) {
      const { data: load } = await supabase
        .from("loads").select("id, tenant_id, reference_number, status, driver_id, has_detention, service_type").eq("id", body.load_id).maybeSingle();
      if (!load || load.status === "cancelled") return json({ skipped: "sin carga o cancelada" });
      if (await isDispatchService(supabase, load)) return json({ skipped: "carga de Dispatch Service" });
      if (!(await isEnabled(supabase, load.tenant_id, "email_broker_docs")) &&
          !(await isEnabled(supabase, load.tenant_id, "email_broker_arrival"))) {
        return json({ skipped: "avisos apagados" });
      }
      const accounts = gmailAccounts();
      if (accounts.length === 0) return json({ skipped: "sin cuenta de Gmail" });
      const thread = await ensureThread(supabase, load, accounts);
      if (thread.status !== "linked") await notifyThreadNeeded(supabase, load, thread);
      else await syncThreadLabels(supabase, load, accounts);
      return json({ status: thread.status, subject: thread.subject ?? null });
    }
    if (body.event === "process") {
      const missed = await arrivalsWithoutEmail(supabase);
      return json({ missed, results: await processDue(supabase) });
    }
    // Al guardar una carga con driver y RC (desde el TMS): deja listo el borrador del RC firmado
    if (body.event === "rc_prepare" && body.load_id) return await rcPrepare(supabase, body.load_id, false, !!body.preview);
    if (body.event === "queue") {
      let q = supabase
        .from("broker_email_queue")
        .select("id, load_id, kind, stop_type, stop_order, status, attempts, send_after, error, sent_at, created_at, message_key, loads(reference_number)")
        .order("created_at", { ascending: false }).limit(body.limit ?? 15);
      if (body.ref) {
        const { data: l } = await supabase.from("loads").select("id").eq("reference_number", body.ref).maybeSingle();
        if (!l) return json({ rows: [], note: "carga no encontrada" });
        q = q.eq("load_id", l.id);
      }
      const { data } = await q;
      return json({ rows: data ?? [] });
    }
    if (body.event === "debug_gps") {
      const { data: locs } = await supabase
        .from("driver_locations").select("driver_id, source, updated_at").order("updated_at", { ascending: false }).limit(60);
      const bySource: Record<string, number> = {};
      for (const l of ((locs as any[]) || [])) bySource[l.source ?? "sin dato"] = (bySource[l.source ?? "sin dato"] ?? 0) + 1;
      const { data: drivers } = await supabase.from("drivers").select("*").limit(1);
      const cols = Object.keys((drivers as any[])?.[0] ?? {}).filter((c) => /gps|track|permis|bg/i.test(c));
      const extra = Object.keys((drivers as any[])?.[0] ?? {}).filter((c) => c === "app_version");
      cols.push(...extra);
      const { data: perms } = cols.length > 0
        ? await supabase.from("drivers").select(`name, status, ${cols.join(", ")}`).eq("status", "available")
        : { data: [] };
      return json({ ultimas_ubicaciones_por_fuente: bySource, columnas_gps: cols, drivers: perms });
    }
    if (body.event === "debug_dupes") {
      const { data: drivers } = await supabase.from("drivers").select("id, name, email, status, truck_id, created_at");
      const byName = new Map<string, any[]>();
      for (const d of ((drivers as any[]) || [])) {
        const key = (d.name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
        byName.set(key, [...(byName.get(key) ?? []), d]);
      }
      const dupes = [];
      for (const [name, list] of byName) {
        if (list.length < 2) continue;
        const detail = [];
        for (const d of list) {
          const { count } = await supabase.from("loads").select("id", { count: "exact", head: true }).eq("driver_id", d.id);
          detail.push({ id: d.id, name: d.name, email: d.email, status: d.status, cargas: count ?? 0, creado: d.created_at?.slice(0, 10) });
        }
        dupes.push({ nombre: name, registros: detail });
      }
      return json({ drivers_duplicados: dupes });
    }
    if (body.event === "debug_unit" && body.unit) {
      const { data: trucks } = await supabase
        .from("trucks").select("*").eq("unit_number", String(body.unit));
      const out = [];
      for (const t of ((trucks as any[]) || [])) {
        const { count: cargas } = await supabase
          .from("loads").select("id", { count: "exact", head: true }).eq("truck_id", t.id);
        const { data: drivers } = await supabase.from("drivers").select("name").eq("truck_id", t.id);
        out.push({
          id: t.id, unit: t.unit_number, vin: t.vin, status: t.status, make: t.make, model: t.model,
          year: t.year, odometer: t.current_odometer, created_at: t.created_at,
          cargas, drivers: ((drivers as any[]) || []).map((d) => d.name),
        });
      }
      return json({ trucks: out });
    }
    if (body.event === "debug_vins") {
      const { data } = await supabase
        .from("trucks").select("id, unit_number, vin, status").order("unit_number");
      const list = ((data as any[]) || []);
      const norm = (v: string) => (v ?? "").trim().toUpperCase();
      const counts = new Map<string, string[]>();
      for (const t of list) {
        if (!norm(t.vin)) continue;
        counts.set(norm(t.vin), [...(counts.get(norm(t.vin)) ?? []), t.unit_number]);
      }
      return json({
        total: list.length,
        sin_vin: list.filter((t) => !norm(t.vin)).map((t) => ({ unidad: t.unit_number, status: t.status })),
        largo_raro: list.filter((t) => norm(t.vin) && norm(t.vin).length !== 17)
          .map((t) => ({ unidad: t.unit_number, vin: t.vin, largo: norm(t.vin).length, status: t.status })),
        duplicados: [...counts.entries()].filter(([, u]) => u.length > 1).map(([vin, unidades]) => ({ vin, unidades })),
        caracteres_invalidos: list.filter((t) => norm(t.vin) && /[IOQ]/.test(norm(t.vin)))
          .map((t) => ({ unidad: t.unit_number, vin: t.vin })),
      });
    }
    if (body.event === "debug_leads") {
      const { data } = await supabase
        .from("whatsapp_leads").select("phone, name, vehicle, service, handoff, replies_today, updated_at")
        .order("updated_at", { ascending: false }).limit(10);
      return json({ leads: data ?? [] });
    }
    if (body.event === "debug_tenants") {
      const { data: tenants } = await supabase.from("tenants").select("id, name").limit(20);
      const out = [];
      for (const t of ((tenants as any[]) || [])) {
        const row: Record<string, unknown> = { id: t.id, name: t.name };
        for (const table of ["loads", "drivers", "trucks", "payments", "profiles", "companies"]) {
          const { count } = await supabase.from(table).select("id", { count: "exact", head: true }).eq("tenant_id", t.id);
          row[table] = count ?? 0;
        }
        out.push(row);
      }
      return json({ tenants: out });
    }
    if (body.event === "debug_wa") {
      const { data: history } = await supabase
        .from("whatsapp_message_history").select("template_key, recipient_name, status, error, created_at")
        .order("created_at", { ascending: false }).limit(12);
      const { data: tenant } = await supabase
        .from("tenants").select("id, name, whatsapp_meetings_group_id, whatsapp_admin_group_id, wa_meeting_booked, wa_meeting_reminder").limit(10);
      const { data: meetings } = await supabase
        .from("meeting_requests").select("driver_name, meeting_date, meeting_time, status, created_at")
        .order("created_at", { ascending: false }).limit(5);
      return json({ tenant, meetings, history });
    }
    if (body.event === "debug_notifications") {
      const { data } = await supabase
        .from("notifications").select("type, title, message, created_at")
        .order("created_at", { ascending: false }).limit(body.limit ?? 12);
      return json({ notifications: data ?? [] });
    }
    if (body.event === "debug_loads") {
      const { data: loads } = await supabase
        .from("loads").select("reference_number, driver_id, truck_id, status, updated_at")
        .order("pickup_date", { ascending: false }).limit(8);
      const { data: drivers } = await supabase.from("drivers").select("id, name, truck_id").limit(5);
      return json({ loads, drivers });
    }
    if (body.event === "load_state" && body.ref) {
      const { data: load } = await supabase
        .from("loads").select("id, reference_number, status, tenant_id").eq("reference_number", body.ref).maybeSingle();
      if (!load) return json({ error: "carga no encontrada" }, 404);
      const { data: stops } = await supabase
        .from("load_stops").select("id, stop_type, stop_order, arrived_at").eq("load_id", load.id).order("stop_order");
      const { data: docs } = await supabase
        .from("pod_documents").select("id, stop_id, file_name, file_type, is_document, created_at").eq("load_id", load.id).order("created_at");
      const { data: thread } = await supabase.from("load_email_threads").select("*").eq("load_id", load.id).maybeSingle();
      const { data: rows } = await supabase.from("broker_email_queue").select("*").eq("load_id", load.id);
      const { data: tenant } = await supabase
        .from("tenants").select("email_broker_arrival, email_broker_docs").eq("id", load.tenant_id).maybeSingle();
      return json({ load, stops, docs, thread, queue: rows, toggles: tenant });
    }
    if (body.event === "files" && body.id) {
      const { data: row } = await supabase.from("broker_email_queue").select("*").eq("id", body.id).maybeSingle();
      if (!row) return json({ error: "row not found" }, 404);
      const docs = await stopDocuments(supabase, row);
      const out = [];
      for (const d of docs) {
        const folder = String(d.file_url).split("/").slice(0, -1).join("/");
        const base = String(d.file_url).split("/").pop();
        const { data: objs } = await supabase.storage.from("driver-documents").list(folder, { limit: 1000 });
        const match = ((objs as any[]) || []).find((o) => o.name === base);
        out.push({
          name: d.file_name, type: d.file_type, is_document: d.is_document,
          kb: match?.metadata?.size ? Math.round(match.metadata.size / 1024) : null,
          created_at: d.created_at,
        });
      }
      return json({ files: out });
    }
    if (body.event === "run_row" && body.id) {
      const { data: row } = await supabase.from("broker_email_queue").select("*").eq("id", body.id).maybeSingle();
      if (!row) return json({ error: "row not found" }, 404);
      await supabase.from("broker_email_queue")
        .update({ status: "pending", send_after: new Date().toISOString() }).eq("id", body.id);
      return json({ result: await processRow(supabase, { ...row, status: "pending", send_after: new Date().toISOString() }) });
    }
    return json({ error: "Bad request" }, 400);
  } catch (e) {
    console.error("broker-email error:", e);
    const message = errMsg(e);
    return json({ error: message }, message === "Unauthorized" ? 401 : 500);
  }
});
