// Página pública de tracking de una carga para el broker: /track/:token (sin login, en inglés).
// Datos por la Edge Function load-tracking: solo esa carga, sin nombre/teléfono del driver ni rate.
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { MapContainer, TileLayer, Marker, Polyline, Tooltip, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { formatDistanceToNow, format, parseISO } from 'date-fns';
import { Loader2, Truck, MapPin, CheckCircle2, Clock, Navigation } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { MAPBOX_TILE_URL, MAPBOX_TILE_OPTIONS, mapboxDrivingEta } from '@/lib/mapConfig';
import logo from '@/assets/logo.png';

interface Stop { type: string; place: string; date: string | null; time: string | null; lat: number | null; lng: number | null; arrived_at: string | null; departed_at: string | null }
interface TrackData {
  reference_number: string; status: string; active: boolean; delivered: boolean;
  pickup_date: string | null; delivery_date: string | null; delivered_at: string | null;
  carrier: { name: string; mc_number: string | null } | null;
  stops: Stop[];
  truck: { lat: number; lng: number; speed: number | null; updated_at: string } | null;
}

const STATUS: Record<string, string> = {
  dispatched: 'Dispatched', in_transit: 'En route to pickup', on_site_pickup: 'At pickup',
  picked_up: 'Picked up – in transit', on_site_delivery: 'At delivery', delivered: 'Delivered',
  planned: 'Planned', tonu: 'TONU',
};

const dotIcon = (bg: string, label: string) => L.divIcon({
  className: '',
  html: `<div style="background:${bg};color:#fff;width:26px;height:26px;border-radius:9999px;display:flex;align-items:center;justify-content:center;font:600 12px system-ui;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)">${label}</div>`,
  iconSize: [26, 26], iconAnchor: [13, 13],
});
const truckIcon = L.divIcon({
  className: '',
  html: `<div style="background:#0b57d0;width:34px;height:34px;border-radius:9999px;display:flex;align-items:center;justify-content:center;border:3px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.4)"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/></svg></div>`,
  iconSize: [34, 34], iconAnchor: [17, 17],
});

function FitBounds({ points }: { points: [number, number][] }) {
  const map = useMap();
  const key = points.map(p => p.join(',')).join(';');
  useEffect(() => {
    if (points.length === 1) map.setView(points[0], 8);
    else if (points.length > 1) map.fitBounds(L.latLngBounds(points), { padding: [40, 40] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return null;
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

  // Próxima parada: la primera de la que el camión todavía no salió (en la entrega, a la que no llegó)
  const nextStop = useMemo(() => data?.stops.find(s => (s.type === 'delivery' ? !s.arrived_at : !s.departed_at)) ?? null, [data]);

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

  const stopPoints = data.stops.filter(s => s.lat && s.lng).map(s => [s.lat!, s.lng!] as [number, number]);
  const points = [...stopPoints, ...(data.truck ? [[data.truck.lat, data.truck.lng] as [number, number]] : [])];
  const etaAt = eta ? new Date(Date.now() + eta.minutes * 60_000) : null;
  let pCount = 0, dCount = 0;

  return (
    <Shell>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-[#444746]">Load</p>
          <h1 className="text-2xl font-medium text-[#1f1f1f]">#{data.reference_number}</h1>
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

      {points.length > 0 && (
        <div className="mt-4 h-[380px] rounded-3xl overflow-hidden border border-[#e3e3e3]">
          <MapContainer center={points[0]} zoom={6} style={{ height: '100%', width: '100%' }} scrollWheelZoom={false}>
            <TileLayer url={MAPBOX_TILE_URL} {...MAPBOX_TILE_OPTIONS} />
            <FitBounds points={points} />
            {stopPoints.length > 1 && <Polyline positions={stopPoints} pathOptions={{ color: '#747775', weight: 2, dashArray: '6 6' }} />}
            {data.stops.map((s, i) => {
              if (!s.lat || !s.lng) return null;
              const isP = s.type === 'pickup';
              const label = isP ? `P${++pCount}` : `D${++dCount}`;
              return (
                <Marker key={i} position={[s.lat, s.lng]} icon={dotIcon(isP ? '#e37400' : '#188038', label)}>
                  <Tooltip>{isP ? 'Pickup' : 'Delivery'}: {s.place}</Tooltip>
                </Marker>
              );
            })}
            {data.truck && (
              <Marker position={[data.truck.lat, data.truck.lng]} icon={truckIcon} zIndexOffset={1000}>
                <Tooltip>Truck · {formatDistanceToNow(new Date(data.truck.updated_at), { addSuffix: true })}</Tooltip>
              </Marker>
            )}
          </MapContainer>
        </div>
      )}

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
      <p className="mt-4 text-[11px] text-[#747775] text-center">Location updates automatically every minute. Miles and arrival time are estimates.</p>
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
