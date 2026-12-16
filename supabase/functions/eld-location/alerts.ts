// deno-lint-ignore-file no-explicit-any
// Avisos al equipo (campanita + popup del TMS). Al driver no se le manda nada: el equipo decide desde el aviso.
//  • gps_alert: tiene carga activa y la app dejó de enviar su ubicación.
//  • eld_alert: el GPS de la app muestra que el camión se mueve, pero el libro electrónico sigue en otro lugar.
// Máximo uno de cada tipo por driver al día (driver_signal_alerts).
const MIN = 60_000, HOUR = 60 * MIN;
const ET = "America/New_York";
const IN_ROUTE = ["dispatched", "in_transit", "picked_up"]; // en el sitio es normal que no se mueva
const PROGRESS: Record<string, number> = { on_site_delivery: 5, picked_up: 4, on_site_pickup: 3, in_transit: 2, dispatched: 1 };

export interface EldReading { lat: number; lng: number; at: number; source: string }

const etDay = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: ET });
const etHour = (ms: number) => Number(new Date(ms).toLocaleString("en-US", { timeZone: ET, hour: "2-digit", hourCycle: "h23" }));
const etTime = (ms: number) => new Date(ms).toLocaleString("en-US", {
  timeZone: ET, ...(etDay(ms) === etDay(Date.now()) ? {} : { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit",
});
const ago = (ms: number) => ms < HOUR ? `${Math.round(ms / MIN)} min` : ms < 48 * HOUR ? `${Math.round(ms / HOUR)} h` : `${Math.round(ms / (24 * HOUR))} días`;

export async function checkSignalAlerts(
  supabase: any, eldByDriver: Map<string, EldReading>, miles: (a: [number, number], b: [number, number]) => number, dryRun = false,
) {
  const now = Date.now(), today = etDay(now), hour = etHour(now);
  const [drv, locs, lds, hist, done] = await Promise.all([
    supabase.from("drivers").select("id, name, tenant_id, is_paused, app_version, gps_native_at").neq("status", "inactive"),
    supabase.from("driver_locations").select("driver_id, lat, lng, source, updated_at"),
    supabase.from("loads").select("id, reference_number, driver_id, status, pickup_date, delivery_date")
      .in("status", Object.keys(PROGRESS)).not("driver_id", "is", null),
    // Puntos del ELD de la última media hora: solo se guardan cuando el camión se mueve
    supabase.from("driver_location_history").select("driver_id").eq("source", "eld").gte("recorded_at", new Date(now - 30 * MIN).toISOString()),
    supabase.from("driver_signal_alerts").select("driver_id, kind").eq("day", today),
  ]);
  const failed = [drv, locs, lds, hist, done].find((r) => r.error);
  if (failed) throw new Error(failed.error.message);

  const ids = ((lds.data as any[]) ?? []).map((l) => l.id);
  const stops = ids.length
    ? await supabase.from("load_stops").select("load_id, stop_order, date, arrived_at").in("load_id", ids)
    : { data: [], error: null };
  if (stops.error) throw new Error(stops.error.message);

  const already = new Set(((done.data as any[]) ?? []).map((r) => `${r.driver_id}:${r.kind}`));
  const eldMoves = new Map<string, number>();
  for (const h of (hist.data as any[]) ?? []) eldMoves.set(h.driver_id, (eldMoves.get(h.driver_id) ?? 0) + 1);
  const alerts: { driver: any; kind: string; title: string; message: string; load_id: string | null }[] = [];

  for (const d of (drv.data as any[]) ?? []) {
    if (d.is_paused || !d.app_version) continue; // sin la app no hay nada que comparar
    const loc = ((locs.data as any[]) ?? []).find((l) => l.driver_id === d.id);
    if (!loc) continue;
    const name = String(d.name).trim();
    const locAt = Date.parse(loc.updated_at);
    const appAt = Math.max(d.gps_native_at ? Date.parse(d.gps_native_at) : 0, loc.source !== "eld" ? locAt : 0);
    if (!appAt) continue;
    const load = ((lds.data as any[]) ?? []).filter((l) => String(l.driver_id) === d.id)
      .sort((a, b) => PROGRESS[b.status] - PROGRESS[a.status] || String(a.pickup_date).localeCompare(String(b.pickup_date)))[0];
    const eld = eldByDriver.get(d.id);

    // Libro desconectado: la app manda ahora mismo, y la última lectura del libro es vieja y de otro lugar
    if (eld && loc.source !== "eld" && now - locAt < 10 * MIN && now - eld.at > 45 * MIN) {
      const away = miles([eld.lat, eld.lng], [loc.lat, loc.lng]);
      if (away > 5) {
        alerts.push({
          driver: d, kind: "eld_alert", load_id: load?.id ?? null,
          title: `Libro sin registrar: ${name}`,
          message: `El camión se movió unas ${Math.round(away)} millas y el libro (${eld.source}) no reporta desde ${etTime(eld.at)}. Puede no estar conectado al camión.`,
        });
      }
    }

    // App sin enviar
    const silent = now - appAt;
    if (!load || silent < HOUR || hour < 6 || hour >= 21) continue;
    if (String(load.pickup_date ?? "").slice(0, 10) > today) continue;
    if ((eldMoves.get(d.id) ?? 0) >= 3) {
      alerts.push({
        driver: d, kind: "gps_alert", load_id: load.id,
        title: `App sin GPS: ${name}`,
        message: `Va rodando con la carga #${load.reference_number}, pero la app no envía desde ${etTime(appAt)}. Mientras tanto la ubicación viene del libro electrónico.`,
      });
      continue;
    }
    if (!IN_ROUTE.includes(load.status) || now - locAt < HOUR) continue;
    // El libro lo ubica en el mismo lugar: está parado, no es una falla
    if (eld && now - eld.at < 24 * HOUR && miles([eld.lat, eld.lng], [loc.lat, loc.lng]) < 1) continue;
    const next = ((stops.data as any[]) ?? []).filter((s) => s.load_id === load.id && !s.arrived_at).sort((a, b) => a.stop_order - b.stop_order)[0];
    const due = String(next?.date ?? load.delivery_date ?? "").slice(0, 10);
    // De noche no cuenta: se mide desde las 6 AM. Con parada hoy avisa a las 2 h; si no, a las 4 h
    const daySilent = Math.min(silent, (hour - 6) * HOUR + (Math.floor(now / MIN) % 60) * MIN);
    if (daySilent < (due && due <= today ? 2 : 4) * HOUR) continue;
    alerts.push({
      driver: d, kind: "gps_alert", load_id: load.id,
      title: `Sin GPS: ${name}`,
      message: `Lleva ${ago(silent)} sin ubicación nueva con la carga #${load.reference_number}${due === today ? " y tiene parada hoy" : ""}. Puede estar parado o con la app cerrada.`,
    });
  }

  const pending = alerts.filter((a) => !already.has(`${a.driver.id}:${a.kind}`));
  if (dryRun) return pending.map((a) => ({ kind: a.kind, title: a.title, message: a.message }));
  const sent: string[] = [];
  for (const a of pending) {
    // La llave primaria evita el doble aviso si dos corridas se cruzan
    const { error } = await supabase.from("driver_signal_alerts").insert({ driver_id: a.driver.id, kind: a.kind, day: today });
    if (error) continue;
    const { error: nErr } = await supabase.from("notifications").insert({
      tenant_id: a.driver.tenant_id, type: a.kind, title: a.title, message: a.message, load_id: a.load_id, subject_driver_id: a.driver.id,
    });
    if (nErr) {
      console.error("signal alert:", nErr.message);
      await supabase.from("driver_signal_alerts").delete().match({ driver_id: a.driver.id, kind: a.kind, day: today });
    } else sent.push(a.title);
  }
  return sent;
}
