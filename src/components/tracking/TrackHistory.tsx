import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { useMap } from 'react-leaflet';
import { History, Loader2, X } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { fetchLoadRoutes, routeColor, ROUTE_PERIODS, type LoadRoutes, type RoutePeriod } from '@/components/tracking/LoadRoutesHistory';

/** Historial del recorrido (tabla driver_location_history, 30 días). Es opcional: solo se ve al abrir "Historial". */
export interface TrailPoint { t: number; lat: number; lng: number; mph: number | null }
export interface TrailStop { lat: number; lng: number; from: number; to: number }
export interface Trail {
  driverId: string;
  points: TrailPoint[];
  /** Tramos con señal (línea continua) */
  solid: TrailPoint[][];
  /** Huecos sin señal (línea punteada) */
  gaps: [TrailPoint, TrailPoint][];
  stops: TrailStop[];
  miles: number;
}

const ET = 'America/New_York';
const COLOR = '#7c3aed';
const STOP_MS = 15 * 60_000;
const DAY = 24 * 3600_000;
export const HISTORY_DAYS = 30;

function milesBetween(a: TrailPoint, b: TrailPoint) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(h));
}

export function buildTrail(driverId: string, points: TrailPoint[]): Trail {
  const solid: TrailPoint[][] = [];
  const gaps: Trail['gaps'] = [];
  const stops: TrailStop[] = [];
  let miles = 0;
  let seg: TrailPoint[] = points.length ? [points[0]] : [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const mi = milesBetween(a, b), ms = b.t - a.t;
    miles += mi;
    if ((ms > 20 * 60_000 && mi > 2) || mi > 20) {
      gaps.push([a, b]);
      solid.push(seg);
      seg = [b];
      continue;
    }
    if (ms >= STOP_MS) stops.push({ lat: a.lat, lng: a.lng, from: a.t, to: b.t });
    seg.push(b);
  }
  if (seg.length) solid.push(seg);
  return { driverId, points, solid: solid.filter(s => s.length > 1), gaps, stops, miles };
}

