// deno-lint-ignore-file no-explicit-any
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { loadHasPod, cityState, timeWindow, todayET, usDate, sleep } from "../_shared/loadHelpers.ts";
import { logMessage, renderMessage, sendDocumentLogged, sendTextLogged, type MessageLog } from "../_shared/messaging.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const ACTIVE_EXCLUDED = ["delivered", "tonu", "paid", "cancelled"];
const SEND_GAP_MS = 1500; // espaciar envíos para no parecer spam
const MAX_POD_REMINDERS = 3;

const money = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const daysBetween = (from: string, to: string) =>
  Math.round((new Date(to + "T00:00:00Z").getTime() - new Date(from + "T00:00:00Z").getTime()) / 86400000);
const etHour = () => Number(new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }));

type Supa = ReturnType<typeof createClient>;

/** Envía una sola vez por clave (evita duplicados si el job corre dos veces) y registra en el historial */
async function sendOnce(supabase: Supa, key: string, log: MessageLog & { groupId: string; message: string }) {
  const { error: claimErr } = await supabase
    .from("whatsapp_message_log").insert({ tenant_id: log.tenantId, message_key: key });
  if (claimErr) return false;
  try {
    await sendTextLogged(supabase, log);
    await sleep(SEND_GAP_MS);
    return true;
  } catch (e) {
    await supabase.from("whatsapp_message_log").delete().eq("message_key", key);
    console.error(`Send failed (${key}):`, e);
    return false;
  }
}

// ─── Mantenimiento vencido: se le repite el aviso al driver cada día ─────────
async function runMaintenanceDue(supabase: Supa, tenant: any) {
  const { data: due } = await supabase
    .from("truck_maintenance").select("id").eq("tenant_id", tenant.id).eq("status", "due");
  let maintenanceDue = 0;
  for (const m of (due as any[]) || []) {
    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/maintenance-whatsapp-notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET")! },
      body: JSON.stringify({ maintenance_id: m.id, status: "due" }),
    });
    const out = await res.json().catch(() => ({}));
    if (out?.sent) { maintenanceDue++; await sleep(SEND_GAP_MS); }
  }
  return { maintenanceDue };
}

// ─── POD ─────────────────────────────────────────────────────────────────────
async function runPodReminders(supabase: Supa, tenant: any) {
  const hour = etHour();
  if (hour < 7 || hour >= 21) return { pod_reminders: 0, pod_completed: 0, pod_outside_hours: true };

  const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
  const oneDayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();

  const { data: loads } = await supabase
    .from("loads")
    .select("id, reference_number, driver_id, origin, destination, delivered_at, pod_reminder_count, pod_reminder_sent_at")
    .eq("tenant_id", tenant.id)
    .eq("status", "delivered")
    .not("delivered_at", "is", null)
    .is("whatsapp_delivered_sent_at", null)
    .not("driver_id", "is", null)
    .lte("delivered_at", twoHoursAgo)
    .lt("pod_reminder_count", MAX_POD_REMINDERS);

  let reminders = 0;
  let completed = 0;
  for (const load of (loads as any[]) || []) {
    if (load.pod_reminder_sent_at && load.pod_reminder_sent_at > oneDayAgo) continue;

    // Si el POD ya llegó por otra vía, disparar el mensaje de "completada"
    if (await loadHasPod(supabase, load.id)) {
      await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/load-whatsapp-notify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET")! },
        body: JSON.stringify({ load_id: load.id, event: "delivered" }),
      });
      completed++;
      continue;
    }

    const { data: driver } = await supabase
      .from("drivers").select("name, whatsapp_group_id").eq("id", load.driver_id).maybeSingle();
    if (!driver?.whatsapp_group_id) continue;

    const count = Number(load.pod_reminder_count) || 0;
    const message = await renderMessage(supabase, tenant.id, "pod_reminder", {
      carga: load.reference_number,
      driver: driver.name,
      ciudad_pickup: cityState(load.origin),
      ciudad_entrega: cityState(load.destination),
      recordatorio: count + 1,
    });
    const sent = await sendOnce(supabase, `pod:${load.id}:${load.delivered_at}:${count + 1}`, {
      tenantId: tenant.id, templateKey: "pod_reminder", recipientType: "driver", recipientName: driver.name,
      reference: `Carga #${load.reference_number}`, groupId: driver.whatsapp_group_id, message,
    });
    if (sent) {
      await supabase.from("loads")
        .update({ pod_reminder_count: count + 1, pod_reminder_sent_at: new Date().toISOString() })
        .eq("id", load.id);
      reminders++;
    }
  }
  return { pod_reminders: reminders, pod_completed: completed };
}

