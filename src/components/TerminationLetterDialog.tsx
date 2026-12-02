import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Loader2, FileText, Plus, X } from 'lucide-react';
import { DbDriver } from '@/hooks/useDrivers';
import { generateTerminationLetterPdf, ServiceTerminationInitiator } from '@/lib/onboardingDocPdf';
import SignaturePad from '@/components/onboarding/SignaturePad';
import { supabase } from '@/integrations/supabase/client';
import { toast } from '@/hooks/use-toast';
import { differenceInCalendarDays, differenceInCalendarMonths, format, parseISO } from 'date-fns';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  driver: DbDriver | null;
  truck: any;
  companyName: string;
  onSuccess: (driverId: string, url: string) => void;
}

const INITIATORS: { id: ServiceTerminationInitiator; label: string }[] = [
  { id: 'company', label: 'La empresa' },
  { id: 'driver', label: 'El driver' },
  { id: 'mutual', label: 'Mutuo acuerdo' },
];

// Firma fija de Francisco Monsalve (bucket privado driver-documents)
const SAVED_SIGNATURE_PATH = '_company/signature_francisco_monsalve.jpg';
const SAVED_SIGNATURE_NAME = 'Francisco Monsalve';

/** Descarga la firma guardada y la pasa a PNG con fondo transparente */
async function loadSavedSignature(): Promise<string | null> {
  const { data } = await supabase.storage.from('driver-documents').createSignedUrl(SAVED_SIGNATURE_PATH, 300);
  if (!data?.signedUrl) return null;
  const blob = await (await fetch(data.signedUrl)).blob();
  const src = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < px.data.length; i += 4) {
      if (px.data[i] > 200 && px.data[i + 1] > 200 && px.data[i + 2] > 200) px.data[i + 3] = 0;
    }
    ctx.putImageData(px, 0, 0);
    return c.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(src);
  }
}

const iso = (d: Date) => format(d, 'yyyy-MM-dd');
const us = (s: string) => (s ? format(parseISO(s), 'MM/dd/yyyy') : '');

/**
 * Un solo PDF: carta de terminación del Leasing Agreement + carta de terminación
 * del Service Agreement (ES + EN). Las emite siempre 58 Logistics.
 */
