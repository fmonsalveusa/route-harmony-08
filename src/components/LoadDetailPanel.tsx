import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { TrackHistoryPanel, drawTrail, loadHistoryRange, type Trail } from '@/components/tracking/TrackHistory';
import { TrackingLinkButton } from '@/components/TrackingLinkButton';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { useQueryClient } from '@tanstack/react-query';
import { formatDate } from '@/lib/dateUtils';
import { MapPin, Calendar, Weight, DollarSign, User, Truck, Route, Navigation, FileText, Download, ExternalLink, Pencil, Loader2, Copy, Check, Building2, Plus, Upload, Mail } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import type { DbLoad } from '@/hooks/useLoads';
import type { DbDriver } from '@/hooks/useDrivers';
import type { DbTruck } from '@/hooks/useTrucks';
import type { DbDispatcher } from '@/hooks/useDispatchers';
import type { Company } from '@/hooks/useCompanies';
import { useLoadStops } from '@/hooks/useLoadStops';
import { supabase } from '@/integrations/supabase/client';
import { PodUploadSection } from '@/components/PodUploadSection';
import { LoadAdjustmentsSection } from '@/components/LoadAdjustmentsSection';
import { LoadProfitSection } from '@/components/LoadProfitSection';
import { BrokerEmailSection } from '@/components/BrokerEmailSection';
import { RcSignedSection } from '@/components/RcSignedSection';
import { DetentionSection } from '@/components/DetentionSection';
import { PdfViewerDialog } from '@/components/PdfViewerDialog';
import { getLoadRoute } from '@/lib/loadRoute';
import { PickupPicturesSection } from '@/components/PickupPicturesSection';
import { BolFormDialog } from '@/components/BolFormDialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { usePodDocuments } from '@/hooks/usePodDocuments';
import { StopDocumentGroup } from '@/components/StopDocumentGroup';
import { StopPhotoGrid } from '@/components/StopPhotoGrid';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { useToast } from '@/hooks/use-toast';
import { useBrokerScores } from '@/hooks/useBrokerScores';
import 'leaflet/dist/leaflet.css';

// Mapbox — configuración centralizada en src/lib/mapConfig.ts
import { stopEta } from '@/lib/stopEta';
import { MAPBOX_TOKEN, mapboxGeocode, mapboxRouteWithLegs, mapboxDrivingDistance, mapboxDrivingEta, mapboxRoute as _mapboxRoute, MAPBOX_TILE_URL, MAPBOX_TILE_OPTIONS } from '@/lib/mapConfig';

// In-memory geocode cache para evitar llamadas repetidas a Mapbox
const geocodeCache = new Map<string, [number, number] | null>();

async function geocode(place: string): Promise<[number, number] | null> {
  const cacheKey = place.trim().toLowerCase();
  if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey)!;
  const result = await mapboxGeocode(place);
  geocodeCache.set(cacheKey, result);
  if (result) console.log(`[MAP] Geocoded "${place}"`);
  else console.warn(`[MAP] Failed to geocode: "${place}"`);
  return result;
}

// Alias locales que delegan en mapConfig.ts
interface RouteWithLegs {
  geometry: [number, number][];
  legDistancesMiles: number[];
  totalDistanceMiles: number;
}
const drivingRouteWithLegs = mapboxRouteWithLegs;
const drivingDistance = mapboxDrivingDistance;
async function drivingRoute(coords: [number, number][]): Promise<[number, number][] | null> {
  return _mapboxRoute(coords);
}

function normalizeRouteGeometry(input: unknown): [number, number][] | null {
  if (!Array.isArray(input)) return null;
  const normalized = input
    .map((point) => {
      if (!Array.isArray(point) || point.length < 2) return null;
      const lat = Number(point[0]);
      const lng = Number(point[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
      return [lat, lng] as [number, number];
    })
    .filter((point): point is [number, number] => point !== null);

  return normalized.length >= 2 ? normalized : null;
}

function haversineMiles(a: [number, number], b: [number, number]) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const earthRadiusMiles = 3958.7613;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);

  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);

  return 2 * earthRadiusMiles * Math.asin(Math.sqrt(h));
}

function estimateMilesFromGeometry(geometry: [number, number][] | null | undefined) {
  if (!geometry || geometry.length < 2) return 0;

  let total = 0;
  for (let i = 1; i < geometry.length; i++) {
    total += haversineMiles(geometry[i - 1], geometry[i]);
  }

  return total;
}

interface ResolvedStop {
  type: 'pickup' | 'delivery';
  address: string;
  coords: [number, number] | null;
  distanceFromPrev?: number;
}

interface LoadDetailPanelProps {
  load: DbLoad & { route_geometry?: [number, number][] | null };
  drivers: DbDriver[];
  trucks: DbTruck[];
  dispatchers: DbDispatcher[];
  companies: Company[];
  rcRefreshKey?: number;
  onMilesCalculated?: (loadId: string, miles: number, routeGeometry?: [number, number][]) => void;
  onLoadDataUpdated?: () => void;
}

function CopyStopButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      onClick={handleCopy}
      className="flex-shrink-0 p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
      title="Copiar dirección"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

function CopyLoadInfoButton({ load, totalMiles, emptyMiles, rpm, driver, dispatcher }: {
  load: DbLoad; totalMiles: number; emptyMiles: number; rpm: number;
  driver?: { name: string } | undefined; dispatcher?: { name: string } | undefined;
}) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    const lines = [
      `Broker: ${load.broker_client || '—'}`,
      `Pickup: ${formatDate(load.pickup_date)}`,
      `Delivery: ${formatDate(load.delivery_date)}`,
      `Weight: ${load.weight ? `${load.weight.toLocaleString()} lbs` : '—'}`,
      `Empty Miles: ${emptyMiles > 0 ? emptyMiles.toLocaleString() : '—'}`,
      `Loaded Miles: ${totalMiles > 0 ? totalMiles.toLocaleString() : '—'}`,
      `Rate: $${Number(load.total_rate).toLocaleString()}`,
      `RPM: $${rpm > 0 ? rpm.toFixed(2) : '—'}`,
    ];
    navigator.clipboard.writeText(lines.join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button onClick={handleCopy} className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium bg-info/10 text-info hover:bg-info/20 transition-colors" title="Copy load info">
      {copied ? <><Check className="h-4 w-4" /> Copied</> : <><Copy className="h-4 w-4" /> Copy</>}
    </button>
  );
}