// ─── Reuniones de la landing ─────────────────────────────────────────────────
const MEETING_REMINDER_MINUTES = 15;

/** "4:30 PM" → minutos desde medianoche */
function minutesOfDay(time: string): number | null {
  const m = String(time || "").trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const pm = m[3]?.toUpperCase() === "PM";
  if (m[3]) {
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
  }
  return h * 60 + Number(m[2]);
}

async function runMeetingReminders(supabase: Supa, tenant: any, today: string) {
  if (!tenant.whatsapp_meetings_group_id) return { meeting_reminders: 0 };

  const nowParts = new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const [nh, nm] = nowParts.split(":").map(Number);
  const nowMinutes = nh * 60 + nm;

  const { data: meetings } = await supabase
    .from("meeting_requests")
    .select("id, driver_name, phone, city, state, truck_type, meeting_date, meeting_time, service_interest, comments, status")
    .eq("meeting_date", today)
    .neq("status", "cancelled");

  let sent = 0;
  for (const m of (meetings as any[]) || []) {
    const start = minutesOfDay(m.meeting_time);
    if (start === null) continue;
    const minutesUntil = start - nowMinutes;
    // Ventana: entre 15 y 1 minuto antes (el job corre cada 5 minutos)
    if (minutesUntil > MEETING_REMINDER_MINUTES || minutesUntil <= 0) continue;

    const message = await renderMessage(supabase, tenant.id, "meeting_reminder", {
      nombre: m.driver_name,
      telefono: m.phone,
      camion: m.truck_type,
      ciudad: [m.city, m.state].filter(Boolean).join(", "),
      hora: m.meeting_time,
      fecha: usDate(m.meeting_date),
      servicio: m.service_interest || "—",
      comentarios: m.comments || "—",
    });
    const ok = await sendOnce(supabase, `meeting:${m.id}`, {
      tenantId: tenant.id, templateKey: "meeting_reminder", recipientType: "meetings",
      recipientName: m.driver_name, reference: `${usDate(m.meeting_date)} ${m.meeting_time}`,
      groupId: tenant.whatsapp_meetings_group_id, message,
    });
    if (ok) sent++;
  }
  return { meeting_reminders: sent };
}

// ─── Documento de firma completado ───────────────────────────────────────────
const CRM_STAGES: Record<string, string> = {
  new: "Nuevo", meeting_scheduled: "Reunión agendada", meeting_done: "Reunión hecha",
  client: "Cliente registrado", active_client: "Cliente activo", lost: "Perdido",
};

/** Próximas acciones del CRM que ya vencieron: un aviso por cada fecha programada */
/** Próximas acciones del CRM que ya vencieron: aviso al grupo de administración o mensaje de seguimiento al cliente */
async function runCrmReminders(supabase: Supa, tenant: any) {
  const { data: due } = await supabase
    .from("crm_contacts").select("id, name, phone, stage, vehicle, next_action, next_action_type, whatsapp_group_id")
    .eq("tenant_id", tenant.id).is("reminder_sent_at", null).lte("next_action_at", new Date().toISOString())
    .limit(20);

  let sent = 0, followups = 0;
  for (const c of (due as any[]) || []) {
    const toClient = c.next_action_type === "client_message";
    // Los seguimientos al cliente tienen su propio interruptor (apagado = quedan en espera)
    if (toClient && tenant.wa_crm_followups === false) continue;
    // Al cliente solo por su grupo de WhatsApp (nunca a su chat directo)
    const to = toClient ? c.whatsapp_group_id : tenant.whatsapp_admin_group_id;
    if (!to) continue;

    // Se marca antes de enviar para que dos corridas no lo repitan
    const { data: claimed } = await supabase
      .from("crm_contacts").update({ reminder_sent_at: new Date().toISOString() })
      .eq("id", c.id).is("reminder_sent_at", null).select("id");
    if (!claimed?.length) continue;
    try {
      const name = String(c.name ?? "").trim();
      const message = toClient
        ? await renderMessage(supabase, tenant.id, "crm_followup", { nombre: name.split(/\s+/)[0] ?? "", cliente: name })
        : await renderMessage(supabase, tenant.id, "crm_reminder", {
          nombre: c.name, telefono: c.phone ?? "—", etapa: CRM_STAGES[c.stage] ?? c.stage,
          accion: c.next_action || "Dar seguimiento", vehiculo: c.vehicle ?? "—",
        });
      await sendTextLogged(supabase, {
        tenantId: tenant.id, templateKey: toClient ? "crm_followup" : "crm_reminder",
        recipientType: toClient ? "lead" : "admin", recipientName: c.name, reference: "CRM", groupId: to, message,
      });
      if (toClient) {
        followups++;
        await supabase.from("crm_notes").insert({
          tenant_id: tenant.id, contact_id: c.id, kind: "system", body: `Mensaje de seguimiento enviado por WhatsApp:
${message}`,
        });
      } else sent++;
      await sleep(SEND_GAP_MS);
    } catch (e) {
      await supabase.from("crm_contacts").update({ reminder_sent_at: null }).eq("id", c.id);
      console.error(`CRM reminder failed (${c.id}):`, e);
    }
  }
  return { crm_reminders: sent, crm_followups: followups };
}