export function TerminationLetterDialog({ open, onOpenChange, driver, truck: truckProp, companyName, onSuccess }: Props) {
  const [loading, setLoading] = useState(false);
  const [representative, setRepresentative] = useState('');
  const [signature, setSignature] = useState<string | null>(null);
  const [useSaved, setUseSaved] = useState(true);
  const [savedSig, setSavedSig] = useState<string | null>(null);
  const [fetchedTruck, setFetchedTruck] = useState<any>(null);
  // Service Agreement
  const [initiator, setInitiator] = useState<ServiceTerminationInitiator>('company');
  const [agreementDate, setAgreementDate] = useState('');
  const [noticeDate, setNoticeDate] = useState(iso(new Date()));
  const [effectiveDate, setEffectiveDate] = useState(iso(new Date()));
  const [noNotice, setNoNotice] = useState(false);
  const [earlyExit, setEarlyExit] = useState(false);
  const [notes, setNotes] = useState('');
  // Deducciones adicionales: monto + motivo (violación de cláusula, multa pendiente, etc.)
  const [extras, setExtras] = useState<{ amount: string; reason: string }[]>([]);

  useEffect(() => {
    if (open) {
      setRepresentative(SAVED_SIGNATURE_NAME);
      setSignature(null);
      setUseSaved(true);
      setFetchedTruck(null);
      if (!savedSig) loadSavedSignature().then(setSavedSig).catch(() => setSavedSig(null));
      setInitiator('company');
      setAgreementDate(driver?.hire_date ? String(driver.hire_date).slice(0, 10) : '');
      setNoticeDate(iso(new Date()));
      setEffectiveDate(iso(new Date()));
      setNotes('');
      setExtras([]);
      // Always fetch the truck directly from DB using the driver's truck_id
      if (driver?.truck_id) {
        supabase.from('trucks' as any).select('*').eq('id', driver.truck_id).maybeSingle()
          .then(({ data }) => { if (data) setFetchedTruck(data); });
      }
    }
  }, [open, driver?.truck_id, driver?.id]);

  // Deducciones sugeridas: solo si el driver termina (Cláusulas Tercera y Cuarta del Service Agreement)
  useEffect(() => {
    const byDriver = initiator === 'driver';
    const shortNotice = !!noticeDate && !!effectiveDate && differenceInCalendarDays(parseISO(effectiveDate), parseISO(noticeDate)) < 7;
    const early = !!agreementDate && !!effectiveDate && differenceInCalendarMonths(parseISO(effectiveDate), parseISO(agreementDate)) < 3;
    setNoNotice(byDriver && shortNotice);
    setEarlyExit(byDriver && early);
  }, [initiator, noticeDate, effectiveDate, agreementDate]);

  if (!driver) return null;

  const truck = fetchedTruck || truckProp;
  const address = [driver.address, driver.city, [driver.state, driver.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');

  const handleGenerate = async () => {
    if (!noticeDate || !effectiveDate) {
      toast({ title: 'Pon la fecha del aviso y la fecha efectiva', variant: 'destructive' });
      return;
    }
    if (!representative.trim()) {
      toast({ title: 'Please enter the representative name', variant: 'destructive' });
      return;
    }
    const sig = useSaved ? savedSig : signature;
    if (!sig) {
      toast({ title: 'Please sign before generating', variant: 'destructive' });
      return;
    }

    const num = (v: string) => Number(v.replace(/[^0-9.]/g, '')) || 0;
    if (extras.some(d => d.reason.trim() && num(d.amount) <= 0)) {
      toast({ title: 'Pon el monto de cada deducción adicional', variant: 'destructive' });
      return;
    }
    const extraDeductions = extras.map(d => ({ amount: num(d.amount), reason: d.reason })).filter(d => d.amount > 0);

    setLoading(true);
    try {
      const dateStr = format(new Date(), 'MM/dd/yyyy');
      const blob = generateTerminationLetterPdf({
        driverName: driver.name,
        companyName: companyName || 'Company',
        year: truck?.year ? String(truck.year) : '',
        make: truck?.make || '',
        model: truck?.model || '',
        vin: truck?.vin || '',
        licensePlate: truck?.license_plate || '',
        representativeName: representative,
        date: dateStr,
        signature: sig,
        service: {
          driverName: driver.name,
          driverAddress: address,
          agreementDate: us(agreementDate),
          noticeDate: us(noticeDate),
          effectiveDate: us(effectiveDate),
          initiator,
          deductions: { noNotice, earlyExit, extra: extraDeductions },
          notes,
          representativeName: representative.trim(),
          date: dateStr,
          signature: sig,
        },
      });

      const path = `${driver.id}/termination_letter_${Date.now()}.pdf`;
      const { error: uploadError } = await supabase.storage.from('driver-documents').upload(path, blob, { contentType: 'application/pdf' });
      if (uploadError) throw uploadError;

      const { error: updateError } = await supabase.from('drivers' as any).update({ termination_letter_url: path } as any).eq('id', driver.id);
      if (updateError) throw updateError;

      toast({ title: 'Termination letter generated and saved' });
      onSuccess(driver.id, path);
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: 'Error generating letter', description: err.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto rounded-[28px] border-0 bg-[#f8fafd] dark:bg-background [&_label]:text-xs [&_label]:font-medium [&_label]:text-[#444746] dark:[&_label]:text-muted-foreground [&_input:not([type=checkbox]):not([type=radio]):not([type=file])]:rounded-lg [&_input]:shadow-none [&_input:not([type=checkbox]):not([type=radio])]:bg-white dark:[&_input]:bg-card [&_input]:border-[#c4c7c5] dark:[&_input]:border-border [&_input:focus-visible]:ring-1 [&_input:focus-visible]:ring-[#0b57d0] [&_input:focus-visible]:border-[#0b57d0] [&_button[role=combobox]]:rounded-lg [&_button[role=combobox]]:shadow-none [&_button[role=combobox]]:bg-white dark:[&_button[role=combobox]]:bg-card [&_button[role=combobox]]:border-[#c4c7c5] dark:[&_button[role=combobox]]:border-border [&_textarea]:rounded-lg [&_textarea]:shadow-none [&_textarea]:bg-white dark:[&_textarea]:bg-card [&_textarea]:border-[#c4c7c5]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[22px] leading-7 font-normal text-[#1f1f1f] dark:text-foreground"><FileText className="h-5 w-5" /> Termination Letter</DialogTitle>
          <DialogDescription className="text-sm text-[#444746] dark:text-muted-foreground">Un solo PDF para {driver.name}: terminación del Leasing Agreement + terminación del Service Agreement</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div><span className="text-muted-foreground text-xs">Driver</span><p className="font-medium">{driver.name}</p></div>
            <div><span className="text-muted-foreground text-xs">Company</span><p className="font-medium">{companyName || '—'}</p></div>
          </div>

          {truck ? (
            <div className="grid grid-cols-2 gap-3 text-sm border-t pt-3">
              <div><span className="text-muted-foreground text-xs">Year</span><p className="font-medium">{truck.year || '—'}</p></div>
              <div><span className="text-muted-foreground text-xs">Make</span><p className="font-medium">{truck.make || '—'}</p></div>
              <div><span className="text-muted-foreground text-xs">Model</span><p className="font-medium">{truck.model || '—'}</p></div>
              <div><span className="text-muted-foreground text-xs">VIN</span><p className="font-medium">{truck.vin || '—'}</p></div>
              <div><span className="text-muted-foreground text-xs">License Plate</span><p className="font-medium">{truck.license_plate || '—'}</p></div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground border-t pt-3">No truck assigned — vehicle fields will be blank.</p>
          )}

          {/* Service Agreement */}
          <div className="border-t pt-3 space-y-3">
            <p className="text-xs font-semibold text-[#1f1f1f] dark:text-foreground">Service Agreement</p>
            <div>
              <Label>¿Quién termina el contrato?</Label>
              <div className="mt-1 flex gap-1.5">
                {INITIATORS.map(o => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => setInitiator(o.id)}
                    className={`flex-1 rounded-full border px-3 py-1.5 text-xs font-medium ${initiator === o.id ? 'bg-[#c2e7ff] border-[#c2e7ff] text-[#001d35]' : 'bg-white dark:bg-card border-[#c4c7c5] dark:border-border text-[#444746] dark:text-muted-foreground'}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <Label>Firma del contrato</Label>
                <Input type="date" value={agreementDate} onChange={e => setAgreementDate(e.target.value)} className="mt-1 px-2 text-xs" />
              </div>
              <div>
                <Label>Fecha del aviso</Label>
                <Input type="date" value={noticeDate} onChange={e => setNoticeDate(e.target.value)} className="mt-1 px-2 text-xs" />
              </div>
              <div>
                <Label>Fecha efectiva</Label>
                <Input type="date" value={effectiveDate} onChange={e => setEffectiveDate(e.target.value)} className="mt-1 px-2 text-xs" />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Deducciones (se marcan solas si aplican)</Label>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={noNotice} onCheckedChange={v => setNoNotice(!!v)} />
                $100 — sin 1 semana de aviso
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={earlyExit} onCheckedChange={v => setEarlyExit(!!v)} />
                $300 — retiro antes de 3 meses
              </label>
              {extras.map((d, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <Input
                    value={d.amount}
                    onChange={e => setExtras(x => x.map((r, j) => (j === i ? { ...r, amount: e.target.value } : r)))}
                    placeholder="$ Monto"
                    inputMode="decimal"
                    className="w-24 h-8 text-xs"
                  />
                  <Input
                    value={d.reason}
                    onChange={e => setExtras(x => x.map((r, j) => (j === i ? { ...r, reason: e.target.value } : r)))}
                    placeholder="Motivo (violación de cláusula, multa...)"
                    className="flex-1 h-8 text-xs"
                  />
                  <button type="button" onClick={() => setExtras(x => x.filter((_, j) => j !== i))} className="h-7 w-7 shrink-0 rounded-full flex items-center justify-center text-[#444746] hover:bg-[#f0f4f9]" title="Quitar">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <button type="button" onClick={() => setExtras(x => [...x, { amount: '', reason: '' }])} className="flex items-center gap-1 text-xs font-medium text-[#0b57d0] hover:underline">
                <Plus className="h-3.5 w-3.5" /> Agregar otra deducción
              </button>
            </div>

            <div>
              <Label>Observaciones (opcional, sale en la carta)</Label>
              <Textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} className="mt-1" placeholder="Motivo u otra nota" />
            </div>
          </div>

          <div className="border-t pt-3">
            <Label htmlFor="representative">Authorized Representative Name</Label>
            <Input id="representative" value={representative} onChange={e => setRepresentative(e.target.value)} placeholder="e.g. Francisco Monsalve" className="mt-1" />
          </div>

          <div className="border-t pt-3">
            <div className="flex items-center justify-between">
              <Label>Signature</Label>
              <label className="flex items-center gap-1.5 text-xs cursor-pointer text-[#444746] dark:text-muted-foreground">
                <Checkbox checked={useSaved} onCheckedChange={v => setUseSaved(!!v)} />
                Usar firma guardada
              </label>
            </div>
            {useSaved ? (
              <div className="mt-1 h-[120px] rounded-lg border border-[#c4c7c5] dark:border-border bg-white flex items-center justify-center">
                {savedSig ? <img src={savedSig} alt="Firma guardada" className="max-h-[110px]" /> : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
              </div>
            ) : (
              <SignaturePad onSignatureChange={setSignature} height={120} />
            )}
          </div>
        </div>

        <DialogFooter>
          <Button className="rounded-full px-4 shadow-none border-[#747775] dark:border-border text-[#0b57d0] dark:text-blue-300 hover:bg-[#e8f0fe] hover:text-[#0b57d0] font-medium bg-transparent" variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>Cancel</Button>
          <Button className="rounded-full px-5 bg-[#0b57d0] hover:bg-[#0842a0] text-white font-medium shadow-none" onClick={handleGenerate} disabled={loading}>
            {loading ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Generating...</> : 'Generate & Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
