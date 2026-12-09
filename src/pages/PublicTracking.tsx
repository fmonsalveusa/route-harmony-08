// Página pública de tracking de una carga para el broker: /track/:token (sin login, en inglés).
// Datos por la Edge Function load-tracking: solo esa carga, sin nombre/teléfono del driver ni rate.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { formatDistanceToNow, format, parseISO } from 'date-fns';
import { Loader2, Truck, MapPin, CheckCircle2, Clock, Navigation } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { MAPBOX_TILE_URL, MAPBOX_TILE_OPTIONS, mapboxDrivingEta } from '@/lib/mapConfig';
import { stopEta } from '@/lib/stopEta';
import logo from '@/assets/logo.png';

interface Stop { type: string; address: string; place: string; date: string | null; time: string | null; lat: number | null; lng: number | null; arrived_at: string | null; departed_at: string | null }
interface TrackData {
  reference_number: string; status: string; active: boolean; delivered: boolean;
  pickup_date: string | null; delivery_date: string | null; delivered_at: string | null;
  carrier: { name: string; mc_number: string | null } | null;
  stops: Stop[];
  truck: { lat: number; lng: number; speed: number | null; updated_at: string; source: string | null; driver_name: string | null } | null;
  route: [number, number][] | null;
  driver: { name: string | null; phone: string | null } | null;
}

const STATUS: Record<string, string> = {
  dispatched: 'Dispatched', in_transit: 'En route to pickup', on_site_pickup: 'At pickup',
  picked_up: 'Picked up – in transit', on_site_delivery: 'At delivery', delivered: 'Delivered',
  planned: 'Planned', tonu: 'TONU',
};

const FIVE_MINUTES = 5 * 60 * 1000;
// "9805551234" / "+19805551234" → "(980) 555-1234"
const fmtPhone = (p: string) => {
  const d = p.replace(/\D/g, '').slice(-10);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p;
};
const formatAgo = (updatedAt: string) => {
  const diffSec = Math.round((Date.now() - new Date(updatedAt).getTime()) / 1000);
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  return `${Math.round(diffMin / 60)}h ago`;
};
const stopIcon = (type: string) => L.divIcon({
  html: `<div style="background:${type === 'pickup' ? 'hsl(152,60%,40%)' : 'hsl(0,72%,51%)'};color:white;border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:12px;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.3)">${type === 'pickup' ? 'P' : 'D'}</div>`,
  className: '', iconSize: [28, 28], iconAnchor: [14, 14],
});
const truckIcon = (active: boolean) => L.divIcon({
  html: `<div style="position:relative;display:flex;align-items:center;justify-content:center">
    <div style="position:absolute;width:36px;height:36px;border-radius:50%;background:${active ? 'hsl(215,70%,50%,0.25)' : 'hsl(30,80%,50%,0.15)'};${active ? 'animation:pulse 2s infinite' : ''}"></div>
    <div style="width:24px;height:24px;border-radius:50%;background:${active ? '#266aad' : 'hsl(30,80%,50%)'};color:white;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:bold;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.4);position:relative;z-index:1">🚛</div>
  </div>`,
  className: '', iconSize: [36, 36], iconAnchor: [18, 18],
});