async function runDocumentSigned(supabase: Supa, tenant: any, documentId: string) {
  const { data: doc } = await supabase
    .from("documents")
    .select("id, file_name, status, signer_name, recipient_email, signed_at, signed_file_data")
    .eq("id", documentId)
    .eq("tenant_id", tenant.id)
    .maybeSingle();
  if (!doc || (doc as any).status !== "signed") return { document_signed: 0 };
  const d = doc as any;

  // El driver que firmó, para avisarle a su grupo
  let driver: any = null;
  if (d.recipient_email) {
    const { data } = await supabase
      .from("drivers").select("id, name, whatsapp_group_id").eq("tenant_id", tenant.id).ilike("email", d.recipient_email).maybeSingle();
    driver = data as any;
  }
  if (!driver && d.signer_name) {
    const { data } = await supabase
      .from("drivers").select("id, name, whatsapp_group_id").eq("tenant_id", tenant.id).ilike("name", d.signer_name).maybeSingle();
    driver = data as any;
  }

  const firmante = d.signer_name || driver?.name || d.recipient_email || "—";
  const cuando = new Date(Number(d.signed_at) || Date.now());
  const fecha = cuando.toLocaleDateString("en-US", { timeZone: "America/New_York" });
  const hora = cuando.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });

  // Aviso en el TMS (una sola vez por documento)
  const { error: notifErr } = await supabase.from("whatsapp_message_log")
    .insert({ tenant_id: tenant.id, message_key: `docsigned:notif:${d.id}` } as any);
  if (!notifErr) {
    await supabase.from("notifications").insert({
      tenant_id: tenant.id,
      type: "document_signed",
      title: "Documento completado",
      message: `${firmante} firmó ${d.file_name}. El documento ya está completado.`,
      driver_id: driver?.id ?? null,
    } as any);
  }

  const message = await renderMessage(supabase, tenant.id, "document_signed", {
    documento: d.file_name, firmante, fecha, hora,
  });
  const baseLog = {
    tenantId: tenant.id, templateKey: "document_signed",
    recipientName: firmante, reference: d.file_name,
  };

  let sent = 0;
  if (tenant.whatsapp_admin_group_id) {
    const ok = await sendOnce(supabase, `docsigned:admin:${d.id}`, {
      ...baseLog, recipientType: "admin", groupId: tenant.whatsapp_admin_group_id, message,
    });
    if (ok) sent++;
  }
  if (driver?.whatsapp_group_id) {
    const ok = await sendOnce(supabase, `docsigned:driver:${d.id}`, {
      ...baseLog, recipientType: "driver", groupId: driver.whatsapp_group_id, message,
    });
    if (ok) sent++;
    // Carta de terminación: además se le manda el PDF ya firmado a su grupo
    if (String(d.file_name || "").startsWith("Termination Letter") && await sendSignedPdf(supabase, tenant, d, driver, baseLog)) sent++;
  }
  return { document_signed: sent };
}

