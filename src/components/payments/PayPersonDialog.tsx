import { useEffect, useMemo, useState } from 'react';
import { CheckCheck, Loader2, ShieldCheck } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { getTenantId } from '@/hooks/useTenantId';
import type { DbPayment } from '@/hooks/usePayments';
import { ADJUSTMENT_REASONS } from '@/hooks/usePaymentAdjustments';
import { useRecurringDeductions } from '@/hooks/useRecurringDeductions';
import { formatDate, todayET } from '@/lib/dateUtils';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/hooks/use-toast';

interface Adj { payment_id: string; adjustment_type: string; reason: string; description: string | null; amount: number }
export interface PaidItem { payment: DbPayment; adjustment: number; finalAmount: number }

interface Props {
  name: string;
  payments: DbPayment[];
  onClose: () => void;
  /** Ya quedaron en Paid: aquí se genera y se manda el recibo */
  onPaid: (items: PaidItem[]) => void | Promise<void>;
}

const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (a: Adj) => (a.adjustment_type === 'addition' ? Number(a.amount) : -Number(a.amount));
const reasonLabel = (a: Adj) => a.description?.trim() || ADJUSTMENT_REASONS.find(r => r.value === a.reason)?.label || a.reason;
const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

/** Lunes de esta semana y la semana anterior completa (lunes a domingo), hora del Este */
function weeks() {
  const today = todayET();
  const dow = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(today, -dow);
  return { monday, prevFrom: addDays(monday, -7), prevTo: addDays(monday, -1) };
}

/**
 * ¿Ya se le cobró el seguro esta semana? Manda la fecha del PAGO (el ajuste suele agregarse el viernes y pagarse el lunes),
 * y también cuenta si está en un pago que sigue pendiente o si se agregó a mano.
 */
async function insuranceCharge(monday: string, deductionId: string, type: string, recipientIds: string[]) {
  const { data, error } = await supabase.from('payment_adjustments').select('payment_id')
    .gte('created_at', addDays(monday, -30)).or(`reason.eq.weekly_insurance_fee,recurring_deduction_id.eq.${deductionId}`);
  if (error) return { text: null, error };
  const ids = [...new Set(((data as unknown as { payment_id: string }[]) ?? []).map(x => x.payment_id))];
  if (!ids.length) return { text: null, error: null };
  const mine = await supabase.from('payments').select('status, payment_date').in('id', ids)
    .eq('recipient_type', type).in('recipient_id', recipientIds);
  const hit = (mine.data ?? []).find(p => p.status !== 'paid' || (p.payment_date ?? '') >= monday);
  const text = !hit ? null : hit.status === 'paid' ? `ya se cobró el ${formatDate(hit.payment_date)}` : 'ya está en un pago pendiente';
  return { text, error: mine.error };
}

