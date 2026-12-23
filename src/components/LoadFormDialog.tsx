import { todayET } from '@/lib/dateUtils';
import { useState, useRef, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { Upload, FileText, Loader2, CheckCircle, AlertCircle, Eye, Download, X, Plus, Trash2, FileSignature, MapPin, User, DollarSign, ArrowUp, ArrowDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { supabase } from '@/integrations/supabase/client';
import { keepStopIds } from '@/lib/matchStops';
import { useToast } from '@/hooks/use-toast';
import { useTrucks } from '@/hooks/useTrucks';
import { useDrivers } from '@/hooks/useDrivers';
import { useDispatchers } from '@/hooks/useDispatchers';
import { useCompanies } from '@/hooks/useCompanies';
import { RcReviewDialog } from '@/components/RcSignedSection';
import { NearestDriversButton } from '@/components/NearestDriversButton';
import { useLoadStops } from '@/hooks/useLoadStops';
import type { DbLoad, CreateLoadInput } from '@/hooks/useLoads';
import { createNotification } from '@/hooks/useNotifications';
import { updatePaymentsForLoad } from '@/hooks/usePayments';
import { useAuth } from '@/contexts/AuthContext';
import { useBrokerNames } from '@/hooks/useBrokerNames';
import { getTenantId } from '@/hooks/useTenantId';

interface StopEntry {
  stop_type: 'pickup' | 'delivery';
  address: string;
  date: string;
  time: string;
  shipper?: string;
  consignee?: string;
  /** Parada ya guardada: se actualiza en su sitio (sus fotos, POD y llegada la siguen) */
  id?: string;
}

interface LoadFormData {
  origin: string;
  destination: string;
  pickupDate: string;
  deliveryDate: string;
  weight: number;
  totalRate: number;
  referenceNumber: string;
  brokerClient: string;
  miles: number;
  notes: string;
}

interface LoadFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: CreateLoadInput & { status?: string }) => Promise<any>;
  editLoad?: DbLoad | null;
  dispatcherId?: string;
  /** Driver precargado al crear una carga (desde Tracking) */
  presetDriverId?: string | null;
}

const emptyForm: LoadFormData = {
  origin: '', destination: '', pickupDate: '', deliveryDate: '',
  weight: 0, totalRate: 0, referenceNumber: '', brokerClient: '',
  miles: 0, notes: '',
};

/** Genera un signed URL válido a partir de una ruta relativa o de una URL firmada vieja */
async function refreshSignedUrl(url: string): Promise<string> {
  if (!url) return url;
  let storagePath = url;

  // Caso 1: URL completa vieja → extraer la ruta interna
  const match = url.match(/\/storage\/v1\/object\/sign\/driver-documents\/([^?]+)/);
  if (match?.[1]) {
    storagePath = match[1];
  } else if (url.startsWith('http')) {
    return url; // URL externa que no es de nuestro bucket; devolver tal cual
  }
  // Caso 2: ya es una ruta relativa → se usa directo

  try { storagePath = decodeURIComponent(storagePath); } catch {}

  // BLINDAJE: si el archivo no existe en el bucket, createSignedUrl puede LANZAR
  // una excepción (no solo devolver { error }). Sin este try/catch, esa excepción
  // sube y crashea la apertura del diálogo de editar. La atrapamos y devolvemos
  // la URL original: el PDF no se previsualiza, pero el editor abre normal.
  try {
    const { data, error } = await supabase.storage
      .from('driver-documents')
      .createSignedUrl(storagePath, 3600); // 1 hora para preview
    if (!error && data?.signedUrl) return data.signedUrl;
  } catch (e) {
    console.warn('[refreshSignedUrl] no se pudo firmar el PDF (archivo faltante?):', storagePath, e);
  }
  return url;
}

/**
 * La IA a veces lee mal el año del RC (p. ej. 2022 o 2023 en vez de 2026) y la carga queda
 * oculta por los filtros de fecha. Un RC siempre es de fechas cercanas: si el año está lejos,
 * se usa el año (anterior, actual o siguiente) que deja la fecha más cerca de hoy.
 */
// ─── Estilo Google / Material 3 ───
const G_LABEL = 'text-xs font-medium text-[#444746] dark:text-muted-foreground';
const G_INPUT = 'h-9 text-sm rounded-lg shadow-none border-[#c4c7c5] dark:border-border focus-visible:ring-1 focus-visible:ring-[#0b57d0] focus-visible:border-[#0b57d0]';
const G_CHIP = 'inline-flex items-center gap-1 rounded-lg h-9 px-2.5 text-xs font-medium border transition-colors whitespace-nowrap';
const G_CHIP_ON = 'bg-[#c2e7ff] border-[#c2e7ff] text-[#001d35] dark:bg-blue-900/50 dark:border-blue-900/50 dark:text-blue-100';
const G_CHIP_OFF = 'border-[#c4c7c5] dark:border-border text-[#444746] dark:text-muted-foreground hover:bg-[#f0f4f9] dark:hover:bg-muted';
const G_TEXT_BTN = 'h-7 rounded-full px-3 gap-1.5 text-[#0b57d0] hover:text-[#0b57d0] hover:bg-[#e8f0fe] dark:text-blue-300 dark:hover:bg-blue-950/40 font-medium';

/** Tarjeta de sección del formulario */
function GSection({ title, icon: Icon, className, right, children }: { title: string; icon: typeof FileText; className?: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className={cn('rounded-3xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border px-5 py-3', className)}>
      <div className="flex items-center gap-2.5 mb-2">
        <Icon className="h-5 w-5 text-[#0b57d0] dark:text-blue-300" />
        <h4 className="text-base font-medium text-[#1f1f1f] dark:text-foreground flex-1">{title}</h4>
        {right}
      </div>
      {children}
    </section>
  );
}

function fixYear(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return value;
  const now = new Date();
  const original = new Date(`${value.slice(0, 10)}T12:00:00`);
  if (Math.abs(original.getTime() - now.getTime()) < 90 * 86_400_000) return value;
  const y = now.getFullYear();
  const best = [y - 1, y, y + 1]
    .map(year => `${year}-${m[2]}-${m[3]}`)
    .sort((a, b) => Math.abs(new Date(`${a}T12:00:00`).getTime() - now.getTime()) - Math.abs(new Date(`${b}T12:00:00`).getTime() - now.getTime()))[0];
  return best + value.slice(10);
}

function fixExtractedYears(x: any) {
  if (!x) return x;
  return {
    ...x,
    pickupDate: fixYear(x.pickupDate),
    deliveryDate: fixYear(x.deliveryDate),
    stops: Array.isArray(x.stops) ? x.stops.map((s: any) => ({ ...s, date: fixYear(s.date) })) : x.stops,
  };
}