/** Manda el PDF firmado al grupo del driver (una sola vez por documento) */
async function sendSignedPdf(supabase: Supa, tenant: any, d: any, driver: any, baseLog: any) {
  let path: string | null = d.signed_file_data ?? null;
  // El PDF firmado puede guardarse un instante después de marcar "signed": se espera un poco
  for (let i = 0; !path && i < 5; i++) {
    await sleep(3000);
    const { data } = await supabase.from("documents").select("signed_file_data").eq("id", d.id).maybeSingle();
    path = (data as any)?.signed_file_data ?? null;
  }
  if (!path || path.startsWith("data:")) {
    console.error(`Signed PDF not available for ${d.id}`);
    return false;
  }
  const key = `docsigned:pdf:${d.id}`;
  const { error: claimErr } = await supabase.from("whatsapp_message_log").insert({ tenant_id: tenant.id, message_key: key } as any);
  if (claimErr) return false;
  try {
    const { data: signed, error } = await supabase.storage.from("driver-documents").createSignedUrl(path, 60 * 60 * 24 * 7);
    if (error || !signed?.signedUrl) throw new Error(`Signed URL: ${error?.message}`);
    const fileName = String(d.file_name).replace(/\.pdf$/i, "") + " (signed).pdf";
    await sendDocumentLogged(supabase, {
      ...baseLog, templateKey: "document_signed_pdf", recipientType: "driver", groupId: driver.whatsapp_group_id,
      message: "Copia de la carta de terminación firmada.",
    }, signed.signedUrl, fileName);
    await sleep(SEND_GAP_MS);
    return true;
  } catch (e) {
    await supabase.from("whatsapp_message_log").delete().eq("message_key", key);
    console.error(`Signed PDF send failed (${d.id}):`, e);
    return false;
  }
}

// ─── Paradas de hoy ──────────────────────────────────────────────────────────
interface TodayStop {
  loadId: string; ref: string; driverId: string | null; loadStatus: string;
  type: "pickup" | "delivery"; address: string; time: string | null; order: number;
}

async function getTodayStops(supabase: Supa, tenantId: string, today: string): Promise<TodayStop[]> {
  const { data: loads } = await supabase
    .from("loads")
    .select("id, reference_number, driver_id, status, origin, destination, pickup_date, delivery_date, pickup_time, delivery_time")
    .eq("tenant_id", tenantId)
    .not("status", "in", `(${ACTIVE_EXCLUDED.join(",")})`);
  const active = (loads as any[]) || [];
  if (active.length === 0) return [];

  const { data: stops } = await supabase
    .from("load_stops")
    .select("load_id, stop_type, address, date, time, stop_order, arrived_at")
    .in("load_id", active.map((l) => l.id));

  const result: TodayStop[] = [];
  const stopList = (stops as any[]) || [];
  const loadsWithStops = new Set(stopList.map((s) => s.load_id));
  const byId = new Map(active.map((l) => [l.id, l]));

  // Primer pickup y última entrega de cada carga: si la parada no tiene fecha u hora
  // (el Rate Confirmation no las traía), usan las de la carga
  const firstPickup = new Map<string, number>();
  const lastDelivery = new Map<string, number>();
  for (const s of stopList) {
    const order = s.stop_order ?? 0;
    if (s.stop_type === "pickup" && order < (firstPickup.get(s.load_id) ?? Infinity)) firstPickup.set(s.load_id, order);
    if (s.stop_type === "delivery" && order > (lastDelivery.get(s.load_id) ?? -Infinity)) lastDelivery.set(s.load_id, order);
  }

  for (const s of stopList) {
    const l = byId.get(s.load_id);
    if (!l || s.arrived_at) continue;
    const order = s.stop_order ?? 0;
    const isFirstPickup = s.stop_type === "pickup" && firstPickup.get(s.load_id) === order;
    const isLastDelivery = s.stop_type === "delivery" && lastDelivery.get(s.load_id) === order;

    const date = (s.date
      || (isFirstPickup ? l.pickup_date : null)
      || (isLastDelivery ? l.delivery_date : null)
      || "").split("T")[0];
    if (date !== today) continue;

    const time = s.time
      || (isFirstPickup ? l.pickup_time : null)
      || (isLastDelivery ? l.delivery_time : null);

    result.push({ loadId: l.id, ref: l.reference_number, driverId: l.driver_id, loadStatus: l.status,
      type: s.stop_type, address: s.address, time, order });
  }
  // Cargas sin paradas registradas: usar origen/destino de la carga
  for (const l of active) {
    if (loadsWithStops.has(l.id)) continue;
    if ((l.pickup_date || "").split("T")[0] === today) {
      result.push({ loadId: l.id, ref: l.reference_number, driverId: l.driver_id, loadStatus: l.status,
        type: "pickup", address: l.origin, time: l.pickup_time, order: 0 });
    }
    if ((l.delivery_date || "").split("T")[0] === today) {
      result.push({ loadId: l.id, ref: l.reference_number, driverId: l.driver_id, loadStatus: l.status,
        type: "delivery", address: l.destination, time: l.delivery_time, order: 99 });
    }
  }
  // Un pickup de una carga que ya se recogió no hace falta recordarlo
  return result.filter((s) => !(s.type === "pickup" && ["picked_up", "on_site_delivery"].includes(s.loadStatus)));
}

