// deno-lint-ignore-file no-explicit-any
// Tracking público de una carga para el broker: /track/<token> (sin login).
// Devuelve solo lo de ESA carga: estado, paradas (ciudad/estado + coordenadas) y la ubicación del camión
// mientras la carga está activa (mismo mapa que el detalle de la carga: ruta, paradas, camión con nombre del driver).
// Mientras la carga está activa también va el nombre y teléfono del driver (lo pidió Fran). Nunca el rate.
//  GET ?t=<tracking_token>
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const ACTIVE = ["dispatched", "in_transit", "on_site_pickup", "picked_up", "on_site_delivery"];

// "123 Main St, Dallas, TX 75201" → "Dallas, TX"
function cityState(address: string) {
  const parts = String(address || "").split(",").map((p) => p.trim()).filter(Boolean);
  const m = parts.length >= 2 ? parts[parts.length - 1].match(/^([A-Z]{2})\b/) : null;
  if (m) return `${parts[parts.length - 2]}, ${m[1]}`;
  if (parts.length >= 2) return parts.slice(-2).join(", ");
  return parts[0] || "";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const url = new URL(req.url);
    let token = url.searchParams.get("t") || "";
    if (!token && req.method === "POST") token = String((await req.json().catch(() => ({})))?.t || "");
    token = token.trim();
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return json({ error: "not_found" }, 404);

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: load, error: loadErr } = await supabase.from("loads")
      .select("id, reference_number, status, driver_id, company_id, pickup_date, delivery_date, delivered_at")
      .eq("tracking_token", token).maybeSingle();
    if (loadErr) console.error("load-tracking select", loadErr.message);
    if (!load || load.status === "cancelled") return json({ error: "not_found" }, 404);

    const [{ data: stops }, { data: company }, { data: routeRow }] = await Promise.all([
      supabase.from("load_stops").select("stop_type, address, stop_order, date, time, lat, lng, arrived_at, departed_at")
        .eq("load_id", load.id).order("stop_order"),
      load.company_id
        ? supabase.from("companies").select("name, mc_number").eq("id", load.company_id).maybeSingle()
        : Promise.resolve({ data: null } as any),
      // La ruta del mapa vive en su propia tabla (load_routes)
      supabase.from("load_routes").select("geometry").eq("load_id", load.id).maybeSingle(),
    ]);

    const active = ACTIVE.includes(load.status);
    let truck: any = null;
    let driver: { name: string | null; phone: string | null } | null = null;
    if (active && load.driver_id) {
      const [{ data: loc }, { data: drv }] = await Promise.all([
        supabase.from("driver_locations").select("lat, lng, speed, heading, updated_at, source")
          .eq("driver_id", load.driver_id).maybeSingle(),
        supabase.from("drivers").select("name, phone").eq("id", load.driver_id).maybeSingle(),
      ]);
      if (drv) driver = { name: drv.name ?? null, phone: drv.phone ?? null };
      if (loc?.lat && loc?.lng) {
        truck = {
          lat: loc.lat, lng: loc.lng, speed: loc.speed ?? null, heading: loc.heading ?? null,
          updated_at: loc.updated_at, source: loc.source ?? null, driver_name: drv?.name ?? null,
        };
      }
    }

    return json({
      reference_number: load.reference_number,
      status: load.status,
      active,
      delivered: load.status === "delivered",
      pickup_date: load.pickup_date,
      delivery_date: load.delivery_date,
      delivered_at: load.delivered_at ?? null,
      carrier: company ? { name: company.name, mc_number: company.mc_number ?? null } : null,
      stops: ((stops as any[]) || []).map((s) => ({
        type: s.stop_type,
        address: s.address,
        place: cityState(s.address),
        date: s.date,
        time: s.time,
        lat: s.lat,
        lng: s.lng,
        arrived_at: s.arrived_at,
        departed_at: s.departed_at,
      })),
      truck,
      driver,
      route: Array.isArray(routeRow?.geometry) && routeRow.geometry.length >= 2 ? routeRow.geometry : null,
    });
  } catch (e) {
    console.error("load-tracking", e);
    return json({ error: "server_error" }, 500);
  }
});
