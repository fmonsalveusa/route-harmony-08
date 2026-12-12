// deno-lint-ignore-file no-explicit-any
// Drivers del tenant para la extensión de DAT: nombre, camión (peso máx) y última ubicación GPS.
// La extensión lo usa para el perfil del driver de cada pestaña y para el DH-O real (desde donde
// está el camión). Autenticación: header x-assistant-key (integration_keys, la misma del email/RTS).
// Cada driver trae además su "plan" (Next Plan de Tracking): ciudad y fecha en que se libera, para
// llenar su búsqueda en DAT. Misma regla que Tracking.tsx: con cargas = entrega de la última de su cola
// (Planned incluidas); vacío = ubicación manual o, si no, donde terminó su última carga.
//  • { action: "drivers" } → { drivers: [{ id, name, status, truck: {...} | null, loc: { lat, lng, at } | null }] }
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-assistant-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const LOADED = ["planned", "dispatched", "in_transit", "on_site_pickup", "picked_up", "on_site_delivery"];
const day = (x: unknown) => String(x || "").slice(0, 10);
const etDay = (ts: string | null) => ts ? new Date(ts).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) : "";
// "123 Main St, Rochester, NY 14604, USA" → "Rochester, NY"
const cityState = (address: string | null) => {
  const parts = String(address || "").split(",").map((x) => x.trim()).filter((x) => x && !/^(usa|united states|us)$/i.test(x));
  for (let i = parts.length - 1; i > 0; i--) {
    const st = parts[i].match(/^([A-Z]{2})(\s+\d{5}(-\d{4})?)?$/i);
    if (st) return `${parts[i - 1]}, ${st[1].toUpperCase()}`;
  }
  return "";
};
// Cuándo terminó una carga cerrada (igual que Tracking.tsx)
const endDate = (l: any) => {
  if (l.status === "tonu") return day(l.pickup_date);
  const dd = day(l.delivery_date), da = etDay(l.delivered_at);
  return dd && da ? (dd < da ? dd : da) : dd || da || day(l.pickup_date);
};

async function plansFor(supabase: any, tenantId: string, drivers: any[]) {
  const ids = drivers.map((d) => String(d.id));
  if (!ids.length) return new Map<string, any>();
  const cols = "id, driver_id, status, pickup_date, delivery_date, delivered_at, created_at";
  const today = etDay(new Date().toISOString());
  const [active, closed, search] = await Promise.all([
    supabase.from("loads").select(cols).eq("tenant_id", tenantId).in("driver_id", ids).in("status", LOADED),
    supabase.from("loads").select(cols).eq("tenant_id", tenantId).in("driver_id", ids).in("status", ["delivered", "tonu"])
      .order("created_at", { ascending: false }).limit(1000),
    supabase.from("daily_search_status").select("driver_id, status").eq("tenant_id", tenantId)
      .eq("search_date", new Date().toISOString().slice(0, 10)),
  ]);
  for (const r of [active, closed, search]) if (r.error) throw r.error;
  const freeOf = (l: any) => day(l.delivery_date || l.pickup_date);
  const last = new Map<string, { load: any; loaded: boolean; date: string }>();
  for (const l of active.data || []) {
    const cur = last.get(l.driver_id);
    if (!cur || freeOf(l) > cur.date) last.set(l.driver_id, { load: l, loaded: true, date: freeOf(l) });
  }
  for (const l of closed.data || []) {
    const cur = last.get(l.driver_id);
    if (cur?.loaded) continue;
    const date = endDate(l);
    if (!cur || date > cur.date) last.set(l.driver_id, { load: l, loaded: false, date });
  }
  const loadIds = [...last.values()].map((x) => x.load.id);
  const { data: stops, error } = loadIds.length
    ? await supabase.from("load_stops").select("load_id, stop_type, address, stop_order").in("load_id", loadIds).order("stop_order")
    : { data: [], error: null };
  if (error) throw error;
  const searchBy = new Map((search.data || []).map((r: any) => [String(r.driver_id), r.status]));
  const out = new Map<string, any>();
  for (const d of drivers) {
    const x = last.get(String(d.id));
    let city = "", from = "", date = today;
    if (x) {
      const mine = (stops || []).filter((st: any) => st.load_id === x.load.id);
      const stop = x.load.status === "tonu"
        ? mine.find((st: any) => st.stop_type === "pickup")
        : mine.filter((st: any) => st.stop_type === "delivery").pop();
      city = cityState(stop?.address);
      from = x.loaded ? "load" : "last";
      if (x.loaded && x.date > today) date = x.date;
    }
    // Vacío con ubicación manual: esa manda
    if (!x?.loaded && d.manual_location_address) { city = cityState(d.manual_location_address) || city; from = "manual"; }
    out.set(String(d.id), { city, date, from, loaded: !!x?.loaded, paused: !!d.is_paused, search: searchBy.get(String(d.id)) || "" });
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const key = req.headers.get("x-assistant-key")?.trim();
    if (!key) return json({ error: "Falta la clave de Dispatch Up (configúrala en ⚙ de la extensión)" }, 401);
    const { data: k } = await supabase.from("integration_keys").select("tenant_id")
      .in("kind", ["rts_assistant", "dat_extension"]).eq("key", key).maybeSingle();
    if (!k) return json({ error: "Clave inválida" }, 401);
    const tenantId = k.tenant_id;
    const body = await req.json().catch(() => ({}));
    if (body.action !== "drivers") return json({ error: "Acción desconocida" }, 400);

    const { data: drivers, error } = await supabase.from("drivers").select("id, name, status, truck_id, dispatcher_id, is_paused, manual_location_address")
      .eq("tenant_id", tenantId).neq("status", "inactive").order("name");
    if (error) throw error;
    const truckIds = [...new Set((drivers || []).map((d: any) => d.truck_id).filter(Boolean).map(String))];
    const { data: trucks } = truckIds.length
      ? await supabase.from("trucks").select("id, unit_number, truck_type, max_payload_lbs, cargo_length_ft, trailer_length_ft").in("id", truckIds)
      : { data: [] as any[] };
    const { data: locs } = await supabase.from("driver_locations").select("driver_id, lat, lng, updated_at")
      .eq("tenant_id", tenantId).in("driver_id", (drivers || []).map((d: any) => d.id));
    const truckBy = new Map(((trucks as any[]) || []).map((t) => [String(t.id), t]));
    const locBy = new Map(((locs as any[]) || []).map((l) => [String(l.driver_id), l]));

    // Si el plan falla, los drivers y su GPS siguen saliendo
    const plans = await plansFor(supabase, tenantId, drivers || []).catch((e) => { console.error("plan:", e); return new Map<string, any>(); });

    return json({
      drivers: (drivers || []).map((d: any) => {
        const t = d.truck_id ? truckBy.get(String(d.truck_id)) : null;
        const l = locBy.get(String(d.id));
        return {
          id: d.id,
          name: d.name,
          status: d.status,
          truck: t ? { unit: t.unit_number, type: t.truck_type, maxLbs: t.max_payload_lbs, lengthFt: t.cargo_length_ft || t.trailer_length_ft } : null,
          loc: l && l.lat != null && l.lng != null ? { lat: l.lat, lng: l.lng, at: l.updated_at } : null,
          plan: plans.get(String(d.id)) || null,
        };
      }),
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