async function dailyMessage(supabase: Supa, tenantId: string, items: TodayStop[], driverName: string): Promise<{ key: string; message: string }> {
  const names = { driver: driverName, nombre: driverName.trim().split(/\s+/)[0] || driverName };
  if (items.length === 1) {
    const s = items[0];
    const key = s.type === "pickup" ? "daily_pickup" : "daily_delivery";
    return {
      key,
      message: await renderMessage(supabase, tenantId, key, {
        ...names, carga: s.ref, ciudad: cityState(s.address), horario: timeWindow(s.time),
      }),
    };
  }
  const paradas = items
    .map((s) => `• ${s.type === "pickup" ? "Pickup" : "Entrega"} de la carga #${s.ref} en ${[cityState(s.address), timeWindow(s.time)].filter(Boolean).join(" ")}`)
    .join("\n");
  return { key: "daily_multiple", message: await renderMessage(supabase, tenantId, "daily_multiple", { ...names, paradas }) };
}

async function runDailyReminders(supabase: Supa, tenant: any, today: string, stops: TodayStop[]) {
  const byDriver = new Map<string, TodayStop[]>();
  const unassignedRefs = new Set<string>();
  for (const s of stops) {
    if (!s.driverId) { unassignedRefs.add(s.ref); continue; }
    if (!byDriver.has(s.driverId)) byDriver.set(s.driverId, []);
    byDriver.get(s.driverId)!.push(s);
  }

  // Dejar constancia en el historial de lo que no se pudo enviar
  for (const ref of unassignedRefs) {
    await logMessage(supabase, {
      tenantId: tenant.id, templateKey: "daily_pickup", reference: `Carga #${ref}`,
    }, "skipped", "La carga tiene parada hoy pero no tiene driver asignado");
  }

  let sent = 0;
  let noGroup = 0;
  for (const [driverId, items] of byDriver) {
    const { data: driver } = await supabase
      .from("drivers").select("name, whatsapp_group_id").eq("id", driverId).maybeSingle();
    if (!driver?.whatsapp_group_id) {
      noGroup++;
      await logMessage(supabase, {
        tenantId: tenant.id, templateKey: items.length > 1 ? "daily_multiple" : items[0].type === "pickup" ? "daily_pickup" : "daily_delivery",
        recipientType: "driver", recipientName: driver?.name ?? null, reference: items.map((s) => `#${s.ref}`).join(", "),
      }, "skipped", "El driver no tiene grupo de WhatsApp");
      continue;
    }
    items.sort((a, b) => (a.type === b.type ? a.order - b.order : a.type === "pickup" ? -1 : 1));
    const { key, message } = await dailyMessage(supabase, tenant.id, items, driver.name || "");
    const ok = await sendOnce(supabase, `daily:${driverId}:${today}`, {
      tenantId: tenant.id, templateKey: key, recipientType: "driver", recipientName: driver.name,
      reference: items.map((s) => `#${s.ref}`).join(", "), groupId: driver.whatsapp_group_id, message,
    });
    if (ok) sent++;
  }
  return {
    daily_reminders: sent,
    daily_drivers: byDriver.size,
    daily_no_group: noGroup,
    daily_unassigned: unassignedRefs.size,
  };
}

// ─── Vencimientos ────────────────────────────────────────────────────────────
const DRIVER_DOCS: Record<string, string> = {
  license_expiry: "la licencia de conducir",
  medical_card_expiry: "la medical card",
};
const TRUCK_DOCS: Record<string, string> = {
  insurance_expiry: "el seguro",
  registration_expiry: "el registration",
  annual_inspection_expiry: "la annual inspection",
};

function expiryTemplateKey(days: number): string | null {
  if (days === 30 || days === 7) return "expiry_soon";
  if (days === 0) return "expiry_today";
  if (days < 0 && -days % 7 === 0) return "expiry_overdue";
  return null;
}

