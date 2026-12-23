// deno-lint-ignore-file no-explicit-any
// Aviso al equipo (campanita + popup): un driver lleva 1:30 h en una parada, a tiempo para avisarle al broker antes de las 2 h.
// Solo avisa: al broker y al driver no les llega nada, y el reclamo lo hace el equipo a mano (decisión de Fran).
// Una sola vez por parada. La clave usa la carga y la hora de llegada, porque al editar la carga las paradas cambian de id.
import { DETENTION_WARN_MIN, fmtDuration, stopDetention } from "../_shared/detention.ts";

const ACTIVE = ["dispatched", "in_transit", "on_site_pickup", "picked_up", "on_site_delivery"];
const cityOf = (address: string) => {
  const p = String(address || "").split(",").map((x) => x.trim()).filter(Boolean);
  return p.length >= 2 ? `${p[p.length - 2]}, ${p[p.length - 1].replace(/\s*\d{5}(-\d{4})?$/, "")}` : address;
};

export async function checkDetentionAlerts(supabase: any, dryRun = false, now = new Date()) {
  const loads = await supabase.from("loads").select("id, reference_number, driver_id, tenant_id, broker_client")
    .in("status", ACTIVE).not("driver_id", "is", null);
  if (loads.error) throw new Error(loads.error.message);
  const byId = new Map(((loads.data as any[]) ?? []).map((l) => [l.id, l]));
  if (!byId.size) return [];

  const stops = await supabase.from("load_stops")
    .select("id, load_id, stop_type, address, date, time, arrived_at, departed_at")
    .in("load_id", [...byId.keys()]).not("arrived_at", "is", null).is("departed_at", null);
  if (stops.error) throw new Error(stops.error.message);

  const due = ((stops.data as any[]) ?? []).flatMap((s) => {
    const d = stopDetention(s, now);
    return d && d.open && d.waitedMin >= DETENTION_WARN_MIN ? [{ s, d, load: byId.get(s.load_id) }] : [];
  });
  if (!due.length) return [];

  const drivers = await supabase.from("drivers").select("id, name").in("id", due.map((x) => x.load.driver_id));
  if (drivers.error) throw new Error(drivers.error.message);

  const out: unknown[] = [];
  for (const { s, d, load } of due) {
    const name = String(((drivers.data as any[]) ?? []).find((x) => x.id === load.driver_id)?.name ?? "Driver").trim();
    const title = `Detention: ${name}`;
    const message = `Lleva ${fmtDuration(d.waitedMin)} en el ${s.stop_type === "pickup" ? "pickup" : "delivery"} de ${cityOf(s.address)}, carga #${load.reference_number}${load.broker_client ? ` (${load.broker_client})` : ""}. `
      + (d.billableMin > 0 ? `Ya pasó las 2 h: ${fmtDuration(d.billableMin)} cobrable.` : "Avísale al broker antes de las 2 h.")
      + (d.lateArrival ? " Ojo: llegó después de la cita." : "");
    if (dryRun) { out.push({ title, message }); continue; }

    const arrived = new Date(s.arrived_at);
    const key = {
      driver_id: load.driver_id, kind: `detention:${load.id}:${arrived.getTime()}`,
      day: arrived.toLocaleDateString("en-CA", { timeZone: "America/New_York" }),
    };
    // La llave primaria hace que salga una sola vez
    const { error } = await supabase.from("driver_signal_alerts").insert(key);
    if (error) { if (error.code !== "23505") console.error("detention:", error.message); continue; }
    const { error: nErr } = await supabase.from("notifications").insert({
      tenant_id: load.tenant_id, type: "detention_alert", title, message, load_id: load.id, subject_driver_id: load.driver_id,
    });
    if (nErr) {
      console.error("detention:", nErr.message);
      await supabase.from("driver_signal_alerts").delete().match(key);
    } else out.push(title);
  }
  return out;
}