function BrokerScoreRow({ brokerName, hideLabel }: { brokerName: string | null | undefined; hideLabel?: boolean }) {
  const { getScoreForBroker, upsertScore } = useBrokerScores();
  const [adding, setAdding] = useState(false);
  const [letterInput, setLetterInput] = useState('');
  const [daysInput, setDaysInput] = useState('');

  const existing = getScoreForBroker(brokerName);

  const letterColor = (letter: string) => {
    const l = letter.toUpperCase();
    if (['A', 'B', 'C'].includes(l)) return { bg: 'bg-green-600', text: 'text-white' };
    if (l === 'D') return { bg: 'bg-amber-500', text: 'text-white' };
    return { bg: 'bg-red-600', text: 'text-white' };
  };

  const handleSave = () => {
    if (!brokerName || !letterInput.trim()) return;
    const letter = letterInput.trim().toUpperCase();
    if (!/^[A-FN]$/.test(letter)) return;
    const scoreNum = { A: 95, B: 85, C: 75, D: 55, E: 30, F: 10 }[letter] ?? 50;
    upsertScore.mutate({
      broker_name: brokerName.trim(),
      score: scoreNum,
      days_to_pay: daysInput ? parseInt(daysInput) : undefined,
      rating: letter,
    }, {
      onSuccess: () => {
        setAdding(false); setLetterInput(''); setDaysInput('');
      },
    });
  };

  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap">
        {!hideLabel && <span className="font-medium">{brokerName || '—'}</span>}
        {existing?.mc_number && (
          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#266aad]/10 text-[#266aad] border border-[#266aad]/20">
            MC# {existing.mc_number}
          </span>
        )}
        {existing?.rating && (() => {
          const l = existing.rating.toUpperCase();
          const colors = letterColor(l);
          const isFactorable = ['A', 'B', 'C'].includes(l);
          return (
            <span className="inline-flex items-center gap-0.5">
              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wider bg-muted text-muted-foreground border">RTS</span>
              <span className={`px-2 py-0.5 rounded text-xs font-black ${colors.bg} ${colors.text}`}>
                {l}
              </span>
              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${isFactorable ? 'bg-green-600 text-white' : 'bg-red-600 text-white'}`}>
                {isFactorable ? 'FACTORING' : 'COBRO DIRECTO'}
              </span>
            </span>
          );
        })()}
        {!existing && brokerName && !adding && (
          <button onClick={() => setAdding(true)} className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors" title="Agregar RTS Score">
            <Plus className="h-3 w-3" /> RTS
          </button>
        )}
        {existing && (
          <button onClick={() => { setAdding(true); setLetterInput(existing.rating ?? ''); setDaysInput(String(existing.days_to_pay ?? '')); }} className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[11px] font-medium text-[#0b57d0] hover:bg-[#e8f0fe] dark:text-blue-300" title="Editar RTS Score">
            <Pencil className="h-3 w-3" /> Editar
          </button>
        )}
      </div>
      {adding && (
        <div className="flex items-center gap-2 mt-1.5">
          <select value={letterInput} onChange={(e) => setLetterInput(e.target.value)} className="h-7 w-20 text-xs rounded-md border border-input bg-card px-2">
            <option value="">Score</option>
            {['A', 'B', 'C', 'D', 'N', 'E', 'F'].map(l => (<option key={l} value={l}>{l}</option>))}
          </select>
          <Input placeholder="Días pago" type="number" min={0} value={daysInput} onChange={(e) => setDaysInput(e.target.value)} className="h-7 w-20 text-xs" />
          <Button size="sm" className="h-7 text-xs" onClick={handleSave} disabled={upsertScore.isPending || !letterInput}>
            {upsertScore.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Guardar'}
          </Button>
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setAdding(false)}>✕</Button>
        </div>
      )}
    </div>
  );
}

/** Marca de detention de la parada: pone 5DETENTION en el hilo y resalta la carga en la lista */
function StopDetentionToggle({ stopId, initial }: { stopId: string; initial: boolean }) {
  const [on, setOn] = useState(initial);
  const { toast: notify } = useToast();
  const queryClient = useQueryClient();

  useEffect(() => { setOn(initial); }, [initial, stopId]);

  const toggle = async (value: boolean) => {
    setOn(value);
    const { error } = await supabase.from('load_stops' as any).update({ has_detention: value } as any).eq('id', stopId);
    if (error) {
      setOn(!value);
      notify({ title: 'No se pudo guardar', description: error.message, variant: 'destructive' });
      return;
    }
    queryClient.invalidateQueries({ queryKey: ['loads'] });
    queryClient.invalidateQueries({ queryKey: ['load_stops'] });
    notify({ title: value ? 'Detention marcado en esta parada' : 'Detention quitado' });
  };

  return (
    <label className={`flex items-center gap-1.5 text-xs cursor-pointer ${on ? 'text-amber-700 font-medium' : 'text-muted-foreground'}`}>
      <Switch checked={on} onCheckedChange={toggle} className="scale-75" />
      Detention
    </label>
  );
}

function StopPhotoSection({ loadId, stopId, isFirst, stopType, loadReference, hasDetention, hideBrokerEmail }: { loadId: string; stopId: string; isFirst?: boolean; stopType?: string; loadReference?: string; hasDetention?: boolean; hideBrokerEmail?: boolean }) {
  const { pods, uploading, uploadPod, deletePod, downloadPod, resolvePodUrl } = usePodDocuments(loadId);
  const stopPods = pods.filter(p =>
    p.stop_id === stopId || (isFirst && p.stop_id === null)
  );

  const images = stopPods.filter(p => p.file_type === 'image');
  const docs = stopPods.filter(p => p.file_type !== 'image');
  const docLabel = stopType === 'pickup' ? 'BOL' : 'POD';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewName, setPreviewName] = useState<string>('');
  const [previewType, setPreviewType] = useState<string>('');
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [sendingBroker, setSendingBroker] = useState(false);
  const { toast: notify } = useToast();

  // Manda al broker las fotos y el BOL/POD de esta parada, dentro del hilo de la carga
  const handleSendBroker = async () => {
    if (stopPods.length === 0) {
      notify({ title: 'La parada no tiene fotos ni documentos', variant: 'destructive' });
      return;
    }
    setSendingBroker(true);
    try {
      const { data, error } = await supabase.functions.invoke('broker-email', {
        body: { action: 'send_stop', load_id: loadId, stop_id: stopId },
      });
      if (error || data?.error) throw new Error(data?.error || error?.message);
      const result = data?.result ?? {};
      if (result.status === 'sent') notify({ title: 'Email enviado al broker' });
      else if (result.status === 'waiting_thread') notify({ title: 'Falta enlazar el hilo de Gmail', description: 'Elígelo en "Email al broker" y se manda solo.', variant: 'destructive' });
      else notify({ title: 'No se envió', description: result.error || result.skipped || 'Revisa la sección "Email al broker"', variant: 'destructive' });
    } catch (e: any) {
      notify({ title: 'No se pudo enviar', description: e.message, variant: 'destructive' });
    } finally {
      setSendingBroker(false);
    }
  };

  const handleOpen = async (doc: any) => {
    setLoadingPreview(true);
    setPreviewName(doc.file_name || 'Documento');
    setPreviewType(doc.file_type || '');
    try {
      const url = await resolvePodUrl(doc);
      setPreviewUrl(url || null);
    } catch {
      setPreviewUrl(null);
    } finally {
      setLoadingPreview(false);
    }
  };

  return (
    <>
      <div className="mt-2 space-y-3">
        {/* Grilla de fotos con tiles etiquetados y zoom */}
        <StopPhotoGrid
          photos={images}
          stopType={(stopType as 'pickup' | 'delivery') || 'pickup'}
          loadReference={loadReference || ''}
          resolveUrl={resolvePodUrl}
          onUpload={async (file) => { await uploadPod(file, stopId); }}
          onDelete={async (id) => { await deletePod(id); }}
          uploading={uploading}
          onSavePdf={async (file) => { await uploadPod(file, stopId, (stopType as 'pickup' | 'delivery') || 'pickup'); }}
        />

        {/* BOL / POD — se mantiene como estaba */}
        {docs.length > 0 && (
          <StopDocumentGroup
            label={docLabel}
            docs={docs}
            onOpen={handleOpen}
            onDownload={downloadPod}
            onDelete={deletePod}
          />
        )}

        {/* Botón para subir BOL/POD (documentos, no fotos) */}
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="gap-1.5 text-xs h-7"
            type="button"
          >
            {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
            {uploading ? 'Subiendo...' : 'Subir foto/doc'}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.pdf"
            className="hidden"
            onChange={e => {
              const file = e.target.files?.[0];
              if (file) uploadPod(file, stopId);
              e.target.value = '';
            }}
          />

          {!hideBrokerEmail && (
          <Button
            size="sm"
            onClick={handleSendBroker}
            disabled={sendingBroker || stopPods.length === 0}
            className="gap-1.5 text-xs h-7 bg-emerald-600 hover:bg-emerald-700 text-white border-0 [&_svg]:text-white"
            type="button"
            title="Responde en el hilo de Gmail de la carga con las fotos y el BOL/POD de esta parada"
          >
            {sendingBroker ? <Loader2 className="h-3 w-3 animate-spin" /> : <Mail className="h-3 w-3" />}
            {sendingBroker ? 'Enviando...' : `Enviar ${stopType === 'pickup' ? 'pickup' : 'entrega'} al broker`}
          </Button>
          )}

          <StopDetentionToggle stopId={stopId} initial={Boolean(hasDetention)} />
        </div>
      </div>

      {/* Visor inline para BOL/POD */}
      <Dialog open={!!previewUrl || loadingPreview} onOpenChange={(open) => { if (!open) { setPreviewUrl(null); setPreviewName(''); } }}>
        <DialogContent className="max-w-3xl rounded-[28px] border-0 bg-[#f8fafd] dark:bg-background [&_label]:text-xs [&_label]:font-medium [&_label]:text-[#444746] dark:[&_label]:text-muted-foreground [&_input:not([type=checkbox]):not([type=radio]):not([type=file])]:rounded-lg [&_input]:shadow-none [&_input:not([type=checkbox]):not([type=radio])]:bg-white dark:[&_input]:bg-card [&_input]:border-[#c4c7c5] dark:[&_input]:border-border [&_input:focus-visible]:ring-1 [&_input:focus-visible]:ring-[#0b57d0] [&_input:focus-visible]:border-[#0b57d0] [&_button[role=combobox]]:rounded-lg [&_button[role=combobox]]:shadow-none [&_button[role=combobox]]:bg-white dark:[&_button[role=combobox]]:bg-card [&_button[role=combobox]]:border-[#c4c7c5] dark:[&_button[role=combobox]]:border-border [&_textarea]:rounded-lg [&_textarea]:shadow-none [&_textarea]:bg-white dark:[&_textarea]:bg-card [&_textarea]:border-[#c4c7c5]">
          <DialogHeader>
            <DialogTitle className="text-[22px] leading-7 font-normal text-[#1f1f1f] dark:text-foreground">{previewName}</DialogTitle>
          </DialogHeader>
          {loadingPreview ? (
            <div className="flex justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : previewUrl && (
            <div className="flex justify-center">
              {previewUrl.toLowerCase().includes('.pdf') || previewName.toLowerCase().endsWith('.pdf') || previewType === 'pdf' ? (
                <iframe src={previewUrl} className="w-full h-[70vh] rounded border" title={previewName} />
              ) : (
                <img src={previewUrl} alt={previewName} className="max-w-full max-h-[70vh] object-contain rounded" />
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => { setPreviewUrl(null); setPreviewName(''); }}>Cerrar</Button>
            {previewUrl && (
              <Button onClick={async () => {
                if (Capacitor.isNativePlatform()) {
                  await Browser.open({ url: previewUrl });
                } else {
                  window.open(previewUrl, '_blank', 'noopener,noreferrer');
                }
              }}>
                <ExternalLink className="h-4 w-4 mr-2" /> Abrir en nueva pestaña
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export const LoadDetailPanel = ({ load, drivers, trucks, dispatchers, companies, rcRefreshKey = 0, onMilesCalculated, onLoadDataUpdated }: LoadDetailPanelProps) => {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<any>(null);
  const persistedRef = useRef(false);
  const [resolvedStops, setResolvedStops] = useState<ResolvedStop[]>([]);
  const [routeMiles, setTotalMiles] = useState<number>(Number(load.miles) || 0);
  // TONU: la carga no se movió → millas cargadas en 0 (la ruta igual se dibuja)
  const totalMiles = load.status === 'tonu' ? 0 : routeMiles;
  const [emptyMiles, setEmptyMiles] = useState<number>(Number((load as any).empty_miles) || 0);
  const [emptyMilesOrigin, setEmptyMilesOrigin] = useState<string | null>((load as any).empty_miles_origin || null);
  const [editingEmptyOrigin, setEditingEmptyOrigin] = useState(false);
  const [customOriginInput, setCustomOriginInput] = useState('');
  const [recalculating, setRecalculating] = useState(false);
  const [bolDialogOpen, setBolDialogOpen] = useState(false);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { role, isMasterAdmin } = useAuth();
  const canSeeGrossRate = role === 'admin' || role === 'accounting' || isMasterAdmin;
  const { stops: dbStops, loading: stopsLoading, updateStopGeodata } = useLoadStops(load.id);
  // Para el globo del camión en el mapa: la siguiente parada sin llegada marcada
  const stopsRef = useRef(dbStops);
  stopsRef.current = dbStops;
  const [mapReady, setMapReady] = useState(false);
  const [gpsStatus, setGpsStatus] = useState<'active' | 'stale' | 'none'>('none');
  const [cachedRouteGeometry, setCachedRouteGeometry] = useState<[number, number][] | null>(null);
  const [routeGeometryLoading, setRouteGeometryLoading] = useState(false);
  const routeFetchKeyRef = useRef<string | null>(null);

  // RC Original fields — fetched from Storage JSON (bypasses PostgREST schema cache completely)
  const [rcGrossRate, setRcGrossRate] = useState<number | null>(null);
  const [rcOriginalUrl, setRcOriginalUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!canSeeGrossRate) return;
    setRcGrossRate(null);
    setRcOriginalUrl(null);
    supabase.storage
      .from('driver-documents')
      .download(`rc_metadata/${load.id}.json`)
      .then(({ data: metaBlob, error }) => {
        if (error || !metaBlob) {
          // No metadata file yet — RC data not saved yet, not an error
          return;
        }
        metaBlob.text().then(text => {
          try {
            const meta = JSON.parse(text);
            setRcGrossRate(meta.gross_rate ?? null);
            setRcOriginalUrl(meta.rc_original_url ?? null);
            console.log('RC metadata loaded — gross_rate:', meta.gross_rate);
          } catch {
            // JSON parse error — ignore silently
          }
        });
      });
  }, [load.id, canSeeGrossRate, rcRefreshKey]);

  // Sync local state when load prop changes (after refetch)
  useEffect(() => {
    setEmptyMiles(Number((load as any).empty_miles) || 0);
    setEmptyMilesOrigin((load as any).empty_miles_origin || null);
    setTotalMiles(Number(load.miles) || 0);
  }, [load.id, (load as any).empty_miles, (load as any).empty_miles_origin, load.miles]);

  // Fetch fresh route/miles data for the expanded detail row so it doesn't depend on the list cache
  useEffect(() => {
    let active = true;
    const requestKey = `${load.id}:${Date.now()}`;
    routeFetchKeyRef.current = requestKey;
    setCachedRouteGeometry(null);
    setRouteGeometryLoading(true);

    (async () => {
      const [{ data, error }, routeGeometry] = await Promise.all([
        supabase
          .from('loads')
          .select('miles, empty_miles, empty_miles_origin')
          .eq('id', load.id)
          .maybeSingle(),
        getLoadRoute(load.id),
      ]);

      if (!active || routeFetchKeyRef.current !== requestKey) return;

      if (error) {
        console.error('[MAP] Error fetching route/miles data:', error);
        setCachedRouteGeometry(null);
      } else {
        const normalizedGeometry = normalizeRouteGeometry(routeGeometry ?? null);
        const freshMiles = Math.round(Number(data?.miles) || 0);
        const freshEmptyMiles = Math.round(Number(data?.empty_miles) || 0);
        const derivedMiles = Math.round(estimateMilesFromGeometry(normalizedGeometry));

        setCachedRouteGeometry(normalizedGeometry);

        if (freshMiles > 0) setTotalMiles(freshMiles);
        else if (derivedMiles > 0) setTotalMiles(derivedMiles);

        if (freshEmptyMiles > 0 || data?.empty_miles === 0) setEmptyMiles(freshEmptyMiles);
        if (typeof data?.empty_miles_origin === 'string' || data?.empty_miles_origin === null) {
          setEmptyMilesOrigin(data?.empty_miles_origin ?? null);
        }
      }
      setRouteGeometryLoading(false);
    })();

    return () => {
      active = false;
    };
  }, [load.id]);

  const driver = drivers.find(d => d.id === load.driver_id);
  // Dispatch Service queda fuera de los avisos por email al broker
  const isDispatchService = (driver as any)?.service_type === 'dispatch_service'
    || (load as any).service_type === 'dispatch_service';
  const dispatcher = dispatchers.find(d => d.id === load.dispatcher_id);
  const truck = trucks.find(t => t.id === load.truck_id);
  const rpm = totalMiles > 0 ? Number(load.total_rate) / totalMiles : 0;
  const truckType = (truck?.truck_type || '').toLowerCase();
  const isHotshot = truckType.includes('hotshot');
  const rpmColorClass = rpm <= 0 ? 'text-muted-foreground' : isHotshot
    ? (rpm >= 1.90 ? 'text-green-600' : rpm >= 1.60 ? 'text-amber-500' : 'text-red-600')
    : (rpm >= 1.70 ? 'text-green-600' : rpm >= 1.40 ? 'text-amber-500' : 'text-red-600');

  const handleRecalculateEmptyMiles = async () => {
    const trimmed = customOriginInput.trim();
    if (!trimmed) return;

    setRecalculating(true);
    try {
      const newCoords = await geocode(trimmed);
      if (!newCoords) {
        toast({ title: 'Error', description: 'No se pudo geocodificar la dirección ingresada', variant: 'destructive' });
        setRecalculating(false);
        return;
      }

      const firstPickup = resolvedStops.find(s => s.type === 'pickup' && s.coords);
      if (!firstPickup?.coords) {
        toast({ title: 'Error', description: 'No se encontró el primer pickup con coordenadas', variant: 'destructive' });
        setRecalculating(false);
        return;
      }

      const dist = await drivingDistance(newCoords[0], newCoords[1], firstPickup.coords[0], firstPickup.coords[1]);
      if (dist === null) {
        toast({ title: 'Error', description: 'No se pudo calcular la distancia', variant: 'destructive' });
        setRecalculating(false);
        return;
      }

      const rounded = Math.round(dist);

      // Persist to database first
      console.log('Updating empty miles in DB:', { id: load.id, empty_miles: rounded, empty_miles_origin: trimmed });
      // empty_miles_manual: el origen lo puso alguien a mano; el cálculo automático no lo pisa
      const { error: updateError, data: updateData, count } = await supabase.from('loads').update({
        empty_miles: rounded,
        empty_miles_origin: trimmed,
        empty_miles_manual: true,
      } as any).eq('id', load.id).select();

      console.log('Update result:', { error: updateError, data: updateData, count });

      if (updateError) {
        console.error('Error updating empty miles:', updateError);
        toast({ title: 'Error', description: 'No se pudo guardar en la base de datos', variant: 'destructive' });
        setRecalculating(false);
        return;
      }

      if (!updateData || updateData.length === 0) {
        console.error('No rows updated - possible RLS issue');
        toast({ title: 'Error', description: 'No se pudo actualizar la carga (permisos)', variant: 'destructive' });
        setRecalculating(false);
        return;
      }

      // Update local state after successful DB save
      setEmptyMiles(rounded);
      setEmptyMilesOrigin(trimmed);
      // Invalidate React Query cache so parent gets fresh data
      await queryClient.invalidateQueries({ queryKey: ['loads'] });
      onLoadDataUpdated?.();

      // Redraw map with new empty miles origin
      if (mapInstanceRef.current) {
        const L = (await import('leaflet')).default;
        const map = mapInstanceRef.current;

        // Remove existing empty miles layers and redraw
        map.eachLayer((layer: any) => {
          if (layer._popup?.getContent()?.includes?.('Empty Miles Origin')) {
            map.removeLayer(layer);
          }
          if (layer.options?.color === 'hsl(38,92%,50%)') {
            map.removeLayer(layer);
          }
        });

        const deadheadIcon = L.divIcon({
          html: '<div style="background:hsl(38,92%,50%);color:white;border-radius:50%;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:10px;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.3)">E</div>',
          className: '', iconSize: [24, 24], iconAnchor: [12, 12],
        });
        L.marker(newCoords, { icon: deadheadIcon }).addTo(map).bindPopup(`<b>Empty Miles Origin</b><br/>${trimmed}`);

        const deadheadRoute = await drivingRoute([newCoords, firstPickup.coords]);
        if (deadheadRoute) {
          L.polyline(deadheadRoute, { color: 'hsl(38,92%,50%)', weight: 3, dashArray: '8 6', opacity: 0.8 }).addTo(map);
        } else {
          L.polyline([newCoords, firstPickup.coords], { color: 'hsl(38,92%,50%)', weight: 3, dashArray: '8 6', opacity: 0.8 }).addTo(map);
        }
      }

      setEditingEmptyOrigin(false);
      toast({ title: 'Empty miles actualizadas', description: `${rounded} mi desde ${trimmed}` });
    } catch (e) {
      console.error('Error recalculating empty miles:', e);
      toast({ title: 'Error', description: 'Error inesperado al recalcular', variant: 'destructive' });
    } finally {
      setRecalculating(false);
    }
  };

  const resolveDriverDocsUrl = async (url: string): Promise<string> => {
    if (!url) return '';
    let storagePath = url;

    // URL completa vieja → extraer la ruta interna
    const match = url.match(/\/storage\/v1\/object\/sign\/driver-documents\/([^?]+)/);
    if (match?.[1]) {
      storagePath = match[1];
    } else if (url.startsWith('http')) {
      return url; // URL externa que no es de nuestro bucket
    }
    // Si no era URL completa, ya es una ruta relativa → se usa directo

    try { storagePath = decodeURIComponent(storagePath); } catch {}

    // BLINDAJE: si el archivo no existe, createSignedUrl puede lanzar excepción.
    // La atrapamos para no romper el flujo; devolvemos la URL original.
    try {
      const { data, error } = await supabase.storage
        .from('driver-documents')
        .createSignedUrl(storagePath, 3600);
      if (!error && data?.signedUrl) return data.signedUrl;
    } catch (e) {
      console.warn('[resolveDriverDocsUrl] no se pudo firmar el PDF:', storagePath, e);
    }
    return url;
  };

  // Helper: abrir el PDF en Capacitor (Browser.open) o en el visor dentro del TMS (web).
  // Una pestaña nueva caería en el perfil de Chrome por defecto, no en la sesión del TMS.
  const [pdfViewer, setPdfViewer] = useState<{ url: string; title: string } | null>(null);
  const openUrl = async (url: string, title = 'Rate Confirmation') => {
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url });
    } else {
      setPdfViewer({ url, title });
    }
  };

  const openOriginalPdf = async () => {
    const url = await resolveDriverDocsUrl(load.pdf_url || '');
    if (url) await openUrl(url, `Rate Confirmation · #${load.reference_number}`);
  };

  const openRcOriginalPdf = async () => {
    const url = await resolveDriverDocsUrl(rcOriginalUrl || '');
    if (url) await openUrl(url, `RC Original · #${load.reference_number}`);
  };

  const downloadRcOriginalPdf = async () => {
    const url = await resolveDriverDocsUrl(rcOriginalUrl || '');
    if (!url) return;
    // En Capacitor no se puede descargar con anchor, abrimos en el navegador
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url });
      return;
    }
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `RC_Original_${load.reference_number}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    } catch (e) {
      console.error('Error downloading RC original PDF:', e);
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const downloadOriginalPdf = async () => {
    const url = await resolveDriverDocsUrl(load.pdf_url || '');
    if (!url) return;
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url });
      return;
    }
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `RC_${load.reference_number}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    } catch (e) {
      console.error('Error downloading original PDF:', e);
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };
  const normalizedLoadRouteGeometry = useMemo(
    () => normalizeRouteGeometry(load.route_geometry),
    [load.route_geometry]
  );
  const effectiveRouteGeometry = cachedRouteGeometry || normalizedLoadRouteGeometry;
  const hasCachedRoute = Boolean(effectiveRouteGeometry && effectiveRouteGeometry.length >= 2);

  const stopSignature = useMemo(
    () => dbStops
      .map((s) => `${s.id}|${s.stop_order}|${s.stop_type}|${s.address}|${s.lat ?? 'n'}|${s.lng ?? 'n'}|${s.distance_from_prev ?? 'n'}`)
      .join(','),
    [dbStops]
  );
  const routeSignature = useMemo(() => {
    if (!effectiveRouteGeometry || effectiveRouteGeometry.length < 2) return 'none';
    const first = effectiveRouteGeometry[0];
    const last = effectiveRouteGeometry[effectiveRouteGeometry.length - 1];
    return `${effectiveRouteGeometry.length}:${first[0]},${first[1]}:${last[0]},${last[1]}`;
  }, [effectiveRouteGeometry]);
  const derivedRouteMiles = useMemo(
    () => Math.round(estimateMilesFromGeometry(effectiveRouteGeometry)),
    [effectiveRouteGeometry]
  );

  useEffect(() => {
    if (totalMiles > 0) return;

    const stopMiles = dbStops.reduce((sum, stop, index) => {
      if (index === 0) return sum;
      return sum + Math.round(Number(stop.distance_from_prev) || 0);
    }, 0);

    const bestAvailableMiles = stopMiles > 0 ? stopMiles : derivedRouteMiles;
    if (bestAvailableMiles > 0) {
      setTotalMiles(bestAvailableMiles);
    }
  }, [dbStops, derivedRouteMiles, totalMiles]);

  // Check if all stops have cached geodata
  const allStopsCached = dbStops.length > 0 && dbStops.every(s => s.lat != null && s.lng != null);

  useEffect(() => {
    persistedRef.current = false;
    if (stopsLoading) return;
    // Don't wait for routeGeometryLoading - render immediately with what we have
    let cancelled = false;

    // Build stop info from db or fallback
    const stopSources = dbStops.length > 0
      ? dbStops.map(s => ({ id: s.id, type: s.stop_type as 'pickup' | 'delivery', address: s.address, cachedLat: s.lat, cachedLng: s.lng, cachedDist: s.distance_from_prev }))
      : [
          { id: '', type: 'pickup' as const, address: load.origin, cachedLat: null, cachedLng: null, cachedDist: null },
          { id: '', type: 'delivery' as const, address: load.destination, cachedLat: null, cachedLng: null, cachedDist: null },
        ];

    const initMap = async () => {
      const L = (await import('leaflet')).default;

      // Helper: calculate empty miles (deadhead) from manual location or previous delivered load
      const calculateEmptyMiles = async (L: any, map: any, resolved: ResolvedStop[], bounds: [number, number][]) => {
        if (cancelled) return;
        const firstPickup = resolved.find(s => s.type === 'pickup' && s.coords);
        if (!firstPickup?.coords) return;

        const drawDeadhead = async (originCoords: [number, number], originAddress: string, label = 'Empty Miles Origin') => {
          if (cancelled) return;

          const deadheadIcon = L.divIcon({
            html: '<div style="background:hsl(38,92%,50%);color:white;border-radius:50%;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:10px;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.3)">E</div>',
            className: '', iconSize: [24, 24], iconAnchor: [12, 12],
          });
          L.marker(originCoords, { icon: deadheadIcon }).addTo(map).bindPopup(`<b>${label}</b><br/>${originAddress}`);

          // Draw straight line IMMEDIATELY, then upgrade to real route in background
          const straightLine = L.polyline([originCoords, firstPickup.coords!], { color: 'hsl(38,92%,50%)', weight: 3, dashArray: '8 6', opacity: 0.8 }).addTo(map);
          bounds.push(originCoords);
          try { map.fitBounds(bounds, { padding: [40, 40] }); } catch {}

          // Upgrade to real route in background (non-blocking)
          drivingRoute([originCoords, firstPickup.coords!]).then(deadheadRoute => {
            if (cancelled || !deadheadRoute) return;
            try {
              map.removeLayer(straightLine);
              L.polyline(deadheadRoute, { color: 'hsl(38,92%,50%)', weight: 3, dashArray: '8 6', opacity: 0.8 }).addTo(map);
            } catch {}
          });
        };

        const applyAndPersistDeadhead = async (originCoords: [number, number], originAddress: string, mapLabel?: string) => {
          // Use haversine for instant display, then refine with OSRM in background
          const haversineDist = Math.round(haversineMiles(originCoords, firstPickup.coords!));
          
          // Show haversine estimate immediately
          if (haversineDist > 0) {
            setEmptyMiles(haversineDist);
            setEmptyMilesOrigin(originAddress);
          }

          // Draw marker + straight line immediately (drivingRoute upgrades in background)
          drawDeadhead(originCoords, originAddress, mapLabel || 'Empty Miles Origin');

          // Get accurate OSRM distance in background
          const dist = await drivingDistance(originCoords[0], originCoords[1], firstPickup.coords![0], firstPickup.coords![1]);
          const roundedDist = dist !== null ? Math.round(dist) : haversineDist;
          
          if (roundedDist > 0) {
            setEmptyMiles(roundedDist);
            setEmptyMilesOrigin(originAddress);
          }

          const currentEmptyMiles = Number((load as any).empty_miles) || 0;
          const currentOrigin = (load as any).empty_miles_origin || null;
          const changed = roundedDist !== currentEmptyMiles || originAddress !== currentOrigin;

          if (changed && roundedDist > 0) {
            supabase.from('loads').update({
              empty_miles: roundedDist,
              empty_miles_origin: originAddress,
            } as any).eq('id', load.id).then(() => {
              // Actualiza solo esta carga en el cache — sin refetchear todo
              queryClient.setQueryData<any[]>(['loads'], (old) =>
                (old ?? []).map(l =>
                  l.id === load.id
                    ? { ...l, empty_miles: roundedDist, empty_miles_origin: originAddress }
                    : l
                )
              );
            });
          }

          return roundedDist > 0;
        };

        // 0) Origen puesto a mano en esta carga: manda sobre todo lo demás
        const isManualOrigin = Boolean((load as any).empty_miles_manual) && Boolean((load as any).empty_miles_origin);

        // 1) Manual location has top priority (where driver starts empty)
        if (!isManualOrigin && load.driver_id && load.pickup_date) {
          const { data: driverData } = await supabase
            .from('drivers' as any)
            .select('manual_location_address, manual_location_lat, manual_location_lng')
            .eq('id', load.driver_id)
            .maybeSingle();

          const manualLoc = driverData as any;
          if (manualLoc?.manual_location_address) {
            let manualCoords: [number, number] | null = null;
            const hasManualCoords =
              manualLoc?.manual_location_lat != null &&
              manualLoc?.manual_location_lng != null &&
              Number.isFinite(Number(manualLoc.manual_location_lat)) &&
              Number.isFinite(Number(manualLoc.manual_location_lng));

            if (hasManualCoords) {
              manualCoords = [Number(manualLoc.manual_location_lat), Number(manualLoc.manual_location_lng)];
            } else {
              manualCoords = await geocode(manualLoc.manual_location_address);
            }

            if (manualCoords) {
              await applyAndPersistDeadhead(manualCoords, manualLoc.manual_location_address, 'Empty Miles Origin (Manual)');
              await supabase.from('drivers' as any).update({
                manual_location_address: null,
                manual_location_lat: null,
                manual_location_lng: null,
              } as any).eq('id', load.driver_id);
              return;
            }
          }
        }

        // 2) If we already have cached empty miles AND the load is delivered/tonu, use cache
        const hasCachedEmptyMiles = Number((load as any).empty_miles) > 0 && Boolean((load as any).empty_miles_origin);
        const isTerminal = ['delivered', 'tonu', 'cancelled'].includes(load.status);

        if (hasCachedEmptyMiles && (isTerminal || isManualOrigin)) {
          setEmptyMiles(Number((load as any).empty_miles));
          setEmptyMilesOrigin((load as any).empty_miles_origin || null);

          if ((load as any).empty_miles_origin) {
            // Show straight-line marker immediately via geocode, then enhance with route
            const cachedCoords = await geocode((load as any).empty_miles_origin);
            if (cachedCoords && !cancelled) {
              // Draw marker immediately
              const deadheadIcon = L.divIcon({
                html: '<div style="background:hsl(38,92%,50%);color:white;border-radius:50%;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:10px;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.3)">E</div>',
                className: '', iconSize: [24, 24], iconAnchor: [12, 12],
              });
              L.marker(cachedCoords, { icon: deadheadIcon }).addTo(map).bindPopup(`<b>Empty Miles Origin</b><br/>${(load as any).empty_miles_origin}`);
              // Draw straight line first
              const straightLine = L.polyline([cachedCoords, firstPickup.coords!], { color: 'hsl(38,92%,50%)', weight: 3, dashArray: '8 6', opacity: 0.8 }).addTo(map);
              bounds.push(cachedCoords);
              map.fitBounds(bounds, { padding: [40, 40] });
              // Then upgrade to real route in background
              drivingRoute([cachedCoords, firstPickup.coords!]).then(route => {
                if (cancelled || !route) return;
                try {
                  map.removeLayer(straightLine);
                  L.polyline(route, { color: 'hsl(38,92%,50%)', weight: 3, dashArray: '8 6', opacity: 0.8 }).addTo(map);
                } catch {}
              });
            }
          }
          return;
        }

        // 3) Cargas activas que van ANTES de esta: recogen antes (o el mismo día y se crearon antes).
        // No se exige que entreguen antes del pickup: muchas veces la nueva se pone con pickup del
        // mismo día aunque la anterior entregue después (ej. entrega mañana y luego recoge).
        if (!load.driver_id || !load.pickup_date) return;

        const activeStatuses = ['dispatched', 'planned', 'in_transit', 'on_site_pickup', 'picked_up', 'on_site_delivery'];
        const pickupDay = String(load.pickup_date).slice(0, 10);
        const { data: activeRaw } = await supabase
          .from('loads')
          .select('id, pickup_date, delivery_date, created_at')
          .eq('driver_id', load.driver_id)
          .neq('id', load.id)
          .in('status', activeStatuses)
          .not('delivery_date', 'is', null)
          .lte('pickup_date', pickupDay)
          .order('delivery_date', { ascending: false })
          .limit(10);
        const activeLoads = (activeRaw || []).filter(l =>
          String(l.pickup_date).slice(0, 10) < pickupDay || String(l.created_at) < String((load as any).created_at ?? '9999'),
        ).slice(0, 5);

        if (activeLoads && activeLoads.length > 0) {
          const activeIds = activeLoads.map(l => l.id);
          const { data: activeStops } = await supabase
            .from('load_stops')
            .select('load_id, address, lat, lng, stop_order')
            .in('load_id', activeIds)
            .eq('stop_type', 'delivery')
            .order('stop_order', { ascending: false })
            .limit(20);

          if (activeStops && activeStops.length > 0) {
            for (const aLoad of activeLoads) {
              const aStop = activeStops.find(s => s.load_id === aLoad.id);
              if (!aStop) continue;
              const aCoords = (aStop.lat != null && aStop.lng != null)
                ? [aStop.lat, aStop.lng] as [number, number]
                : await geocode(aStop.address);
              if (!aCoords) continue;
              const applied = await applyAndPersistDeadhead(aCoords, aStop.address);
              if (applied) return;
            }
          }
        }

        // 4) Fallback: last delivery stop from previous DELIVERED/TONU load.
        // Una carga ya entregada pudo entregarse antes de su fecha programada (delivery_date
        // posterior al pickup de esta), así que se acepta hasta 2 días después del pickup.
        const pickupPlus2 = new Date(`${load.pickup_date.slice(0, 10)}T12:00:00Z`);
        pickupPlus2.setUTCDate(pickupPlus2.getUTCDate() + 2);
        const { data: prevLoads } = await supabase
          .from('loads')
          .select('id, status, delivery_date, created_at')
          .eq('driver_id', load.driver_id)
          .neq('id', load.id)
          .in('status', ['delivered', 'tonu', 'paid'])
          .lte('delivery_date', pickupPlus2.toISOString().slice(0, 10))
          .order('delivery_date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(10);

        if (!prevLoads || prevLoads.length === 0) return;

        const prevLoadIds = prevLoads.map((prevLoad) => prevLoad.id);

        const { data: prevStops } = await supabase
          .from('load_stops')
          .select('load_id, address, lat, lng, stop_order, stop_type')
          .in('load_id', prevLoadIds)
          .order('stop_order', { ascending: false })
          .limit(100);

        if (!prevStops || prevStops.length === 0) return;

        for (const prevLoad of prevLoads) {
          // TONU: el camión se quedó en el pickup (primera parada); si no, la última entrega
          const prevStop = (prevLoad as any).status === 'tonu'
            ? [...prevStops].reverse().find((stop) => stop.load_id === prevLoad.id && stop.stop_type === 'pickup')
            : prevStops.find((stop) => stop.load_id === prevLoad.id && stop.stop_type === 'delivery');
          if (!prevStop) continue;

          const prevCoords = (prevStop.lat != null && prevStop.lng != null)
            ? [prevStop.lat, prevStop.lng] as [number, number]
            : await geocode(prevStop.address);

          if (!prevCoords) continue;

          const applied = await applyAndPersistDeadhead(prevCoords, prevStop.address);
          if (applied) return;
        }
      };

      delete (L.Icon.Default.prototype as any)._getIconUrl;
      L.Icon.Default.mergeOptions({
        iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png',
        iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png',
        shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png',
      });

      if (cancelled || !mapRef.current) return;
      if (mapInstanceRef.current) { mapInstanceRef.current.remove(); mapInstanceRef.current = null; }

      const map = L.map(mapRef.current).setView([39.8283, -98.5795], 4);
      mapInstanceRef.current = map;
      L.tileLayer(MAPBOX_TILE_URL, MAPBOX_TILE_OPTIONS).addTo(map);

      const pickupIcon = L.divIcon({
        html: '<div style="background:hsl(152,60%,40%);color:white;border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:12px;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.3)">P</div>',
        className: '', iconSize: [28, 28], iconAnchor: [14, 14],
      });
      const deliveryIcon = L.divIcon({
        html: '<div style="background:hsl(0,72%,51%);color:white;border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:12px;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.3)">D</div>',
        className: '', iconSize: [28, 28], iconAnchor: [14, 14],
      });

      // FAST PATH: all stop geodata cached
      if (allStopsCached) {
        console.log('[MAP] Using cached stop geodata' + (hasCachedRoute ? ' + route geometry' : ''));
        const cachedRoute = effectiveRouteGeometry;
        const resolved: ResolvedStop[] = stopSources.map(s => ({
          type: s.type,
          address: s.address,
          coords: [Number(s.cachedLat), Number(s.cachedLng)] as [number, number],
          distanceFromPrev: s.cachedDist != null ? Math.round(Number(s.cachedDist)) : undefined,
        }));

        setResolvedStops(resolved);

        // Render markers + route IMMEDIATELY (no waiting for OSRM)
        const bounds: [number, number][] = [];
        resolved.forEach(stop => {
          if (!stop.coords) return;
          const [lat, lng] = stop.coords;
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          const icon = stop.type === 'pickup' ? pickupIcon : deliveryIcon;
          L.marker([lat, lng], { icon })
            .addTo(map)
            .bindPopup(`<b>${stop.type === 'pickup' ? 'Pick Up' : 'Delivery'}</b><br/>${stop.address}`);
          bounds.push([lat, lng]);
        });

        if (cachedRoute && cachedRoute.length >= 2) {
          try {
            L.polyline(cachedRoute, { color: '#266aad', weight: 3 }).addTo(map);
          } catch (e) {
            console.warn('[MAP] Cached polyline failed:', e);
            if (bounds.length >= 2) L.polyline(bounds, { color: '#266aad', weight: 3, dashArray: '8 4' }).addTo(map);
          }
        } else if (bounds.length >= 2) {
          // No route geometry yet - draw straight lines, calculate route in background
          L.polyline(bounds, { color: '#266aad', weight: 3, dashArray: '8 4' }).addTo(map);
        }

        if (bounds.length >= 2) map.fitBounds(bounds, { padding: [40, 40] });
        else if (bounds.length === 1) map.setView(bounds[0], 10);

        // Calculate total miles from what we have NOW
        const loadMiles = Number(load.miles) || 0;
        const sumFromStops = resolved.reduce((sum, s) => sum + (s.distanceFromPrev || 0), 0);
        if (loadMiles > 0) {
          setTotalMiles(loadMiles);
        } else if (sumFromStops > 0) {
          setTotalMiles(sumFromStops);
          if (onMilesCalculated && !persistedRef.current) {
            persistedRef.current = true;
            onMilesCalculated(load.id, sumFromStops, cachedRoute || undefined);
          }
        }

        // BACKGROUND: calculate missing distances without blocking UI
        const missingDists = resolved.some((_, i) => i > 0 && resolved[i].coords && resolved[i - 1].coords && stopSources[i].cachedDist == null);
        const needsRouteGeometry = !cachedRoute && resolved.filter(s => s.coords).length >= 2;
        if (missingDists || needsRouteGeometry) {
          (async () => {
            const coordsForRoute = resolved.filter(s => s.coords).map(s => s.coords!);
            const routeResult = await drivingRouteWithLegs(coordsForRoute);
            if (cancelled) return;
            if (routeResult) {
              if (routeResult.geometry && routeResult.geometry.length >= 2 && !cancelled) {
                setCachedRouteGeometry(routeResult.geometry);
              }
              let legIdx = 0;
              let totalFromLegs = 0;
              for (let i = 1; i < resolved.length; i++) {
                if (!resolved[i].coords || !resolved[i - 1].coords) continue;
                if (stopSources[i].cachedDist == null && legIdx < routeResult.legDistancesMiles.length) {
                  resolved[i].distanceFromPrev = Math.round(routeResult.legDistancesMiles[legIdx]);
                  totalFromLegs += routeResult.legDistancesMiles[legIdx];
                  if (stopSources[i].id) {
                    updateStopGeodata(stopSources[i].id, resolved[i].coords![0], resolved[i].coords![1], routeResult.legDistancesMiles[legIdx]);
                  }
                } else if (stopSources[i].cachedDist != null) {
                  totalFromLegs += Number(stopSources[i].cachedDist);
                }
                legIdx++;
              }
              const rounded = Math.round(totalFromLegs);
              if (rounded > 0 && !cancelled) {
                setTotalMiles(rounded);
                setResolvedStops([...resolved]);
                if (onMilesCalculated && !persistedRef.current) {
                  persistedRef.current = true;
                  onMilesCalculated(load.id, rounded, routeResult.geometry || cachedRoute || undefined);
                }
              }
              // Also persist route geometry if we didn't have one
              if (!cachedRoute && routeResult.geometry && routeResult.geometry.length >= 2 && !cancelled) {
                try {
                  L.polyline(routeResult.geometry, { color: '#266aad', weight: 3 }).addTo(map);
                } catch {}
              }
            }
          })();
        }

        if (!cancelled) {
          // Fire empty miles calculation concurrently - don't block map ready
          calculateEmptyMiles(L, map, resolved, bounds).catch(error => {
            console.error('[MAP] Empty miles calculation failed (fast path):', error);
          });
          setMapReady(true);
        }
        return;
      }

      // SLOW PATH: Calculate from scratch
      console.log('[MAP] Calculating from scratch');
      const coords = await Promise.all(
        stopSources.map(s =>
          s.cachedLat != null && s.cachedLng != null
            ? Promise.resolve([s.cachedLat, s.cachedLng] as [number, number])
            : geocode(s.address)
        )
      );
      if (cancelled) return;

      const resolved: ResolvedStop[] = stopSources.map((s, i) => ({
        type: s.type, address: s.address, coords: coords[i],
      }));

      // Check if all distances are already cached
      const allDistsCached = resolved.every((_, i) => i === 0 || !resolved[i].coords || !resolved[i - 1].coords || stopSources[i].cachedDist != null);

      const bounds: [number, number][] = [];
      try {
        resolved.forEach(stop => {
          if (!stop.coords) return;
          const icon = stop.type === 'pickup' ? pickupIcon : deliveryIcon;
          L.marker(stop.coords, { icon }).addTo(map).bindPopup(`<b>${stop.type === 'pickup' ? 'Pick Up' : 'Delivery'}</b><br/>${stop.address}`);
          bounds.push(stop.coords);
        });
      } catch (e) { console.warn('[MAP] Error adding markers:', e); }

      let routeCoords: [number, number][] | null = null;
      let accumulatedMiles = 0;

      // Single OSRM call for geometry + per-leg distances (slow path optimization)
      if (bounds.length >= 2) {
        if (hasCachedRoute) {
          routeCoords = effectiveRouteGeometry!;
        }
        // Check if any distances need calculating
        const needsDistCalc = !hasCachedRoute || resolved.some((_, i) => i > 0 && resolved[i].coords && resolved[i - 1].coords && stopSources[i].cachedDist == null);
        
        if (!hasCachedRoute || needsDistCalc) {
          const routeResult = await drivingRouteWithLegs(bounds);
          if (cancelled) return;
          if (routeResult) {
            if (!hasCachedRoute) routeCoords = routeResult.geometry;
            // Map legs to resolved stops: bounds[j] matches resolved stops that have coords
            // bounds has bounds.length entries, routeResult has bounds.length-1 legs
            let legIdx = 0;
            for (let i = 1; i < resolved.length; i++) {
              if (!resolved[i].coords || !resolved[i - 1].coords) continue;
              if (stopSources[i].cachedDist != null) {
                resolved[i].distanceFromPrev = Math.round(Number(stopSources[i].cachedDist));
                accumulatedMiles += Number(stopSources[i].cachedDist);
              } else if (legIdx < routeResult.legDistancesMiles.length) {
                resolved[i].distanceFromPrev = Math.round(routeResult.legDistancesMiles[legIdx]);
                accumulatedMiles += routeResult.legDistancesMiles[legIdx];
              }
              legIdx++;
            }
          }
        } else {
          // All distances cached
          for (let i = 1; i < resolved.length; i++) {
            if (stopSources[i].cachedDist != null && resolved[i].coords && resolved[i - 1].coords) {
              resolved[i].distanceFromPrev = Math.round(Number(stopSources[i].cachedDist));
              accumulatedMiles += Number(stopSources[i].cachedDist);
            }
          }
        }
      }

      if (cancelled) return;

      try {
        if (bounds.length >= 2) {
          if (routeCoords && routeCoords.length >= 2) {
            L.polyline(routeCoords, { color: '#266aad', weight: 3 }).addTo(map);
          } else {
            L.polyline(bounds, { color: '#266aad', weight: 3, dashArray: '8 4' }).addTo(map);
          }
          map.fitBounds(bounds, { padding: [40, 40] });
        } else if (bounds.length === 1) {
          map.setView(bounds[0], 10);
        }
      } catch (e) { console.warn('[MAP] Error adding route:', e); }

      if (!cancelled) {
        setResolvedStops(resolved);
        const rounded = Math.round(accumulatedMiles);
        if (rounded > 0) setTotalMiles(rounded);

        // Persist geodata to load_stops for future fast loads
        for (let i = 0; i < resolved.length; i++) {
          const s = stopSources[i];
          const r = resolved[i];
          if (s.id && r.coords && (s.cachedLat == null || s.cachedLng == null || (s.cachedDist == null && r.distanceFromPrev != null))) {
            updateStopGeodata(s.id, r.coords[0], r.coords[1], r.distanceFromPrev);
          }
        }

        if ((rounded > 0 || routeCoords) && onMilesCalculated && !persistedRef.current) {
          persistedRef.current = true;
          onMilesCalculated(load.id, rounded, routeCoords || undefined);
        }

        // Fire empty miles calculation concurrently - don't block map ready
        calculateEmptyMiles(L, map, resolved, bounds).catch(error => {
          console.error('[MAP] Empty miles calculation failed (slow path):', error);
        });
        setMapReady(true);
      }
    };

    initMap();
    return () => {
      cancelled = true;
      setMapReady(false);
      if (mapInstanceRef.current) { mapInstanceRef.current.remove(); mapInstanceRef.current = null; }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load.id, load.origin, load.destination, stopsLoading, stopSignature]);

  // When fresh route geometry arrives, replace any temporary straight line with the stored route
  useEffect(() => {
    if (!effectiveRouteGeometry || effectiveRouteGeometry.length < 2 || !mapInstanceRef.current || !mapReady) return;
    (async () => {
      const L = (await import('leaflet')).default;
      const map = mapInstanceRef.current;
      if (!map) return;

      map.eachLayer((layer: any) => {
        if (
          layer instanceof L.Polyline &&
          !(layer instanceof L.Polygon) &&
          (layer.options?.dashArray === '8 4' || layer.options?.color === '#266aad')
        ) {
          try {
            map.removeLayer(layer);
          } catch {}
        }
      });

      try {
        L.polyline(effectiveRouteGeometry, { color: '#266aad', weight: 3 }).addTo(map);
      } catch {}
    })();
  }, [effectiveRouteGeometry, mapReady]);

  // Historial de recorrido (opcional, botón "Historial" del mapa)
  const [trail, setTrail] = useState<Trail | null>(null);
  const historyRange = loadHistoryRange(load, dbStops as any);
  useEffect(() => {
    if (!trail || !mapReady || !mapInstanceRef.current) return;
    return drawTrail(mapInstanceRef.current, trail);
  }, [trail, mapReady]);

  useEffect(() => {
    if (!load.driver_id || !mapInstanceRef.current || !mapReady) return;

    const driverId = load.driver_id;
    let driverMarkerRef: any = null;
    let isCancelled = false;

    const FIVE_MINUTES = 5 * 60 * 1000;

    const isActive = (updatedAt: string) =>
      Date.now() - new Date(updatedAt).getTime() < FIVE_MINUTES;

    const formatAgo = (updatedAt: string) => {
      const diffMs = Date.now() - new Date(updatedAt).getTime();
      const diffSec = Math.round(diffMs / 1000);
      if (diffSec < 60) return `${diffSec}s ago`;
      const diffMin = Math.round(diffSec / 60);
      if (diffMin < 60) return `${diffMin}m ago`;
      const diffHr = Math.round(diffMin / 60);
      return `${diffHr}h ago`;
    };

    // Millas por carretera hasta la siguiente parada. Se piden a Mapbox como mucho cada 2 minutos
    // (la ubicación llega mucho más seguido); mientras tanto se reusa la última.
    let distCache: { stopId: string; miles: number | null; minutes: number | null; at: number } | null = null;
    const nextStopLine = async (loc: { lat: number; lng: number; updated_at?: string; source?: string | null }) => {
      const next = [...(stopsRef.current || [])]
        .sort((a, b) => a.stop_order - b.stop_order)
        .find(s => !s.arrived_at && s.lat != null && s.lng != null);
      if (!next) return '';
      const fresh = distCache && distCache.stopId === next.id && Date.now() - distCache.at < 2 * 60 * 1000;
      if (!fresh) {
        const road = await mapboxDrivingEta(loc.lat, loc.lng, Number(next.lat), Number(next.lng));
        const miles = road?.miles ?? haversineMiles([loc.lat, loc.lng], [Number(next.lat), Number(next.lng)]);
        distCache = { stopId: next.id, miles, minutes: road?.minutes ?? (miles / 50) * 60, at: Date.now() };
      }
      const parts = (next.address || '').split(',').map(p => p.trim()).filter(Boolean);
      const city = parts.length >= 2
        ? `${parts[parts.length - 2]}, ${parts[parts.length - 1].replace(/\d{5}(-\d{4})?/, '').trim()}`
        : next.address;
      const label = next.stop_type === 'pickup' ? 'Pickup' : 'Delivery';
      const miles = distCache?.miles != null ? Math.round(distCache.miles) : null;
      // ETA vs. la cita de la parada (no con una ubicación del GPS de la app de hace más de 3 h)
      const locFresh = loc.source === 'eld' || !loc.updated_at || Date.now() - new Date(loc.updated_at).getTime() < 3 * 3600_000;
      const eta = locFresh && distCache?.minutes != null ? stopEta(distCache.minutes, next as any) : null;
      const etaHtml = eta
        ? `<span style="display:inline-block;margin-top:2px;padding:1px 8px;border-radius:999px;font-weight:500;${eta.late ? 'background:#fce8e6;color:#c5221f' : eta.late === false ? 'background:#e6f4ea;color:#137333' : 'background:#f0f4f9;color:#1f1f1f'}">ETA ${eta.label}${eta.late ? ' · tarde' : eta.late === false ? ' · a tiempo' : ''}</span><br/>`
        : '';
      return miles != null ? `<b>${miles.toLocaleString()} mi</b> to ${label}<br/><small>${city}</small><br/>${etaHtml}` : '';
    };

    const createOrUpdateMarker = async (loc: { lat: number; lng: number; speed: number | null; updated_at: string; source?: string | null }) => {
      if (isCancelled || !mapInstanceRef.current) return;

      const active = isActive(loc.updated_at);
      setGpsStatus(active ? 'active' : 'stale');

      const L = (await import('leaflet')).default;
      const speedMph = loc.speed != null ? Math.round(loc.speed * 2.237) : null;
      const agoText = formatAgo(loc.updated_at);

      // Posición del ELD: se muestra con su hora (el ELD solo reporta cuando el camión se mueve)
      const fromEld = loc.source === 'eld';
      const eldTime = new Date(loc.updated_at).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
      const statusLabel = fromEld ? `🚚 ELD · ${eldTime}` : active ? '🛰 GPS Live' : '📍 Last Known';
      const statusColor = fromEld ? '#0b57d0' : active ? 'hsl(142,70%,40%)' : 'hsl(30,80%,50%)';
      const markerBg = active ? '#266aad' : 'hsl(30,80%,50%)';
      const pulseBg = active ? 'hsl(215,70%,50%,0.25)' : 'hsl(30,80%,50%,0.15)';
      const pulseAnim = active ? 'animation:pulse 2s infinite' : '';

      const nextLine = await nextStopLine(loc).catch(() => '');
      if (isCancelled || !mapInstanceRef.current) return;
      const popupHtml = `<div style="text-align:center"><b style="color:${statusColor}">${statusLabel}</b><br/>${driver?.name || 'Driver'}<br/>${active && speedMph != null ? `${speedMph} mph<br/>` : ''}${nextLine}<small>${agoText}</small></div>`;

      if (driverMarkerRef) {
        driverMarkerRef.setLatLng([loc.lat, loc.lng]);
        driverMarkerRef.getPopup()?.setContent(popupHtml);
        // Update icon style
        const newIcon = L.divIcon({
          html: `<div style="position:relative;display:flex;align-items:center;justify-content:center">
            <div style="position:absolute;width:36px;height:36px;border-radius:50%;background:${pulseBg};${pulseAnim}"></div>
            <div style="width:24px;height:24px;border-radius:50%;background:${markerBg};color:white;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:bold;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.4);position:relative;z-index:1">🚛</div>
          </div>`,
          className: '',
          iconSize: [36, 36],
          iconAnchor: [18, 18],
        });
        driverMarkerRef.setIcon(newIcon);
      } else {
        const driverIcon = L.divIcon({
          html: `<div style="position:relative;display:flex;align-items:center;justify-content:center">
            <div style="position:absolute;width:36px;height:36px;border-radius:50%;background:${pulseBg};${pulseAnim}"></div>
            <div style="width:24px;height:24px;border-radius:50%;background:${markerBg};color:white;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:bold;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,.4);position:relative;z-index:1">🚛</div>
          </div>`,
          className: '',
          iconSize: [36, 36],
          iconAnchor: [18, 18],
        });
        driverMarkerRef = L.marker([loc.lat, loc.lng], { icon: driverIcon, zIndexOffset: 1000 })
          .addTo(mapInstanceRef.current)
          .bindPopup(popupHtml);
      }
    };

    // Initial fetch
    const fetchInitial = async () => {
      const { data } = await supabase
        .from('driver_locations')
        .select('lat, lng, speed, updated_at, source')
        .eq('driver_id', driverId)
        .maybeSingle();
      if (data && !isCancelled) {
        createOrUpdateMarker(data as any);
      } else if (!isCancelled) {
        setGpsStatus('none');
      }
    };
    fetchInitial();

    // Realtime subscription
    const channel = supabase
      .channel(`load-detail-driver-${load.id}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'driver_locations',
        filter: `driver_id=eq.${driverId}`,
      }, (payload: any) => {
        if (payload.new) createOrUpdateMarker(payload.new);
      })
      .subscribe();

    // Periodic check to update stale status and popup text
    const staleCheck = setInterval(async () => {
      if (!isCancelled) {
        const { data } = await supabase
          .from('driver_locations')
          .select('lat, lng, speed, updated_at, source')
          .eq('driver_id', driverId)
          .maybeSingle();
        if (data && !isCancelled) createOrUpdateMarker(data as any);
      }
    }, 60000);

    return () => {
      isCancelled = true;
      setGpsStatus('none');
      supabase.removeChannel(channel);
      clearInterval(staleCheck);
      if (driverMarkerRef && mapInstanceRef.current) {
        try { mapInstanceRef.current.removeLayer(driverMarkerRef); } catch {}
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load.id, load.driver_id, mapReady]);

  return (
    <div className="px-4 py-3 bg-[#f8fafd] dark:bg-background/60 border-t border-[#e3e3e3] dark:border-border animate-in slide-in-from-top-2 duration-200 space-y-3">
      {/* Encabezado: empresa, título y documentos de la carga */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr] items-center gap-3">
        <div className="flex items-center gap-4 min-w-0">
          {(() => {
            const company = companies.find(c => c.id === (load as any).company_id);
            return company ? (
              <div className="flex items-center gap-2.5">
                <span className="h-9 w-9 rounded-full bg-[#d3e3fd] dark:bg-blue-900/40 text-[#041e49] dark:text-blue-200 flex items-center justify-center flex-shrink-0">
                  <Building2 className="h-[18px] w-[18px]" />
                </span>
                <div className="min-w-0">
                  <h3 className="font-medium text-sm text-[#1f1f1f] dark:text-foreground leading-tight">{company.name}</h3>
                  <p className="text-[11px] text-[#444746] dark:text-muted-foreground leading-tight">
                    {[company.mc_number && `MC# ${company.mc_number}`, company.dot_number && `DOT# ${company.dot_number}`].filter(Boolean).join('  •  ') || 'Sin MC/DOT registrado'}
                  </p>
                </div>
              </div>
            ) : null;
          })()}
          <div className="flex items-center gap-2">
            <h4 className="text-[15px] font-medium text-[#1f1f1f] dark:text-foreground">Load Detail</h4>
            <CopyLoadInfoButton load={load} totalMiles={totalMiles} emptyMiles={emptyMiles} rpm={rpm} driver={driver} dispatcher={dispatcher} />
          </div>
        </div>
            <div className="flex flex-wrap items-center justify-center gap-2 lg:justify-self-center">
              {load.pdf_url && (
                <div className="flex items-center gap-1 pl-3 pr-1 h-9 rounded-full text-xs font-medium bg-[#c4eed0] text-[#072711] dark:bg-emerald-900/40 dark:text-emerald-200">
                  <FileText className="h-3 w-3 flex-shrink-0" />
                  <span className="font-medium">Rate Confirmation - PDF</span>
                  <Button variant="outline" size="sm" className="gap-1 h-7 px-2.5 text-[11px] rounded-full shadow-none border-0 bg-white/80 text-[#072711] hover:bg-white ml-1" onClick={() => { void openOriginalPdf(); }}>
                    <ExternalLink className="h-3 w-3" /> Ver
                  </Button>
                  <Button variant="outline" size="sm" className="gap-1 h-7 px-2.5 text-[11px] rounded-full shadow-none border-0 bg-white/80 text-[#072711] hover:bg-white" onClick={() => { void downloadOriginalPdf(); }}>
                    <Download className="h-3 w-3" /> Bajar
                  </Button>
                </div>
              )}
              {canSeeGrossRate && rcOriginalUrl && (
                <div className="flex items-center gap-1 pl-3 pr-1 h-9 rounded-full text-xs font-medium bg-[#f9dedc] text-[#410e0b] dark:bg-red-900/40 dark:text-red-200">
                  <FileText className="h-3 w-3 flex-shrink-0" />
                  <span className="font-medium">RC Original - PDF</span>
                  <Button variant="outline" size="sm" className="gap-1 h-7 px-2.5 text-[11px] rounded-full shadow-none border-0 bg-white/80 text-[#410e0b] hover:bg-white ml-1" onClick={() => { void openRcOriginalPdf(); }}>
                    <ExternalLink className="h-3 w-3" /> Ver
                  </Button>
                  <Button variant="outline" size="sm" className="gap-1 h-7 px-2.5 text-[11px] rounded-full shadow-none border-0 bg-white/80 text-[#410e0b] hover:bg-white" onClick={() => { void downloadRcOriginalPdf(); }}>
                    <Download className="h-3 w-3" /> Bajar
                  </Button>
                </div>
              )}
              <div className="flex items-center gap-1 pl-3 pr-1 h-9 rounded-full text-xs font-medium bg-[#d3e3fd] text-[#041e49] dark:bg-blue-900/40 dark:text-blue-200">
                <FileText className="h-3 w-3 flex-shrink-0" />
                <span className="font-medium">BOL</span>
                <Button variant="outline" size="sm" className="gap-1 h-7 px-2.5 text-[11px] rounded-full shadow-none border-0 bg-white/80 text-[#041e49] hover:bg-white ml-1" onClick={() => setBolDialogOpen(true)}>
                  <Download className="h-3 w-3" /> Generar
                </Button>
              </div>
            </div>
      </div>

      {/* Tres columnas: datos de la carga | ruta y paradas | mapa */}
      <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-12 gap-3 items-start">
        {/* Columna 1: datos de la carga, ajustes y rentabilidad */}
        <div className="xl:col-span-3 space-y-3 min-w-0">
          <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card overflow-hidden text-sm">
            <div className="px-4 pt-3 pb-1.5 text-[15px] font-medium text-[#1f1f1f] dark:text-foreground">Carga</div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border last:border-b-0">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">Broker</span>
                <div className="text-right"><div className="font-semibold">{load.broker_client || '—'}</div><BrokerScoreRow brokerName={load.broker_client} hideLabel /></div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border last:border-b-0">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">Rate</span>
                <div className="text-right"><span className="font-medium text-[#188038] dark:text-emerald-400">${Number(load.total_rate).toLocaleString()}</span></div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border last:border-b-0">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">Weight</span>
                <div className="text-right"><span className="font-semibold">{load.weight ? `${Number(load.weight).toLocaleString()} lbs` : '—'}</span></div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">Empty Miles</span>
                <div className="text-right min-w-0">
                <div className="flex items-center gap-1">
                  <span className="text-base font-semibold text-amber-500">{emptyMiles > 0 ? emptyMiles.toLocaleString() : '—'}</span>
                  <Popover open={editingEmptyOrigin} onOpenChange={(open) => {
                    setEditingEmptyOrigin(open);
                    if (open) setCustomOriginInput(emptyMilesOrigin || '');
                  }}>
                    <PopoverTrigger asChild>
                      <button className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[11px] font-medium text-[#0b57d0] hover:bg-[#e8f0fe] dark:text-blue-300" title="Editar origen">
                        <Pencil className="h-3 w-3" /> Editar
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-80" align="start">
                      <div className="space-y-2">
                        <p className="text-xs font-medium">Nuevo origen de millas vacías</p>
                        <Input
                          placeholder="Ej: Dallas, TX 75001"
                          value={customOriginInput}
                          onChange={(e) => setCustomOriginInput(e.target.value)}
                          className="text-xs h-8"
                          disabled={recalculating}
                          onKeyDown={(e) => { if (e.key === 'Enter') void handleRecalculateEmptyMiles(); }}
                        />
                        <div className="flex gap-2 justify-end">
                          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setEditingEmptyOrigin(false)} disabled={recalculating}>Cancelar</Button>
                          <Button size="sm" className="h-7 text-xs gap-1" onClick={() => void handleRecalculateEmptyMiles()} disabled={recalculating || !customOriginInput.trim()}>
                            {recalculating && <Loader2 className="h-3 w-3 animate-spin" />}Recalcular
                          </Button>
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>
                {emptyMilesOrigin && <div className="text-[10px] text-muted-foreground truncate">desde {emptyMilesOrigin}</div>}
                </div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border last:border-b-0">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">Miles</span>
                <div className="text-right"><span className="font-semibold text-primary">{totalMiles > 0 ? totalMiles.toLocaleString() : load.status === 'tonu' ? '0' : '—'}</span></div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border last:border-b-0">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">Total Miles</span>
                <div className="text-right"><span className="font-semibold">{(emptyMiles + totalMiles) > 0 ? (emptyMiles + totalMiles).toLocaleString() : '—'}</span></div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border last:border-b-0">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">RPM</span>
                <div className="text-right"><span className={`font-semibold ${rpmColorClass}`}>{rpm > 0 ? `$${rpm.toFixed(2)}` : '—'}</span></div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border last:border-b-0">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">RPM+DH</span>
                <div className="text-right"><span className="font-semibold text-muted-foreground">{(emptyMiles + totalMiles) > 0 ? `$${(Number(load.total_rate) / (emptyMiles + totalMiles)).toFixed(2)}` : '—'}</span></div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border last:border-b-0">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">Driver</span>
                <div className="text-right"><span className="font-medium">{driver?.name || 'Sin asignar'}</span><div className="text-muted-foreground text-xs">{truck?.truck_type || '—'}</div></div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] dark:border-border last:border-b-0">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5">Dispatcher</span>
                <div className="text-right"><span className="font-medium">{dispatcher?.name || '—'}</span></div>
              </div>
            {/* Gross Rate — solo Admin / Accounting / Master Admin */}
            {canSeeGrossRate && rcGrossRate && (
              <>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] last:border-b-0 bg-[#fef7e0] dark:bg-amber-950/30">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5"><span className="text-amber-700 dark:text-amber-400">Gross Rate</span></span>
                <div className="text-right"><span className="font-semibold text-amber-700 dark:text-amber-400">${Number(rcGrossRate).toLocaleString()}</span></div>
              </div>
              <div className="flex items-start justify-between gap-3 px-4 py-1.5 border-b border-[#f0f0f0] last:border-b-0 bg-[#fef7e0] dark:bg-amber-950/30">
                <span className="text-xs text-[#444746] dark:text-muted-foreground font-medium pt-0.5"><span className="text-amber-700 dark:text-amber-400">Comisión broker</span></span>
                <div className="text-right"><span className="font-semibold text-amber-700 dark:text-amber-400">${(Number(rcGrossRate) - Number(load.total_rate)).toLocaleString()}</span></div>
              </div>
              </>
            )}
            {/* Notes */}
            {load.notes && (
              <div className="mx-3 mb-3 mt-1 px-3 py-2 rounded-2xl bg-[#f0f4f9] dark:bg-muted/60">
                <div className="text-[11px] text-[#444746] dark:text-muted-foreground font-medium mb-1 flex items-center gap-1">
                  <FileText className="h-3 w-3" /> Notes
                </div>
                <p className="text-sm text-foreground whitespace-pre-wrap leading-relaxed">{load.notes}</p>
              </div>
            )}
          </div>

          {load.status !== 'delivered' ? (
            <LoadAdjustmentsSection loadId={load.id} />
          ) : (
            <LoadAdjustmentsSection loadId={load.id} hideIfEmpty />
          )}

          <LoadProfitSection
            load={load}
            loadedMiles={totalMiles}
            emptyMiles={emptyMiles}
            truck={truck}
            driver={driver}
            dispatcher={dispatcher}
          />

          {/* RC firmado: debajo de Rentabilidad, mismo ancho */}
          {!isDispatchService && <RcSignedSection loadId={load.id} hasDriver={!!load.driver_id} />}

          {/* Detention: espera en cada parada y reclamo al broker */}
          <DetentionSection load={{ id: load.id, reference_number: load.reference_number, company_id: (load as any).company_id }} />
        </div>

        {/* Columna 2: ruta y paradas, email al broker y RC firmado */}
        <div className="xl:col-span-5 space-y-3 min-w-0">
          {/* Stops / Route breakdown */}
          <div className="px-4 py-3 rounded-3xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border text-sm">
            <h5 className="text-[15px] font-medium text-[#1f1f1f] dark:text-foreground mb-2 flex items-center gap-1.5">
              <Navigation className="h-4 w-4 text-[#0b57d0] dark:text-blue-300" /> Ruta y Paradas
              <TrackingLinkButton load={load} className="ml-auto whitespace-nowrap uppercase" />
            </h5>
            {resolvedStops.length > 0 ? (
              <div className="space-y-3">
                {resolvedStops.map((stop, i) => {
                  // Match por indice (resolvedStops mantiene el orden de dbStops).
                  // Fallback a match por address para casos edge donde el orden pudo desalinearse.
                  const dbStop = dbStops[i] ?? dbStops.find(s => s.address === stop.address);
                  const nameLabel = stop.type === 'pickup' ? dbStop?.shipper : dbStop?.consignee;
                  const stopTypeLabel = stop.type === 'pickup' ? 'Pick Up' : 'Delivery';
                  const stopDate = dbStop?.date || (stop.type === 'pickup' ? load.pickup_date : load.delivery_date);
                  const stopTime = (dbStop as any)?.time || null;
                  const copyText = [
                    stopTypeLabel,
                    nameLabel,
                    stop.address?.toUpperCase(),
                  ].filter(Boolean).join('\n');
                  return (
                    <div key={i} className="flex items-start gap-2">
                      <div className={`mt-0.5 flex-shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-medium text-white ${stop.type === 'pickup' ? 'bg-[#188038]' : 'bg-[#d93025]'}`}>
                        {stop.type === 'pickup' ? 'P' : 'D'}
                      </div>
                      <div className="flex-1">
                        {/* Fila 1: nombre + fecha */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-normal text-sm text-[#1f1f1f] dark:text-foreground">{nameLabel || stopTypeLabel}</div>
                          {stopDate && (
                            <div className="text-xs text-muted-foreground whitespace-nowrap flex-shrink-0 text-right">
                              <div>
                                <span className="font-medium text-muted-foreground">{stopTypeLabel} Date: </span>
                                <span className="font-semibold text-foreground">{formatDate(stopDate)}</span>
                              </div>
                              {stopTime && (
                                <div className="font-semibold text-foreground">{stopTime}</div>
                              )}
                            </div>
                          )}
                        </div>
                        {/* Fila 2: direccion + boton copiar pegado */}
                        <div className="flex items-center gap-3">
                          <div className="font-normal text-sm">{stop.address}</div>
                          <CopyStopButton text={copyText} />
                          {i === 0 && stop.type === 'pickup' && (load.notes || '').toUpperCase().includes('TARP') && !truckType.includes('box') && (
                            <span className="inline-flex items-center ml-8 px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wide text-white bg-[hsl(25,95%,53%)] animate-pulse whitespace-nowrap">
                              ⚠ NEEDS TARP
                            </span>
                          )}
                        </div>
                        {/* Fila 3: distancia */}
                        {stop.distanceFromPrev != null && (
                          <div className="text-xs text-[#0b57d0] dark:text-blue-300 font-medium">
                            ↳ {stop.distanceFromPrev.toLocaleString()} mi desde parada anterior
                          </div>
                        )}
                        {dbStop?.id && (
                          <StopPhotoSection loadId={load.id} stopId={dbStop.id} isFirst={i === 0} stopType={stop.type} loadReference={load.reference_number} hasDetention={(dbStop as any).has_detention} hideBrokerEmail={isDispatchService} />
                        )}
                      </div>
                    </div>
                  );
                })}
                {totalMiles > 0 && (
                  <div className="pt-2 border-t border-[#f0f0f0] dark:border-border flex justify-between text-xs font-medium">
                    <span className="text-[#444746] dark:text-muted-foreground">Distancia Total</span>
                    <span className="text-[#0b57d0] dark:text-blue-300">{totalMiles.toLocaleString()} miles</span>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-muted-foreground text-xs">Calculando ruta...</p>
            )}
          </div>

          <PdfViewerDialog url={pdfViewer?.url ?? null} title={pdfViewer?.title ?? ''} onClose={() => setPdfViewer(null)} />

          <BolFormDialog
            open={bolDialogOpen}
            onOpenChange={setBolDialogOpen}
            load={load}
            stops={dbStops.map(s => ({ id: s.id, stop_type: s.stop_type, address: s.address, stop_order: s.stop_order, shipper: s.shipper, consignee: s.consignee }))}
            company={companies.length > 0 ? companies[0] : null}
            driverName={driver?.name}
          />
        </div>

        {/* Columna 3: mapa */}
        <div className="lg:col-span-2 xl:col-span-4 space-y-3 min-w-0">
        {/* Map */}
        <div className="rounded-3xl overflow-hidden border border-[#e3e3e3] dark:border-border bg-white dark:bg-card relative" style={{ height: 640, zIndex: 0 }}>
          <div ref={mapRef} style={{ height: '100%', zIndex: 0 }} />
          {load.driver_id && (
            <TrackHistoryPanel
              key={`${load.id}-${load.driver_id}`}
              drivers={[]}
              focusedDriverId={load.driver_id}
              trail={trail}
              onTrail={setTrail}
              loadRange={historyRange}
            />
          )}
          {gpsStatus !== 'none' && (
            <div className="absolute top-2 right-2 z-[1000] pointer-events-none">
              {gpsStatus === 'active' ? (
                <div className="flex items-center gap-1.5 bg-green-600/90 text-white text-xs font-semibold px-2.5 py-1 rounded-full shadow-md backdrop-blur-sm">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-white"></span>
                  </span>
                  GPS Active
                </div>
              ) : (
                <div className="flex items-center gap-1.5 bg-orange-500/90 text-white text-xs font-semibold px-2.5 py-1 rounded-full shadow-md backdrop-blur-sm">
                  <span className="relative flex h-2 w-2">
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-white/70"></span>
                  </span>
                  Last Location
                </div>
              )}
            </div>
          )}
        </div>
        {/* Debajo del mapa, mismo ancho: Email Al Broker */}
        {!isDispatchService && <BrokerEmailSection loadId={load.id} />}
        </div>
      </div>
    </div>
  );
};