async function sendExpiry(
  supabase: Supa, tenantId: string, keyPrefix: string, subject: string, expiry: string,
  groupId: string, recipientName: string,
) {
  const days = daysBetween(todayET(), expiry);
  const templateKey = expiryTemplateKey(days);
  if (!templateKey) return false;
  const message = await renderMessage(supabase, tenantId, templateKey, {
    documento: subject, Documento: capitalize(subject), fecha: usDate(expiry), dias: Math.abs(days),
  });
  return sendOnce(supabase, `${keyPrefix}:${expiry}:${days}`, {
    tenantId, templateKey, recipientType: "driver", recipientName, reference: capitalize(subject), groupId, message,
  });
}

/**
 * Drivers sin GPS en segundo plano: un aviso por día a su grupo hasta que lo arreglen.
 *  • app vieja (no trae el GPS en segundo plano) → actualizar desde la tienda
 *  • app nueva sin permiso "Siempre" → cambiar el permiso
 * Los que nunca abrieron la app (sin dato) no reciben nada: no se sabe qué les falta.
 */
async function runGpsReminders(supabase: Supa, tenant: any, today: string) {
  const { data: drivers } = await supabase
    .from("drivers").select("id, name, service_type, whatsapp_group_id, gps_plugin_ok, gps_background_granted")
    .eq("tenant_id", tenant.id).neq("status", "inactive").not("whatsapp_group_id", "is", null);
  let sent = 0;
  for (const d of (drivers as any[]) || []) {
    if (d.service_type === "dispatch_service") continue;
    const key = d.gps_plugin_ok === false ? "gps_update_app" : d.gps_plugin_ok === true && d.gps_background_granted === false ? "gps_enable_always" : null;
    if (!key) continue;
    const name = String(d.name ?? "").trim();
    const message = await renderMessage(supabase, tenant.id, key, { nombre: name.split(/\s+/)[0] ?? "", driver: name });
    if (await sendOnce(supabase, `gps:${d.id}:${today}`, {
      tenantId: tenant.id, templateKey: key, recipientType: "driver", recipientName: name,
      groupId: d.whatsapp_group_id, message, reference: "GPS",
    })) sent++;
  }
  return { gps_reminders: sent };
}

async function runExpiryAlerts(supabase: Supa, tenant: any) {
  let sent = 0;
  const { data: drivers } = await supabase
    .from("drivers")
    .select("id, name, status, truck_id, whatsapp_group_id, license_expiry, medical_card_expiry")
    .eq("tenant_id", tenant.id)
    .neq("status", "inactive")
    // Solo Owner Operators y sus drivers (no Company Drivers ni Dispatch Service)
    .eq("service_type", "owner_operator");
  const driverList = (drivers as any[]) || [];

  for (const d of driverList) {
    if (!d.whatsapp_group_id) continue;
    for (const [field, label] of Object.entries(DRIVER_DOCS)) {
      const expiry = (d[field] || "").split("T")[0];
      if (expiry && await sendExpiry(supabase, tenant.id, `expiry:driver:${d.id}:${field}`, `${label} de ${d.name}`, expiry, d.whatsapp_group_id, d.name)) sent++;
    }
  }

  const { data: trucks } = await supabase
    .from("trucks")
    .select("id, unit_number, status, insurance_expiry, registration_expiry, annual_inspection_expiry")
    .eq("tenant_id", tenant.id)
    .neq("status", "inactive");

  for (const t of (trucks as any[]) || []) {
    const driver = driverList.find((d) => String(d.truck_id) === String(t.id) && d.whatsapp_group_id);
    if (!driver) continue;
    for (const [field, label] of Object.entries(TRUCK_DOCS)) {
      const expiry = (t[field] || "").split("T")[0];
      if (expiry && await sendExpiry(supabase, tenant.id, `expiry:truck:${t.id}:${field}`, `${label} del camión Unit #${t.unit_number}`, expiry, driver.whatsapp_group_id, driver.name)) sent++;
    }
  }
  return { expiry_alerts: sent };
}