/** Mismo mapa que el detalle de la carga: P verde / D roja, ruta azul y el camión con su popup. */
function TrackingMap({ data, nextStop, eta }: { data: TrackData; nextStop: Stop | null; eta: { miles: number; minutes: number } | null }) {
  const elRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const truckRef = useRef<L.Marker | null>(null);
  const fittedRef = useRef(false);

  // Mapa, paradas y ruta (una vez)
  useEffect(() => {
    if (!elRef.current || mapRef.current) return;
    const map = L.map(elRef.current).setView([39.8283, -98.5795], 4);
    mapRef.current = map;
    L.tileLayer(MAPBOX_TILE_URL, MAPBOX_TILE_OPTIONS).addTo(map);
    const bounds: [number, number][] = [];
    data.stops.forEach(s => {
      if (s.lat == null || s.lng == null) return;
      L.marker([s.lat, s.lng], { icon: stopIcon(s.type) }).addTo(map)
        .bindPopup(`<b>${s.type === 'pickup' ? 'Pick Up' : 'Delivery'}</b><br/>${s.address}`);
      bounds.push([s.lat, s.lng]);
    });
    if (data.route && data.route.length >= 2) L.polyline(data.route, { color: '#266aad', weight: 3 }).addTo(map);
    else if (bounds.length >= 2) L.polyline(bounds, { color: '#266aad', weight: 3, dashArray: '8 4' }).addTo(map);
    if (data.truck) bounds.push([data.truck.lat, data.truck.lng]);
    if (bounds.length >= 2) map.fitBounds(bounds, { padding: [40, 40] });
    else if (bounds.length === 1) map.setView(bounds[0], 10);
    fittedRef.current = true;
    return () => { map.remove(); mapRef.current = null; truckRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Camión: misma información que en el detalle de la carga
  useEffect(() => {
    const map = mapRef.current;
    const t = data.truck;
    if (!map) return;
    if (!t) { if (truckRef.current) { map.removeLayer(truckRef.current); truckRef.current = null; } return; }
    const active = Date.now() - new Date(t.updated_at).getTime() < FIVE_MINUTES;
    const fromEld = t.source === 'eld';
    const eldTime = new Date(t.updated_at).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
    const statusLabel = fromEld ? `🚚 ELD · ${eldTime}` : active ? '🛰 GPS Live' : '📍 Last Known';
    const statusColor = fromEld ? '#0b57d0' : active ? 'hsl(142,70%,40%)' : 'hsl(30,80%,50%)';
    let nextLine = '';
    if (nextStop && eta) {
      const locFresh = fromEld || Date.now() - new Date(t.updated_at).getTime() < 3 * 3600_000;
      const e = locFresh ? stopEta(eta.minutes, nextStop) : null;
      const etaHtml = e
        ? `<span style="display:inline-block;margin-top:2px;padding:1px 8px;border-radius:999px;font-weight:500;${e.late ? 'background:#fce8e6;color:#c5221f' : e.late === false ? 'background:#e6f4ea;color:#137333' : 'background:#f0f4f9;color:#1f1f1f'}">ETA ${e.label}${e.late ? ' · late' : e.late === false ? ' · on time' : ''}</span><br/>`
        : '';
      nextLine = `<b>${Math.round(eta.miles).toLocaleString()} mi</b> to ${nextStop.type === 'pickup' ? 'Pickup' : 'Delivery'}<br/><small>${nextStop.place}</small><br/>${etaHtml}`;
    }
    const popupHtml = `<div style="text-align:center"><b style="color:${statusColor}">${statusLabel}</b><br/>${t.driver_name || 'Driver'}<br/>${nextLine}<small>${formatAgo(t.updated_at)}</small></div>`;
    if (truckRef.current) {
      truckRef.current.setLatLng([t.lat, t.lng]);
      truckRef.current.setIcon(truckIcon(active));
      truckRef.current.getPopup()?.setContent(popupHtml);
    } else {
      truckRef.current = L.marker([t.lat, t.lng], { icon: truckIcon(active), zIndexOffset: 1000 }).addTo(map).bindPopup(popupHtml);
    }
  }, [data, nextStop, eta]);

  const gps = data.truck ? (Date.now() - new Date(data.truck.updated_at).getTime() < FIVE_MINUTES ? 'active' : 'stale') : 'none';
  return (
    <div className="mt-4 rounded-3xl overflow-hidden border border-[#e3e3e3] bg-white relative" style={{ height: 520, zIndex: 0 }}>
      <div ref={elRef} style={{ height: '100%', zIndex: 0 }} />
      {gps !== 'none' && (
        <div className="absolute top-2 right-2 z-[1000] pointer-events-none">
          {gps === 'active' ? (
            <div className="flex items-center gap-1.5 bg-green-600/90 text-white text-xs font-semibold px-2.5 py-1 rounded-full shadow-md backdrop-blur-sm">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-white"></span>
              </span>
              GPS Active
            </div>
          ) : (
            <div className="flex items-center gap-1.5 bg-orange-500/90 text-white text-xs font-semibold px-2.5 py-1 rounded-full shadow-md backdrop-blur-sm">
              <span className="relative flex h-2 w-2"><span className="relative inline-flex rounded-full h-2 w-2 bg-white/70"></span></span>
              Last Location
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function PublicTracking() {
  const { token } = useParams();
  const [data, setData] = useState<TrackData | null>(null);
  const [error, setError] = useState(false);
  const [eta, setEta] = useState<{ miles: number; minutes: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const { data: res, error: err } = await supabase.functions.invoke('load-tracking', { body: { t: token } });
      if (cancelled) return;
      if (err || !res || (res as any).error) { setError(true); return; }
      setError(false);
      setData(res as TrackData);
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [token]);

  // Próxima parada: la primera a la que el camión todavía no llegó (igual que el detalle de la carga)
  const nextStop = useMemo(() => data?.stops.find(s => !s.arrived_at && s.lat != null && s.lng != null) ?? null, [data]);

  useEffect(() => {
    if (!data?.truck || !nextStop?.lat || !nextStop?.lng) { setEta(null); return; }
    mapboxDrivingEta(data.truck.lat, data.truck.lng, nextStop.lat, nextStop.lng).then(setEta);
  }, [data?.truck?.lat, data?.truck?.lng, nextStop?.lat, nextStop?.lng]);

  if (error) {
    return (
      <Shell>
        <div className="text-center py-16">
          <MapPin className="h-10 w-10 mx-auto text-[#747775]" />
          <p className="mt-3 text-[#1f1f1f] font-medium">Tracking link not available</p>
          <p className="text-sm text-[#444746] mt-1">The link may be wrong or the load was cancelled.</p>
        </div>
      </Shell>
    );
  }
  if (!data) {
    return <Shell><div className="flex justify-center py-20"><Loader2 className="h-7 w-7 animate-spin text-[#0b57d0]" /></div></Shell>;
  }

  const etaAt = eta ? new Date(Date.now() + eta.minutes * 60_000) : null;
  const hasMap = data.stops.some(s => s.lat != null && s.lng != null) || !!data.truck;

  return (
    <Shell>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-[#444746]">Load</p>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-2xl font-medium text-[#1f1f1f]">#{data.reference_number}</h1>
            {data.driver?.name && (
              <span className="text-sm text-[#1f1f1f]">
                Driver: <span className="font-medium">{data.driver.name}</span>
                {data.driver.phone && (
                  <> · <a href={`tel:${data.driver.phone.replace(/[^\d+]/g, '')}`} className="font-medium text-[#0b57d0] hover:underline">{fmtPhone(data.driver.phone)}</a></>
                )}
              </span>
            )}
          </div>
          {data.carrier && (
            <p className="text-sm text-[#444746]">{data.carrier.name}{data.carrier.mc_number ? ` · MC# ${data.carrier.mc_number}` : ''}</p>
          )}
        </div>
        <span className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-sm font-medium ${data.delivered ? 'bg-[#c4eed0] text-[#072711]' : 'bg-[#d3e3fd] text-[#041e49]'}`}>
          {data.delivered ? <CheckCircle2 className="h-4 w-4" /> : <Truck className="h-4 w-4" />}
          {STATUS[data.status] || data.status}
        </span>
      </div>

      {data.active && (
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Info icon={<Clock className="h-4 w-4" />} label="Last GPS update"
            value={data.truck ? formatDistanceToNow(new Date(data.truck.updated_at), { addSuffix: true }) : 'No GPS position yet'} />
          <Info icon={<Navigation className="h-4 w-4" />} label={nextStop ? `Miles to ${nextStop.type === 'pickup' ? 'pickup' : 'delivery'} (${nextStop.place})` : 'Miles to next stop'}
            value={eta ? `${Math.round(eta.miles).toLocaleString()} mi` : '—'} />
          <Info icon={<MapPin className="h-4 w-4" />} label="Estimated arrival"
            value={etaAt ? `${etaAt.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })} ET` : '—'} />
        </div>
      )}
      {data.delivered && (
        <div className="mt-4 rounded-2xl bg-[#e6f4ea] text-[#0d652d] px-4 py-3 text-sm">
          Delivered{data.delivered_at ? ` on ${new Date(data.delivered_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })} ET` : ''}. Live location is no longer shared.
        </div>
      )}

      {hasMap && <TrackingMap data={data} nextStop={nextStop} eta={eta} />}

      <div className="mt-4 rounded-3xl border border-[#e3e3e3] divide-y divide-[#f0f4f9]">
        {data.stops.map((s, i) => {
          const done = s.type === 'delivery' ? !!s.arrived_at : !!s.departed_at;
          return (
            <div key={i} className="flex items-center gap-3 px-4 py-3">
              <span className={`h-8 w-8 shrink-0 rounded-full flex items-center justify-center text-white text-xs font-semibold ${s.type === 'pickup' ? 'bg-[#e37400]' : 'bg-[#188038]'}`}>
                {s.type === 'pickup' ? 'P' : 'D'}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[#1f1f1f]">{s.type === 'pickup' ? 'Pickup' : 'Delivery'} · {s.place}</p>
                <p className="text-xs text-[#444746]">
                  {s.date ? format(parseISO(s.date), 'EEE, MMM d') : ''}{s.time ? ` · ${s.time}` : ''}
                </p>
              </div>
              {done
                ? <span className="text-xs font-medium text-[#0d652d] inline-flex items-center gap-1"><CheckCircle2 className="h-4 w-4" />{s.type === 'pickup' ? 'Picked up' : 'Arrived'}</span>
                : s.arrived_at
                ? <span className="text-xs font-medium text-[#0b57d0]">On site</span>
                : null}
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-[11px] text-[#747775] text-center">Tap the truck on the map for details. Location updates automatically every minute. Miles and arrival time are estimates.</p>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-[#f8fafd]">
      <header className="bg-white border-b border-[#e3e3e3]">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center gap-2">
          <img src={logo} alt="" className="h-7 w-auto" />
          <span className="text-sm font-medium text-[#444746]">Load Tracking</span>
        </div>
      </header>
      <main className="max-w-3xl mx-auto px-4 py-6">{children}</main>
    </div>
  );
}

function Info({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-white border border-[#e3e3e3] px-4 py-3">
      <p className="text-[11px] text-[#444746] flex items-center gap-1">{icon}{label}</p>
      <p className="text-base font-medium text-[#1f1f1f] mt-0.5">{value}</p>
    </div>
  );
}
