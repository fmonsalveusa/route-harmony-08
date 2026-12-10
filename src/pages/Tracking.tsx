import { Fragment, useState, useMemo, useEffect, useRef } from 'react';
import { TrackingLinkButton } from '@/components/TrackingLinkButton';
import { StatusChipSelect, LOAD_STATUS_CHIPS, ALL_CHIP } from '@/components/StatusChipSelect';
import { SEARCH_PILL } from '@/components/FilterChip';
import { ServiceTypeBadge } from '@/components/ServiceTypeBadge';
import { getLoadRoutes, saveLoadRoute } from '@/lib/loadRoute';
import { HosClocks, type HosClockRow } from '@/components/HosClocks';
import { useLoads, DbLoad } from '@/hooks/useLoads';
import { useDrivers } from '@/hooks/useDrivers';
import { useTrucks } from '@/hooks/useTrucks';
import { useDispatchers } from '@/hooks/useDispatchers';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { getTenantId } from '@/hooks/useTenantId';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { StatusBadge } from '@/components/StatusBadge';
import { MapPin, MapPinOff, Package, Navigation, Clock, Search, ChevronRight, AlertTriangle, Eye, User, Users, Pencil, Loader2, Copy, Check, Download, ExternalLink, X, Pause, Play, Plus, Truck, ChevronDown, Rows3, LayoutList, Minimize2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { LoadAlertChip } from '@/components/LoadAlertChip';
import { GpsHealthChip } from '@/components/GpsHealthChip';
import { AskEtaButton } from '@/components/AskEtaButton';
import { BrokerUpdateButton } from '@/components/BrokerUpdateButton';
import { stopEta, type StopEta } from '@/lib/stopEta';
import { getGpsHealth } from '@/lib/gpsHealth';
import { getLoadAlerts } from '@/lib/loadAlerts';
import { DriversTimelineCard } from '@/components/dashboard/DriversTimelineCard';
import { MapContainer, TileLayer, Marker, Popup, Polyline, Tooltip as LeafletTooltip, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MAPBOX_TILE_URL, MAPBOX_TILE_OPTIONS, mapboxGeocode, mapboxRoute, mapboxDrivingEta } from '@/lib/mapConfig';
import { LoadStop } from '@/hooks/useLoadStops';
import { format, parseISO, isToday } from 'date-fns';
import { toast } from '@/hooks/use-toast';

import { formatPhone } from '@/lib/phoneUtils';

// Status en los que el driver todavía no ha recogido (la siguiente parada es el pickup)
const PRE_PICKUP = ['planned', 'dispatched', 'in_transit', 'on_site_pickup'];

/** Millas en línea recta entre dos puntos */
function milesBetweenPts(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 3958.8, toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Fix default marker icons
delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png',
});

const pickupIcon = new L.DivIcon({
  html: `<div style="background:#5ee14c;width:14px;height:14px;border-radius:50%;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.3)"></div>`,
  className: '',
  iconSize: [14, 14],
  iconAnchor: [7, 7],
});

const deliveryIcon = new L.DivIcon({
  html: `<div style="background:#ef4444;width:14px;height:14px;border-radius:50%;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.3)"></div>`,
  className: '',
  iconSize: [14, 14],
  iconAnchor: [7, 7],
});

interface LoadWithStops extends DbLoad {
  stops: LoadStop[];
  routeCoords: [number, number][];
}

function MapFlyTo({ center, zoom }: { center: [number, number]; zoom: number }) {
  const map = useMap();
  useEffect(() => {
    map.flyTo(center, zoom, { duration: 1 });
  }, [center, zoom, map]);
  return null;
}

const statusColors: Record<string, string> = {
  dispatched: 'hsl(270,60%,50%)',
  in_transit: '#5ee14c',
  on_site_pickup: 'hsl(170,60%,40%)',
  picked_up: '#266aad',
  on_site_delivery: '#266aad',
};

const statusLabels: Record<string, string> = {
  dispatched: 'Dispatched',
  in_transit: 'In Transit',
  on_site_pickup: 'On Site - Pickup',
  picked_up: 'Picked Up',
  on_site_delivery: 'On Site - Delivery',
};

const formatCityState = (location: string) => {
  const parts = location.split(',').map(s => s.trim());
  if (parts.length >= 2) return `${parts[0]}, ${parts[1]}`;
  return location;
};

/** Ubicación en vivo: actualizada hace menos de 30 min. Más de 24 h: no se muestra. */
const LIVE_LOCATION_MS = 30 * 60 * 1000;
const MAX_LOCATION_AGE_MS = 24 * 60 * 60 * 1000;

const formatAge = (ms: number) => {
  const min = Math.round(ms / 60000);
  if (min < 60) return `hace ${min} min`;
  return `hace ${Math.round(min / 60)} h`;
};