// ─── Reporte de administración ───────────────────────────────────────────────
async function buildAdminReport(supabase: Supa, tenant: any, today: string, stops: TodayStop[]): Promise<string> {
  const { data: loads } = await supabase
    .from("loads")
    .select("id, reference_number, driver_id, status, delivered_at, pickup_date, total_rate")
    .eq("tenant_id", tenant.id)
    .neq("status", "cancelled");
  const all = (loads as any[]) || [];
  const active = all.filter((l) => !ACTIVE_EXCLUDED.includes(l.status));

  // Igual que "Week Revenue" del Dashboard: rate de las cargas no canceladas con pickup
  // en la semana actual completa (lunes a domingo)
  const [y, m, d] = today.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = domingo
  const monday = new Date(Date.UTC(y, m - 1, d - ((dow + 6) % 7))).toISOString().split("T")[0];
  const nextMonday = new Date(Date.UTC(y, m - 1, d - ((dow + 6) % 7) + 7)).toISOString().split("T")[0];
  const weekBilled = all
    .filter((l) => {
      const p = (l.pickup_date || "").split("T")[0];
      return p && p >= monday && p < nextMonday;
    })
    .reduce((sum, l) => sum + (Number(l.total_rate) || 0), 0);

  const twoWeeksAgo = new Date(Date.now() - 14 * 86400_000).toISOString();
  const recentDelivered = all.filter((l) => l.status === "delivered" && l.delivered_at && l.delivered_at >= twoWeeksAgo);
  const missingPod: string[] = [];
  for (const l of recentDelivered) {
    if (!(await loadHasPod(supabase, l.id))) missingPod.push(`#${l.reference_number}`);
  }

  const { data: drivers } = await supabase
    .from("drivers")
    .select("id, name, status")
    .eq("tenant_id", tenant.id)
    .neq("status", "inactive");
  const driverList = (drivers as any[]) || [];
  const busy = new Set(active.map((l) => String(l.driver_id)));
  const idle = driverList.filter((d) => d.status === "available" && !busy.has(String(d.id))).map((d) => d.name);

  const { data: payments } = await supabase
    // Solo pagos en Pending (sin In Process), de drivers, investors y dispatchers
    .from("payments").select("amount").eq("tenant_id", tenant.id).eq("status", "pending");
  const paymentList = (payments as any[]) || [];
  const pendingTotal = paymentList.reduce((s, p) => s + (Number(p.amount) || 0), 0);

  const { data: trucks } = await supabase
    .from("trucks")
    .select("id, unit_number")
    .eq("tenant_id", tenant.id);
  const truckList = (trucks as any[]) || [];
  const unitOf = (id: string) => truckList.find((t) => String(t.id) === String(id))?.unit_number;

  const { data: maint } = await supabase
    .from("truck_maintenance").select("truck_id, maintenance_type").eq("tenant_id", tenant.id).eq("status", "due");
  const overdueMaint = ((maint as any[]) || []).map((m) => `Unit #${unitOf(m.truck_id) ?? "?"} ${m.maintenance_type}`);

  const list = (items: string[], max = 6) =>
    items.length === 0 ? "" : ` (${items.slice(0, max).join(", ")}${items.length > max ? `, +${items.length - max}` : ""})`;

  const pickups = stops.filter((s) => s.type === "pickup").length;
  const deliveries = stops.filter((s) => s.type === "delivery").length;

  return [
    `*Reporte diario — ${usDate(today)}*`,
    "",
    `Cargas activas: ${active.length}`,
    `Pickups hoy: ${pickups}`,
    `Entregas hoy: ${deliveries}`,
    `Entregadas sin POD: ${missingPod.length}${list(missingPod)}`,
    `Drivers sin carga: ${idle.length}${list(idle, 50)}`,
    `Pagos pendientes: ${paymentList.length} por ${money(pendingTotal)}`,
    `Mantenimientos vencidos: ${overdueMaint.length}${list(overdueMaint)}`,
    `Facturado esta semana: ${money(weekBilled)}`,
  ].join("\n");
}