export function PayPersonDialog({ name, payments, onClose, onPaid }: Props) {
  const { deductions } = useRecurringDeductions();
  const [selected, setSelected] = useState(() => new Set(payments.map(p => p.id)));
  const [adjs, setAdjs] = useState<Adj[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [paying, setPaying] = useState(false);

  const type = payments[0].recipient_type;
  const recipientIds = useMemo(() => [...new Set(payments.map(p => p.recipient_id))], [payments]);
  const insurance = deductions.find(d => d.is_active && d.frequency === 'ask_weekly'
    && d.recipient_type === type && recipientIds.includes(d.recipient_id) && d.effective_from <= todayET());

  // Seguro de la semana anterior: siempre arranca apagado, lo decide quien paga
  const [charge, setCharge] = useState(false);
  const [check, setCheck] = useState<{ loads: number | null; charged: string | null } | null>(null);
  const { monday, prevFrom, prevTo } = useMemo(weeks, []);

  // Ajustes al momento, para no pagar con un total viejo
  useEffect(() => {
    let off = false;
    supabase.from('payment_adjustments').select('payment_id, adjustment_type, reason, description, amount')
      .in('payment_id', payments.map(p => p.id)).order('created_at')
      .then(({ data, error }) => {
        if (off) return;
        if (error) setFailed(true); else setAdjs((data as unknown as Adj[]) ?? []);
      });
    return () => { off = true; };
  }, [payments]);

  useEffect(() => {
    if (!insurance) return;
    let off = false;
    (async () => {
      const [charged, worked] = await Promise.all([
        insuranceCharge(monday, insurance.id, type, recipientIds),
        type === 'driver'
          ? supabase.from('loads').select('id', { count: 'exact', head: true })
              .in('driver_id', recipientIds).not('status', 'in', '("cancelled","planned")')
              .lte('pickup_date', prevTo).or(`delivery_date.gte.${prevFrom},and(delivery_date.is.null,pickup_date.gte.${prevFrom})`)
          : Promise.resolve({ count: null, error: null }),
      ]);
      if (off) return;
      if (charged.error || worked.error) { setFailed(true); return; }
      setCheck({
        loads: worked.count,
        charged: charged.text,
      });
    })();
    return () => { off = true; };
  }, [insurance?.id, type, recipientIds, monday, prevFrom, prevTo]);

  const chosen = payments.filter(p => selected.has(p.id));
  const adjOf = (id: string) => (adjs ?? []).filter(a => a.payment_id === id);
  const adjTotal = (id: string) => adjOf(id).reduce((s, a) => s + signed(a), 0);
  const insuranceAmount = insurance && charge ? Number(insurance.amount) : 0;
  const total = chosen.reduce((s, p) => s + Number(p.amount) + adjTotal(p.id), 0) - insuranceAmount;
  const canCharge = !!check && !check.charged && check.loads !== 0;
  const ready = adjs !== null && !failed && (!insurance || !!check);

  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const pay = async () => {
    setPaying(true);
    try {
      // El seguro va en el pago más grande de los elegidos
      const target = [...chosen].sort((a, b) => Number(b.amount) - Number(a.amount))[0];
      if (insurance && insuranceAmount) {
        const { error } = await supabase.from('payment_adjustments').insert({
          payment_id: target.id, adjustment_type: 'deduction', reason: insurance.reason,
          description: `${insurance.description.trim()} ${formatDate(prevFrom)} - ${formatDate(prevTo)}`,
          amount: insuranceAmount, recurring_deduction_id: insurance.id, tenant_id: await getTenantId(),
        } as any);
        if (error) throw new Error(`No se pudo guardar el seguro: ${error.message}`);
      }
      const { data, error } = await supabase.from('payments')
        .update({ status: 'paid', payment_date: todayET() })
        .in('id', chosen.map(p => p.id)).eq('status', 'pending').select('id');
      if (error) throw error;
      if ((data?.length ?? 0) !== chosen.length) {
        throw new Error(`Solo ${data?.length ?? 0} de ${chosen.length} pagos cambiaron a Paid (quizá otra persona ya los pagó). No se envió el recibo.`);
      }
      const items = chosen.map(p => {
        const adjustment = adjTotal(p.id) - (p.id === target.id ? insuranceAmount : 0);
        return { payment: { ...p, status: 'paid', payment_date: todayET() }, adjustment, finalAmount: Number(p.amount) + adjustment };
      });
      onClose();
      await onPaid(items);
    } catch (e: any) {
      toast({ title: 'Revisa este pago', description: e.message, variant: 'destructive' });
      onClose();
    } finally {
      setPaying(false);
    }
  };

  return (
    <Dialog open onOpenChange={o => { if (!o && !paying) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[88vh] overflow-y-auto rounded-[28px] border-0 bg-[#f8fafd] dark:bg-background">
        <DialogHeader>
          <DialogTitle className="text-[22px] leading-7 font-normal text-[#1f1f1f] dark:text-foreground">Pagar a {name.trim()}</DialogTitle>
          <DialogDescription>Marca los pagos como Paid y envía un solo recibo. No mueve dinero del banco.</DialogDescription>
        </DialogHeader>

        <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card divide-y">
          {payments.map(p => (
            <label key={p.id} className="flex items-start gap-3 px-4 py-3 cursor-pointer">
              <Checkbox className="mt-0.5" checked={selected.has(p.id)} onCheckedChange={() => toggle(p.id)} />
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-medium">#{p.load_reference}</span>
                <span className="block text-xs text-[#444746] dark:text-muted-foreground">Base {money(Number(p.amount))}</span>
                {adjOf(p.id).map((a, i) => (
                  <span key={i} className={`block text-xs ${signed(a) < 0 ? 'text-[#b3261e]' : 'text-[#188038]'}`}>
                    {signed(a) > 0 ? '+' : ''}{money(signed(a))} {reasonLabel(a)}
                  </span>
                ))}
              </span>
              <span className="text-sm font-medium">{money(Number(p.amount) + adjTotal(p.id))}</span>
            </label>
          ))}
        </div>

        {insurance && (
          <div className="flex items-center gap-3 rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card px-4 py-3">
            <ShieldCheck className="h-5 w-5 text-[#0b57d0] shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{insurance.description.trim()}: {money(Number(insurance.amount))}</p>
              <p className="text-xs text-[#444746] dark:text-muted-foreground">
                Semana anterior ({formatDate(prevFrom).slice(0, 5)} – {formatDate(prevTo).slice(0, 5)}):{' '}
                {!check ? 'revisando…'
                  : check.charged ? check.charged
                  : check.loads === 0 ? 'no trabajó, no se cobra'
                  : check.loads === null ? 'confirma que trabajó antes de cobrar'
                  : `trabajó (${check.loads} ${check.loads === 1 ? 'carga' : 'cargas'})`}
              </p>
            </div>
            <Switch checked={charge} onCheckedChange={setCharge} disabled={!canCharge || paying} aria-label="Cobrar el seguro" />
          </div>
        )}

        {failed && <p className="text-sm text-[#b3261e]">No se pudieron cargar los descuentos. Cierra y vuelve a intentar.</p>}

        <div className="flex items-center justify-between px-1">
          <span className="text-sm text-[#444746] dark:text-muted-foreground">Total · {chosen.length} {chosen.length === 1 ? 'pago' : 'pagos'}</span>
          <span className={`text-2xl ${total < 0 ? 'text-[#b3261e]' : ''}`}>{adjs ? money(total) : '…'}</span>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="ghost" className="h-10 rounded-full px-5 text-[#0b57d0] hover:text-[#0b57d0] hover:bg-[#e8f0fe] font-medium" onClick={onClose} disabled={paying}>Cancelar</Button>
          <Button className="h-10 rounded-full px-6 gap-1.5 bg-[#0b57d0] hover:bg-[#0842a0] text-white font-medium" onClick={pay} disabled={!ready || paying || chosen.length === 0 || total < 0}>
            {paying ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCheck className="h-4 w-4" />} Confirmar pago
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