const createTruckIcon = (heading?: number | null, live = true) => {
  const rotation = heading != null ? heading : 0;
  const style = live
    ? 'background:#266aad;animation:pulse 2s infinite;'
    : 'background:#9ca3af;opacity:.85;';
  return new L.DivIcon({
    html: `<div style="display:flex;align-items:center;justify-content:center;width:32px;height:32px;">
      <div style="width:28px;height:28px;border-radius:50%;${style}border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="transform:rotate(${rotation}deg)">
          <path d="M12 2L19 21L12 17L5 21Z"/>
        </svg>
      </div>
    </div>`,
    className: '',
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
};

const emptyOriginIcon = new L.DivIcon({
  html: '<div style="background:hsl(38,92%,50%);color:white;border-radius:50%;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:10px;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.3)">E</div>',
  className: '', iconSize: [24, 24], iconAnchor: [12, 12],
});

/** Ruta guardada: lista de [lat, lng] (como la guarda el detalle de la carga) o GeoJSON con [lng, lat] */
function parseRouteGeometry(saved: unknown): [number, number][] {
  try {
    const geo = typeof saved === 'string' ? JSON.parse(saved) : saved;
    if (Array.isArray(geo)) {
      return geo
        .filter((p: any) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
        .map((p: any) => [Number(p[0]), Number(p[1])] as [number, number]);
    }
    if (Array.isArray((geo as any)?.coordinates)) {
      return (geo as any).coordinates.map((c: number[]) => [c[1], c[0]] as [number, number]);
    }
  } catch { /* ignore */ }
  return [];
}

const manualLocationIcon = new L.DivIcon({
  html: `<div style="display:flex;align-items:center;justify-content:center;width:28px;height:28px;">
    <div style="width:24px;height:24px;border-radius:50%;background:hsl(38,92%,50%);border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.3);display:flex;align-items:center;justify-content:center;">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>
      </svg>
    </div>
  </div>`,
  className: '',
  iconSize: [28, 28],
  iconAnchor: [14, 14],
});

const Tracking = () => {
  const { loads } = useLoads();
  const { drivers, refetch: refetchDrivers } = useDrivers();
  const { trucks } = useTrucks();
  const { dispatchers } = useDispatchers();
  const { role, profile } = useAuth();

  // If dispatcher role, find matching dispatcher ID by email
  const userDispatcherId = useMemo(() => {
    if (role !== 'dispatcher' || !profile?.email) return null;
    const match = dispatchers.find(d => d.email.toLowerCase() === profile.email.toLowerCase());
    return match?.id ?? null;
  }, [role, profile?.email, dispatchers]);

  const isDispatcher = role === 'dispatcher';

  // Set of driver IDs assigned to this dispatcher (null = no filter, show all)
  const dispatcherDriverIds = useMemo(() => {
    if (!userDispatcherId) return null;
    return new Set(drivers.filter(d => d.dispatcher_id === userDispatcherId).map(d => d.id));
  }, [userDispatcherId, drivers]);

  const [allStops, setAllStops] = useState<LoadStop[]>([]);
  // Cargas cuyas paradas ya se consultaron (para no alertar "sin paradas" antes de que lleguen)
  const [stopsLoadedFor, setStopsLoadedFor] = useState<Set<string>>(new Set());
  // Relojes HOS de los company drivers (se actualizan cada hora desde HOS247 / RouteOne)
  const [hosClocks, setHosClocks] = useState<Record<string, HosClockRow>>({});
  useEffect(() => {
    const load = () => supabase.from('driver_hos_clocks' as any).select('*').then(({ data }) => {
      setHosClocks(Object.fromEntries(((data as any[]) ?? []).map(r => [r.driver_id, r])));
    });
    load();
    const t = setInterval(load, 5 * 60_000);
    return () => clearInterval(t);
  }, []);
  const [loadRoutes, setLoadRoutes] = useState<Record<string, unknown>>({});
  const [selectedLoadId, setSelectedLoadId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [dispatcherFilter, setDispatcherFilter] = useState<string>('all');

  // Default dispatcher filter para fmonsalve.usa@gmail.com ΓåÆ Francisco Monsalve
  useEffect(() => {
    if (profile?.email?.toLowerCase() === 'fmonsalve.usa@gmail.com' && dispatchers.length > 0) {
      const francisco = dispatchers.find(d => d.name?.toLowerCase().includes('francisco monsalve'));
      if (francisco) setDispatcherFilter(francisco.id);
    }
  }, [profile?.email, dispatchers]);
  const [mapCenter, setMapCenter] = useState<[number, number]>([39.8283, -98.5795]);
  const [mapZoom, setMapZoom] = useState(4);
  const [lastDeliveryStops, setLastDeliveryStops] = useState<Record<string, { address: string; lat: number; lng: number; date: string }>>({});
  const [copiedDriverId, setCopiedDriverId] = useState<string | null>(null);
  const [copiedInfoId, setCopiedInfoId] = useState<string | null>(null);
  // Para el check visual al copiar campos sueltos: guarda `${driverId}:${campo}`
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const copyField = (driverId: string, field: string, value: string, e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(value);
    setCopiedField(`${driverId}:${field}`);
    setTimeout(() => setCopiedField(null), 1500);
  };
  const todayEastern = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: '2-digit', year: 'numeric' });
  const [copiedDate, setCopiedDate] = useState(false);
  const copyTodayDate = () => { navigator.clipboard.writeText(todayEastern); setCopiedDate(true); setTimeout(() => setCopiedDate(false), 1500); };
  // Centro de operaciones: filtro rápido (tiles de arriba), grupos plegables y driver enfocado (lista ↔ mapa)
  const [quickFilter, setQuickFilter] = useState<'all' | 'loaded' | 'empty' | 'searching' | 'gps'>('all');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set(['paused']));
  const [focusedDriverId, setFocusedDriverId] = useState<string | null>(null);
  const driverMarkerRefs = useRef<Record<string, any>>({});
  const [compactView, setCompactView] = useState<boolean>(() => {
    try { return localStorage.getItem('tracking:compact') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('tracking:compact', compactView ? '1' : '0'); } catch { /* sin storage */ }
  }, [compactView]);
  const [expandedCards, setExpandedCards] = useState<Set<string>>(() => new Set());
  const toggleExpanded = (id: string) => setExpandedCards(prev => {
    const n = new Set(prev);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const [selectedDriverLoad, setSelectedDriverLoad] = useState<{ driver: typeof drivers[0]; load: LoadWithStops | null; lastDelivered?: { address: string; date: string } } | null>(null);
  const navigate = useNavigate();

  // Estado de busqueda diaria por driver: 'searching' | 'ready' | 'standby'.
  // Si un driver no esta en el map, esta en standby default (auto, sin fila persistida).
  // 'standby' explicito = usuario lo marco a mano y NO debe ser sobrescrito por auto-sync.
  // Se comparte entre todos los dispatchers del tenant y se reinicia cada dia (por search_date).
  const [searchStatus, setSearchStatus] = useState<Record<string, 'searching' | 'ready' | 'standby'>>({});
  // IDs de drivers cuyo estado fue seteado manualmente hoy. El auto-sync los respeta.
  const [manualStatusIds, setManualStatusIds] = useState<Set<string>>(new Set());

  // Manual location dialog state
  const [editLocationDriver, setEditLocationDriver] = useState<string | null>(null);
  const [locationInput, setLocationInput] = useState('');
  const [savingLocation, setSavingLocation] = useState(false);

  const handleSaveManualLocation = async () => {
    if (!editLocationDriver || !locationInput.trim()) return;
    setSavingLocation(true);
    try {
      const coords = await mapboxGeocode(locationInput.trim());
      if (!coords) {
        toast({ title: 'Location not found', description: 'Try a different address or city, state format.', variant: 'destructive' });
        setSavingLocation(false);
        return;
      }
      const [lat, lng] = coords;
      const displayName = locationInput.trim();

      await supabase.from('drivers' as any).update({
        manual_location_address: displayName,
        manual_location_lat: lat,
        manual_location_lng: lng,
      } as any).eq('id', editLocationDriver);

      toast({ title: 'Location updated' });
      setEditLocationDriver(null);
      setLocationInput('');
      // Refresh drivers
      refetchDrivers();
    } catch {
      toast({ title: 'Error updating location', variant: 'destructive' });
    }
    setSavingLocation(false);
  };

  // Driver live locations
  const [driverLocations, setDriverLocations] = useState<Array<{
    driver_id: string; lat: number; lng: number; speed: number | null; heading: number | null; updated_at: string;
  }>>([]);

  // Reloj de 1 minuto para que las ubicaciones pasen a "sin actualizar" sin recargar la página
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 60 * 1000);
    return () => clearInterval(id);
  }, []);

  // Fetch driver locations + realtime
  useEffect(() => {
    const fetchLocations = async () => {
      const { data } = await supabase.from('driver_locations').select('*');
      if (data) setDriverLocations(data as any);
    };
    fetchLocations();

    const channel = supabase
      .channel('driver-locations-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_locations' }, () => {
        fetchLocations();
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, []);

  // Fetch all stops for active loads
  const activeStatuses = ['dispatched', 'in_transit', 'on_site_pickup', 'picked_up', 'on_site_delivery'];
  const activeLoads = useMemo(() => loads.filter(l => activeStatuses.includes(l.status)), [loads]);

  // Se recargan cuando cambia CUÁLES cargas están activas (no solo cuántas): si una carga pasa
  // de Planned a Dispatched mientras otra se entrega, el número no cambia pero sus paradas sí faltan
  // Con el status: al llegar o salir de una parada se recargan sus horas (detention)
  const activeLoadIdsKey = useMemo(() => activeLoads.map(l => `${l.id}:${l.status}`).sort().join(','), [activeLoads]);
  useEffect(() => {
    if (activeLoads.length === 0) return;
    const ids = activeLoads.map(l => l.id);
    supabase
      .from('load_stops')
      .select('*')
      .in('load_id', ids)
      .order('stop_order', { ascending: true })
      .then(({ data }) => {
        if (data) { setAllStops(data as LoadStop[]); setStopsLoadedFor(new Set(ids)); }
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLoadIdsKey]);

  // Rutas guardadas de las cargas activas (viven en su propia tabla)
  useEffect(() => {
    if (activeLoads.length === 0) { setLoadRoutes({}); return; }
    let cancelled = false;
    getLoadRoutes(activeLoads.map(l => l.id)).then(r => { if (!cancelled) setLoadRoutes(r); });
    return () => { cancelled = true; };
  }, [activeLoads.length]);

  // Build enriched loads with stops and route geometry
  const enrichedLoads: LoadWithStops[] = useMemo(() => {
    return activeLoads.map(load => {
      const stops = allStops.filter(s => s.load_id === load.id);
      let routeCoords: [number, number][] = [];
      const saved = loadRoutes[load.id];
      if (saved) routeCoords = parseRouteGeometry(saved);
      // Fallback: draw straight line between stops with coordinates
      if (routeCoords.length === 0) {
        const geoStops = stops.filter(s => s.lat && s.lng).sort((a, b) => a.stop_order - b.stop_order);
        if (geoStops.length >= 2) {
          routeCoords = geoStops.map(s => [s.lat!, s.lng!] as [number, number]);
        }
      }
      return { ...load, stops, routeCoords } as LoadWithStops;
    });
  }, [activeLoads, allStops, loadRoutes]);

  // Cargas sin ruta guardada: se calcula la ruta real por carretera (igual que el detalle de la carga) y se guarda
  const routingRef = useRef(new Set<string>());
  useEffect(() => {
    const pending = activeLoads.filter(l => !loadRoutes[l.id] && !routingRef.current.has(l.id));
    if (pending.length === 0) return;
    let cancelled = false;
    (async () => {
      for (const load of pending) {
        const coords = allStops
          .filter(s => s.load_id === load.id && s.lat && s.lng)
          .sort((a, b) => a.stop_order - b.stop_order)
          .map(s => [s.lat!, s.lng!] as [number, number]);
        if (coords.length < 2) continue;
        routingRef.current.add(load.id);
        const route = await mapboxRoute(coords).catch(() => null);
        if (cancelled) { routingRef.current.delete(load.id); return; }
        if (!route || route.length < 2) continue;
        setLoadRoutes(prev => ({ ...prev, [load.id]: route }));
        saveLoadRoute(load.id, route);
      }
    })();
    return () => { cancelled = true; };
  }, [activeLoads, allStops, loadRoutes]);

  // Empty miles: desde donde sale vacío el driver hasta el primer pickup (línea punteada naranja)
  const [deadheads, setDeadheads] = useState<Record<string, { origin: string; coords: [number, number]; route: [number, number][] }>>({});
  const deadheadRef = useRef(new Map<string, string>());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const load of activeLoads) {
        const origin = (load as any).empty_miles_origin as string | null;
        const firstPickup = allStops
          .filter(s => s.load_id === load.id && s.stop_type === 'pickup' && s.lat && s.lng)
          .sort((a, b) => a.stop_order - b.stop_order)[0];
        if (!origin || !firstPickup) continue;
        const key = `${origin}|${firstPickup.lat},${firstPickup.lng}`;
        if (deadheadRef.current.get(load.id) === key) continue;
        deadheadRef.current.set(load.id, key);
        const coords = await mapboxGeocode(origin).catch(() => null);
        if (cancelled) { deadheadRef.current.delete(load.id); return; }
        if (!coords) continue;
        const pickup: [number, number] = [firstPickup.lat!, firstPickup.lng!];
        const route = (await mapboxRoute([coords, pickup]).catch(() => null)) ?? [coords, pickup];
        if (cancelled) { deadheadRef.current.delete(load.id); return; }
        setDeadheads(prev => ({ ...prev, [load.id]: { origin, coords, route } }));
      }
    })();
    return () => { cancelled = true; };
  }, [activeLoads, allStops]);

  // Geocode stops that don't have coordinates
  useEffect(() => {
    const stopsToGeocode = allStops.filter(s => !s.lat || !s.lng);
    if (stopsToGeocode.length === 0) return;

    let cancelled = false;
    const geocodeStops = async () => {
      const updated: LoadStop[] = [];
      for (const stop of stopsToGeocode) {
        if (cancelled) break;
        try {
          const coords = await mapboxGeocode(stop.address);
          if (coords) {
            const [lat, lng] = coords;
            await supabase.from('load_stops').update({ lat, lng }).eq('id', stop.id);
            updated.push({ ...stop, lat, lng });
          }
        } catch { /* ignore */ }
      }
      if (!cancelled && updated.length > 0) {
        setAllStops(prev => prev.map(s => {
          const u = updated.find(x => x.id === s.id);
          return u || s;
        }));
      }
    };
    geocodeStops();
    return () => { cancelled = true; };
  }, [allStops]);

  const availableDrivers = useMemo(() => {
    const effectiveDispatcherFilter = userDispatcherId ?? dispatcherFilter;
    return drivers
      .filter(d => d.status !== 'inactive')
      .filter(d => effectiveDispatcherFilter === 'all' || d.dispatcher_id === effectiveDispatcherFilter);
  }, [drivers, dispatcherFilter, userDispatcherId]);

  // Hoy y mañana en hora del Este, en el mismo formato que delivery_date (YYYY-MM-DD)
  const todayET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const tomorrowET = (() => {
    const d = new Date(`${todayET}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  })();

  // IDs de drivers visibles seg├║n el filtro de dispatcher del dropdown (Next Plan),
  // combinado con el scope del rol. Se usa para sincronizar mapa, timeline y stats
  // con el mismo filtro que Next Plan.
  // - Si tu rol ya te limita (userDispatcherId), ese scope manda.
  // - Si eres admin y eliges un dispatcher en el dropdown, filtra por ese.
  // - 'all' = sin filtro extra.
  const scopedDriverIds = useMemo(() => {
    const effective = userDispatcherId ?? (dispatcherFilter !== 'all' ? dispatcherFilter : null);
    if (!effective) return null; // null = ver todos
    return new Set(drivers.filter(d => d.dispatcher_id === effective).map(d => d.id));
  }, [userDispatcherId, dispatcherFilter, drivers]);

  // Última ubicación de cada driver, para la línea de GPS de su tarjeta
  const locByDriver = useMemo(() => {
    const map: Record<string, (typeof driverLocations)[number]> = {};
    driverLocations.forEach(l => { map[l.driver_id] = l; });
    return map;
  }, [driverLocations]);

  // Para cada driver, la carga activa cuya delivery_date (o pickup_date si no hay) es la mas reciente/lejana
  const activeLoadByDriver = useMemo(() => {
    const map: Record<string, LoadWithStops> = {};
    enrichedLoads.forEach(load => {
      if (!load.driver_id) return;
      const loadDate = load.delivery_date || load.pickup_date || '';
      const existing = map[load.driver_id];
      if (!existing) {
        map[load.driver_id] = load;
      } else {
        const existingDate = existing.delivery_date || existing.pickup_date || '';
        if (loadDate > existingDate) map[load.driver_id] = load;
      }
    });
    return map;
  }, [enrichedLoads]);

  // Cola de cargas por driver: la ACTUAL es la que va más avanzada (On Site > Picked Up > In Transit >
  // Dispatched; empate = pickup más temprano). Las demás activas y las Planned van en "Después".
  const STATUS_PROGRESS: Record<string, number> = {
    on_site_delivery: 5, picked_up: 4, on_site_pickup: 3, in_transit: 2, dispatched: 1, planned: 0,
  };
  const loadQueueByDriver = useMemo(() => {
    const map: Record<string, { current: LoadWithStops | null; next: any[]; freeDate: string | null }> = {};
    const byPickup = (a: any, b: any) => (a.pickup_date || '').localeCompare(b.pickup_date || '');
    const all = [...enrichedLoads, ...loads.filter(l => l.status === 'planned')];
    for (const l of all) {
      if (!l.driver_id) continue;
      (map[l.driver_id] ??= { current: null, next: [], freeDate: null }).next.push(l);
    }
    for (const q of Object.values(map)) {
      const active = q.next.filter(l => l.status !== 'planned')
        .sort((a, b) => (STATUS_PROGRESS[b.status] ?? 0) - (STATUS_PROGRESS[a.status] ?? 0) || byPickup(a, b));
      q.current = (active[0] as LoadWithStops) ?? null;
      q.next = q.next.filter(l => l !== q.current).sort(byPickup);
      // Se libera cuando entrega la ÚLTIMA carga de su cola (Planned incluidas)
      q.freeDate = [q.current, ...q.next].filter(Boolean)
        .map((l: any) => (l.delivery_date || l.pickup_date || '').slice(0, 10))
        .sort().pop() || null;
    }
    return map;
  }, [enrichedLoads, loads]);

  // Siguiente parada real de la carga actual: si aún no recoge, el pickup pendiente;
  // si ya recogió, la primera entrega sin completar (departed_at vacío)
  const etaStopByDriver = useMemo(() => {
    const map: Record<string, LoadStop | null> = {};
    for (const [driverId, q] of Object.entries(loadQueueByDriver)) {
      const load = q.current;
      if (!load) continue;
      const stops = allStops.filter(s => s.load_id === load.id).sort((x, y) => (x.stop_order ?? 0) - (y.stop_order ?? 0));
      const pending = stops.filter(s => !(s as any).departed_at);
      const prePickup = PRE_PICKUP.includes(load.status);
      map[driverId] = (prePickup ? (pending.find(s => s.stop_type === 'pickup') || stops.find(s => s.stop_type === 'pickup')) : null)
        || pending.find(s => s.stop_type !== 'pickup') || pending[0] || null;
    }
    return map;
  }, [loadQueueByDriver, allStops]);

  // ETA automático por GPS a la siguiente parada (Mapbox, ajustado a camión). Se recalcula si cambia la
  // parada, si el truck se movió más de 2 millas o cada 10 min. Sin GPS reciente (> 3 h) no hay ETA.
  const [autoEtaByDriver, setAutoEtaByDriver] = useState<Record<string, { stopId: string; miles: number; eta: StopEta | null }>>({});
  const etaCalcRef = useRef<Record<string, { stopId: string; lat: number; lng: number; at: number }>>({});
  useEffect(() => {
    for (const [driverId, stop] of Object.entries(etaStopByDriver)) {
      const loc = locByDriver[driverId];
      if (!stop || stop.lat == null || stop.lng == null || !loc) continue;
      const fresh = (loc as any).source === 'eld' || Date.now() - new Date(loc.updated_at).getTime() < 3 * 3600_000;
      if (!fresh) {
        if (autoEtaByDriver[driverId]) setAutoEtaByDriver(prev => { const n = { ...prev }; delete n[driverId]; return n; });
        continue;
      }
      const prev = etaCalcRef.current[driverId];
      const moved = prev ? milesBetweenPts(prev.lat, prev.lng, loc.lat, loc.lng) : Infinity;
      if (prev && prev.stopId === stop.id && moved < 2 && Date.now() - prev.at < 10 * 60_000) continue;
      etaCalcRef.current[driverId] = { stopId: stop.id, lat: loc.lat, lng: loc.lng, at: Date.now() };
      const sLat = Number(stop.lat), sLng = Number(stop.lng);
      mapboxDrivingEta(loc.lat, loc.lng, sLat, sLng).then(road => {
        const miles = road?.miles ?? milesBetweenPts(loc.lat, loc.lng, sLat, sLng) * 1.2;
        const minutes = road?.minutes ?? (miles / 50) * 60;
        // El ETA cuenta desde la hora de la ubicación (no desde ahora)
        const eta = miles < 0.5 ? null : stopEta(minutes, stop as any, new Date(loc.updated_at));
        setAutoEtaByDriver(p => ({ ...p, [driverId]: { stopId: stop.id, miles, eta } }));
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [etaStopByDriver, locByDriver, nowTick]);

  // Orden del Next Plan:
  //  1. Vacíos
  //  2. Cargados que entregan hoy
  //  3. El resto de los cargados, por fecha de entrega (los que se liberan antes, arriba)
  //  Listos al final y luego los pausados. Dentro de cada grupo desempata Buscando → Listo → Standby.
  const sortedDrivers = useMemo(() => {
    // Fecha en que se libera: entrega de la última carga de su cola (activas + Planned)
    const deliveryOf = (d: any) => loadQueueByDriver[d.id]?.freeDate ?? null;
    const group = (d: any) => {
      if (d.is_paused) return 4;
      // Listo: ya tiene su próxima carga → al final (antes de los pausados)
      if (searchStatus[d.id] === 'ready') return 3;
      const delivery = deliveryOf(d);
      if (delivery === null) return 0;
      return delivery === todayET ? 1 : 2;
    };
    const statusRank = (d: any) => {
      const s = searchStatus[d.id];
      return s === 'searching' ? 0 : s === 'ready' ? 1 : 2;
    };
    return [...availableDrivers].sort((a, b) =>
      group(a) - group(b) ||
      (group(a) === 2 ? (deliveryOf(a) || '').localeCompare(deliveryOf(b) || '') : 0) ||
      statusRank(a) - statusRank(b),
    );
  }, [availableDrivers, searchStatus, loadQueueByDriver, todayET]);

  // Driver tiene carga FUTURA (delivery > hoy). Solo se usa para el pre-mark inicial:
  // los que no tienen futura (empty o entrega hoy) arrancan en Buscando.
  const hasFutureLoadByDriver = useMemo(() => {
    const today = new Date().toISOString().split('T')[0];
    const map: Record<string, boolean> = {};
    enrichedLoads.forEach(load => {
      if (!load.driver_id) return;
      const deliveryDate = load.delivery_date || '';
      if (deliveryDate > today) map[load.driver_id] = true;
    });
    return map;
  }, [enrichedLoads]);

  // Firma de asignaciones activas (driver_id:load_id:delivery_date).
  // Cambia cuando se asigna, reasigna, cancela una carga, O cuando cambia la
  // delivery_date (importante porque afecta si la carga cuenta como "futura").
  // Se usa para disparar el auto-sync solo cuando hay un cambio real (no en cada render).
  const activeAssignmentsSignature = useMemo(() => {
    return enrichedLoads
      .filter(l => l.driver_id)
      .map(l => `${l.driver_id}:${l.id}:${l.delivery_date || ''}`)
      .sort()
      .join(',');
  }, [enrichedLoads]);

  // Ultima parada (stop_order mas alto) de una carga
  const getLastStop = (load: LoadWithStops): LoadStop | null => {
    if (load.stops.length === 0) return null;
    return [...load.stops].sort((a, b) => b.stop_order - a.stop_order)[0];
  };

  const extractCityState = (address: string): string => {
    const parts = address.split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const city = parts[parts.length - 2];
      const stateZip = parts[parts.length - 1];
      const state = stateZip.replace(/\d{5}(-\d{4})?/, '').trim();
      return state ? `${city}, ${state}` : city;
    }
    return address;
  };

  const handleExportNextPlan = () => {
    const rows = availableDrivers.map(driver => {
      const lastDel = lastDeliveryStops[driver.id];
      const activeLoad = activeLoadByDriver[driver.id];
      const activeLastStop = activeLoad ? getLastStop(activeLoad) : null;
      const displayInfo = activeLastStop
        ? { address: activeLastStop.address, date: activeLoad.delivery_date || activeLoad.pickup_date || '' }
        : lastDel
        ? { address: lastDel.address, date: lastDel.date }
        : null;

      const dispatcher = dispatchers.find(d => d.id === driver.dispatcher_id);

      return {
        driver: driver.name,
        status: activeLoad ? 'LOADED' : 'EMPTY',
        location: (driver as any).manual_location_address
          ? (driver as any).manual_location_address
          : displayInfo
          ? extractCityState(displayInfo.address)
          : '',
        date: displayInfo?.date || '',
        dispatcher: dispatcher?.name || '',
        phone: driver.phone || '',
      };
    });

    const headers = ['Driver', 'Status', 'Location', 'Date', 'Dispatcher', 'Phone'];
    const csvRows = [
      headers.join(','),
      ...rows.map(r =>
        [r.driver, r.status, r.location, r.date, r.dispatcher, r.phone]
          .map(v => `"${String(v).replace(/"/g, '""')}"`)
          .join(',')
      ),
    ];
    const csvContent = csvRows.join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `next-plan-${format(new Date(), 'yyyy-MM-dd_HHmm')}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  // Fetch last delivery location solo para drivers sin carga activa.
  // Depende solo de QUÉ drivers son (no de cada re-render del mapa), si no se cancela antes de responder.
  const emptyDriverKey = useMemo(
    () => availableDrivers.filter(d => !activeLoadByDriver[d.id]).map(d => d.id).sort().join(','),
    [availableDrivers, activeLoadByDriver],
  );
  useEffect(() => {
    if (!emptyDriverKey) { setLastDeliveryStops({}); return; }
    const driverIds = emptyDriverKey.split(',');
    // Si los filtros cambian antes de que responda, esta respuesta ya no vale (evita que una
    // consulta vieja y lenta pise a la nueva y deje las cards en "No delivery history")
    let cancelled = false;

    // Get last delivered load per driver.
    // Desempate: cuando dos cargas comparten delivery_date (ej. dos entregas el mismo d├¡a),
    // gana la de created_at m├ís reciente — la registrada despu├⌐s es la ├║ltima real.
    // TONU cuenta como "última carga": el camión se quedó en el pickup
    // delivered_at no está en los tipos generados (sí existe en la tabla)
    (supabase.from('loads') as any)
      .select('id, driver_id, status, pickup_date, delivery_date, delivered_at, destination, created_at')
      .in('driver_id', driverIds)
      .in('status', ['delivered', 'tonu'])
      .then(async ({ data: rows }) => {
        if (cancelled || !rows || rows.length === 0) return;
        // Fecha de cierre: la entrega; en TONU, el pickup
        // Si la carga no tiene delivery_date, se usa el día en que se marcó Delivered (si no, quedaba al final y ganaba una carga vieja)
        // Si delivery_date quedó con una fecha posterior a cuando se marcó Delivered (ej. #5784782: 12-12 pero entregada el 12-07),
        // vale la fecha real de entrega: se toma la más temprana de las dos
        const etDay = (ts: string | null) => ts ? new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : '';
        const endDate = (l: any) => {
          if (l.status === 'tonu') return String(l.pickup_date || '').slice(0, 10);
          const dd = String(l.delivery_date || '').slice(0, 10), da = etDay(l.delivered_at);
          if (dd && da) return dd < da ? dd : da;
          return dd || da || String(l.pickup_date || '').slice(0, 10);
        };
        const deliveredLoads = [...rows].sort((a, b) =>
          endDate(b).localeCompare(endDate(a)) || String(b.created_at).localeCompare(String(a.created_at)));

        // Get unique last load per driver
        const lastLoadByDriver: Record<string, typeof deliveredLoads[0]> = {};
        deliveredLoads.forEach(l => {
          if (l.driver_id && !lastLoadByDriver[l.driver_id]) {
            lastLoadByDriver[l.driver_id] = l;
          }
        });

        const loadIds = Object.values(lastLoadByDriver).map(l => l.id);
        const { data: stops } = await supabase
          .from('load_stops')
          .select('*')
          .in('load_id', loadIds)
          .order('stop_order', { ascending: false });

        const result: Record<string, { address: string; lat: number; lng: number; date: string }> = {};
        for (const [driverId, load] of Object.entries(lastLoadByDriver)) {
          const isTonu = load.status === 'tonu';
          // TONU: primer pickup; si no, la última entrega
          const candidates = (stops || []).filter(s => s.load_id === load.id && s.stop_type === (isTonu ? 'pickup' : 'delivery'));
          if (isTonu) candidates.reverse();
          const date = endDate(load);
          const deliveryStop = candidates.find(s => s.lat && s.lng);
          if (deliveryStop) {
            result[driverId] = { address: deliveryStop.address, lat: deliveryStop.lat!, lng: deliveryStop.lng!, date };
          } else if (candidates[0]) {
            // No geocoded stop, still show address
            result[driverId] = { address: candidates[0].address, lat: 0, lng: 0, date };
          }
        }
        if (!cancelled) setLastDeliveryStops(result);
      });
    return () => { cancelled = true; };
  }, [emptyDriverKey]);

  // Cargar el estado de b├║squeda de HOY (compartido entre dispatchers del tenant).
  // Adem├ís pre-marca en 'searching' a los drivers que entregan hoy y a├║n no tienen estado.
  // IMPORTANTE: solo corre cuando cambian los drivers, NO con cada update de loads/GPS
  // (si dependiera de `loads`, se re-ejecutar├¡a constantemente y pisar├¡a cambios manuales).
  const preMarkedRef = useRef(false);
  useEffect(() => {
    // Esperar a que carguen drivers Y loads antes del pre-mark, sino no podemos
    // distinguir "empty" de "todavia no llegaron los loads".
    if (!drivers.length || !loads.length || preMarkedRef.current) return;
    const today = new Date().toISOString().split('T')[0];

    (async () => {
      const { data, error } = await supabase
        .from('daily_search_status' as any)
        .select('driver_id, status, is_manual')
        .eq('search_date', today);

      if (error) { console.error('[Tracking] daily_search_status error:', error); return; }

      const map: Record<string, 'searching' | 'ready' | 'standby'> = {};
      const manualSet = new Set<string>();
      ((data as any) || []).forEach((r: any) => {
        map[r.driver_id] = r.status;
        if (r.is_manual) manualSet.add(r.driver_id);
      });
      setManualStatusIds(manualSet);

      // Pre-marcar como 'searching' a todo driver que NO tenga carga futura y no tenga estado guardado.
      // Esto cubre: (1) empty totales, (2) los que entregan hoy pero no tienen la siguiente.
      // Los que ya tienen carga futura quedan sin estado (= Standby por default).
      const driversWithFuture = new Set<string>();
      loads.forEach(l => {
        if (!l.driver_id || !l.delivery_date || l.status === 'cancelled') return;
        if (l.delivery_date > today) driversWithFuture.add(l.driver_id);
      });
      const toPreMark: string[] = [];
      drivers.forEach(d => {
        if (map[d.id]) return; // ya tiene estado persistido
        if ((d as any).is_paused) return; // driver pausado — no se auto-marca
        if (!driversWithFuture.has(d.id)) {
          map[d.id] = 'searching';
          toPreMark.push(d.id);
        }
      });

      setSearchStatus(map);
      preMarkedRef.current = true;

      if (toPreMark.length > 0) {
        const tenant_id = await getTenantId();
        const rows = toPreMark.map(driver_id => ({
          driver_id, search_date: today, status: 'searching', tenant_id, updated_by: profile?.id ?? null,
        }));
        await supabase.from('daily_search_status' as any).upsert(rows, { onConflict: 'driver_id,search_date,tenant_id' });
      }
    })();
  }, [drivers.length, loads.length, profile?.id]);

  // Cicla el estado de un driver: standby -> searching -> ready -> standby.
  // Cualquier cambio manual marca is_manual=true para que el auto-sync lo respete.
  // 'standby' manual se persiste (no se borra la fila) para no confundirse con auto standby.
  const cycleSearchStatus = async (driverId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const current = searchStatus[driverId]; // undefined = auto standby
    const next: 'searching' | 'ready' | 'standby' =
      current === undefined || current === 'standby'
        ? 'searching'
        : current === 'searching'
        ? 'ready'
        : 'standby';

    // Optimista
    setSearchStatus(prev => ({ ...prev, [driverId]: next }));
    setManualStatusIds(prev => {
      const copy = new Set(prev);
      copy.add(driverId);
      return copy;
    });

    const today = new Date().toISOString().split('T')[0];
    const tenant_id = await getTenantId();

    await supabase.from('daily_search_status' as any).upsert(
      {
        driver_id: driverId,
        search_date: today,
        status: next,
        is_manual: true,
        tenant_id,
        updated_by: profile?.id ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'driver_id,search_date,tenant_id' }
    );
  };

  // Pausar/Reanudar driver (vacaciones o inactividad temporal).
  // Cuando esta pausado: no aparece en el search list, queda fijado en Standby,
  // el auto-sync lo ignora, y no se pre-marca al cargar la pagina.
  const togglePauseDriver = async (driverId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const driver = drivers.find(d => d.id === driverId);
    if (!driver) return;
    const currentlyPaused = !!(driver as any).is_paused;
    const willPause = !currentlyPaused;

    // Optimista: si vamos a pausar, forzamos standby local para reflejar visualmente.
    if (willPause) {
      setSearchStatus(prev => {
        const copy = { ...prev };
        delete copy[driverId]; // remover del map -> aparece como Standby por default
        return copy;
      });
      setManualStatusIds(prev => {
        const copy = new Set(prev);
        copy.delete(driverId);
        return copy;
      });
      // Borrar la fila del dia por si tenia estado manual/auto
      const today = new Date().toISOString().split('T')[0];
      const tenant_id = await getTenantId();
      await supabase.from('daily_search_status' as any)
        .delete()
        .eq('driver_id', driverId)
        .eq('search_date', today)
        .eq('tenant_id', tenant_id);
    }

    const { error } = await supabase.from('drivers' as any)
      .update({ is_paused: willPause } as any)
      .eq('id', driverId);
    if (error) {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
      return;
    }
    toast({ title: willPause ? `${driver.name} pausado` : `${driver.name} reanudado` });
    refetchDrivers();
  };

  // Auto-sync Buscando <-> Listo segun CARGA FUTURA (delivery > hoy):
  // - 'searching' + tiene carga futura -> 'ready'.
  // - 'ready' + no tiene carga futura -> 'searching'.
  // Una carga que entrega HOY NO cuenta — el driver sigue buscando la siguiente.
  // Corre siempre que cambie la firma de asignaciones (incluye la carga inicial,
  // para corregir estados stale de la DB).
  const prevAssignmentsRef = useRef<string>('');
  useEffect(() => {
    if (!preMarkedRef.current) return;
    if (prevAssignmentsRef.current === activeAssignmentsSignature) return;
    prevAssignmentsRef.current = activeAssignmentsSignature;

    const updates: Array<{ driver_id: string; newStatus: 'searching' | 'ready' }> = [];
    Object.entries(searchStatus).forEach(([driverId, status]) => {
      // Cualquier cambio manual se respeta — el usuario tiene la ultima palabra por el dia.
      // Al pasar la medianoche (nuevo search_date) los drivers vuelven al modo auto.
      if (manualStatusIds.has(driverId)) return;
      // Driver pausado (vacaciones/inactivo temporal) — no se toca desde el auto-sync.
      const driver = drivers.find(d => d.id === driverId);
      if ((driver as any)?.is_paused) return;
      // Listo = tiene carga FUTURA (delivery > hoy). Una carga que entrega HOY
      // no cuenta como cubierto — el driver sigue buscando la siguiente.
      const hasFuture = !!hasFutureLoadByDriver[driverId];
      if (status === 'searching' && hasFuture) {
        updates.push({ driver_id: driverId, newStatus: 'ready' });
      } else if (status === 'ready' && !hasFuture) {
        updates.push({ driver_id: driverId, newStatus: 'searching' });
      }
    });

    if (updates.length === 0) return;

    setSearchStatus(prev => {
      const copy = { ...prev };
      updates.forEach(u => { copy[u.driver_id] = u.newStatus; });
      return copy;
    });

    (async () => {
      const today = new Date().toISOString().split('T')[0];
      const tenant_id = await getTenantId();
      const rows = updates.map(u => ({
        driver_id: u.driver_id,
        search_date: today,
        status: u.newStatus,
        tenant_id,
        updated_by: profile?.id ?? null,
        updated_at: new Date().toISOString(),
      }));
      await supabase.from('daily_search_status' as any).upsert(rows, { onConflict: 'driver_id,search_date,tenant_id' });
    })();
  }, [activeAssignmentsSignature, hasFutureLoadByDriver, searchStatus, manualStatusIds, profile?.id]);

  // Contadores para el header
  const searchingCount = Object.values(searchStatus).filter(s => s === 'searching').length;
  const readyCount = Object.values(searchStatus).filter(s => s === 'ready').length;

  // Filter loads — respeta el scope de rol y el filtro de dispatcher del dropdown
  const filteredLoads = useMemo(() => {
    return enrichedLoads.filter(l => {
      // Scope por dispatcher (rol o dropdown): solo cargas de esos drivers
      if (scopedDriverIds && (!l.driver_id || !scopedDriverIds.has(l.driver_id))) return false;
      if (statusFilter !== 'all' && l.status !== statusFilter) return false;
      if (search) {
        const term = search.toLowerCase();
        const driver = drivers.find(d => d.id === l.driver_id);
        const truck = trucks.find(t => t.id === l.truck_id);
        const haystack = `${l.reference_number} ${l.origin} ${l.destination} ${l.broker_client || ''} ${driver?.name || ''} ${truck?.unit_number || ''}`.toLowerCase();
        if (!haystack.includes(term)) return false;
      }
      return true;
    });
  }, [enrichedLoads, statusFilter, search, drivers, trucks, scopedDriverIds]);

  const selectedLoad = enrichedLoads.find(l => l.id === selectedLoadId);

  // Stats — filtered by dispatcher scope (rol o dropdown)
  const scopedActiveLoads = scopedDriverIds
    ? activeLoads.filter(l => l.driver_id && scopedDriverIds.has(l.driver_id))
    : activeLoads;
  const scopedAllLoads = scopedDriverIds
    ? loads.filter(l => l.driver_id && scopedDriverIds.has(l.driver_id))
    : loads;
  const inTransitCount = scopedActiveLoads.filter(l => l.status === 'in_transit').length;
  const dispatchedCount = scopedActiveLoads.filter(l => l.status === 'dispatched').length;
  const deliveriesToday = scopedAllLoads.filter(l => l.delivery_date && isToday(parseISO(l.delivery_date)) && l.status !== 'cancelled').length;

  const copyDriverInfo = (driver: typeof drivers[0]) => {
    const truck = trucks.find(t => t.id === driver.truck_id);
    const dispatcher = dispatchers.find(d => d.id === driver.dispatcher_id);
    const truckType = truck?.truck_type || '';
    const isHotshot = truckType.toLowerCase().includes('hotshot');

    const truckLines = isHotshot
      ? `Truck #: ${truck?.unit_number || ''}\nTruck Type: Hotshot\nTrailer#: ${truck?.trailer_number || ''}\nTrailer (ft): ${truck?.trailer_length_ft || ''}`
      : `Truck #: ${truck?.unit_number || ''}\nTruck Type: Box Truck\nTrailer#: ${truck?.trailer_number || ''}\nBack Door: ${truck?.rear_door_width_in && truck?.rear_door_height_in ? `${truck.rear_door_width_in}" x ${truck.rear_door_height_in}"` : ''}`;

    const truckHtmlLines = isHotshot
      ? `Truck #: ${truck?.unit_number || ''}<br>Truck Type: Hotshot<br>Trailer#: ${truck?.trailer_number || ''}<br>Trailer (ft): ${truck?.trailer_length_ft || ''}`
      : `Truck #: ${truck?.unit_number || ''}<br>Truck Type: Box Truck<br>Trailer#: ${truck?.trailer_number || ''}<br>Back Door: ${truck?.rear_door_width_in && truck?.rear_door_height_in ? `${truck.rear_door_width_in}" x ${truck.rear_door_height_in}"` : ''}`;

    const plain = `*Driver Info:*\nDriver Name: ${driver.name}\nPhone Number: ${formatPhone(driver.phone)}\n\n*Truck Info:*\n${truckLines}\n\n*Dispatcher Info:*\nDispatcher Name: ${dispatcher?.name || ''}\nDispatcher Phone Number: ${formatPhone(dispatcher?.phone)}\n\nETA to Pick up: `;
    const html = `<b>Driver Info:</b><br>Driver Name: ${driver.name}<br>Phone Number: ${formatPhone(driver.phone)}<br><br><b>Truck Info:</b><br>${truckHtmlLines}<br><br><b>Dispatcher Info:</b><br>Dispatcher Name: ${dispatcher?.name || ''}<br>Dispatcher Phone Number: ${formatPhone(dispatcher?.phone)}<br><br>ETA to Pick up: `;

    try {
      navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([plain], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })]);
    } catch {
      navigator.clipboard.writeText(plain);
    }
    toast({ title: 'Copied to clipboard' });
  };

  const handleSelectLoad = (load: LoadWithStops) => {
    setSelectedLoadId(load.id);
    // Find center from stops or route
    if (load.routeCoords.length > 0) {
      const mid = load.routeCoords[Math.floor(load.routeCoords.length / 2)];
      setMapCenter(mid);
      setMapZoom(7);
    } else if (load.stops.length > 0) {
      const s = load.stops.find(s => s.lat && s.lng);
      if (s) {
        setMapCenter([s.lat!, s.lng!]);
        setMapZoom(7);
      }
    }
  };

  // Modal de detalle de carga
  const LoadDetailModal = () => {
    if (!selectedDriverLoad) return null;
    const { driver, load, lastDelivered } = selectedDriverLoad;
    const truck = trucks.find(t => t.id === driver.truck_id);
    const rpm = load && load.miles && Number(load.miles) > 0
      ? (Number(load.total_rate) / Number(load.miles)).toFixed(2)
      : null;
    const rpmColor = rpm
      ? Number(rpm) >= 1.90 ? 'text-green-600' : Number(rpm) >= 1.60 ? 'text-amber-500' : 'text-red-500'
      : '';

    return (
      <aside
        className="absolute top-3 right-3 bottom-3 z-[1100] w-[380px] max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card p-5 shadow-[0_4px_8px_3px_rgba(60,64,67,.15),0_1px_3px_rgba(60,64,67,.3)] animate-in slide-in-from-right-4 fade-in duration-200"
        onClick={(e) => e.stopPropagation()}
      >
          <div className="mb-4 flex items-center gap-2">
            <h3 className="flex min-w-0 items-center gap-2 text-lg font-semibold">
              <User className="h-4 w-4 shrink-0" />
              <span className="truncate">{driver.name}</span>
              <span className={`inline-flex shrink-0 items-center px-2 py-0.5 rounded-full text-[10px] font-bold text-white ${load ? 'bg-[hsl(152,60%,40%)]' : 'bg-[hsl(25,95%,53%)]'}`}>
                {load ? 'LOADED' : 'EMPTY'}
              </span>
            </h3>
            <button
              type="button"
              onClick={() => setSelectedDriverLoad(null)}
              className="ml-auto h-8 w-8 shrink-0 flex items-center justify-center rounded-full text-[#444746] hover:bg-[#f0f4f9] dark:hover:bg-muted"
              title="Cerrar (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {load ? (
            <div className="space-y-4">
              {/* Load # y Broker */}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <p className="text-xs text-muted-foreground">Load #</p>
                  <p className="text-lg font-bold text-primary">{load.reference_number}</p>
                  <TrackingLinkButton load={load} className="mt-1 whitespace-nowrap uppercase" />
                </div>
                <div className="text-center">
                  <p className="text-xs text-muted-foreground">Broker</p>
                  <p className="text-sm font-semibold truncate">{load.broker_client || '—'}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Truck</p>
                  <p className="text-sm font-semibold">{truck ? truck.unit_number : '—'}</p>
                </div>
              </div>

              {/* Stats: una sola franja, cada dato en una línea */}
              <div className="grid grid-cols-5 divide-x divide-[#e3e3e3] dark:divide-border rounded-2xl bg-[#f0f4f9] dark:bg-muted/40 py-2">
                {[
                  { label: 'Rate', value: load.total_rate ? `$${Number(load.total_rate).toLocaleString()}` : '—', cls: 'text-[hsl(152,60%,35%)]' },
                  { label: 'Weight', value: load.weight ? `${Number(load.weight).toLocaleString()} lb` : '—', cls: '' },
                  { label: 'Empty', value: load.empty_miles ? `${Number(load.empty_miles).toLocaleString()} mi` : '—', cls: '' },
                  { label: 'Miles', value: load.miles ? Number(load.miles).toLocaleString() : '—', cls: '' },
                  { label: 'RPM', value: rpm ? `$${rpm}` : '—', cls: rpmColor },
                ].map(x => (
                  <div key={x.label} className="min-w-0 px-1 text-center">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{x.label}</p>
                    <p className={`text-[13px] font-bold whitespace-nowrap truncate ${x.cls}`}>{x.value}</p>
                  </div>
                ))}
              </div>

              {/* Paradas */}
              {load.stops.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-2">Route & Stops</p>
                  <div className="space-y-0">
                    {[...load.stops].sort((a, b) => a.stop_order - b.stop_order).map((stop, i) => (
                      <div key={stop.id} className="flex items-start gap-2">
                        <div className="flex flex-col items-center">
                          <div className={`w-3 h-3 rounded-full shrink-0 mt-0.5 ${
                            stop.stop_type === 'pickup' ? 'bg-blue-500' :
                            stop.stop_type === 'delivery' ? 'bg-green-500' : 'bg-amber-400'
                          }`} />
                          {i < load.stops.length - 1 && <div className="w-px h-5 bg-border" />}
                        </div>
                        <div className="pb-2 min-w-0">
                          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{stop.stop_type}</p>
                          <p className="text-sm font-medium leading-tight">
                            {stop.address}
                            <button
                              type="button"
                              onClick={(e) => copyField(driver.id, `stop-${stop.id}`, stop.address, e)}
                              className="ml-1 inline-flex align-middle p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                              title="Copiar dirección"
                            >
                              {copiedField === `${driver.id}:stop-${stop.id}` ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
                            </button>
                          </p>
                          {stop.date && (
                            <p className="text-xs text-muted-foreground">{format(parseISO(stop.date), 'MMM dd, yyyy')}</p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Botones */}
              <div className="flex gap-2 pt-2 border-t">
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1 gap-1.5"
                  onClick={() => {
                    setSelectedDriverLoad(null);
                    // Abre la carga actual del driver con su detalle (igual que "Siguiente carga")
                    navigate(`/loads?openLoad=${load.id}`);
                  }}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  View Full Load
                </Button>
                {(load as any).rate_confirmation_url && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1 gap-1.5"
                    onClick={() => window.open((load as any).rate_confirmation_url, '_blank')}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Rate Confirmation
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">No active load.</p>
              {lastDelivered && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-1">Last Delivery</p>
                  <div className="flex items-start gap-2">
                    <MapPin className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-semibold">{lastDelivered.address}</p>
                      {lastDelivered.date && (
                        <p className="text-xs text-muted-foreground">{format(parseISO(lastDelivered.date), 'MMM dd, yyyy')}</p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
      </aside>
    );
  };

  // Resumen de arriba: sale de los mismos drivers que muestra Next Plan
  const activeDrivers = availableDrivers.filter(d => !(d as any).is_paused);
  const summaryTiles: { key: typeof quickFilter; label: string; value: number; icon: any; tint: string }[] = [
    { key: 'all', label: 'Drivers', value: availableDrivers.length, icon: Users, tint: 'bg-[#d3e3fd] text-[#041e49] dark:bg-blue-900/40 dark:text-blue-200' },
    { key: 'loaded', label: 'Loaded', value: activeDrivers.filter(d => activeLoadByDriver[d.id]).length, icon: Package, tint: 'bg-[#c4eed0] text-[#072711] dark:bg-emerald-900/40 dark:text-emerald-200' },
    { key: 'empty', label: 'Empty', value: activeDrivers.filter(d => !activeLoadByDriver[d.id]).length, icon: User, tint: 'bg-[#ffdcc1] text-[#2f1500] dark:bg-orange-900/40 dark:text-orange-200' },
    { key: 'searching', label: 'Buscando', value: activeDrivers.filter(d => searchStatus[d.id] === 'searching').length, icon: Search, tint: 'bg-[#feefc3] text-[#3d2a00] dark:bg-amber-900/40 dark:text-amber-200' },
    {
      key: 'gps',
      label: 'GPS en vivo',
      value: availableDrivers.filter(d => {
        const l = locByDriver[d.id];
        return l && nowTick - new Date(l.updated_at).getTime() <= LIVE_LOCATION_MS;
      }).length,
      icon: Navigation,
      tint: 'bg-[#c2e7ff] text-[#001d35] dark:bg-sky-900/40 dark:text-sky-200',
    },
  ];

  // ── Filtro rápido + búsqueda de drivers ──
  const term = search.trim().toLowerCase();
  const isLive = (id: string) => {
    const l = locByDriver[id];
    return !!l && nowTick - new Date(l.updated_at).getTime() <= LIVE_LOCATION_MS;
  };
  const passesQuick = (d: any) => {
    const paused = !!d.is_paused, loaded = !!activeLoadByDriver[d.id];
    switch (quickFilter) {
      case 'loaded': return !paused && loaded;
      case 'empty': return !paused && !loaded;
      case 'searching': return !paused && searchStatus[d.id] === 'searching';
      case 'gps': return isLive(d.id);
      default: return true;
    }
  };
  const driverMatches = (d: any) => {
    if (!term) return true;
    const q = loadQueueByDriver[d.id];
    const loads = [q?.current, ...(q?.next ?? [])].filter(Boolean) as any[];
    const truck = trucks.find(t => t.id === d.truck_id);
    const hay = [d.name, d.phone, truck?.unit_number, lastDeliveryStops[d.id]?.address, d.manual_location_address,
      ...loads.flatMap(l => [l.reference_number, l.origin, l.destination, l.broker_client])]
      .filter(Boolean).join(' ').toLowerCase();
    return hay.includes(term);
  };

  // ── Grupos por prioridad ──
  /** Motivos por los que un driver cargado necesita atención (vacío = está bien) */
  const attentionReasons = (d: any): string[] => {
    if (d.is_paused) return [];
    const load = loadQueueByDriver[d.id]?.current;
    if (!load) return [];
    const out: string[] = [];
    const alerts = activeLoads.filter(l => l.driver_id === d.id).flatMap(l => getLoadAlerts(l, {
      stopsWithCoords: stopsLoadedFor.has(l.id) ? allStops.filter(s => s.load_id === l.id && s.lat != null && s.lng != null).length : undefined,
      stops: allStops.filter(s => s.load_id === l.id) as any,
    }));
    if (alerts.length) out.push(`§${alerts[0].label}`); // § = ya se ve como chip de alerta en la tarjeta
    const eta = autoEtaByDriver[d.id];
    if (eta?.eta?.late && eta.stopId === etaStopByDriver[d.id]?.id) out.push('ETA tarde');
    const gps = getGpsHealth(d, locByDriver[d.id] as any, nowTick);
    if (gps.level === 'error' || gps.level === 'warn') out.push(gps.label);
    const hos = hosClocks[d.id];
    if (hos?.driving_min != null && hos.driving_min < 120) out.push('HOS bajo');
    return out;
  };
  // Los que necesitan atención se quedan en su lugar; el motivo sale en rojo en la tarjeta
  const groupOf = (d: any): 'empty' | 'loaded' | 'paused' =>
    d.is_paused ? 'paused' : activeLoadByDriver[d.id] ? 'loaded' : 'empty';
  const GROUPS = [
    { key: 'empty', label: 'Vacíos / Buscando', dot: 'bg-[#e37400]' },
    { key: 'loaded', label: 'Cargados', dot: 'bg-[#188038]' },
    { key: 'paused', label: 'Pausados', dot: 'bg-[#9aa0a6]' },
  ] as const;
  const visibleDrivers = sortedDrivers.filter(d => passesQuick(d) && driverMatches(d));
  const driverGroups = GROUPS
    .map(g => ({ ...g, drivers: visibleDrivers.filter(d => groupOf(d) === g.key) }))
    .filter(g => g.drivers.length > 0);
  const toggleGroup = (key: string) => setCollapsedGroups(prev => {
    const n = new Set(prev);
    if (n.has(key)) n.delete(key); else n.add(key);
    return n;
  });

  // Esc cierra el panel de detalle
  useEffect(() => {
    if (!selectedDriverLoad) return;
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setSelectedDriverLoad(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedDriverLoad]);

  // ── Lista ↔ mapa ──
  const focusDriver = (driverId: string, from: 'list' | 'map') => {
    setFocusedDriverId(driverId);
    const load = loadQueueByDriver[driverId]?.current;
    if (load) setSelectedLoadId(load.id);
    if (from === 'list') {
      const loc = locByDriver[driverId];
      const d = drivers.find(x => x.id === driverId) as any;
      if (loc && nowTick - new Date(loc.updated_at).getTime() <= MAX_LOCATION_AGE_MS) {
        setMapCenter([loc.lat, loc.lng]);
        setMapZoom(9);
        setTimeout(() => driverMarkerRefs.current[driverId]?.openPopup?.(), 1100);
      } else if (load) {
        handleSelectLoad(load as any);
      } else if (d?.manual_location_lat && d?.manual_location_lng) {
        setMapCenter([d.manual_location_lat, d.manual_location_lng]);
        setMapZoom(9);
      }
    } else {
      // Desde el mapa: que su tarjeta se vea (quita el filtro rápido y abre su grupo) y bajar hasta ella
      const d = drivers.find(x => x.id === driverId);
      if (d && !passesQuick(d)) setQuickFilter('all');
      if (d) setCollapsedGroups(prev => { const n = new Set(prev); n.delete(groupOf(d)); return n; });
      setTimeout(() => document.getElementById(`drv-card-${driverId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
    }
  };

  return (
    <div className="space-y-3">
      {/* Encabezado estilo Google */}
      <div className="flex items-center gap-3">
        <span className="h-10 w-10 rounded-full bg-[#d3e3fd] dark:bg-blue-900/40 text-[#041e49] dark:text-blue-200 flex items-center justify-center shrink-0">
          <Navigation className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-[24px] leading-8 font-normal text-[#1f1f1f] dark:text-foreground">Live Tracking</h1>
          <p className="text-sm text-[#444746] dark:text-muted-foreground">Real-time fleet monitoring and load tracking</p>
        </div>
      </div>

      {/* Resumen */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
        {summaryTiles.map(t => (
          <button
            type="button"
            key={t.label}
            onClick={() => setQuickFilter(prev => (prev === t.key || t.key === 'all' ? 'all' : t.key))}
            title={t.key === 'all' ? 'Ver todos' : quickFilter === t.key ? 'Quitar filtro' : `Ver solo: ${t.label}`}
            className={`stat-tile-3d flex items-center gap-3 rounded-2xl border bg-white dark:bg-card px-4 py-2.5 text-left transition-colors hover:bg-[#f8fafd] dark:hover:bg-muted/40 ${
              quickFilter === t.key && t.key !== 'all' ? 'border-[#0b57d0] ring-2 ring-[#0b57d0]/30' : 'border-[#e3e3e3] dark:border-border'
            }`}
          >
            <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${t.tint}`}>
              <t.icon className="h-[18px] w-[18px]" />
            </div>
            <div className="min-w-0">
              <p className="text-[22px] leading-7 font-normal text-[#1f1f1f] dark:text-foreground">{t.value}</p>
              <p className="text-xs font-medium text-[#444746] dark:text-muted-foreground truncate">{t.label}</p>
            </div>
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#444746] dark:text-muted-foreground" />
          <input
            placeholder="Buscar driver, camión, ciudad o # de carga..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className={`w-full pl-10 pr-4 ${SEARCH_PILL}`}
          />
        </div>
        <StatusChipSelect
          value={statusFilter}
          onChange={setStatusFilter}
          options={[ALL_CHIP('All Statuses'), ...LOAD_STATUS_CHIPS.filter(o => ['dispatched', 'in_transit', 'on_site_pickup', 'picked_up', 'on_site_delivery'].includes(o.value))]}
        />
      </div>

      {/* Main layout: Map + Side Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-5 lg:grid-rows-[auto_1fr] gap-3">
        {/* Side Panel - Next Plan */}
        {/* Mismo formato que la tarjeta Drivers Load Timeline: fondo blanco, borde y título text-base */}
        <Card className="card-3d flex flex-col overflow-hidden h-[1040px] lg:col-span-2 lg:row-span-2 lg:col-start-1 rounded-3xl border-[#e3e3e3] dark:border-border shadow-none bg-white dark:bg-card">
          <CardHeader className="pb-2 px-4 pt-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CardTitle className="text-[15px] font-medium text-[#1f1f1f] dark:text-foreground flex items-center gap-2">
                  <Users className="h-4 w-4 text-[#0b57d0] dark:text-blue-300" />
                  NEXT PLAN ({availableDrivers.length})
                </CardTitle>
                <button type="button" onClick={copyTodayDate} title="Copy today's date" className="flex items-center gap-1 rounded-full bg-[#f0f4f9] dark:bg-muted px-2 py-0.5 text-[11px] font-medium text-[#444746] dark:text-muted-foreground hover:bg-[#e3e8ef] transition-colors shrink-0">
                  {todayEastern}
                  {copiedDate ? <Check className="h-3 w-3 text-[#5ee14c]" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-full px-3 text-xs gap-1 shadow-none border-[#747775] dark:border-border text-[#0b57d0] dark:text-blue-300 hover:bg-[#e8f0fe] hover:text-[#0b57d0] font-medium"
                  onClick={() => { setCompactView(v => !v); setExpandedCards(new Set()); }}
                  title={compactView ? 'Ver tarjetas completas' : 'Ver una fila por driver'}
                >
                  {compactView ? <LayoutList className="h-3 w-3" /> : <Rows3 className="h-3 w-3" />}
                  {compactView ? 'Completa' : 'Compacta'}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-full px-3 text-xs gap-1 shadow-none border-[#747775] dark:border-border text-[#0b57d0] dark:text-blue-300 hover:bg-[#e8f0fe] hover:text-[#0b57d0] font-medium"
                  onClick={handleExportNextPlan}
                >
                  <Download className="h-3 w-3" />
                  Export
                </Button>
              </div>
            </div>
            {!isDispatcher && (
              <Select value={dispatcherFilter} onValueChange={setDispatcherFilter}>
                <SelectTrigger className="mt-2 h-auto w-full gap-2 rounded-full border-0 bg-[#f0f4f9] dark:bg-muted/60 pl-1.5 pr-3 py-1.5 shadow-none focus:ring-0 hover:bg-[#e3e8ef] dark:hover:bg-muted [&>span]:!flex [&>span]:items-center [&>span]:line-clamp-none">
                  {(() => {
                    const sel = dispatchers.find(d => d.id === dispatcherFilter);
                    return (
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span className="h-8 w-8 rounded-full flex items-center justify-center shrink-0 text-sm font-medium text-white" style={{ background: sel?.color || '#5f6368' }}>
                          {sel ? sel.name.trim().charAt(0).toUpperCase() : <Users className="h-4 w-4" />}
                        </span>
                        <span className="text-sm text-[#1f1f1f] dark:text-foreground truncate">{sel?.name || 'All Dispatchers'}</span>
                      </span>
                    );
                  })()}
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    <span className="flex items-center gap-2">
                      <span className="h-5 w-5 rounded-full flex items-center justify-center bg-[#5f6368] text-white"><Users className="h-3 w-3" /></span>
                      All Dispatchers
                    </span>
                  </SelectItem>
                  {dispatchers.filter(d => d.status === 'active').map(d => (
                    <SelectItem key={d.id} value={d.id}>
                      <span className="flex items-center gap-2">
                        <span className="h-5 w-5 rounded-full flex items-center justify-center text-[10px] font-medium text-white" style={{ background: d.color || '#9aa0a6' }}>
                          {d.name.trim().charAt(0).toUpperCase()}
                        </span>
                        {d.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </CardHeader>
          <CardContent className="flex-1 overflow-y-auto px-3 pb-3 space-y-1.5">
            {driverGroups.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
                <User className="h-8 w-8 mb-2 opacity-40" />
                <p className="text-sm">{availableDrivers.length === 0 ? 'No drivers' : 'Ningún driver con ese filtro'}</p>
                {quickFilter !== 'all' && (
                  <button type="button" onClick={() => setQuickFilter('all')} className="mt-2 text-xs font-medium text-[#0b57d0] hover:underline">Quitar filtro</button>
                )}
              </div>
            ) : (
              driverGroups.map(g => (
                <Fragment key={g.key}>
                  {/* Encabezado del grupo: plegable */}
                  <button
                    type="button"
                    onClick={() => toggleGroup(g.key)}
                    className="sticky top-0 z-10 -mx-1 flex w-[calc(100%+0.5rem)] items-center gap-2 rounded-full bg-white/95 dark:bg-card/95 backdrop-blur px-2 py-1.5 text-[12px] font-medium text-[#444746] dark:text-muted-foreground hover:bg-[#f0f4f9] dark:hover:bg-muted"
                  >
                    <span className={`h-2.5 w-2.5 rounded-full ${g.dot}`} />
                    {g.label}
                    <span className="rounded-full bg-[#f0f4f9] dark:bg-muted px-2 text-[11px]">{g.drivers.length}</span>
                    <ChevronDown className={`ml-auto h-4 w-4 transition-transform ${collapsedGroups.has(g.key) && !term ? '-rotate-90' : ''}`} />
                  </button>
                  {(!collapsedGroups.has(g.key) || !!term) && g.drivers.map(driver => {
                const lastDel = lastDeliveryStops[driver.id];
                const queue = loadQueueByDriver[driver.id];
                const activeLoad = queue?.current ?? undefined;
                const nextLoads = queue?.next ?? [];
                const onlyPlanned = !activeLoad && nextLoads.length > 0;
                const activeLastStop = activeLoad ? getLastStop(activeLoad) : null;
                const displayInfo = activeLastStop
                  ? { address: activeLastStop.address, date: activeLoad.delivery_date || activeLoad.pickup_date || '', isActive: true }
                  : lastDel
                  ? { address: lastDel.address, date: lastDel.date, isActive: false }
                  : null;
                const etaStop = etaStopByDriver[driver.id] ?? null;
                const etaAddress = etaStop?.address
                  || (activeLoad && PRE_PICKUP.includes(activeLoad.status) ? activeLoad.origin : activeLastStop?.address) || '';
                const autoEta = etaStop ? autoEtaByDriver[driver.id] : undefined;
                const sStatus = searchStatus[driver.id]; // undefined|'standby' = standby | 'searching' | 'ready'
                const isPaused = !!(driver as any).is_paused;
                const truck = trucks.find(t => t.id === driver.truck_id);
                const isCompanyDriver = (driver as any).service_type === 'company_driver';
                const loc = locByDriver[driver.id];
                const locAge = loc ? nowTick - new Date(loc.updated_at).getTime() : null;
                const locLive = locAge != null && locAge <= LIVE_LOCATION_MS;
                // Vista compacta: una fila por driver (se abre completa con la flecha)
                if (compactView && !expandedCards.has(driver.id)) {
                  const bandColor = activeLoad ? '#188038' : onlyPlanned ? '#0b57d0' : '#e37400';
                  const delivery = (activeLoad?.delivery_date || '').slice(0, 10);
                  const dayChip = !activeLoad ? null
                    : delivery === todayET ? { t: 'TODAY', c: 'bg-[#d93025]' }
                    : delivery === tomorrowET ? { t: 'TMRW', c: 'bg-[#0b57d0]' }
                    : delivery ? { t: format(parseISO(delivery), 'MMM d').toUpperCase(), c: 'bg-[#188038]' } : null;
                  // Vacío con ubicación manual: esa manda (Next Plan) y la última entrega pasa a "Last"
                  const manualAddr: string = (driver as any).manual_location_address || '';
                  const useManual = !activeLoad && !!manualAddr;
                  const city = activeLoad ? extractCityState(etaAddress || displayInfo?.address || '')
                    : useManual ? extractCityState(manualAddr) : extractCityState(displayInfo?.address || '');
                  const lastCity = useManual && displayInfo?.address ? extractCityState(displayInfo.address) : '';
                  const why = attentionReasons(driver).map(w => w.replace(/^§/, ''));
                  const showEta = activeLoad && autoEta && autoEta.stopId === etaStop?.id && autoEta.eta;
                  return (
                    <div
                      key={driver.id}
                      id={`drv-card-${driver.id}`}
                      onClick={() => {
                        toggleExpanded(driver.id);
                        focusDriver(driver.id, 'list');
                        setSelectedDriverLoad({ driver, load: activeLoad || null, lastDelivered: lastDel ? { address: lastDel.address, date: lastDel.date } : undefined });
                      }}
                      title="Abrir la tarjeta del driver"
                      className={`du-driver-card flex items-center gap-2 overflow-hidden rounded-xl border bg-white dark:bg-card pr-2 cursor-pointer hover:bg-[#f8fafd] dark:hover:bg-muted/40 ${
                        focusedDriverId === driver.id ? 'ring-2 ring-[#0b57d0] ring-offset-1 dark:ring-offset-card' : ''
                      } ${isPaused ? 'opacity-60' : ''} border-[#e3e3e3] dark:border-border`}
                    >
                      <div className="w-1.5 self-stretch shrink-0" style={{ background: bandColor }} />
                      <div className="min-w-0 w-[150px] shrink-0 py-1.5">
                        <p className="text-[13px] font-semibold text-[#1f1f1f] dark:text-foreground truncate">{driver.name}</p>
                        <p className="text-[11px] text-[#444746] dark:text-muted-foreground truncate">
                          {truck?.unit_number ? `#${truck.unit_number}` : ''}{why.length ? <span className="text-[#c5221f] font-medium"> · ⚠ {why[0]}</span> : ''}
                        </p>
                      </div>
                      {useManual ? (
                        <div className="min-w-0 flex-1 py-1.5 text-[12px] leading-[18px]">
                          <p className="flex items-center gap-1.5 truncate text-[#444746] dark:text-muted-foreground">
                            <span className="w-[92px] shrink-0 text-[10px] font-semibold uppercase tracking-wide">Last Location</span>
                            <span className="truncate">{lastCity || '—'}</span>
                          </p>
                          <p className="flex items-center gap-1.5 truncate">
                            <span className="w-[92px] shrink-0 text-[10px] font-semibold uppercase tracking-wide text-[#e37400]">Next Plan</span>
                            <span className="truncate text-[13px] font-semibold text-[#1f1f1f] dark:text-foreground">{city}</span>
                            <button
                              type="button"
                              onClick={(e) => copyField(driver.id, 'nextplan', extractCityState((driver as any).manual_location_address || ''), e)}
                              className="shrink-0 p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                              title="Copiar Next Plan"
                            >
                              {copiedField === `${driver.id}:nextplan` ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
                            </button>
                          </p>
                        </div>
                      ) : (
                      <div className="min-w-0 flex-1 py-1.5">
                        <p className="flex items-center gap-1.5 text-[13px] text-[#1f1f1f] dark:text-foreground">
                          <MapPin className={`h-3.5 w-3.5 shrink-0 ${activeLoad ? 'text-primary' : useManual ? 'text-[#e37400]' : 'text-destructive'}`} />
                          <span className="truncate">{city || '—'}</span>
                          {dayChip && <span className={`shrink-0 rounded px-1.5 text-[10px] font-bold text-white ${dayChip.c}`}>{dayChip.t}</span>}
                        </p>
                        <p className="text-[11px] text-[#444746] dark:text-muted-foreground truncate">
                          {showEta
                            ? <span className={autoEta!.eta!.late ? 'text-[#c5221f] font-medium' : 'text-[#137333] font-medium'}>ETA ~{autoEta!.eta!.label}{autoEta!.eta!.late ? ' · tarde' : ''}</span>
                            : activeLoad ? (etaStop?.stop_type === 'pickup' ? 'Camino al pickup' : 'En ruta') : 'Vacío'}
                          {loc && locAge != null && locAge <= MAX_LOCATION_AGE_MS && <span> · {(loc as any).source === 'eld' ? 'ELD' : 'GPS'} {formatAge(locAge)}</span>}
                        </p>
                      </div>
                      )}
                      <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        {activeLoad && (
                          <BrokerUpdateButton
                            load={activeLoad as any}
                            stop={etaStop ? { address: etaStop.address, stop_type: etaStop.stop_type } : null}
                            miles={autoEta && autoEta.stopId === etaStop?.id ? autoEta.miles : null}
                            etaLabel={autoEta && autoEta.stopId === etaStop?.id ? autoEta.eta?.label ?? null : null}
                            loc={loc ? { lat: loc.lat, lng: loc.lng } : null}
                            lastSentAt={(activeLoad as any).broker_update_at ?? null}
                          />
                        )}
                        {displayInfo?.isActive && etaAddress && (
                          <AskEtaButton
                            driverName={driver.name}
                            stopCity={extractCityState(etaAddress)}
                            groupId={(driver as any).whatsapp_group_id}
                            groupName={(driver as any).whatsapp_group_name}
                          />
                        )}
                        {!isPaused && (
                          <button
                            onClick={(e) => cycleSearchStatus(driver.id, e)}
                            className={`h-7 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap ${
                              sStatus === 'ready' ? 'bg-[#c4eed0] text-[#072711]' : sStatus === 'searching' ? 'bg-[#feefc3] text-[#3d2a00]' : 'bg-[#f0f4f9] text-[#444746] dark:bg-muted dark:text-muted-foreground'
                            }`}
                            title={sStatus === 'ready' ? 'Listo — click para quitar' : sStatus === 'searching' ? 'Buscando — click para marcar Listo' : 'Standby — click para marcar Buscando'}
                          >
                            {sStatus === 'ready' ? 'Listo' : sStatus === 'searching' ? 'Buscando' : 'Standby'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }
                return (
                  <div
                    key={driver.id}
                    id={`drv-card-${driver.id}`}
                    className={`du-driver-card flex overflow-hidden ${focusedDriverId === driver.id ? 'ring-2 ring-[#0b57d0] ring-offset-2 dark:ring-offset-card' : ''} rounded-2xl border transition-shadow cursor-pointer shadow-[0_1px_2px_rgba(60,64,67,.3),0_2px_6px_2px_rgba(60,64,67,.15)] hover:shadow-[0_2px_4px_rgba(60,64,67,.3),0_6px_12px_4px_rgba(60,64,67,.18)] dark:shadow-[0_2px_8px_rgba(0,0,0,.5)] ${
                      // Fondo según la carga: verde si está cargado, naranja si está vacío
                      activeLoad ? 'bg-white border-[#ceead6] dark:bg-card dark:border-emerald-900/50'
                        : onlyPlanned ? 'bg-white border-[#c2d7fb] dark:bg-card dark:border-blue-900/50'
                        : 'bg-white border-[#fad2b4] dark:bg-card dark:border-orange-900/50'
                    } ${isPaused ? 'opacity-60' : ''}`}
                    onClick={() => { focusDriver(driver.id, 'list'); setSelectedDriverLoad({ driver, load: activeLoad || null, lastDelivered: lastDel ? { address: lastDel.address, date: lastDel.date } : undefined }); }}
                    title="Ver detalle y ubicar en el mapa"
                  >
                    {/* Franja izquierda: camión, LOADED / EMPTY / PLANNED en vertical, chevrons y base verde oscuro */}
                    {(() => {
                      const band = activeLoad ? { bg: '#188038', chev: '#7ed99a' }
                        : onlyPlanned ? { bg: '#0b57d0', chev: '#9dc1ff' }
                        : { bg: '#e37400', chev: '#ffc27a' };
                      return (
                        <div className="w-9 shrink-0 flex flex-col items-center select-none" style={{ background: band.bg }}>
                          <Truck className="mt-2 h-5 w-5 text-white" strokeWidth={2.2} />
                          {/* Palabra letra por letra, centrada entre el camión y las flechas */}
                          <div className="flex-1 flex items-center py-1.5">
                            <span className="flex flex-col items-center text-[13px] leading-[15px] font-extrabold text-white">
                              {(activeLoad ? 'LOADED' : onlyPlanned ? 'PLANNED' : 'EMPTY').split('').map((ch, i) => <span key={i}>{ch}</span>)}
                            </span>
                          </div>
                          <svg viewBox="0 0 24 30" className="w-6 mb-1.5" aria-hidden="true">
                            {[0, 8, 16].map((y, i) => (
                              <path key={y} d={`M2 ${y + 2}L12 ${y + 10}L22 ${y + 2}`} fill="none" stroke={band.chev} strokeWidth="3.2" strokeLinejoin="round" opacity={0.55 + i * 0.2} />
                            ))}
                          </svg>
                        </div>
                      );
                    })()}
                    <div className="flex-1 min-w-0">
                    {/* Línea 1: nombre, teléfono, carga y tipo de servicio */}
                    <div className="flex items-center gap-1.5 px-3 pt-2">
                      <p className="text-base font-semibold text-[#1f1f1f] dark:text-foreground truncate">{driver.name}</p>
                      <button
                        onClick={(e) => copyField(driver.id, 'name', driver.name, e)}
                        className="shrink-0 p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                        title="Copiar Nombre"
                      >
                        {copiedField === `${driver.id}:name` ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      </button>
                      {driver.phone && (
                        <span className="flex shrink-0 items-center gap-0.5 text-sm font-medium text-[#444746] dark:text-muted-foreground">
                          {driver.phone}
                          <button
                            onClick={(e) => copyField(driver.id, 'phone', driver.phone!, e)}
                            className="shrink-0 p-0.5 rounded hover:text-foreground hover:bg-muted transition-colors"
                            title="Copiar Teléfono"
                          >
                            {copiedField === `${driver.id}:phone` ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          </button>
                        </span>
                      )}
                      {truck?.unit_number && (
                        <span className="ml-3 flex shrink-0 items-center gap-1 text-sm font-medium text-[#1f1f1f] dark:text-foreground">
                          <Package className="h-3.5 w-3.5 text-muted-foreground" /> {truck.unit_number}
                          <button
                            onClick={(e) => copyField(driver.id, 'unit', String(truck.unit_number), e)}
                            className="shrink-0 p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                            title="Copiar Truck #"
                          >
                            {copiedField === `${driver.id}:unit` ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          </button>
                        </span>
                      )}
                      {(activeLoad ? 1 : 0) + nextLoads.length > 1 && (
                        <span className="shrink-0 rounded-full bg-[#d3e3fd] text-[#041e49] px-2 py-0.5 text-[11px] font-semibold" title="Cargas asignadas (activas + planned)">
                          {(activeLoad ? 1 : 0) + nextLoads.length} cargas
                        </span>
                      )}
                      <ServiceTypeBadge
                        serviceType={(driver as any).service_type}
                        className="ml-auto shrink-0 !text-xs !px-2 !py-0.5 rounded-md"
                      />
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); focusDriver(driver.id, 'list'); setSelectedDriverLoad({ driver, load: activeLoad || null, lastDelivered: lastDel ? { address: lastDel.address, date: lastDel.date } : undefined }); }}
                        className="shrink-0 h-7 w-7 flex items-center justify-center rounded-full text-[#444746] hover:bg-[#f0f4f9] dark:hover:bg-muted"
                        title="Ver detalle"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      {compactView && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); toggleExpanded(driver.id); }}
                          className="shrink-0 h-7 px-2.5 flex items-center gap-1 rounded-full bg-[#f0f4f9] dark:bg-muted text-[11px] font-medium text-[#444746] dark:text-muted-foreground hover:bg-[#e3e8ef]"
                          title="Cerrar la tarjeta (volver a una fila)"
                        >
                          <Minimize2 className="h-3.5 w-3.5" /> Cerrar
                        </button>
                      )}
                    </div>
                    {/* Por qué está en "Necesitan atención" */}
                    {(() => {
                      const why = attentionReasons(driver).filter(w => !w.startsWith('§'));
                      return why.length ? (
                        <p className="px-3 pt-0.5 text-[11px] font-medium text-[#c5221f] dark:text-red-300">⚠ {why.join(' · ')}</p>
                      ) : null;
                    })()}

                    {/* Línea 2: unidad y VIN */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 pt-0.5 text-[13px] text-[#444746] dark:text-muted-foreground">
                      {isCompanyDriver && truck?.vin && (
                        <span className="flex items-center gap-0.5">
                          VIN {truck.vin}
                          <button
                            onClick={(e) => copyField(driver.id, 'vin', truck.vin!, e)}
                            className="shrink-0 p-0.5 rounded hover:text-foreground hover:bg-muted transition-colors"
                            title="Copiar VIN"
                          >
                            {copiedField === `${driver.id}:vin` ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          </button>
                        </span>
                      )}
                    </div>

                    {/* Alertas de sus cargas activas (status vs. fechas, trabada, sin camión, paradas sin mapa) */}
                    {(() => {
                      const withAlerts = activeLoads
                        .filter(l => l.driver_id === driver.id)
                        .map(l => ({
                          l,
                          alerts: getLoadAlerts(l, {
                            stopsWithCoords: stopsLoadedFor.has(l.id)
                              ? allStops.filter(s => s.load_id === l.id && s.lat != null && s.lng != null).length
                              : undefined,
                            stops: allStops.filter(s => s.load_id === l.id) as any,
                          }),
                        }))
                        .filter(x => x.alerts.length > 0);
                      if (withAlerts.length === 0) return null;
                      return (
                        <div className="flex flex-wrap gap-1 px-3 pt-1">
                          {withAlerts.map(({ l, alerts }) => (
                            <LoadAlertChip
                              key={l.id}
                              alerts={alerts.map(a => ({ ...a, label: withAlerts.length > 1 ? `#${l.reference_number}: ${a.label}` : a.label }))}
                              onClick={() => navigate(`/loads?openLoad=${l.id}`)}
                            />
                          ))}
                        </div>
                      );
                    })()}

                    {/* Ubicación manual */}
                    {(driver as any).manual_location_address && activeLoad && (
                      <div className="mx-3 mt-1.5 rounded-xl bg-[#fef7e0] dark:bg-amber-950/30 px-2.5 py-1">
                        <p className="text-[10px] font-medium text-amber-800 flex items-center gap-1">
                          <MapPin className="h-3 w-3" /> {activeLoad ? 'Manual Location' : 'Next Plan · Manual Location'}
                        </p>
                        <p className="text-sm font-semibold leading-tight">{(driver as any).manual_location_address}</p>
                      </div>
                    )}

                    {/* Próxima parada o última entrega + relojes HOS a la derecha */}
                    <div className="flex items-center gap-3 px-3 pt-1.5">
                    {/* Líneas de separación: arriba y abajo de la próxima parada, vertical antes de GPS/HOS */}
                    <div className="min-w-0 flex-1 text-xs text-muted-foreground">
                      {displayInfo ? (
                        <>
                          <p className="text-[10px] font-medium uppercase tracking-wide">
                            {displayInfo.isActive ? 'Next Stop' : (driver as any).manual_location_address ? 'Last Location' : 'Last Delivery'}
                          </p>
                          <div className="flex items-center gap-1 mt-0.5">
                            <MapPin className={`h-3.5 w-3.5 shrink-0 ${displayInfo.isActive ? 'text-primary' : 'text-destructive'}`} />
                            <span className="text-[15px] font-medium leading-tight text-[#1f1f1f] dark:text-foreground">
                              {extractCityState(displayInfo.address)}
                            </span>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                navigator.clipboard.writeText(extractCityState(displayInfo.address));
                                setCopiedDriverId(driver.id);
                                setTimeout(() => setCopiedDriverId(null), 1500);
                              }}
                              className="shrink-0 p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                              title="Copiar ciudad y estado"
                            >
                              {copiedDriverId === driver.id ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
                            </button>
                            {displayInfo.isActive && (() => {
                              const delivery = (activeLoad?.delivery_date || '').slice(0, 10);
                              if (delivery === todayET) {
                                return <span className="shrink-0 rounded-md bg-[#d93025] text-white px-2 py-0.5 text-xs font-bold tracking-wide" title="Entrega hoy">TODAY</span>;
                              }
                              if (delivery === tomorrowET) {
                                return <span className="shrink-0 rounded-md bg-[#0b57d0] text-white px-2 py-0.5 text-xs font-bold tracking-wide" title="Entrega mañana">TOMORROW</span>;
                              }
                              // Otra fecha: se muestra la fecha de entrega
                              if (delivery) {
                                return <span className="shrink-0 rounded-md bg-[#188038] text-white px-2 py-0.5 text-xs font-bold tracking-wide" title="Fecha de entrega">{format(parseISO(delivery), 'MMM d').toUpperCase()}</span>;
                              }
                              return null;
                            })()}
                          </div>
                          {displayInfo.isActive && autoEta && autoEta.stopId === etaStop?.id && (
                            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[12px]">
                              {autoEta.eta ? (
                                <span
                                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                                    autoEta.eta.late ? 'bg-[#fce8e6] text-[#c5221f] dark:bg-red-900/40 dark:text-red-200' : 'bg-[#e6f4ea] text-[#137333] dark:bg-emerald-900/40 dark:text-emerald-200'
                                  }`}
                                  title={autoEta.eta.late ? 'Llega después de la cita' : autoEta.eta.late === false ? 'A tiempo para la cita' : 'Sin hora de cita para comparar'}
                                >
                                  <Clock className="h-3 w-3" /> ETA Next Stop: ~{autoEta.eta.label}{autoEta.eta.late ? ' · Tarde' : ''}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium bg-[#e6f4ea] text-[#137333]">
                                  <MapPin className="h-3 w-3" /> En la parada
                                </span>
                              )}
                              <span className="text-muted-foreground">
                                {etaStop?.stop_type === 'pickup' ? 'Pickup' : 'Delivery'} · {extractCityState(etaStop?.address || '')}{autoEta.eta ? ` · ${Math.round(autoEta.miles)} mi` : ''}
                              </span>
                            </p>
                          )}
                        </>
                      ) : (
                        !((driver as any).manual_location_address) && (
                          <p className="text-[10px] italic">No delivery history</p>
                        )
                      )}
                      {/* Vacío con ubicación manual: esa es su Next Plan */}
                      {!activeLoad && (driver as any).manual_location_address && (
                        <div className={displayInfo ? 'mt-1.5' : ''}>
                          <p className="text-[10px] font-semibold uppercase tracking-wide text-[#e37400]">Next Plan</p>
                          <div className="flex items-center gap-1 mt-0.5">
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-[#e37400]" />
                            <span className="text-[15px] font-semibold leading-tight text-[#1f1f1f] dark:text-foreground">
                              {extractCityState((driver as any).manual_location_address)}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => copyField(driver.id, 'nextplan', extractCityState((driver as any).manual_location_address || ''), e)}
                              className="shrink-0 p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                              title="Copiar Next Plan"
                            >
                              {copiedField === `${driver.id}:nextplan` ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    {/* Estado del GPS + hace cuánto reportó, justo arriba de los relojes HOS */}
                    <div className="shrink-0 w-[285px] max-w-[60%] border-l border-[#dadce0] dark:border-border pl-3">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] mb-1">
                        <GpsHealthChip
                          health={getGpsHealth(driver as any, loc as any, nowTick)}
                          groupId={(driver as any).whatsapp_group_id}
                          groupName={(driver as any).whatsapp_group_name}
                        />
                        {loc && locAge != null && locAge <= MAX_LOCATION_AGE_MS && (
                          <span className={`flex items-center gap-1 ${locLive ? 'text-blue-700' : 'text-muted-foreground'}`}>
                            <span className={`h-2 w-2 rounded-full ${locLive ? 'bg-blue-600 animate-pulse' : 'bg-gray-400'}`} />
                            {(loc as any).source === 'eld' ? `ELD · ${new Date(loc.updated_at).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })}` : `GPS ${formatAge(locAge)}`}
                            {locLive && loc.speed != null && ` · ${(loc.speed * 2.237).toFixed(0)} mph`}
                          </span>
                        )}
                      </div>
                      {hosClocks[driver.id] && <HosClocks row={hosClocks[driver.id]} className="w-full" />}
                    </div>
                    </div>

                    {/* Cargas en cola: después de la actual (Dispatched sin arrancar y Planned), estilo lista de Google */}
                    {nextLoads.length > 0 && (() => {
                      // Si todas ya arrancaron (In Transit o más), son cargas que hace al mismo tiempo: sección en verde
                      const simultaneous = !!activeLoad && nextLoads.every((l: any) => (STATUS_PROGRESS[l.status] ?? 0) >= 2);
                      return (
                      <div className={`mx-3 mt-2 rounded-2xl overflow-hidden border ${simultaneous ? 'bg-[#e6f4ea] border-[#a8dab5] dark:bg-green-950/30 dark:border-green-900/50' : 'bg-[#fff4e5] border-[#fad2b4] dark:bg-orange-950/30 dark:border-orange-900/50'}`}>
                        <p className={`px-3 pt-2 pb-1 text-[11px] font-medium ${simultaneous ? 'text-[#0d652d] dark:text-green-200' : 'text-[#8a4b00] dark:text-orange-200'}`}>
                          {simultaneous
                            ? (nextLoads.length > 1 ? 'Cargas simultáneas' : 'Carga simultánea')
                            : activeLoad ? (nextLoads.length > 1 ? 'Siguientes cargas' : 'Siguiente carga') : (nextLoads.length > 1 ? 'Próximas cargas' : 'Próxima carga')}
                        </p>
                        {nextLoads.map((l: any) => {
                          const planned = l.status === 'planned';
                          // Ya arrancó (In Transit, On Site, Picked Up...): se muestra su status real en verde
                          const started = (STATUS_PROGRESS[l.status] ?? 0) >= 2;
                          return (
                            <button
                              key={l.id}
                              type="button"
                              onClick={(e) => { e.stopPropagation(); navigate(`/loads?openLoad=${l.id}`); }}
                              className={`group w-full flex items-center gap-3 px-3 py-2 text-left transition-colors border-t first-of-type:border-t-0 ${simultaneous ? 'hover:bg-[#ceead6] dark:hover:bg-green-900/30 border-[#c6e7cf] dark:border-green-900/40' : 'hover:bg-[#ffe8cc] dark:hover:bg-orange-900/30 border-[#fbe3cf] dark:border-orange-900/40'}`}
                              title="Abrir carga"
                            >
                              <span className={`h-8 w-8 shrink-0 rounded-full flex items-center justify-center ${planned ? 'bg-[#ffdcc1] text-[#2f1500]' : started ? 'bg-[#188038] text-white' : 'bg-[#e37400] text-white'}`}>
                                <Package className="h-4 w-4" />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm text-[#1f1f1f] dark:text-foreground">
                                  {extractCityState(l.origin || '')} <span className="text-[#747775]">→</span> {extractCityState(l.destination || '')}
                                </span>
                                <span className={`block truncate text-xs ${simultaneous ? 'text-[#0d652d] dark:text-green-200/80' : 'text-[#6b4a2b] dark:text-orange-200/80'}`}>
                                  #{l.reference_number}
                                  {l.pickup_date ? ` · Pickup ${format(parseISO(l.pickup_date), 'MMM d')}` : ''}
                                  {l.delivery_date ? ` · Entrega ${format(parseISO(l.delivery_date), 'MMM d')}` : ''}
                                </span>
                              </span>
                              <span className={`shrink-0 h-6 inline-flex items-center rounded-lg px-2 text-[11px] font-medium ${planned ? 'bg-white border border-[#f4b98a] text-[#8a4b00] dark:bg-transparent dark:text-orange-200' : started ? 'bg-[#188038] text-white' : 'bg-[#e37400] text-white'}`}>
                                {planned ? 'Planned' : (statusLabels[l.status] || l.status)}
                              </span>
                              <ChevronRight className={`h-4 w-4 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity ${simultaneous ? 'text-[#0d652d]' : 'text-[#8a4b00]'}`} />
                            </button>
                          );
                        })}
                      </div>
                      );
                    })()}

                    {/* Acciones */}
                    <div className="flex items-center gap-1 mt-1.5 px-3 pb-2">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          copyDriverInfo(driver);
                          setCopiedInfoId(driver.id);
                          setTimeout(() => setCopiedInfoId(null), 1500);
                        }}
                        className="shrink-0 h-7 px-2.5 rounded-full text-xs font-medium bg-[#f0f4f9] hover:bg-[#e3e8ef] dark:bg-muted text-[#188038] transition-colors whitespace-nowrap flex items-center gap-1"
                        title="Copy Driver Info"
                      >
                        {copiedInfoId === driver.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        Copy Info
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditLocationDriver(driver.id);
                          setLocationInput((driver as any).manual_location_address || '');
                        }}
                        className="shrink-0 h-7 px-2.5 rounded-full text-xs font-medium bg-[#f0f4f9] hover:bg-[#e3e8ef] dark:bg-muted text-[#0b57d0] transition-colors whitespace-nowrap flex items-center gap-1"
                        title="New Location"
                      >
                        <Pencil className="h-3 w-3" />
                        Location
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          window.dispatchEvent(new CustomEvent('open-new-load', { detail: { driverId: driver.id } }));
                        }}
                        className="shrink-0 h-7 px-2.5 rounded-full text-xs font-medium bg-[#0b57d0] hover:bg-[#0842a0] text-white transition-colors whitespace-nowrap flex items-center gap-1"
                        title="Crear carga para este driver"
                      >
                        <Plus className="h-3 w-3" />
                        New Load
                      </button>
                      <button
                        onClick={(e) => togglePauseDriver(driver.id, e)}
                        className={`shrink-0 h-7 w-7 flex items-center justify-center rounded-full transition-colors ${
                          isPaused
                            ? 'bg-emerald-500 text-white hover:bg-emerald-600'
                            : 'bg-[#f0f4f9] text-[#444746] hover:bg-[#e3e8ef] dark:bg-muted'
                        }`}
                        title={isPaused ? 'Reanudar driver' : 'Pausar driver (vacaciones/inactivo temporal)'}
                      >
                        {isPaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                      </button>
                      <div className="flex-1" />
                      {activeLoad && (
                        <BrokerUpdateButton
                          load={activeLoad as any}
                          stop={etaStop ? { address: etaStop.address, stop_type: etaStop.stop_type } : null}
                          miles={autoEta && autoEta.stopId === etaStop?.id ? autoEta.miles : null}
                          etaLabel={autoEta && autoEta.stopId === etaStop?.id ? autoEta.eta?.label ?? null : null}
                          loc={loc ? { lat: loc.lat, lng: loc.lng } : null}
                          lastSentAt={(activeLoad as any).broker_update_at ?? null}
                        />
                      )}
                      {displayInfo?.isActive && etaAddress && (
                        <AskEtaButton
                          driverName={driver.name}
                          stopCity={extractCityState(etaAddress)}
                          groupId={(driver as any).whatsapp_group_id}
                          groupName={(driver as any).whatsapp_group_name}
                        />
                      )}
                      {isPaused ? (
                        <span className="shrink-0 h-7 px-3 rounded-full text-[11px] font-medium bg-[#e3e3e3] text-[#1f1f1f] whitespace-nowrap flex items-center gap-1">
                          <Pause className="h-3 w-3" /> PAUSADO
                        </span>
                      ) : (
                        <button
                          onClick={(e) => cycleSearchStatus(driver.id, e)}
                          className={`shrink-0 h-7 px-3 rounded-full text-[11px] font-medium transition-colors whitespace-nowrap flex items-center gap-1 ${
                            sStatus === 'ready'
                              ? 'bg-[#c4eed0] text-[#072711] hover:bg-[#b4e4c2]'
                              : sStatus === 'searching'
                              ? 'bg-[#ffdcc1] text-[#2f1500] hover:bg-[#fccfae]'
                              : 'bg-[#f0f4f9] text-[#444746] hover:bg-[#e3e8ef] dark:bg-muted'
                          }`}
                          title={sStatus === 'ready' ? 'Listo — click para quitar' : sStatus === 'searching' ? 'Buscando — click para marcar Listo' : 'Standby — click para marcar Buscando'}
                        >
                          {sStatus === 'ready' ? <><Check className="h-3 w-3" /> Listo</>
                            : sStatus === 'searching' ? <><Search className="h-3 w-3" /> Buscando</>
                            : 'Standby'}
                        </button>
                      )}
                    </div>
                    </div>
                  </div>
                );
              })}
                </Fragment>
              ))
            )}
          </CardContent>
        </Card>

        {/* Map */}
        <Card className="card-3d-strong lg:col-span-3 lg:col-start-3 overflow-hidden self-start rounded-3xl border-[#e3e3e3] dark:border-border shadow-none">
          {/* isolate: la leyenda y las capas del mapa (z-index altos) quedan dentro del mapa y no por encima de las ventanas */}
          <div className="relative isolate h-[600px]">
            {/* Detalle del driver/carga: panel a la derecha del mapa, se cierra con la X o Esc */}
            {LoadDetailModal()}
            {/* Leyenda del mapa */}
            <div className="absolute bottom-3 left-3 z-[1000] flex flex-wrap items-center gap-x-3 gap-y-1 rounded-full bg-white/95 px-4 py-1.5 text-[11px] font-medium text-[#444746] shadow-[0_1px_2px_rgba(60,64,67,.3),0_1px_3px_1px_rgba(60,64,67,.15)]">
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#266aad]" /> GPS en vivo</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-gray-400" /> Sin actualizar</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[hsl(38,92%,50%)]" /> Manual</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#5ee14c]" /> Pickup</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#ef4444]" /> Delivery</span>
            </div>
            <MapContainer
              center={mapCenter}
              zoom={mapZoom}
              style={{ height: '100%', width: '100%' }}
              scrollWheelZoom
            >
              <TileLayer
                attribution={MAPBOX_TILE_OPTIONS.attribution}
                url={MAPBOX_TILE_URL}
                tileSize={MAPBOX_TILE_OPTIONS.tileSize}
                zoomOffset={MAPBOX_TILE_OPTIONS.zoomOffset}
              />
              <MapFlyTo center={mapCenter} zoom={mapZoom} />

              {filteredLoads.map(load => {
                const isSelected = load.id === selectedLoadId;
                const color = isSelected ? '#266aad' : (statusColors[load.status] || '#888');
                const driver = drivers.find(d => d.id === load.driver_id);

                return (
                  <div key={load.id}>
                    {/* Route polyline */}
                    {load.routeCoords.length > 1 && (
                      <Polyline
                        positions={load.routeCoords}
                        pathOptions={{ color, weight: isSelected ? 5 : 3, opacity: isSelected ? 1 : 0.6 }}
                        eventHandlers={{ click: () => setSelectedLoadId(load.id) }}
                      >
                        <Popup>
                          <div style={{ minWidth: 220, fontFamily: 'inherit' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                              <strong style={{ fontSize: 13 }}>Load #{load.reference_number}</strong>
                              <span style={{ fontSize: 11, padding: '2px 6px', borderRadius: 4, backgroundColor: color, color: '#fff', fontWeight: 600 }}>
                                {statusLabels[load.status] || load.status}
                              </span>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 12px', fontSize: 12 }}>
                              <div>
                                <span style={{ color: '#888' }}>Driver</span>
                                <p style={{ fontWeight: 600, margin: 0 }}>{driver?.name || '—'}</p>
                              </div>
                              <div>
                                <span style={{ color: '#888' }}>Truck</span>
                                <p style={{ fontWeight: 600, margin: 0 }}>
                                  {load.truck_id ? `#${trucks.find(t => t.id === load.truck_id)?.unit_number || '—'}` : '—'}
                                </p>
                              </div>
                              <div>
                                <span style={{ color: '#888' }}>Rate</span>
                                <p style={{ fontWeight: 600, margin: 0 }}>${load.total_rate.toLocaleString()}</p>
                              </div>
                              <div>
                                <span style={{ color: '#888' }}>RPM</span>
                                <p style={{ fontWeight: 600, margin: 0 }}>
                                  {load.miles && load.miles > 0 ? `$${(load.total_rate / load.miles).toFixed(2)}` : 'N/A'}
                                </p>
                              </div>
                              <div>
                                <span style={{ color: '#888' }}>Miles</span>
                                <p style={{ fontWeight: 600, margin: 0 }}>{load.miles ? load.miles.toLocaleString() : 'N/A'}</p>
                              </div>
                            </div>
                            <div style={{ borderTop: '1px solid #e5e5e5', marginTop: 8, paddingTop: 8, fontSize: 12 }}>
                              <div style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
                                <span style={{ color: '#16a34a', fontWeight: 700 }}>P</span>
                                <div>
                                  <p style={{ fontWeight: 600, margin: 0 }}>{formatCityState(load.origin)}</p>
                                  <p style={{ color: '#888', margin: 0 }}>{load.pickup_date || '—'}</p>
                                </div>
                              </div>
                              <div style={{ display: 'flex', gap: 6 }}>
                                <span style={{ color: '#dc2626', fontWeight: 700 }}>D</span>
                                <div>
                                  <p style={{ fontWeight: 600, margin: 0 }}>{formatCityState(load.destination)}</p>
                                  <p style={{ color: '#888', margin: 0 }}>{load.delivery_date || '—'}</p>
                                </div>
                              </div>
                            </div>
                          </div>
                        </Popup>
                      </Polyline>
                    )}
                    {/* Empty miles */}
                    {deadheads[load.id] && (
                      <>
                        <Polyline
                          positions={deadheads[load.id].route}
                          pathOptions={{ color: 'hsl(38,92%,50%)', weight: 3, dashArray: '8 6', opacity: isSelected ? 0.9 : 0.6 }}
                        />
                        <Marker position={deadheads[load.id].coords} icon={emptyOriginIcon}>
                          <Popup>
                            <div className="text-xs">
                              <strong>Empty Miles Origin</strong><br />
                              {deadheads[load.id].origin}
                              {load.empty_miles ? <><br />{Number(load.empty_miles).toLocaleString()} mi</> : null}
                            </div>
                          </Popup>
                        </Marker>
                      </>
                    )}
                    {/* Stop markers */}
                    {load.stops.filter(s => s.lat && s.lng).map(stop => (
                      <Marker
                        key={stop.id}
                        position={[stop.lat!, stop.lng!]}
                        icon={stop.stop_type === 'pickup' ? pickupIcon : deliveryIcon}
                      >
                        {driver && stop.stop_type === 'pickup' && (
                          <LeafletTooltip direction="top" offset={[0, -10]} permanent className="driver-name-tooltip">
                            <span style={{ fontSize: '11px', fontWeight: 600 }}>{driver.name}</span>
                          </LeafletTooltip>
                        )}
                        <Popup>
                          <div className="text-xs">
                            <strong>{load.reference_number}</strong>
                            <br />
                            {stop.stop_type === 'pickup' ? '≡ƒôª Pickup' : '≡ƒôì Delivery'}
                            <br />
                            {stop.address}
                            {driver && <><br />Driver: {driver.name}</>}
                          </div>
                        </Popup>
                      </Marker>
                    ))}
                  </div>
                );
              })}
              {/* Driver live location markers — filtered by dispatcher scope (rol o dropdown) */}
              {driverLocations
                .filter(loc => !scopedDriverIds || scopedDriverIds.has(loc.driver_id))
                .map(loc => {
                const driver = drivers.find(d => d.id === loc.driver_id);
                // Drivers inactivos o ubicaciones de hace más de 24 h no se muestran
                if (!driver || driver.status === 'inactive') return null;
                const age = nowTick - new Date(loc.updated_at).getTime();
                if (age > MAX_LOCATION_AGE_MS) return null;
                const live = age <= LIVE_LOCATION_MS;
                const fromEld = (loc as any).source === 'eld';
                const eldTime = new Date(loc.updated_at).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
                return (
                  <Marker
                    key={`loc-${loc.driver_id}-${live ? 'live' : 'stale'}`}
                    position={[loc.lat, loc.lng]}
                    icon={createTruckIcon(loc.heading, live)}
                    ref={(m: any) => { if (m) driverMarkerRefs.current[loc.driver_id] = m; }}
                    eventHandlers={{ click: () => focusDriver(loc.driver_id, 'map') }}
                  >
                    <LeafletTooltip direction="top" offset={[0, -18]} permanent className="driver-name-tooltip">
                      <span style={{ fontSize: '11px', fontWeight: 600, color: live ? undefined : '#6b7280' }}>
                        {driver.name}{fromEld ? ` · ELD ${eldTime}` : live ? '' : ` · ${formatAge(age)}`}
                      </span>
                    </LeafletTooltip>
                    <Popup>
                      {(() => {
                        // Mismo formato que el mapa del detalle de la carga
                        const nStop = etaStopByDriver[driver.id] ?? null;
                        const nEta = nStop ? autoEtaByDriver[driver.id] : undefined;
                        const showEta = nEta && nEta.stopId === nStop?.id;
                        return (
                          <div style={{ textAlign: 'center' }}>
                            <b style={{ color: fromEld ? '#0b57d0' : live ? 'hsl(142,70%,40%)' : 'hsl(30,80%,50%)' }}>
                              {fromEld ? `🚚 ELD · ${eldTime}` : live ? '🛰 GPS Live' : '📍 Last Known'}
                            </b>
                            <br />{driver.name}
                            {live && loc.speed != null && <><br />{Math.round(loc.speed * 2.237)} mph</>}
                            {showEta && nStop && (
                              <>
                                <br /><b>{Math.round(nEta!.miles).toLocaleString()} mi</b> to {nStop.stop_type === 'pickup' ? 'Pickup' : 'Delivery'}
                                <br /><small>{extractCityState(nStop.address || '')}</small>
                                {nEta!.eta && (
                                  <>
                                    <br />
                                    <span
                                      style={{
                                        display: 'inline-block', marginTop: 2, padding: '1px 8px', borderRadius: 999, fontWeight: 500,
                                        ...(nEta!.eta.late ? { background: '#fce8e6', color: '#c5221f' } : nEta!.eta.late === false ? { background: '#e6f4ea', color: '#137333' } : { background: '#f0f4f9', color: '#1f1f1f' }),
                                      }}
                                    >
                                      ETA {nEta!.eta.label}{nEta!.eta.late ? ' · tarde' : nEta!.eta.late === false ? ' · a tiempo' : ''}
                                    </span>
                                  </>
                                )}
                              </>
                            )}
                            <br /><small>{age < 60_000 ? `${Math.max(0, Math.round(age / 1000))}s ago` : age < 3600_000 ? `${Math.round(age / 60000)}m ago` : `${Math.round(age / 3600_000)}h ago`}</small>
                          </div>
                        );
                      })()}
                    </Popup>
                  </Marker>
                );
              })}
              {/* Manual location markers for available drivers */}
              {availableDrivers.filter(d => (d as any).manual_location_lat && (d as any).manual_location_lng).map(driver => (
                <Marker
                  key={`manual-${driver.id}`}
                  position={[(driver as any).manual_location_lat, (driver as any).manual_location_lng]}
                  icon={manualLocationIcon}
                  eventHandlers={{ click: () => focusDriver(driver.id, 'map') }}
                >
                  <LeafletTooltip direction="top" offset={[0, -16]} permanent className="driver-name-tooltip">
                    <span style={{ fontSize: '11px', fontWeight: 600 }}>{driver.name}</span>
                  </LeafletTooltip>
                  <Popup>
                    <div className="text-xs">
                      <strong>{driver.name}</strong>
                      <br />📍 Manual Location
                      <br /><span className="text-muted-foreground">{(driver as any).manual_location_address}</span>
                    </div>
                  </Popup>
                </Marker>
              ))}
            </MapContainer>
          </div>
        </Card>

        {/* Drivers Load Timeline — debajo del mapa, misma columna */}
        <div className="card-3d-strong-wrap lg:col-span-3 lg:col-start-3 self-start">
          <DriversTimelineCard
            loads={scopedAllLoads}
            drivers={scopedDriverIds ? drivers.filter(d => scopedDriverIds.has(d.id)) : drivers}
            trucks={trucks}
            locations={locByDriver}
            stops={allStops}
            deadheads={deadheads}
          />
        </div>
      </div>

      {/* Selected Load Detail */}
      {selectedLoad && (
        <Card className="card-3d animate-fade-in rounded-3xl border-[#e3e3e3] dark:border-border shadow-none">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-[15px] font-medium text-[#1f1f1f] dark:text-foreground flex items-center gap-2">
                <Eye className="h-4 w-4 text-[#0b57d0] dark:text-blue-300" />
                Load Details — {selectedLoad.reference_number}
              </CardTitle>
              <div className="flex items-center gap-2">
                <TrackingLinkButton load={selectedLoad} className="whitespace-nowrap uppercase" />
                <StatusBadge status={selectedLoad.status} />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
              <div>
                <p className="text-muted-foreground text-xs">Broker/Client</p>
                <p className="font-medium">{selectedLoad.broker_client || '—'}</p>
              </div>
              <div>
                <p className="text-muted-foreground text-xs">Driver</p>
                <p className="font-medium">{drivers.find(d => d.id === selectedLoad.driver_id)?.name || '—'}</p>
              </div>
              <div>
                <p className="text-muted-foreground text-xs">Truck</p>
                <p className="font-medium">{trucks.find(t => t.id === selectedLoad.truck_id)?.unit_number || '—'}</p>
              </div>
              <div>
                <p className="text-muted-foreground text-xs">Total Rate</p>
                <p className="font-medium">${selectedLoad.total_rate.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-muted-foreground text-xs">Pickup Date</p>
                <p className="font-medium">{selectedLoad.pickup_date ? format(parseISO(selectedLoad.pickup_date), 'MMM dd, yyyy') : '—'}</p>
              </div>
              <div>
                <p className="text-muted-foreground text-xs">Delivery Date</p>
                <p className="font-medium">{selectedLoad.delivery_date ? format(parseISO(selectedLoad.delivery_date), 'MMM dd, yyyy') : '—'}</p>
              </div>
              <div>
                <p className="text-muted-foreground text-xs">Miles</p>
                <p className="font-medium">{selectedLoad.miles > 0 ? `${selectedLoad.miles} mi` : '—'}</p>
              </div>
              <div>
                <p className="text-muted-foreground text-xs">Cargo Type</p>
                <p className="font-medium">{selectedLoad.cargo_type || '—'}</p>
              </div>
            </div>

            {/* Stops timeline */}
            {selectedLoad.stops.length > 0 && (
              <div className="mt-4 pt-4 border-t">
                <p className="text-xs font-semibold mb-2 text-muted-foreground">Route Stops</p>
                <div className="space-y-2">
                  {selectedLoad.stops.map((stop, i) => (
                    <div key={stop.id} className="flex items-start gap-3">
                      <div className="flex flex-col items-center">
                        <div className={`w-3 h-3 rounded-full ${stop.stop_type === 'pickup' ? 'bg-[#5ee14c]' : 'bg-destructive'}`} />
                        {i < selectedLoad.stops.length - 1 && <div className="w-px h-6 bg-border" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium">{stop.stop_type === 'pickup' ? 'Pickup' : 'Delivery'}</p>
                        <p className="text-xs text-muted-foreground truncate">{stop.address}</p>
                        {stop.distance_from_prev != null && stop.distance_from_prev > 0 && (
                          <p className="text-[10px] text-muted-foreground">{stop.distance_from_prev.toFixed(1)} mi from prev</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      {/* Manual Location Dialog */}
      <Dialog open={!!editLocationDriver} onOpenChange={(open) => { if (!open) { setEditLocationDriver(null); setLocationInput(''); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MapPin className="h-4 w-4" />
              Set Driver Location
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Enter a city, state or full address. This will be used as the starting point for empty miles calculation on the next assigned load.</p>
            <Input
              placeholder="e.g. Dallas, TX"
              value={locationInput}
              onChange={(e) => setLocationInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSaveManualLocation()}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setEditLocationDriver(null); setLocationInput(''); }}>Cancel</Button>
            <Button onClick={handleSaveManualLocation} disabled={savingLocation || !locationInput.trim()}>
              {savingLocation && <Loader2 className="h-4 w-4 animate-spin" />}
              Save Location
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Se llama como función: como <LoadDetailModal /> se re-montaba en cada refresco de la página y parpadeaba */}
    </div>
  );
};

export default Tracking;
