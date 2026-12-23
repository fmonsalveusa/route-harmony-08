import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from 'react-leaflet';
import { startOfWeek, endOfWeek, subWeeks, startOfMonth, endOfMonth, subMonths, format } from 'date-fns';
import { supabase } from '@/integrations/supabase/client';
import { getLoadRoutes } from '@/lib/loadRoute';
import { mapboxGeocode, mapboxRoute } from '@/lib/mapConfig';

/** Cargas que hizo un driver en un lapso, dibujadas en el mapa de Tracking (antes era la página "Route History"). */
export type RoutePeriod = 'this_week' | 'last_week' | 'this_month' | 'last_month';
export const ROUTE_PERIODS: { id: RoutePeriod; label: string }[] = [
  { id: 'this_week', label: 'Esta semana' }, { id: 'last_week', label: 'Semana pasada' },
  { id: 'this_month', label: 'Este mes' }, { id: 'last_month', label: 'Mes pasado' },
];

interface RouteStop { load_id: string; address: string; stop_type: string; stop_order: number; date: string | null; lat: number | null; lng: number | null }
interface RouteLoad { id: string; reference_number: string; total_rate: number; miles: number | null; geometry: [number, number][] | null; stops: RouteStop[] }
export interface LoadRoutes { driverId: string; loads: RouteLoad[]; revenue: number; miles: number }

const COLORS = ['#266aad', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#f97316'];
export const routeColor = (i: number) => COLORS[i % COLORS.length];

function rangeOf(period: RoutePeriod) {
  const now = new Date(), week = { weekStartsOn: 1 as const };
  const [a, b] = period === 'last_week' ? [startOfWeek(subWeeks(now, 1), week), endOfWeek(subWeeks(now, 1), week)]
    : period === 'this_month' ? [startOfMonth(now), endOfMonth(now)]
    : period === 'last_month' ? [startOfMonth(subMonths(now, 1)), endOfMonth(subMonths(now, 1))]
    : [startOfWeek(now, week), endOfWeek(now, week)];
  return [format(a, 'yyyy-MM-dd'), format(b, 'yyyy-MM-dd')];
}

function toPath(input: unknown): [number, number][] | null {
  if (!Array.isArray(input)) return null;
  const path = input.filter((p: any) => Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number')
    .map((p: any) => [p[0], p[1]] as [number, number]);
  return path.length >= 2 ? path : null;
}

export async function fetchLoadRoutes(driverId: string, period: RoutePeriod): Promise<LoadRoutes> {
  const [from, to] = rangeOf(period);
  const { data, error } = await supabase.from('loads')
    .select('id, reference_number, total_rate, miles, pickup_date, delivery_date')
    .eq('driver_id', driverId).neq('status', 'cancelled')
    .gte('pickup_date', from).lte('pickup_date', to)
    .order('pickup_date').order('delivery_date');
  if (error) throw error;
  const rows = (data ?? []) as any[];
  const ids = rows.map(l => l.id);
  const [geometries, stopsRes] = await Promise.all([
    getLoadRoutes(ids),
    ids.length
      ? supabase.from('load_stops').select('load_id, address, stop_type, stop_order, date, lat, lng').in('load_id', ids).order('stop_order')
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (stopsRes.error) throw stopsRes.error;
  const stops = (stopsRes.data ?? []) as unknown as RouteStop[];
  return {
    driverId,
    loads: rows.map(l => ({
      id: l.id, reference_number: l.reference_number, total_rate: Number(l.total_rate) || 0, miles: l.miles == null ? null : Number(l.miles),
      geometry: toPath(geometries[l.id]), stops: stops.filter(s => s.load_id === l.id),
    })),
    revenue: rows.reduce((s, l) => s + (Number(l.total_rate) || 0), 0),
    miles: rows.reduce((s, l) => s + (Number(l.miles) || 0), 0),
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** Dibuja cada carga con su color, las paradas numeradas y las millas vacías entre cargas en gris */
function drawLoadRoutes(map: L.Map, routes: LoadRoutes): () => void {
  const group = L.layerGroup().addTo(map);
  let cancelled = false;
  void (async () => {
    const bounds: [number, number][] = [];
    let number = 1;
    let previousEnd: [number, number] | null = null;
    for (let i = 0; i < routes.loads.length; i++) {
      const load = routes.loads[i], color = routeColor(i);
      const placed = (await Promise.all(load.stops.map(async stop => ({
        stop, at: stop.lat != null && stop.lng != null ? [stop.lat, stop.lng] as [number, number] : await mapboxGeocode(stop.address),
      })))).filter((s): s is { stop: RouteStop; at: [number, number] } => !!s.at);
      if (cancelled) return;
      if (previousEnd && placed.length) {
        const empty = await mapboxRoute([previousEnd, placed[0].at]);
        if (cancelled) return;
        L.polyline(empty || [previousEnd, placed[0].at], { color: '#6b7280', weight: 2, opacity: 0.6, dashArray: '8 6' })
          .bindTooltip('Millas vacías', { sticky: true }).addTo(group);
      }
      const path = load.geometry ?? (placed.length >= 2 ? await mapboxRoute(placed.map(s => s.at)) : null);
      if (cancelled) return;
      const line = path && path.length >= 2 ? path : placed.length >= 2 ? placed.map(s => s.at) : null;
      if (line) {
        L.polyline(line, { color, weight: 4, opacity: 0.85, dashArray: path ? undefined : '6 4' })
          .bindTooltip(`<b>#${esc(load.reference_number)}</b><br/>$${load.total_rate.toLocaleString()} · ${(load.miles ?? 0).toLocaleString()} mi`, { sticky: true }).addTo(group);
        bounds.push(...line);
      }
      for (const { stop, at } of placed) {
        L.marker(at, {
          icon: L.divIcon({
            className: '', iconSize: [24, 24], iconAnchor: [12, 12],
            html: `<div style="background:${color};color:#fff;width:24px;height:24px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)">${number++}</div>`,
          }),
        }).bindTooltip(`<b>#${esc(load.reference_number)}</b> · ${stop.stop_type === 'pickup' ? 'Pickup' : 'Delivery'}<br/>${esc(stop.address)}${stop.date ? `<br/>${format(new Date(`${stop.date.slice(0, 10)}T00:00:00`), 'MMM d, yyyy')}` : ''}`).addTo(group);
        bounds.push(at);
      }
      if (placed.length) previousEnd = placed[placed.length - 1].at;
    }
    if (!cancelled && bounds.length) map.fitBounds(L.latLngBounds(bounds), { padding: [50, 50], maxZoom: 12 });
  })();
  return () => { cancelled = true; try { group.remove(); } catch { /* el mapa ya se cerró */ } };
}

export function LoadRoutesLayer({ routes }: { routes: LoadRoutes }) {
  const map = useMap();
  useEffect(() => drawLoadRoutes(map, routes), [map, routes]);
  return null;
}