const etDate = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: ET });
/** 'YYYY-MM-DDTHH:mm' en hora del Este → epoch ms */
export function etToMs(local: string) {
  const asUtc = Date.parse(`${local}:00Z`);
  const offset = (at: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: ET, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(at)).map(x => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - at;
  };
  const guess = asUtc - offset(asUtc);
  return asUtc - offset(guess);
}
const fmt = (ms: number) => new Date(ms).toLocaleString('en-US', { timeZone: ET, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fmtDur = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim();
};

type Preset = 'load' | 'today' | 'yesterday' | '7d' | '30d' | 'custom';
const PRESETS: { id: Preset; label: string }[] = [
  { id: 'today', label: 'Hoy' }, { id: 'yesterday', label: 'Ayer' }, { id: '7d', label: '7 días' },
  { id: '30d', label: '30 días' }, { id: 'custom', label: 'Elegir' },
];

interface PanelProps {
  drivers: { id: string; name: string }[];
  /** Driver enfocado en la lista/mapa: se usa al abrir y al cambiar de driver */
  focusedDriverId: string | null;
  trail: Trail | null;
  onTrail: (t: Trail | null) => void;
  /** Detalle de la carga: driver fijo y botón "Esta carga" con su lapso */
  loadRange?: { from: number; to: number } | null;
  /** Tracking: además del GPS, las cargas que hizo el driver (rutas, facturado y millas) */
  routes?: LoadRoutes | null;
  onRoutes?: (r: LoadRoutes | null) => void;
}

export function TrackHistoryPanel({ drivers, focusedDriverId, trail, onTrail, loadRange, routes, onRoutes }: PanelProps) {
  const [open, setOpen] = useState(false);
  const [driverId, setDriverId] = useState('');
  const [preset, setPreset] = useState<Preset>(loadRange ? 'load' : 'today');
  const [from, setFrom] = useState(() => `${etDate(Date.now())}T00:00`);
  const [to, setTo] = useState(() => `${etDate(Date.now())}T23:59`);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'gps' | 'loads'>('gps');
  const [period, setPeriod] = useState<RoutePeriod>('this_week');
  const onTrailRef = useRef(onTrail);
  onTrailRef.current = onTrail;
  const onRoutesRef = useRef(onRoutes);
  onRoutesRef.current = onRoutes;

  const forLoad = loadRange !== undefined;
  const loadFrom = loadRange?.from, loadTo = !loadRange ? undefined : loadRange.to > Date.now() ? 'live' : loadRange.to; // 'live': no recargar (ni mover el mapa) en cada render
  const presets = loadRange ? [{ id: 'load' as Preset, label: 'Esta carga' }, ...PRESETS] : PRESETS;

  useEffect(() => { if (focusedDriverId) setDriverId(focusedDriverId); }, [focusedDriverId]);

  useEffect(() => {
    onTrailRef.current(null);
    if (mode === 'loads') return;
    setError(null);
    if (!open || !driverId) { setLoading(false); return; }
    const now = Date.now();
    const midnight = etToMs(`${etDate(now)}T00:00`);
    let start = midnight, end = now + 60_000;
    if (preset === 'load') {
      if (!loadRange) { setLoading(false); return; }
      start = loadRange.from;
      end = loadRange.to;
      if (start >= end) { setLoading(false); setError('Esta carga todavía no ha empezado.'); return; }
    } else if (preset === 'yesterday') { start = etToMs(`${etDate(midnight - DAY / 2)}T00:00`); end = midnight; }
    else if (preset === '7d') start = now - 7 * DAY;
    else if (preset === '30d') start = now - HISTORY_DAYS * DAY;
    else if (preset === 'custom') {
      start = etToMs(from);
      end = etToMs(to) + 60_000;
      if (!(start < end)) { setLoading(false); setError('La fecha "Desde" debe ser antes de "Hasta".'); return; }
    }
    let cancelled = false;
    setLoading(true);
    // Pequeña espera para no consultar en cada tecla al escribir las fechas
    const timer = setTimeout(async () => {
      const { data, error: err } = await supabase.rpc('driver_location_trail' as any, {
        p_driver: driverId, p_from: new Date(start).toISOString(), p_to: new Date(end).toISOString(),
      } as any);
      if (cancelled) return;
      setLoading(false);
      if (err) { setError('No se pudo cargar el historial.'); return; }
      const points = ((data as any[]) ?? []).map(([t, lat, lng, s]) => ({
        t: t * 1000, lat, lng, mph: s == null ? null : Math.round(s * 2.237),
      }));
      onTrailRef.current(buildTrail(driverId, points));
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, driverId, preset, from, to, loadFrom, loadTo, mode]);

  useEffect(() => {
    onRoutesRef.current?.(null);
    if (mode !== 'loads') return;
    setError(null);
    if (!open || !driverId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    fetchLoadRoutes(driverId, period)
      .then(r => { if (!cancelled) onRoutesRef.current?.(r); })
      .catch(() => { if (!cancelled) setError('No se pudieron cargar las rutas.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, driverId, period, mode]);

  const minDay = `${etDate(Date.now() - HISTORY_DAYS * DAY)}T00:00`;
  const maxDay = `${etDate(Date.now())}T23:59`;
  const shadow = 'shadow-[0_1px_2px_rgba(60,64,67,.3),0_1px_3px_1px_rgba(60,64,67,.15)]';

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`absolute top-3 left-14 z-[1000] flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-medium text-[#444746] hover:bg-[#f0f4f9] ${shadow}`}
        title={onRoutes ? 'Ver por dónde pasó un driver y las cargas que hizo' : 'Ver por dónde pasó el driver (últimos 30 días)'}
      >
        <History className="h-4 w-4" /> Historial
      </button>
    );
  }

  const input = 'h-8 w-full rounded-lg border border-[#c4c7c5] bg-white px-2 text-xs text-[#1f1f1f]';
  return (
    <div className={`absolute top-3 left-14 z-[1000] w-[270px] max-w-[calc(100%-4.5rem)] space-y-2.5 rounded-2xl bg-white p-3 text-[#1f1f1f] ${shadow}`}>
      <div className="flex items-center gap-1.5 text-sm font-medium">
        <History className="h-4 w-4" style={{ color: COLOR }} /> Historial
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#444746]" />}
        <button type="button" onClick={() => setOpen(false)} title="Cerrar historial" className="ml-auto flex h-7 w-7 items-center justify-center rounded-full text-[#444746] hover:bg-[#f0f4f9]">
          <X className="h-4 w-4" />
        </button>
      </div>
      {onRoutes && (
        <div className="grid grid-cols-2 gap-1 rounded-full bg-[#f0f4f9] p-0.5 text-[11px] font-medium">
          {([['gps', 'Recorrido GPS'], ['loads', 'Cargas']] as const).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setMode(id)} className={`h-7 rounded-full ${mode === id ? 'bg-white text-[#1f1f1f] shadow-sm' : 'text-[#444746]'}`}>{label}</button>
          ))}
        </div>
      )}
      {!forLoad && <select value={driverId} onChange={e => setDriverId(e.target.value)} className={input} aria-label="Driver">
        <option value="">Elige un driver…</option>
        {drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>}
      <div className="flex flex-wrap gap-1">
        {mode === 'loads' && ROUTE_PERIODS.map(p => (
          <button key={p.id} type="button" onClick={() => setPeriod(p.id)}
            className={`h-7 rounded-full px-2.5 text-[11px] font-medium ${period === p.id ? 'bg-[#e9ddff] text-[#4a1d96]' : 'bg-[#f0f4f9] text-[#444746] hover:bg-[#e3e8ef]'}`}>{p.label}</button>
        ))}
        {mode === 'gps' && presets.map(p => (
          <button
            key={p.id}
            type="button"
            onClick={() => setPreset(p.id)}
            className={`h-7 rounded-full px-2.5 text-[11px] font-medium ${preset === p.id ? 'bg-[#e9ddff] text-[#4a1d96]' : 'bg-[#f0f4f9] text-[#444746] hover:bg-[#e3e8ef]'}`}
          >
            {p.label}
          </button>
        ))}
      </div>
      {mode === 'gps' && preset === 'custom' && (
        <div className="space-y-1.5 text-[11px] text-[#444746]">
          <label className="block">Desde<input type="datetime-local" value={from} min={minDay} max={maxDay} onChange={e => e.target.value && setFrom(e.target.value)} className={input} /></label>
          <label className="block">Hasta<input type="datetime-local" value={to} min={minDay} max={maxDay} onChange={e => e.target.value && setTo(e.target.value)} className={input} /></label>
          <p>Hora del Este</p>
        </div>
      )}
      {error && <p className="text-xs text-[#b3261e]">{error}</p>}
      {mode === 'loads' && !loading && routes && (routes.loads.length === 0 ? (
        <p className="text-xs text-[#444746]">Sin cargas con pickup en ese lapso.</p>
      ) : (
        <div className="space-y-1 text-xs">
          <p><b>${routes.revenue.toLocaleString('en-US', { maximumFractionDigits: 0 })}</b> · {Math.round(routes.miles).toLocaleString()} mi cargadas{routes.miles > 0 && <> · <b>${(routes.revenue / routes.miles).toFixed(2)}</b>/mi</>}</p>
          <div className="max-h-40 space-y-0.5 overflow-y-auto">
            {routes.loads.map((l, i) => (
              <p key={l.id} className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: routeColor(i) }} />
                <span className="min-w-0 flex-1 truncate">#{l.reference_number}</span>
                <span className="text-[#444746]">${l.total_rate.toLocaleString()} · {(l.miles ?? 0).toLocaleString()} mi</span>
              </p>
            ))}
          </div>
          <p className="text-[#444746]">Línea gris: millas vacías entre cargas</p>
        </div>
      ))}
      {mode === 'gps' && !loading && trail && (trail.points.length === 0 ? (
        <p className="text-xs text-[#444746]">No hay recorrido guardado en ese lapso. Se registra desde el 15 de diciembre de 2026.</p>
      ) : (
        <div className="space-y-0.5 text-xs">
          <p><b>{Math.round(trail.miles).toLocaleString()} mi</b> aprox. · {trail.stops.length} {trail.stops.length === 1 ? 'parada' : 'paradas'} de 15+ min</p>
          <p className="text-[#444746]">{fmt(trail.points[0].t)} → {fmt(trail.points[trail.points.length - 1].t)}</p>
          {trail.gaps.length > 0 && <p className="text-[#444746]">Línea punteada: sin señal de GPS</p>}
        </div>
      ))}
    </div>
  );
}

/** Dibuja el recorrido en un mapa Leaflet (Tracking y detalle de la carga). Devuelve la función que lo quita. */
export function drawTrail(map: L.Map, trail: Trail): () => void {
  const group = L.layerGroup().addTo(map);
  const at = (p: { lat: number; lng: number }) => [p.lat, p.lng] as [number, number];

  for (const [a, b] of trail.gaps) {
    L.polyline([at(a), at(b)], { color: COLOR, weight: 3, opacity: 0.6, dashArray: '4 8' })
      .bindTooltip(`Sin señal de GPS: ${fmt(a.t)} → ${fmt(b.t)}`, { sticky: true }).addTo(group);
  }
  // Punto que sigue al mouse con la hora y la velocidad
  const hover = L.circleMarker([0, 0], { radius: 5, interactive: false, color: '#fff', weight: 2, fillColor: '#1f1f1f', fillOpacity: 1 })
    .bindTooltip('', { permanent: true, direction: 'top', offset: [0, -6] });
  for (const seg of trail.solid) {
    L.polyline(seg.map(at), { color: COLOR, weight: 5, opacity: 0.85 })
      .on('mousemove', (e: L.LeafletMouseEvent) => {
        const k = Math.cos((e.latlng.lat * Math.PI) / 180);
        let best = seg[0], bestD = Infinity;
        for (const p of seg) {
          const d = (p.lat - e.latlng.lat) ** 2 + ((p.lng - e.latlng.lng) * k) ** 2;
          if (d < bestD) { bestD = d; best = p; }
        }
        hover.setLatLng(at(best));
        if (!group.hasLayer(hover)) hover.addTo(group);
        hover.setTooltipContent(`${fmt(best.t)}${best.mph != null ? ` · ${best.mph} mph` : ''}`);
      })
      .on('mouseout', () => { group.removeLayer(hover); })
      .addTo(group);
  }
  for (const s of trail.stops) {
    L.circleMarker(at(s), { radius: 7, color: '#fff', weight: 2, fillColor: '#f59e0b', fillOpacity: 1 })
      .bindTooltip(`<b>Detenido ${fmtDur(s.to - s.from)}</b><br/>${fmt(s.from)} → ${fmt(s.to)}`).addTo(group);
  }
  const first = trail.points[0], last = trail.points[trail.points.length - 1];
  if (first) {
    L.circleMarker(at(first), { radius: 6, color: COLOR, weight: 3, fillColor: '#fff', fillOpacity: 1 })
      .bindTooltip(`<b>Inicio</b><br/>${fmt(first.t)}`).addTo(group);
    if (last !== first) {
      L.circleMarker(at(last), { radius: 6, color: '#fff', weight: 2, fillColor: COLOR, fillOpacity: 1 })
        .bindTooltip(`<b>Último punto</b><br/>${fmt(last.t)}`).addTo(group);
    }
    map.fitBounds(trail.points.map(at), { padding: [50, 50], maxZoom: 14 });
  }
  return () => { try { group.remove(); } catch { /* el mapa ya se cerró */ } };
}

/** Capa para los mapas de react-leaflet */
export function TrackHistoryLayer({ trail }: { trail: Trail }) {
  const map = useMap();
  useEffect(() => drawTrail(map, trail), [map, trail]);
  return null;
}

/** Lapso de una carga: desde el día del pickup hasta la entrega (o hasta ahora si sigue activa). */
export function loadHistoryRange(
  load: { status: string; pickup_date?: string | null; delivery_date?: string | null },
  stops: { arrived_at?: string | null; departed_at?: string | null }[],
): { from: number; to: number } | null {
  const now = Date.now();
  const times = stops.flatMap(s => [s.arrived_at, s.departed_at]).filter(Boolean).map(t => Date.parse(t as string));
  const starts = [...(load.pickup_date ? [etToMs(`${load.pickup_date.slice(0, 10)}T00:00`)] : []), ...times];
  if (starts.length === 0) return null;
  const finished = ['delivered', 'tonu', 'cancelled'].includes(load.status);
  let to = now + 60_000;
  if (finished) {
    const day = load.delivery_date || load.pickup_date;
    const ends = [...(day ? [etToMs(`${day.slice(0, 10)}T23:59`)] : []), ...times.map(t => t + 30 * 60_000)];
    to = Math.min(to, Math.max(...ends));
  }
  return { from: Math.min(...starts), to };
}