export const LoadFormDialog = ({ open, onOpenChange, onSubmit, editLoad, dispatcherId, presetDriverId }: LoadFormDialogProps) => {
  const { toast } = useToast();
  const { role, isMasterAdmin } = useAuth();
  const canSeeGrossRate = role === 'admin' || role === 'accounting' || isMasterAdmin;
  const { trucks } = useTrucks();
  const { drivers } = useDrivers();
  const { dispatchers } = useDispatchers();
  const { companies } = useCompanies();
  const { stops: existingStops, loading: stopsLoading, fetchStops, saveStops } = useLoadStops(editLoad?.id);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rcOriginalFileInputRef = useRef<HTMLInputElement>(null);
  const [formData, setFormData] = useState<LoadFormData>(emptyForm);
  const [selectedDriver, setSelectedDriver] = useState('');
  const [selectedTruck, setSelectedTruck] = useState('');
  const [selectedDispatcher, setSelectedDispatcher] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('dispatched');
  // Planned: pasa sola a Dispatched cuando el driver entrega su carga activa
  const [autoDispatch, setAutoDispatch] = useState(false);
  const [selectedServiceType, setSelectedServiceType] = useState('');
  const [selectedCommissionType, setSelectedCommissionType] = useState<'commission_1' | 'commission_2'>('commission_1');
  const [selectedCompany, setSelectedCompany] = useState('');
  const [rcReview, setRcReview] = useState<{ loadId: string; reference?: string; preparing: Promise<any> } | null>(null);
  // Solo empresas activas; si hay una sola, queda seleccionada por defecto
  const activeCompanies = companies.filter(c => c.status !== 'inactive');
  const defaultCompanyId = activeCompanies.length === 1 ? activeCompanies[0].id : '';
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractionStatus, setExtractionStatus] = useState<'idle' | 'uploading' | 'processing' | 'done' | 'error'>('idle');
  const [extractionProgress, setExtractionProgress] = useState(0);

  // Animar contador de progreso segun el estado.
  // No hay progreso real desde el edge function, asi que simulamos una animacion
  // que sube gradualmente hasta un limite y termina en 100% cuando finaliza.
  useEffect(() => {
    if (extractionStatus === 'idle' || extractionStatus === 'error') {
      setExtractionProgress(0);
      return;
    }
    if (extractionStatus === 'done') {
      setExtractionProgress(100);
      return;
    }
    const target = extractionStatus === 'uploading' ? 25 : 92;
    const interval = setInterval(() => {
      setExtractionProgress(prev => {
        if (prev >= target) return prev;
        const step = extractionStatus === 'uploading' ? 3 : 1;
        return Math.min(prev + step, target);
      });
    }, 150);
    return () => clearInterval(interval);
  }, [extractionStatus]);
  const [pdfFileName, setPdfFileName] = useState('');
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [uploadedPdfPath, setUploadedPdfPath] = useState<string | null>(null);
  const [uploadedPdfSignedUrl, setUploadedPdfSignedUrl] = useState<string | null>(null);
  // RC Original (gross rate) — solo Admin / Accounting / Master Admin
  const [grossRate, setGrossRate] = useState<number>(0);
  const [rcOriginalFile, setRcOriginalFile] = useState<File | null>(null);
  const [rcOriginalPreviewUrl, setRcOriginalPreviewUrl] = useState<string | null>(null);
  const [rcOriginalUploadedUrl, setRcOriginalUploadedUrl] = useState<string | null>(null);
  const [rcOriginalFileName, setRcOriginalFileName] = useState('');

  // Distribución del delta RC
  type RecipientType = 'company' | 'dispatcher' | 'broker';
  interface Recipient { type: RecipientType; name: string; pct: number; }
  const [recipients, setRecipients] = useState<Recipient[]>([{ type: 'company', name: 'Empresa', pct: 100 }]);
  const [adjustmentSaved, setAdjustmentSaved] = useState(false);
  const [stopEntries, setStopEntries] = useState<StopEntry[]>([
    { stop_type: 'pickup', address: '', date: '', time: '' },
    { stop_type: 'delivery', address: '', date: '', time: '' },
  ]);

  // Initialize form when dialog opens or editLoad changes (NOT when existingStops changes)
  useEffect(() => {
    if (!open) return;
    setBrokerMc('');
    if (editLoad) {
      setFormData({
        origin: editLoad.origin,
        destination: editLoad.destination,
        pickupDate: editLoad.pickup_date || '',
        deliveryDate: editLoad.delivery_date || '',
        weight: editLoad.weight || 0,
        totalRate: editLoad.total_rate,
        referenceNumber: editLoad.reference_number,
        brokerClient: editLoad.broker_client || '',
        miles: editLoad.miles || 0,
        notes: editLoad.notes || '',
      });
      setSelectedDriver(editLoad.driver_id || '');
      setSelectedTruck(editLoad.truck_id || '');
      setSelectedDispatcher(editLoad.dispatcher_id || '');
      setSelectedStatus(editLoad.status);
      setAutoDispatch(!!(editLoad as any).auto_dispatch);
      setSelectedServiceType((editLoad as any).service_type || '');
      const editCompanyId = (editLoad as any).company_id || '';
      setSelectedCompany(editCompanyId || defaultCompanyId);
      // Set initial URLs and then refresh them in the background
      setPdfPreviewUrl(editLoad.pdf_url || null);
      setUploadedPdfPath(null);
      setUploadedPdfSignedUrl(editLoad.pdf_url || null);
      setGrossRate(0);
      setRcOriginalUploadedUrl(null);
      setRcOriginalPreviewUrl(null);
      setRcOriginalFile(null);
      setRcOriginalFileName('');
      setRecipients([{ type: 'company', name: 'Empresa', pct: 100 }]);
      setAdjustmentSaved(false);

      // Cargar rate_adjustment existente si hay
      if (canSeeGrossRate) {
        supabase.from('rate_adjustments' as any).select('recipients, delta_amount').eq('load_id', editLoad.id).maybeSingle().then(({ data }) => {
          if (data && (data as any).recipients?.length > 0) {
            setRecipients((data as any).recipients.map((r: any) => ({ type: r.type, name: r.name, pct: r.pct })));
          }
        });
      }

      // Refresh signed URLs + load RC metadata from Storage (bypasses PostgREST schema cache)
      const refreshUrls = async () => {
        if (editLoad.pdf_url) {
          const fresh = await refreshSignedUrl(editLoad.pdf_url);
          setPdfPreviewUrl(fresh);
          setUploadedPdfSignedUrl(fresh);
        }
        // Read RC metadata from Storage JSON
        if (canSeeGrossRate) {
          const { data: metaBlob } = await supabase.storage
            .from('driver-documents')
            .download(`rc_metadata/${editLoad.id}.json`);
          if (metaBlob) {
            try {
              const meta = JSON.parse(await metaBlob.text());
              setGrossRate(meta.gross_rate || 0);
              if (meta.rc_original_url) {
                const freshRc = await refreshSignedUrl(meta.rc_original_url);
                setRcOriginalPreviewUrl(freshRc);
                setRcOriginalUploadedUrl(freshRc);
                setRcOriginalFileName('RC Original.pdf');
              }
            } catch {
              // JSON parse error — ignore silently
            }
          }
        }
      };
      void refreshUrls();
    } else {
      setFormData(emptyForm);
      setSelectedDriver('');
      setSelectedTruck('');
      setSelectedDispatcher('');
      setSelectedStatus('dispatched');
      setAutoDispatch(false);
      setSelectedServiceType('');
      setSelectedCompany(defaultCompanyId);
      setExtractionStatus('idle');
      setPdfFileName('');
      setPdfFile(null);
      setPdfPreviewUrl(null);
      setUploadedPdfPath(null);
      setUploadedPdfSignedUrl(null);
      setGrossRate(0);
      setRcOriginalFile(null);
      setRcOriginalPreviewUrl(null);
      setRcOriginalUploadedUrl(null);
      setRcOriginalFileName('');
      setStopEntries([
        { stop_type: 'pickup', address: '', date: '', time: '' },
        { stop_type: 'delivery', address: '', date: '', time: '' },
      ]);
    }
  }, [editLoad?.id, open, companies]);

  // Nueva carga con driver precargado: truck, dispatcher y tipo de servicio del driver
  useEffect(() => {
    if (!open || editLoad || !presetDriverId) return;
    const driver = drivers.find(d => d.id === presetDriverId);
    if (!driver) return;
    setSelectedDriver(driver.id);
    setSelectedTruck(driver.truck_id || '');
    setSelectedDispatcher(driver.dispatcher_id || '');
    if (driver.service_type) setSelectedServiceType(driver.service_type);
    // Si el driver ya está ocupado, la nueva carga queda como Planned
    if (driver.status !== 'available') setSelectedStatus('planned');
  }, [open, editLoad?.id, presetDriverId, drivers.length, companies]);

  // Al abrir una carga se piden sus paradas de nuevo (la copia guardada puede tener hasta 5 minutos)
  const stopsTouched = useRef(false);
  const knownStopIds = useRef<string[]>([]);
  useEffect(() => {
    stopsTouched.current = false;
    knownStopIds.current = [];
    if (open && editLoad?.id) fetchStops(editLoad.id).catch(() => {});
  }, [open, editLoad?.id, fetchStops]);

  // Sync stop entries separately when existingStops load
  useEffect(() => {
    // Si el usuario ya tocó las paradas, una actualización de fondo no le pisa lo escrito
    if (!open || !editLoad || stopsTouched.current) return;
    knownStopIds.current = existingStops.map(s => s.id);
    if (existingStops.length > 0) {
      setStopEntries(existingStops.map(s => ({
        stop_type: s.stop_type as 'pickup' | 'delivery',
        address: s.address,
        date: s.date || '',
        time: (s as any).time || '',
        // Sin esto, al guardar la edición se borraban los nombres de shipper/receiver
        shipper: s.shipper || '',
        consignee: s.consignee || '',
        id: s.id,
      })));
    } else {
      setStopEntries([
        { stop_type: 'pickup', address: editLoad.origin, date: editLoad.pickup_date || '', time: '' },
        { stop_type: 'delivery', address: editLoad.destination, date: editLoad.delivery_date || '', time: '' },
      ]);
    }
  }, [existingStops, open, editLoad?.id]);

  useEffect(() => {
    return () => {
      if (pdfPreviewUrl && pdfPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(pdfPreviewUrl);
      }
    };
  }, [pdfPreviewUrl]);

  // Con qué nombre quedará el broker (un RC puede traerlo escrito distinto)
  const { split: splitBroker } = useBrokerNames();
  const [brokerMc, setBrokerMc] = useState('');
  const [brokerSavedAs, setBrokerSavedAs] = useState<string | null>(null);
  const [brokerCheck, setBrokerCheck] = useState(0);
  const typedBroker = formData.brokerClient.trim().replace(/\s+/g, ' ');
  useEffect(() => {
    setBrokerSavedAs(null);
    if (!open || !typedBroker || typedBroker === (editLoad?.broker_client || '')) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { data } = await supabase.rpc('preview_broker_name' as any, { p_name: typedBroker, p_mc: brokerMc || null } as any);
      if (!cancelled && typeof data === 'string' && data !== typedBroker) setBrokerSavedAs(data);
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, typedBroker, brokerMc, editLoad?.broker_client, brokerCheck]);
  const keepBrokerApart = async () => {
    try { await splitBroker(typedBroker); setBrokerCheck(n => n + 1); }
    catch (e: any) { toast({ title: 'No se pudo separar', description: e?.message, variant: 'destructive' }); }
  };

  const updateField = (field: keyof LoadFormData, value: string | number) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  const updateStop = (index: number, field: keyof StopEntry, value: string) => {
    stopsTouched.current = true;
    setStopEntries(prev => prev.map((s, i) => i === index ? { ...s, [field]: value } : s));
  };

  const addStop = (type: 'pickup' | 'delivery') => {
    stopsTouched.current = true;
    setStopEntries(prev => {
      const newStop = { stop_type: type, address: '', date: '', time: '' };
      if (type === 'pickup') {
        // Insertar después del último pickup
        const lastPickupIdx = [...prev].map((s, i) => s.stop_type === 'pickup' ? i : -1).filter(i => i >= 0).pop() ?? -1;
        const insertAt = lastPickupIdx + 1;
        return [...prev.slice(0, insertAt), newStop, ...prev.slice(insertAt)];
      } else {
        // Delivery: agregar al final
        return [...prev, newStop];
      }
    });
  };

  // Cambiar el orden de la ruta (ej. entregar y volver a cargar en el mismo sitio)
  const moveStop = (index: number, dir: -1 | 1) => {
    stopsTouched.current = true;
    setStopEntries(prev => {
      const j = index + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[j]] = [next[j], next[index]];
      return next;
    });
  };

  const removeStop = (index: number) => {
    if (stopEntries.length <= 2) return; // Keep at least 1 pickup + 1 delivery
    stopsTouched.current = true;
    setStopEntries(prev => prev.filter((_, i) => i !== index));
  };

  // Sync origin/destination from stops
  useEffect(() => {
    const pickups = stopEntries.filter(s => s.stop_type === 'pickup');
    const deliveries = stopEntries.filter(s => s.stop_type === 'delivery');
    const firstPickup = pickups[0];
    const lastDelivery = deliveries[deliveries.length - 1];

    if (firstPickup?.address) {
      setFormData(prev => ({ ...prev, origin: firstPickup.address, pickupDate: firstPickup.date || prev.pickupDate }));
    }
    if (lastDelivery?.address) {
      setFormData(prev => ({ ...prev, destination: lastDelivery.address, deliveryDate: lastDelivery.date || prev.deliveryDate }));
    }
  }, [stopEntries]);

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.type !== 'application/pdf') {
      toast({ title: 'Error', description: 'Only PDF files are allowed', variant: 'destructive' });
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      toast({ title: 'Error', description: 'File cannot exceed 10MB', variant: 'destructive' });
      return;
    }

    // Reset any previously uploaded artifact so submit can reuse the newest PDF.
    setUploadedPdfPath(null);
    setUploadedPdfSignedUrl(null);

    setPdfFileName(file.name);
    setPdfFile(file);
    setPdfPreviewUrl(URL.createObjectURL(file));
    setExtractionStatus('uploading');
    setIsExtracting(true);

    try {
      // Prefer sending a URL to the backend function (avoids large request bodies).
      const storagePath = `loads/${Date.now()}_${file.name}`;
      const { error: uploadError } = await supabase.storage
        .from('driver-documents')
        .upload(storagePath, file, { contentType: 'application/pdf' });

      let invokeBody: Record<string, unknown> | null = null;

      if (!uploadError) {
        const { data: urlData, error: signedError } = await supabase.storage
          .from('driver-documents')
          .createSignedUrl(storagePath, 31536000);

        if (!signedError && urlData?.signedUrl) {
          setUploadedPdfPath(storagePath);
          setUploadedPdfSignedUrl(urlData.signedUrl);
          invokeBody = { pdfUrl: urlData.signedUrl };
        } else {
          console.warn('Could not create signed URL for PDF; falling back to base64 extraction', signedError);
        }
      } else {
        console.warn('Could not upload PDF; falling back to base64 extraction', uploadError);
      }

      if (!invokeBody) {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
        const base64 = btoa(binary);
        invokeBody = { pdfBase64: base64 };
      }

      setExtractionStatus('processing');
      const { data, error } = await supabase.functions.invoke('extract-pdf', { body: invokeBody });

      if (error) {
        let detail = error.message;
        const ctx: any = (error as any)?.context;
        if (ctx && typeof ctx.json === 'function') {
          try {
            const body = await ctx.json();
            const msg = body?.error || body?.message;
            if (typeof msg === 'string' && msg.trim()) detail = msg;
            else if (body) detail = JSON.stringify(body);
          } catch {
            // ignore
          }
        }
        throw new Error(detail);
      }

      if (data?.success && data?.data) {
        const extracted = fixExtractedYears(data.data);

        // Sanitizar — si el valor no es un numero valido, usar el valor anterior
        const safeNum = (val: any, fallback: any) => {
          const n = Number(val);
          return (!val || val === '<UNKNOWN>' || isNaN(n)) ? fallback : n;
        };
        const safeStr = (val: any, fallback: any) =>
          (!val || val === '<UNKNOWN>') ? fallback : val;

        setBrokerMc(safeStr(extracted.brokerMc, ''));
        setFormData(prev => ({
          ...prev,
          origin: safeStr(extracted.origin, prev.origin),
          destination: safeStr(extracted.destination, prev.destination),
          pickupDate: safeStr(extracted.pickupDate, prev.pickupDate),
          deliveryDate: safeStr(extracted.deliveryDate, prev.deliveryDate),
          weight: safeNum(extracted.weight, prev.weight),
          totalRate: safeNum(extracted.totalRate, prev.totalRate),
          referenceNumber: safeStr(extracted.referenceNumber, prev.referenceNumber),
          brokerClient: safeStr(extracted.brokerClient, prev.brokerClient),
          miles: safeNum(extracted.miles, prev.miles),
          notes: (() => {
            let n = safeStr(extracted.notes, prev.notes) || '';
            if (extracted.needsTarp && !n.toUpperCase().includes('TARP')) {
              n = n ? `${n} | TARP REQUIRED` : 'TARP REQUIRED';
            }
            return n;
          })(),
        }));

        // Auto-match carrier name to a company
        if (extracted.carrierName && companies.length > 0) {
          const carrierLower = extracted.carrierName.toLowerCase().trim();
          const match = activeCompanies.find(c => {
            const nameLower = c.name.toLowerCase().trim();
            const legalLower = (c.legal_name || '').toLowerCase().trim();
            return carrierLower.includes(nameLower) || nameLower.includes(carrierLower)
              || (legalLower && (carrierLower.includes(legalLower) || legalLower.includes(carrierLower)));
          });
          if (match) {
            setSelectedCompany(match.id);
          }
        }

        // Update stop entries from extracted multi-stop data
        stopsTouched.current = true;
        if (extracted.stops && Array.isArray(extracted.stops) && extracted.stops.length > 0) {
          setStopEntries(prev => keepStopIds<StopEntry>(extracted.stops.map((s: any) => ({
            stop_type: s.stop_type || 'delivery',
            address: s.address || '',
            date: s.date || '',
            time: s.time || '',
            shipper: s.shipper || '',
            consignee: s.consignee || '',
          })), prev));
        } else if (extracted.origin || extracted.destination) {
          setStopEntries(prev => keepStopIds<StopEntry>([
            { stop_type: 'pickup', address: extracted.origin || '', date: extracted.pickupDate || '', time: '' },
            { stop_type: 'delivery', address: extracted.destination || '', date: extracted.deliveryDate || '', time: '' },
          ], prev));
        }

        setExtractionStatus('done');
        toast({ title: 'Extraction successful', description: 'Fields auto-filled.' });
      } else {
        throw new Error(data?.error || 'Failed to extract information');
      }
    } catch (err: any) {
      console.error('PDF extraction failed:', err);
      setExtractionStatus('error');
      toast({
        title: 'PDF extraction error',
        description: err?.message || 'Error desconocido',
        variant: 'destructive',
      });
    } finally {
      setIsExtracting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removePdf = () => {
    if (pdfPreviewUrl && pdfPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(pdfPreviewUrl);
    }
    setPdfFile(null);
    setPdfFileName('');
    setPdfPreviewUrl(null);
    setUploadedPdfPath(null);
    setUploadedPdfSignedUrl(null);
    setExtractionStatus('idle');
  };

  // Upload RC Original PDF (solo Admin/Accounting/MasterAdmin)
  const handleRcOriginalUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.type !== 'application/pdf') {
      toast({ title: 'Error', description: 'Only PDF files are allowed', variant: 'destructive' });
      return;
    }
    setRcOriginalFile(file);
    setRcOriginalFileName(file.name);
    const localUrl = URL.createObjectURL(file);
    setRcOriginalPreviewUrl(localUrl);
    setRcOriginalUploadedUrl(null); // will upload on submit
  };

  const removeRcOriginal = () => {
    if (rcOriginalPreviewUrl && rcOriginalPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(rcOriginalPreviewUrl);
    }
    setRcOriginalFile(null);
    setRcOriginalFileName('');
    setRcOriginalPreviewUrl(null);
    setRcOriginalUploadedUrl(null);
  };

  const selectedDriverObj = drivers.find(d => d.id === selectedDriver);
  const selectedDispatcherObj = dispatchers.find(d => d.id === selectedDispatcher);

  const driverPay = formData.totalRate * (selectedDriverObj?.pay_percentage ?? 30) / 100;
  const investorPay = formData.totalRate * (selectedDriverObj?.investor_pay_percentage ?? 15) / 100;
  const dispatcherPct = selectedServiceType === 'dispatch_service'
    ? (selectedDispatcherObj?.dispatch_service_percentage ?? 0)
    : selectedCommissionType === 'commission_2'
      ? (selectedDispatcherObj?.commission_2_percentage ?? 0)
      : (selectedDispatcherObj?.commission_percentage ?? 8);
  const dispatcherPay = formData.totalRate * dispatcherPct / 100;
  const companyProfit = formData.totalRate - driverPay - investorPay - dispatcherPay;

  // Botón "Firmar RC": solo con RC cargado y fuera de Dispatch Service (esos clientes firman con su MC)
  const canSignRc = !!(pdfFile || uploadedPdfPath || editLoad?.pdf_url || rcOriginalFile || rcOriginalUploadedUrl)
    && selectedServiceType !== 'dispatch_service'
    && drivers.find(d => d.id === selectedDriver)?.service_type !== 'dispatch_service';

  /** sign = además firmar el RC con la empresa y abrirlo para enviarlo al broker */
  const handleSubmit = async (sign = false) => {
    if (editLoad && stopsLoading) {
      toast({ title: 'Cargando las paradas', description: 'Espera un segundo y guarda de nuevo.' });
      return;
    }
    const knownIds = editLoad ? knownStopIds.current : [];
    const missing: string[] = [];
    const pickups = stopEntries.filter(s => s.stop_type === 'pickup');
    const deliveries = stopEntries.filter(s => s.stop_type === 'delivery');
    if (!pickups[0]?.address && !formData.origin) missing.push('Origin');
    if (!deliveries[deliveries.length - 1]?.address && !formData.destination) missing.push('Destination');
    if (!selectedDriver) missing.push('Driver');
    if (!formData.totalRate) missing.push('Total Rate');
    if (missing.length > 0) {
      toast({ title: 'Required fields', description: missing.join(', '), variant: 'destructive' });
      return;
    }

    // Cerrar el diálogo inmediatamente — las operaciones continúan en el fondo
    onOpenChange(false);
    // Derive origin/destination from stops
    const origin = pickups[0]?.address || formData.origin;
    const destination = deliveries[deliveries.length - 1]?.address || formData.destination;
    const pickupDate = pickups[0]?.date || formData.pickupDate;
    const deliveryDate = deliveries[deliveries.length - 1]?.date || formData.deliveryDate;

    // pdf_url debe guardar la RUTA relativa del archivo (no un signed URL),
    // porque los signed URLs expiran. El visor regenera el link al abrir.
    let pdfUrl: string | undefined = uploadedPdfPath || editLoad?.pdf_url || undefined;

    if (pdfFile && !uploadedPdfPath) {
      const fileName = `loads/${Date.now()}_${pdfFile.name}`;
      const { error: uploadError } = await supabase.storage
        .from('driver-documents')
        .upload(fileName, pdfFile, { contentType: 'application/pdf' });
      if (uploadError) {
        toast({ title: 'Error', description: 'Failed to upload PDF', variant: 'destructive' });
      } else {
        pdfUrl = fileName; // guardamos la ruta, no el signed URL
      }
    }

    // Si pdf_url viejo venía como URL completa (formato antiguo), extraer la ruta
    if (pdfUrl && pdfUrl.includes('/object/sign/driver-documents/')) {
      pdfUrl = decodeURIComponent(pdfUrl.split('/object/sign/driver-documents/')[1].split('?')[0]);
    }

    // Extraer las horas del primer pickup y último delivery
    const firstPickup = stopEntries.find(s => s.stop_type === 'pickup');
    const lastDelivery = [...stopEntries].reverse().find(s => s.stop_type === 'delivery');

    const payload: CreateLoadInput & { status?: string } = {
      reference_number: formData.referenceNumber || `RC-${Date.now()}`,
      origin,
      destination,
      pickup_date: pickupDate || undefined,
      delivery_date: deliveryDate || undefined,
      pickup_time: firstPickup?.time || null,
      delivery_time: lastDelivery?.time || null,
      weight: formData.weight,
      total_rate: formData.totalRate,
      driver_id: selectedDriver || undefined,
      truck_id: selectedTruck || undefined,
      dispatcher_id: selectedDispatcher || dispatcherId || undefined,
      broker_client: formData.brokerClient,
      ...(brokerMc ? { broker_mc: brokerMc } : {}),
      driver_pay_amount: driverPay,
      investor_pay_amount: investorPay,
      dispatcher_pay_amount: dispatcherPay,
      company_profit: companyProfit,
      miles: formData.miles || undefined,
      pdf_url: pdfUrl,
      notes: formData.notes || undefined,
      status: selectedStatus,
      auto_dispatch: selectedStatus === 'planned' && autoDispatch,
      service_type: selectedServiceType || undefined,
      company_id: selectedCompany || undefined,
      // "Crear y firmar RC": el WhatsApp de carga asignada espera a que el RC firmado salga al broker
      ...(sign && canSignRc ? { whatsapp_wait_rc: true } : {}),
    } as any;

    // Prepare RC Original data (upload PDF if new file selected) — before main submit
    let rcOriginalUrl: string | null = null;
    if (canSeeGrossRate) {
      rcOriginalUrl = rcOriginalUploadedUrl || (editLoad as any)?.rc_original_url || null;
      if (rcOriginalFile) {
        const rcStoragePath = `loads/rc_original_${Date.now()}_${rcOriginalFile.name}`;
        const { error: rcUploadError } = await supabase.storage
          .from('driver-documents')
          .upload(rcStoragePath, rcOriginalFile, { contentType: 'application/pdf' });
        if (!rcUploadError) {
          rcOriginalUrl = rcStoragePath; // ruta relativa, no signed URL (que expira)
        } else {
          console.error('RC Original upload error:', rcUploadError);
        }
      }
    }

    // Submit main payload (without gross_rate / rc_original_url to avoid schema cache issues)
    const result = await onSubmit(payload);

    // Save stops to load_stops table
    const loadId = editLoad?.id || result?.id;
    // No se creó (p. ej. referencia duplicada; el aviso ya salió): no seguir con paradas ni notificaciones
    if (!loadId) return;

    // Save RC metadata to Storage JSON (completely bypasses PostgREST schema cache)
    if (canSeeGrossRate && loadId) {
      const rcMetadata = {
        gross_rate: grossRate > 0 ? grossRate : null,
        rc_original_url: rcOriginalUrl,
      };
      const rcBlob = new Blob([JSON.stringify(rcMetadata)], { type: 'application/json' });
      const { error: rcStorageError } = await supabase.storage
        .from('driver-documents')
        .upload(`rc_metadata/${loadId}.json`, rcBlob, { contentType: 'application/json', upsert: true });
      if (rcStorageError) {
        console.error('RC Storage save error:', rcStorageError);
        toast({ title: 'Error al guardar RC', description: rcStorageError.message, variant: 'destructive' });
      } else {
        console.log('RC metadata saved to Storage — gross_rate:', grossRate, 'url:', rcOriginalUrl);
      }

      // Guardar distribución del delta si hay ajuste
      const delta = grossRate - formData.totalRate;
      if (delta > 0 && recipients.length > 0) {
        const totalPct = recipients.reduce((s, r) => s + r.pct, 0);
        if (Math.abs(totalPct - 100) < 0.01) {
          const tenant_id = await getTenantId();
          const recipientsWithAmount = recipients.map(r => ({
            ...r,
            amount: Math.round(delta * (r.pct / 100) * 100) / 100,
          }));

          // Upsert rate_adjustment — primero eliminar si existe para evitar conflictos
          await supabase.from('rate_adjustments' as any).delete().eq('load_id', loadId);
          const { error: raError } = await supabase.from('rate_adjustments' as any).insert({
            load_id: loadId,
            tenant_id,
            delta_amount: delta,
            recipients: recipientsWithAmount,
          } as any);
          if (raError) console.error('rate_adjustments insert error:', raError);

          // Crear expense automático para brokers externos y pago para dispatchers
          for (const r of recipientsWithAmount) {
            if (r.type === 'broker' && r.name && r.amount > 0) {
              await supabase.from('expenses' as any).insert({
                tenant_id,
                expense_date: formData.pickupDate || todayET(),
                expense_type: 'commission',
                category: 'broker_commission',
                description: `Pago de Comisión a Broker "${r.name}"`,
                amount: r.amount,
                total_amount: r.amount,
                payment_method: 'other',
                source: 'rate_adjustment',
              } as any);
            }
            if (r.type === 'dispatcher' && r.name && r.amount > 0) {
              const { data: dispatcherData } = await supabase.from('dispatchers' as any).select('id, tenant_id').ilike('name', r.name).maybeSingle();
              if (dispatcherData) {
                const { data: existingAdj } = await supabase.from('payments' as any)
                  .select('id').eq('load_id', loadId).eq('recipient_id', (dispatcherData as any).id).eq('source', 'rate_adjustment').maybeSingle();
                if (existingAdj) {
                  await supabase.from('payments' as any).update({ amount: r.amount, total_amount: r.amount } as any).eq('id', (existingAdj as any).id);
                } else {
                  const { error: payError } = await supabase.from('payments' as any).insert({
                    tenant_id: (dispatcherData as any).tenant_id,
                    load_id: loadId,
                    load_reference: formData.referenceNumber || editLoad?.reference_number || loadId,
                    recipient_type: 'dispatcher',
                    recipient_id: (dispatcherData as any).id,
                    recipient_name: r.name,
                    amount: r.amount,
                    percentage_applied: r.pct || 0,
                    total_rate: grossRate,
                    status: 'pending',
                    source: 'rate_adjustment',
                    payment_date: formData.deliveryDate || formData.pickupDate || todayET(),
                  } as any);
                  if (payError) console.error('payment insert error:', payError);
                }
              }
            }
          }
          setAdjustmentSaved(true);
        }
      }
    }
    if (loadId && stopEntries.some(s => s.address)) {
      const validStops = stopEntries.filter(s => s.address.trim());
      try {
        // Las millas y la ruta solo se borran si cambió el recorrido (lo decide la base de datos)
        await saveStops(loadId, validStops.map(s => ({
          id: s.id,
          stop_type: s.stop_type,
          address: s.address,
          date: s.date || undefined,
          time: s.time || undefined,
          shipper: s.shipper || undefined,
          consignee: s.consignee || undefined,
        })), knownIds);
      } catch (e: any) {
        console.error('Error saving load stops:', e);
        toast({ title: 'No se guardaron las paradas', description: e?.message || 'Abre la carga y guarda de nuevo.', variant: 'destructive' });
      }
    }

    // Notify driver when a load is assigned (new or changed driver)
    const assignedDriverId = selectedDriver;
    const previousDriverId = editLoad?.driver_id;

    // Si es edicion y el rate cambio, actualizar pagos pendientes automaticamente
    if (editLoad?.id && payload.total_rate && payload.total_rate !== editLoad.total_rate) {
      console.log(`[LoadFormDialog] Rate changed: $${editLoad.total_rate} → $${payload.total_rate} — updating pending payments`);
      await updatePaymentsForLoad(editLoad.id, payload.total_rate);
    }

    if (assignedDriverId && assignedDriverId !== previousDriverId) {
      const driverName = drivers.find(d => d.id === assignedDriverId)?.name || '';
      const refNum = payload.reference_number;
      const miles = payload.miles || 0;
      const rate = payload.total_rate || 0;
      const rpm = miles > 0 ? (rate / miles).toFixed(2) : '—';
      createNotification({
        type: 'load_assigned',
        title: `Load Assigned - ${driverName}`,
        message: `${driverName} | #${refNum} | ${origin} → ${destination} | Miles: ${miles} | Rate: $${Number(rate).toLocaleString()} | RPM: $${rpm}`,
        load_id: loadId || undefined,
        driver_id: assignedDriverId,
      });
    }

    // RC firmado: se prepara y se muestra para revisarlo y enviarlo (no se envía solo)
    if (sign && loadId && assignedDriverId && (pdfUrl || rcOriginalUrl)
      && drivers.find(d => d.id === assignedDriverId)?.service_type !== 'dispatch_service') {
      const preparing = supabase.functions.invoke('broker-email', { body: { action: 'rc_prepare', load_id: loadId } })
        .catch(e => ({ data: null, error: e }));
      setRcReview({ loadId, reference: payload.reference_number, preparing });
    }
  };

  const dispatcherDriverIds = dispatcherId
    ? drivers.filter(d => d.dispatcher_id === dispatcherId).map(d => d.truck_id).filter(Boolean)
    : null;
  /** Elegir driver: también pone su camión, dispatcher y tipo de servicio */
  const pickDriver = (val: string) => {
    setSelectedDriver(val);
    const driver = drivers.find(d => d.id === val);
    setSelectedTruck(driver?.truck_id || '');
    setSelectedDispatcher(driver?.dispatcher_id || '');
    // Auto-populate service type from driver's default
    if (driver?.service_type) setSelectedServiceType(driver.service_type);
  };
  const activeTrucks = trucks.filter(t => t.status === 'active').filter(t => dispatcherDriverIds ? dispatcherDriverIds.includes(t.id) : true);

  const pickupStops = stopEntries.map((s, i) => ({ ...s, originalIndex: i })).filter(s => s.stop_type === 'pickup');
  const deliveryStops = stopEntries.map((s, i) => ({ ...s, originalIndex: i })).filter(s => s.stop_type === 'delivery');

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[1750px] w-[98vw] max-h-[96vh] overflow-hidden p-0 flex flex-col gap-0 rounded-[28px] border-0 bg-[#f8fafd] dark:bg-background">
        <DialogHeader className="px-6 py-3 border-b border-[#e3e3e3] dark:border-border bg-white dark:bg-card shrink-0 space-y-0">
          <div className="flex items-center gap-3">
            <span className="h-10 w-10 rounded-full bg-[#d3e3fd] dark:bg-blue-900/40 text-[#041e49] dark:text-blue-200 flex items-center justify-center">
              {editLoad ? <FileText className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
            </span>
            <div>
              <DialogTitle className="text-[22px] leading-7 font-normal text-[#1f1f1f] dark:text-foreground">{editLoad ? 'Editar carga' : 'Nueva carga'}</DialogTitle>
              <p className="text-sm text-[#444746] dark:text-muted-foreground">
                {editLoad ? `Load #${editLoad.reference_number}` : 'Sube el Rate Confirmation para llenar los datos automáticamente'}
              </p>
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(560px,720px)_minmax(0,1fr)]">
          {/* ═══ COLUMNA DERECHA (visual) — Form ═══ */}
          <div className="overflow-y-auto p-4 sm:px-6 sm:py-3 lg:order-2">

        <input ref={fileInputRef} type="file" accept=".pdf" onChange={handlePdfUpload} className="hidden" />

        {/* Extractor + Preview COMPACTO — solo mobile (< lg). En desktop va en la columna derecha. */}
        <div className="lg:hidden mb-3 space-y-2">
          <div className="p-4 rounded-3xl border border-dashed border-[#a8c7fa] bg-[#e8f0fe] dark:bg-blue-950/30">
            <div className="flex items-center gap-2 mb-2">
              <FileText className="h-4 w-4 text-primary" />
              <h4 className="text-xs font-semibold">{editLoad ? 'Reemplazar Rate Confirmation' : 'Extraer datos del PDF'}</h4>
            </div>
            {extractionStatus === 'idle' && (
              <Button variant="outline" size="sm" className="w-full gap-2" onClick={() => fileInputRef.current?.click()}>
                <Upload className="h-4 w-4" /> Select PDF
              </Button>
            )}
            {(extractionStatus === 'uploading' || extractionStatus === 'processing') && (
              <div className="flex flex-col items-center py-2 space-y-2">
                <div className="text-4xl font-bold text-foreground tabular-nums">{extractionProgress}%</div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  <span>{extractionStatus === 'uploading' ? 'Subiendo...' : 'Extrayendo...'}</span>
                </div>
                <Progress value={extractionProgress} className="h-1.5 w-full" />
              </div>
            )}
            {extractionStatus === 'done' && (
              <div className="flex items-center gap-2 text-xs text-green-600">
                <CheckCircle className="h-4 w-4" /><span className="truncate">{pdfFileName}</span>
              </div>
            )}
            {extractionStatus === 'error' && (
              <div className="text-xs text-destructive"><AlertCircle className="h-4 w-4 inline mr-1" />Error. Fill in manually.</div>
            )}
          </div>
          {pdfPreviewUrl && (
            <div className="p-2 rounded-lg border bg-muted/50">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium truncate">{pdfFileName || 'PDF'}</span>
                <Button variant="ghost" size="sm" className="h-6 text-xs text-destructive" onClick={removePdf}><X className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="rounded border bg-background h-40 overflow-hidden">
                <iframe src={pdfPreviewUrl} className="w-full h-full" title="PDF Preview" />
              </div>
            </div>
          )}
        </div>

        {/* RC Original — solo Admin / Accounting / Master Admin */}
        {canSeeGrossRate && (
          <div className="mt-1 px-4 py-2.5 rounded-3xl bg-[#fef7e0] dark:bg-amber-950/30 border border-[#fde293] dark:border-amber-900/50">
            {/* Una sola fila: título, Gross Rate, delta y el PDF del RC original (solo admin, no lo ve el driver) */}
            <input ref={rcOriginalFileInputRef} type="file" accept=".pdf" onChange={handleRcOriginalUpload} className="hidden" />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="h-8 w-8 rounded-full bg-[#feefc3] dark:bg-amber-900/50 text-[#b06000] dark:text-amber-300 flex items-center justify-center shrink-0" title="Solo admin · Monto original del broker, no visible para el driver">
                <DollarSign className="h-4 w-4" />
              </span>
              <span className="text-sm font-medium text-[#1f1f1f] dark:text-foreground">RC Original</span>
              <Input
                type="number"
                min={0}
                step={0.01}
                placeholder="Gross rate $"
                value={grossRate || ''}
                onChange={e => { setGrossRate(parseFloat(e.target.value) || 0); setAdjustmentSaved(false); }}
                className={cn(G_INPUT, 'w-32 bg-white dark:bg-background')}
              />
              {grossRate > 0 && formData.totalRate > 0 && (
                <span className="text-xs text-[#444746] dark:text-muted-foreground">
                  Delta: <strong className="text-[#b06000]">${(grossRate - formData.totalRate).toLocaleString()}</strong>
                </span>
              )}
              <div className="ml-auto flex items-center gap-1">
                {!rcOriginalPreviewUrl ? (
                  <Button variant="outline" size="sm" className="h-8 gap-1.5 rounded-full border-[#b06000]/40 bg-white dark:bg-background text-[#b06000] hover:bg-[#feefc3] hover:text-[#b06000]"
                    onClick={() => rcOriginalFileInputRef.current?.click()}>
                    <Upload className="h-3.5 w-3.5" /> Subir PDF
                  </Button>
                ) : (
                  <>
                    <span className="flex items-center gap-1 text-xs text-[#1f1f1f] dark:text-foreground max-w-[160px] truncate">
                      <FileText className="h-3.5 w-3.5 text-[#b06000] shrink-0" />{rcOriginalFileName || 'RC Original.pdf'}
                    </span>
                    <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs rounded-full" asChild>
                      <a href={rcOriginalPreviewUrl} target="_blank" rel="noopener noreferrer"><Eye className="h-3.5 w-3.5" /> Ver</a>
                    </Button>
                    <Button variant="ghost" size="sm" className="h-7 text-xs rounded-full" onClick={() => rcOriginalFileInputRef.current?.click()}>Cambiar</Button>
                    <Button variant="ghost" size="sm" className="h-7 w-7 p-0 rounded-full text-[#b3261e]" onClick={removeRcOriginal}><X className="h-3.5 w-3.5" /></Button>
                  </>
                )}
              </div>
            </div>

            {/* Panel de distribución del delta */}
            {grossRate > formData.totalRate && formData.totalRate > 0 && (() => {
              const delta = grossRate - formData.totalRate;
              const totalPct = recipients.reduce((s, r) => s + r.pct, 0);
              const pctOk = Math.abs(totalPct - 100) < 0.01;

              const updateRecipient = (idx: number, field: string, value: any) => {
                setRecipients(prev => prev.map((r, i) => i === idx ? { ...r, [field]: value } : r));
                setAdjustmentSaved(false);
              };
              const addRecipient = () => {
                if (recipients.length >= 3) return;
                setRecipients(prev => [...prev, { type: 'dispatcher', name: '', pct: 0 }]);
              };
              const removeRecipient = (idx: number) => {
                setRecipients(prev => prev.filter((_, i) => i !== idx));
              };

              return (
                <div className="mt-3 p-4 rounded-2xl bg-white dark:bg-background border border-[#fde293] dark:border-amber-900/50 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                      Distribución del Ajuste — Delta: <span className="text-amber-600">${delta.toLocaleString()}</span>
                    </p>
                    {adjustmentSaved && <span className="text-xs text-green-600 font-medium">✓ Guardado</span>}
                  </div>

                  {recipients.map((r, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <select
                        value={r.type}
                        onChange={e => updateRecipient(idx, 'type', e.target.value)}
                        className="h-7 text-xs border rounded px-1 bg-background"
                      >
                        <option value="company">Empresa</option>
                        <option value="dispatcher">Dispatcher</option>
                        <option value="broker">Broker</option>
                      </select>
                      {r.type === 'dispatcher' ? (
                        <select
                          value={r.name}
                          onChange={e => updateRecipient(idx, 'name', e.target.value)}
                          className="h-7 text-xs border rounded px-1 bg-background flex-1"
                        >
                          <option value="">— Seleccionar —</option>
                          {dispatchers.map(d => <option key={d.id} value={d.name}>{d.name}</option>)}
                        </select>
                      ) : r.type === 'broker' ? (
                        <Input
                          placeholder="Nombre del broker"
                          value={r.name}
                          onChange={e => updateRecipient(idx, 'name', e.target.value)}
                          className="h-7 text-xs flex-1"
                        />
                      ) : (
                        <span className="text-xs flex-1 text-muted-foreground">58 Logistics LLC</span>
                      )}
                      <div className="flex items-center gap-1">
                        <Input
                          type="number" min={0} max={100} step={1}
                          value={r.pct || ''}
                          onChange={e => updateRecipient(idx, 'pct', parseFloat(e.target.value) || 0)}
                          className="h-7 text-xs w-16"
                        />
                        <span className="text-xs text-muted-foreground">%</span>
                        <span className="text-xs font-semibold text-amber-600 w-16 text-right">
                          ${Math.round(delta * (r.pct / 100)).toLocaleString()}
                        </span>
                      </div>
                      {recipients.length > 1 && (
                        <Button variant="ghost" size="sm" className="h-7 px-1" onClick={() => removeRecipient(idx)}>
                          <X className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      )}
                    </div>
                  ))}

                  <div className="flex items-center justify-between pt-1">
                    <div className={`text-xs font-semibold ${pctOk ? 'text-green-600' : 'text-destructive'}`}>
                      Total: {totalPct.toFixed(0)}% {!pctOk && '— debe sumar 100%'}
                    </div>
                    {recipients.length < 3 && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs gap-1" onClick={addRecipient}>
                        <Plus className="h-3.5 w-3.5" /> Agregar receptor
                      </Button>
                    )}
                  </div>
                </div>
              );
            })()}

          </div>
        )}

        {/* ── Datos de la carga ── */}
        <GSection title="Datos de la carga" icon={FileText} className="mt-2"
          right={formData.totalRate > 0 && formData.miles > 0 ? (
            <span className="text-xs text-[#444746] dark:text-muted-foreground">RPM <span className="font-medium text-[#1f1f1f] dark:text-foreground">${(formData.totalRate / formData.miles).toFixed(2)}</span></span>
          ) : undefined}>
          <div className="grid grid-cols-[1fr_1.4fr_1fr_0.8fr_0.8fr] gap-x-3">
            <div className="space-y-1">
              <Label className={G_LABEL}>Load #</Label>
              <Input placeholder="RC-2024-XXX" value={formData.referenceNumber} onChange={e => updateField('referenceNumber', e.target.value)} className={G_INPUT} />
            </div>
            <div className="space-y-1">
              <Label className={G_LABEL}>Broker / Cliente</Label>
              <Input placeholder="Nombre del broker" value={formData.brokerClient} onChange={e => updateField('brokerClient', e.target.value)} className={G_INPUT} />
              {brokerSavedAs && (
                <p className="text-[11px] leading-4 text-[#444746] dark:text-muted-foreground">
                  Se guarda como <b className="font-medium text-[#1f1f1f] dark:text-foreground">{brokerSavedAs}</b>
                  {' · '}<button type="button" onClick={keepBrokerApart} className="font-medium text-[#0b57d0] dark:text-blue-300 hover:underline">No, es otro broker</button>
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label className={G_LABEL}>Tarifa total ($)</Label>
              <Input type="number" placeholder="2500" value={formData.totalRate || ''} onChange={e => updateField('totalRate', Number(e.target.value))} className={cn(G_INPUT, 'font-medium')} />
            </div>
            <div className="space-y-1">
              <Label className={G_LABEL}>Millas</Label>
              <Input type="number" placeholder="500" value={formData.miles || ''} onChange={e => updateField('miles', Number(e.target.value))} className={G_INPUT} />
            </div>
            <div className="space-y-1">
              <Label className={G_LABEL}>Peso (lbs)</Label>
              <Input type="number" placeholder="40000" value={formData.weight || ''} onChange={e => updateField('weight', Number(e.target.value))} className={G_INPUT} />
            </div>
          </div>
        </GSection>

        {/* ── Paradas ── */}
        <GSection title="Ruta" icon={MapPin} className="mt-2">
          <div className="space-y-2">
            {([
              ['pickup', 'Pick Up', pickupStops, 'P', 'bg-[#188038]', 'Dirección de recogida', 'Agregar Pick Up'],
              ['delivery', 'Delivery', deliveryStops, 'D', 'bg-[#d93025]', 'Dirección de entrega', 'Agregar Delivery'],
            ] as const).map(([type, title, list, prefix, color, ph, addLabel]) => (
              <div key={type} className="space-y-1">
                <div className="flex items-center justify-between">
                  <p className={G_LABEL}>{title}</p>
                  <Button variant="ghost" size="sm" className={G_TEXT_BTN} onClick={() => addStop(type)}>
                    <Plus className="h-4 w-4" /> {addLabel}
                  </Button>
                </div>
                {list.map((stop, idx) => (
                  <div key={stop.originalIndex} className="flex items-center gap-2 rounded-2xl bg-[#f0f4f9] dark:bg-muted/60 p-1.5">
                    <div className={cn('flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-xs font-medium text-white', color)}>{prefix}{idx + 1}</div>
                    <Input
                      placeholder={ph}
                      value={stop.address}
                      onChange={e => updateStop(stop.originalIndex, 'address', e.target.value)}
                      className={cn(G_INPUT, 'flex-1 bg-white dark:bg-background')}
                    />
                    <Input
                      type="date"
                      value={stop.date}
                      onChange={e => updateStop(stop.originalIndex, 'date', e.target.value)}
                      className={cn(G_INPUT, 'w-36 bg-white dark:bg-background')}
                    />
                    <Input
                      placeholder="Hora (08:00-15:00)"
                      value={stop.time}
                      onChange={e => updateStop(stop.originalIndex, 'time', e.target.value)}
                      className={cn(G_INPUT, 'w-36 bg-white dark:bg-background')}
                    />
                    {list.length > 1 && (
                      <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full text-[#b3261e] hover:bg-[#fce8e6] hover:text-[#b3261e]" onClick={() => removeStop(stop.originalIndex)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            ))}
            {/* Orden real de la ruta: se puede mover cualquier parada (ej. P1 → D1 → P2 → D2) */}
            {stopEntries.length > 2 && (() => {
              let p = 0, d = 0;
              return (
                <div className="space-y-1 pt-1">
                  <p className={G_LABEL}>Orden de la ruta</p>
                  <div className="rounded-2xl bg-white dark:bg-background border border-[#e3e3e3] dark:border-border divide-y divide-[#f0f0f0] dark:divide-border">
                    {stopEntries.map((s, i) => {
                      const isP = s.stop_type === 'pickup';
                      const tag = isP ? `P${++p}` : `D${++d}`;
                      return (
                        <div key={i} className="flex items-center gap-2 px-2 py-1">
                          <span className="w-5 text-right text-xs text-muted-foreground">{i + 1}.</span>
                          <span className={cn('shrink-0 w-7 h-6 rounded-full flex items-center justify-center text-[11px] font-medium text-white', isP ? 'bg-[#188038]' : 'bg-[#d93025]')}>{tag}</span>
                          <span className="flex-1 truncate text-sm">{s.address || <span className="text-muted-foreground">(sin dirección)</span>}</span>
                          <Button type="button" variant="ghost" size="icon" className="h-7 w-7 rounded-full" disabled={i === 0} onClick={() => moveStop(i, -1)} title="Subir">
                            <ArrowUp className="h-4 w-4" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" className="h-7 w-7 rounded-full" disabled={i === stopEntries.length - 1} onClick={() => moveStop(i, 1)} title="Bajar">
                            <ArrowDown className="h-4 w-4" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
          </div>
        </GSection>

        {/* ── Asignación ── */}
        <GSection title="Asignación y estado" icon={User} className="mt-2">
          <div className="grid grid-cols-4 gap-x-3 gap-y-2.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <Label className={G_LABEL}>Driver <span className="text-[#b3261e]">*</span></Label>
                <NearestDriversButton
                  pickupAddress={stopEntries.find(s => s.stop_type === 'pickup')?.address || formData.origin || ''}
                  drivers={drivers
                    .filter(d => d.status === 'available' || d.id === selectedDriver)
                    .filter(d => dispatcherId ? d.dispatcher_id === dispatcherId : true)}
                  trucks={trucks}
                  onPick={pickDriver}
                />
              </div>
              <Select value={selectedDriver} onValueChange={pickDriver}>
                <SelectTrigger className={G_INPUT}><SelectValue placeholder="Seleccionar driver" /></SelectTrigger>
                <SelectContent>
                  {drivers
                    .filter(d => d.status === 'available' || d.id === selectedDriver)
                    .filter(d => dispatcherId ? d.dispatcher_id === dispatcherId : true)
                    .map(d => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.name}{d.id === selectedDriver && d.status !== 'available' ? ' (asignado)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className={G_LABEL}>Truck #</Label>
              <Select value={selectedTruck} onValueChange={setSelectedTruck}>
                <SelectTrigger className={G_INPUT}><SelectValue placeholder="Asignar truck" /></SelectTrigger>
                <SelectContent>
                  {activeTrucks.map(t => (
                    <SelectItem key={t.id} value={t.id}>{t.unit_number} - {t.truck_type}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className={G_LABEL}>Dispatcher</Label>
              <Select value={selectedDispatcher} onValueChange={(val) => {
                setSelectedDispatcher(val);
                setSelectedCommissionType('commission_1');
              }}>
                <SelectTrigger className={G_INPUT}><SelectValue placeholder="Seleccionar dispatcher" /></SelectTrigger>
                <SelectContent>
                  {dispatchers
                    .filter(d => d.status === 'active')
                    .filter(d => dispatcherId ? d.id === dispatcherId : true)
                    .map(d => (
                    <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {selectedDispatcherObj && (selectedDispatcherObj.commission_2_percentage ?? 0) > 0 && (
              <div className="space-y-1">
                <Label className={G_LABEL}>Commission Type</Label>
                <Select value={selectedCommissionType} onValueChange={(v) => setSelectedCommissionType(v as 'commission_1' | 'commission_2')}>
                  <SelectTrigger className={G_INPUT}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="commission_1">Commission 1: {selectedDispatcherObj.commission_percentage}%</SelectItem>
                    <SelectItem value="commission_2">Commission 2: {selectedDispatcherObj.commission_2_percentage}%</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1">
              <Label className={G_LABEL}>Empresa</Label>
              <Select value={selectedCompany} onValueChange={setSelectedCompany}>
                <SelectTrigger className={G_INPUT}><SelectValue placeholder="Seleccionar empresa" /></SelectTrigger>
                <SelectContent>
                  {/* Solo empresas activas (y la que ya tenga la carga al editarla) */}
                  {companies.filter(c => c.status !== 'inactive' || c.id === (editLoad as any)?.company_id).map(c => (
                    <SelectItem key={c.id} value={c.id}>{c.name}{c.mc_number ? ` (MC# ${c.mc_number})` : ''}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2 space-y-1">
              <Label className={G_LABEL}>Tipo de servicio</Label>
              <div className="flex gap-1.5">
                {([['owner_operator', 'Owner Operator'], ['company_driver', 'Company Driver'], ['dispatch_service', 'Dispatch Service']] as const).map(([v, l]) => (
                  <button key={v} type="button" onClick={() => setSelectedServiceType(v)}
                    className={cn(G_CHIP, selectedServiceType === v ? G_CHIP_ON : G_CHIP_OFF)}>
                    {selectedServiceType === v && <CheckCircle className="h-3.5 w-3.5" />} {l}
                  </button>
                ))}
              </div>
            </div>
            {/* Estado justo debajo del Driver (columna 1, fila 2) */}
            <div className="col-start-1 row-start-2 space-y-1">
              <Label className={G_LABEL}>Estado de la carga</Label>
              <Select value={selectedStatus} onValueChange={setSelectedStatus}>
                <SelectTrigger className={G_INPUT}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="planned">Planned</SelectItem>
                  <SelectItem value="dispatched">Dispatched</SelectItem>
                  <SelectItem value="in_transit">In Transit</SelectItem>
                  <SelectItem value="on_site_pickup">On Site - Pickup</SelectItem>
                  <SelectItem value="picked_up">Picked Up</SelectItem>
                  <SelectItem value="on_site_delivery">On Site - Delivery</SelectItem>
                  <SelectItem value="delivered">Delivered</SelectItem>
                  <SelectItem value="tonu">TONU</SelectItem>
                  <SelectItem value="cancelled">Canceled</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {selectedStatus === 'planned' && (
              <label className="col-span-4 flex items-center gap-2 rounded-2xl bg-[#e8f0fe] dark:bg-blue-950/40 px-3 py-2 text-xs text-[#041e49] dark:text-blue-100 cursor-pointer">
                <input type="checkbox" className="h-4 w-4 accent-[#0b57d0]" checked={autoDispatch} onChange={e => setAutoDispatch(e.target.checked)} />
                <span>Pasar a <strong>Dispatched</strong> automáticamente cuando el driver entregue su carga activa</span>
              </label>
            )}
            <div className="col-span-4 space-y-1">
              <Label className={G_LABEL}>Notas</Label>
              <Textarea placeholder="Notas adicionales de la carga..." value={formData.notes} onChange={e => updateField('notes', e.target.value)} rows={1}
                className="min-h-9 py-2 rounded-lg shadow-none bg-transparent border-[#c4c7c5] dark:border-border focus-visible:ring-1 focus-visible:ring-[#0b57d0] focus-visible:border-[#0b57d0]" />
            </div>
          </div>
        </GSection>

          </div>
          {/* ═══ FIN COLUMNA (Form, visual derecha) ═══ */}

          {/* ═══ COLUMNA IZQUIERDA (visual) — PDF viewer ═══ */}
          <div className="hidden lg:flex flex-col overflow-hidden px-6 py-4 pr-0 gap-3 min-h-0 lg:order-1">
            {/* Extractor compacto arriba */}
            <div className="rounded-3xl border border-dashed border-[#a8c7fa] bg-[#e8f0fe] dark:bg-blue-950/30 px-4 py-3 shrink-0">
              <div className="flex items-center gap-2 mb-2">
                <FileText className="h-4 w-4 text-primary shrink-0" />
                <div className="min-w-0">
                  <h4 className="text-xs font-semibold truncate">{editLoad ? 'Reemplazar Rate Confirmation' : 'Extraer datos del PDF'}</h4>
                  <p className="text-[10px] text-muted-foreground truncate">{editLoad ? 'Sube un PDF nuevo para actualizar' : 'Sube un rate confirmation o BOL'}</p>
                </div>
              </div>
              {extractionStatus === 'idle' && (
                <Button size="sm" className="w-full gap-2 h-10 rounded-full bg-[#0b57d0] hover:bg-[#0842a0] text-white" onClick={() => fileInputRef.current?.click()}>
                  <Upload className="h-4 w-4" /> Seleccionar PDF
                </Button>
              )}
              {(extractionStatus === 'uploading' || extractionStatus === 'processing') && (
                <div className="flex flex-col items-center py-2 space-y-2">
                  <div className="text-5xl font-bold text-foreground tabular-nums">
                    {extractionProgress}<span className="text-3xl">%</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                    <span>{extractionStatus === 'uploading' ? 'Subiendo PDF...' : 'Extrayendo con IA...'}</span>
                  </div>
                  <Progress value={extractionProgress} className="h-1.5 w-full" />
                </div>
              )}
              {extractionStatus === 'done' && (
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs text-green-600 min-w-0">
                    <CheckCircle className="h-3.5 w-3.5 shrink-0" /><span className="truncate">Extracted: <strong>{pdfFileName}</strong></span>
                  </div>
                  <Button variant="ghost" size="sm" className="h-7 text-xs shrink-0" onClick={() => { setExtractionStatus('idle'); fileInputRef.current?.click(); }}>Change</Button>
                </div>
              )}
              {extractionStatus === 'error' && (
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs text-destructive">
                    <AlertCircle className="h-3.5 w-3.5" /><span>Error. Fill in manually.</span>
                  </div>
                  <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setExtractionStatus('idle'); fileInputRef.current?.click(); }}>Retry</Button>
                </div>
              )}
            </div>

            {/* Preview grande abajo (o placeholder) */}
            {pdfPreviewUrl ? (
              <div className="flex-1 min-h-0 flex flex-col rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card overflow-hidden">
                <div className="flex items-center justify-between px-4 py-2 border-b border-[#e3e3e3] dark:border-border shrink-0">
                  <div className="flex items-center gap-1.5 text-xs font-medium min-w-0">
                    <FileText className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="truncate">{pdfFileName || 'PDF Original'}</span>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <Button variant="ghost" size="sm" className="h-6 gap-1 text-[10px] px-1.5" asChild>
                      <a href={pdfPreviewUrl} target="_blank" rel="noopener noreferrer" title="Abrir en pestana nueva">
                        <Eye className="h-3 w-3" />
                      </a>
                    </Button>
                    <Button variant="ghost" size="sm" className="h-6 gap-1 text-[10px] px-1.5" asChild>
                      <a href={pdfPreviewUrl} download={pdfFileName || 'document.pdf'} title="Descargar">
                        <Download className="h-3 w-3" />
                      </a>
                    </Button>
                    <Button variant="ghost" size="sm" className="h-6 gap-1 text-[10px] px-1.5 text-destructive" onClick={removePdf} title="Remover">
                      <X className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
                <iframe src={pdfPreviewUrl} className="flex-1 w-full" title="PDF Preview" />
              </div>
            ) : (
              <div className="flex-1 min-h-0 flex flex-col items-center justify-center rounded-3xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border text-[#444746] dark:text-muted-foreground p-8 text-center">
                <span className="h-16 w-16 rounded-full bg-[#f0f4f9] dark:bg-muted flex items-center justify-center mb-4">
                  <FileText className="h-8 w-8 text-[#0b57d0] dark:text-blue-300" />
                </span>
                <p className="text-sm font-medium">Sube un Rate Confirmation</p>
                <p className="text-xs mt-1">Aparecerá aquí para poder revisarlo mientras completas los datos.</p>
              </div>
            )}
          </div>
          {/* ═══ FIN COLUMNA DERECHA ═══ */}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 px-6 py-3 border-t border-[#e3e3e3] dark:border-border bg-white dark:bg-card shrink-0">
          <Button className="h-10 rounded-full px-5 bg-[#d93025] hover:bg-[#b3261e] text-white font-medium shadow-none" onClick={() => onOpenChange(false)}>Cancelar</Button>
          {canSignRc && (
            <Button onClick={() => handleSubmit(true)} className="h-10 rounded-full px-5 gap-2 bg-[#e37400] hover:bg-[#c56200] text-white font-medium shadow-none" title="Guarda la carga, firma el RC con los datos del driver y lo abre para enviarlo al broker">
              <FileSignature className="h-4 w-4" /> {editLoad ? 'Guardar y firmar RC' : 'Crear y firmar RC'}
            </Button>
          )}
          <Button className="h-10 rounded-full px-5 bg-[#0b57d0] hover:bg-[#0842a0] text-white font-medium shadow-none" onClick={() => handleSubmit(false)}>
            {editLoad ? 'Guardar cambios' : 'Crear Carga'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    {rcReview && (
      <RcReviewDialog
        loadId={rcReview.loadId}
        reference={rcReview.reference}
        preparing={rcReview.preparing}
        onClose={() => {
          // Enviado o cerrado sin enviar: ya se le avisa al driver por WhatsApp (si seguía esperando)
          supabase.functions.invoke('broker-email', { body: { action: 'rc_release', load_id: rcReview.loadId } }).catch(() => {});
          setRcReview(null);
        }}
      />
    )}
    </>
  );
};
