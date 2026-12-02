// deno-lint-ignore-file no-explicit-any
// Drivers del tenant para la extensión de DAT: nombre, camión (peso máx) y última ubicación GPS.
// La extensión lo usa para el perfil del driver de cada pestaña y para el DH-O real (desde donde
// está el camión). Autenticación: header x-assistant-key (integration_keys, la misma del email/RTS).
//  • { action: "drivers" } → { drivers: [{ id, name, status, truck: {...} | null, loc: { lat, lng, at } | null }] }
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-assistant-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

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

    const { data: drivers, error } = await supabase.from("drivers").select("id, name, status, truck_id")
      .eq("tenant_id", tenantId).neq("status", "inactive").order("name");
    if (error) throw error;
    const truckIds = [...new Set((drivers || []).map((d: any) => d.truck_id).filter(Boolean).map(String))];
    const { data: trucks } = truckIds.length
      ? await supabase.from("trucks").select("id, unit_number, truck_type, max_payload_lbs, cargo_length_ft").in("id", truckIds)
      : { data: [] as any[] };
    const { data: locs } = await supabase.from("driver_locations").select("driver_id, lat, lng, updated_at")
      .eq("tenant_id", tenantId).in("driver_id", (drivers || []).map((d: any) => d.id));
    const truckBy = new Map(((trucks as any[]) || []).map((t) => [String(t.id), t]));
    const locBy = new Map(((locs as any[]) || []).map((l) => [String(l.driver_id), l]));

    return json({
      drivers: (drivers || []).map((d: any) => {
        const t = d.truck_id ? truckBy.get(String(d.truck_id)) : null;
        const l = locBy.get(String(d.id));
        return {
          id: d.id,
          name: d.name,
          status: d.status,
          truck: t ? { unit: t.unit_number, type: t.truck_type, maxLbs: t.max_payload_lbs, lengthFt: t.cargo_length_ft } : null,
          loc: l && l.lat != null && l.lng != null ? { lat: l.lat, lng: l.lng, at: l.updated_at } : null,
        };
      }),
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