// ─── Handler ─────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // Cron (todos los tenants) o usuario logueado (solo su tenant, para probar)
  const secret = Deno.env.get("CRON_SECRET");
  const fromCron = !!secret && req.headers.get("x-cron-secret") === secret;
  let userTenantId: string | null = null;
  if (!fromCron) {
    const token = req.headers.get("Authorization")?.replace("Bearer ", "");
    const { data: { user } } = token ? await supabase.auth.getUser(token) : { data: { user: null } };
    if (!user) return json({ error: "Unauthorized" }, 401);
    const { data: profile } = await supabase.from("profiles").select("tenant_id").eq("id", user.id).maybeSingle();
    userTenantId = profile?.tenant_id ?? null;
    if (!userTenantId) return json({ error: "No tenant" }, 403);
  }

  try {
    const { job, document_id: documentId, force } = await req.json().catch(() => ({}));
    const today = todayET();

    let q = supabase.from("tenants").select("*");
    if (userTenantId) q = q.eq("id", userTenantId);
    const { data: tenants } = await q;

    const results: Record<string, unknown> = {};
    for (const tenant of (tenants as any[]) || []) {
      const r: Record<string, unknown> = {};
      const on = (toggle: string) => tenant[toggle] !== false;

      if (job === "meetings" && fromCron && on("wa_meeting_reminder")) {
        Object.assign(r, await runMeetingReminders(supabase, tenant, today));
      }

      if (job === "document_signed" && fromCron && on("wa_document_signed")) {
        Object.assign(r, await runDocumentSigned(supabase, tenant, documentId));
      }

      if (job === "crm_reminders" && fromCron && on("wa_crm_reminders")) {
        Object.assign(r, await runCrmReminders(supabase, tenant));
      }

      if (job === "pod" && fromCron && on("wa_pod_reminders")) {
        Object.assign(r, await runPodReminders(supabase, tenant));
      }

      // Botones "Enviar ahora": solo el tenant del usuario, sin restricción de hora.
      // Mantienen el control de duplicados, así que solo sale lo que no se había enviado.
      if (!fromCron && userTenantId) {
        if (job === "manual_daily_reminders") {
          const stops = await getTodayStops(supabase, tenant.id, today);
          Object.assign(r, await runDailyReminders(supabase, tenant, today, stops));
        }
        if (job === "manual_expiry") Object.assign(r, await runExpiryAlerts(supabase, tenant));
        if (job === "manual_pod") Object.assign(r, await runPodReminders(supabase, tenant));
        if (job === "manual_gps") Object.assign(r, await runGpsReminders(supabase, tenant, today));
      }

      // El cron corre en dos horas UTC; solo se envía cuando en Eastern es la hora correcta (cubre horario de verano e invierno)
      if (job === "daily" && fromCron && etHour() === 7) {
        const stops = await getTodayStops(supabase, tenant.id, today);
        if (on("wa_daily_reminders")) Object.assign(r, await runDailyReminders(supabase, tenant, today, stops));
        if (on("wa_expiry_alerts")) Object.assign(r, await runExpiryAlerts(supabase, tenant));
      }

      // Mantenimiento en DUE: 8:30 am Eastern, todos los días hasta que se registre el servicio
      if (job === "maintenance_due" && fromCron && etHour() === 8 && on("wa_maintenance_alerts")) {
        Object.assign(r, await runMaintenanceDue(supabase, tenant));
      }

      // GPS en segundo plano: 9:00 am Eastern, aparte del recordatorio de las 7
      if (job === "gps" && fromCron && (etHour() === 9 || force === true) && on("wa_gps_reminders")) {
        Object.assign(r, await runGpsReminders(supabase, tenant, today));
      }

      if (job === "admin_report" && fromCron && etHour() === 8) {
        if (on("wa_admin_report") && tenant.whatsapp_admin_group_id) {
          const stops = await getTodayStops(supabase, tenant.id, today);
          const message = await buildAdminReport(supabase, tenant, today, stops);
          r.admin_report = await sendOnce(supabase, `admin:${tenant.id}:${today}`, {
            tenantId: tenant.id, templateKey: "admin_report", recipientType: "admin",
            recipientName: tenant.whatsapp_admin_group_name ?? "Administración", reference: usDate(today),
            groupId: tenant.whatsapp_admin_group_id, message,
          });
        }
      }

      // Botón "Probar reporte": siempre se envía, sin registro de duplicados
      if (job === "admin_report_test" && userTenantId) {
        if (!tenant.whatsapp_admin_group_id) {
          await logMessage(supabase, { tenantId: tenant.id, templateKey: "admin_report", recipientType: "admin" }, "skipped", "No hay grupo de administración");
        } else {
          const stops = await getTodayStops(supabase, tenant.id, today);
          await sendTextLogged(supabase, {
            tenantId: tenant.id, templateKey: "admin_report", recipientType: "admin",
            recipientName: tenant.whatsapp_admin_group_name ?? "Administración", reference: `Prueba ${usDate(today)}`,
            groupId: tenant.whatsapp_admin_group_id, message: await buildAdminReport(supabase, tenant, today, stops),
          });
          r.admin_report_test = true;
        }
      }

      results[tenant.id] = r;
    }

    console.log(`whatsapp-jobs ${job}:`, JSON.stringify(results));
    return json({ success: true, results });
  } catch (e) {
    console.error("whatsapp-jobs error:", e);
    return json({ error: e instanceof Error ? e.message : "Unknown error" }, 500);
  }
});
