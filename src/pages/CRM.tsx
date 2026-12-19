import { useEffect, useMemo, useRef, useState } from 'react';
import { SEARCH_PILL } from '@/components/FilterChip';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Contact, Plus, Search, Phone, MessageCircle, Globe, UserCheck, PenLine, CalendarClock, AlertCircle,
  Users as UsersIcon, CalendarCheck, Trophy, Bell, Trash2, Loader2, Send, Check, X, UserX, Undo2, ChevronRight,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { StatTiles } from '@/components/StatTiles';
import { WhatsAppGroupSelect } from '@/components/WhatsAppGroupSelect';
import { supabase } from '@/integrations/supabase/client';
import { getTenantId } from '@/hooks/useTenantId';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { BookingAgenda } from '@/components/crm/BookingAgenda';
import { CrmCalendar } from '@/components/crm/CrmCalendar';
import { useCompanies } from '@/hooks/useCompanies';

type Stage = 'new' | 'meeting_scheduled' | 'meeting_done' | 'client' | 'active_client' | 'not_qualified';

interface CrmContact {
  id: string;
  name: string;
  phone: string | null;
  phone_key: string | null;
  email: string | null;
  city: string | null;
  vehicle: string | null;
  service: string | null;
  source: string;
  stage: Stage;
  next_action: string | null;
  next_action_type: 'reminder' | 'client_message';
  next_action_at: string | null;
  reminder_sent_at: string | null;
  has_medical_card: boolean;
  has_active_mc: boolean;
  has_eld: boolean;
  meeting: { checks?: Record<string, boolean>; sent?: Record<string, string>; answers?: Record<string, MeetingAnswer>; first_at?: string | null } | null;
  whatsapp_group_id: string | null;
  whatsapp_group_name: string | null;
  referred_by: string | null;
  /** No calificado: motivo, comentario, fecha y etapa en la que estaba */
  lost_reason?: string | null;
  lost_note?: string | null;
  lost_at?: string | null;
  lost_from_stage?: string | null;
  created_at: string;
  updated_at: string;
}

/** Respuesta de la primera reunión: SÍ / NO y comentario */
interface MeetingAnswer { a?: 'yes' | 'no'; c?: string }

interface CrmNote {
  id: string;
  kind: string;
  body: string;
  created_by: string | null;
  created_at: string;
  call_at: string | null;
  call_result: string | null;
}

const STAGES: { id: Stage; label: string; tint: string }[] = [
  { id: 'new', label: 'Nuevo', tint: 'bg-[#5f6368]' },
  { id: 'meeting_scheduled', label: 'Reunión agendada', tint: 'bg-[#0b57d0]' },
  { id: 'meeting_done', label: 'Reunión hecha', tint: 'bg-[#e37400]' },
  { id: 'client', label: 'Cliente registrado', tint: 'bg-[#188038]' },
  // Pasa aquí solo cuando su driver recibe su primera carga (trigger en loads)
  { id: 'active_client', label: 'Cliente activo', tint: 'bg-[#0d652d]' },
];
const STAGE_LABEL = Object.fromEntries(STAGES.map(s => [s.id, s.label])) as Record<Stage, string>;

const SOURCE: Record<string, { label: string; icon: typeof Globe }> = {
  whatsapp: { label: 'WhatsApp', icon: MessageCircle },
  web: { label: 'Web', icon: Globe },
  onboarding: { label: 'Onboarding', icon: UserCheck },
  manual: { label: 'Manual', icon: PenLine },
};

const SERVICES = ['OWNER OPERATOR', 'DISPATCH SERVICE', 'COMPANY DRIVER'];
const VEHICLES = ['BOXTRUCK', 'HOTSHOT'];

/** Pasos de la reunión; los que tienen `send` mandan su texto al grupo del cliente */
const MEETING_STEPS: { id: string; label: string; send?: boolean; /** sin SÍ/NO, solo la respuesta escrita */ textOnly?: boolean; placeholder?: string }[] = [
  { id: 'referido', label: 'Referido' },
  { id: 'service_info', label: 'Información del Servicio', send: true },
  { id: 'own_mc', label: 'MC# Propio' },
  { id: 'our_mc', label: 'MC# Nuestro' },
  { id: 'medical_card', label: 'Medical Card', send: true },
  { id: 'eld', label: 'Libro Electrónico MC# Nuestro', send: true },
  { id: 'eld_own_mc', label: 'Libro Electrónico MC# Propio', send: true },
  { id: 'equip_hotshot', label: 'Equipos para HOTSHOT', send: true },
  { id: 'equip_boxtruck', label: 'Equipos para BOXTRUCK', send: true },
  { id: 'cargo_insurance', label: '¿Tiene seguro de carga?' },
  { id: 'start_date', label: '¿Cuándo estima comenzar?', textOnly: true, placeholder: 'Ej: la próxima semana, 1 de diciembre...' },
  { id: 'otr', label: '¿Tiene pensado viajar OTR?', placeholder: '¿Cuánto tiempo?' },
];

/** "Juan Perez HS LB": HS = hotshot, 26BT = box truck, LB = referido */
const suggestedGroupName = (name: string, vehicle: string, referred: boolean) =>
  [name.trim(), vehicle === 'HOTSHOT' ? 'HS' : vehicle === 'BOXTRUCK' ? '26BT' : '', referred ? 'LB' : '']
    .filter(Boolean).join(' ');

const invokeGroups = async (body: Record<string, unknown>) => {
  const { data, error } = await supabase.functions.invoke('whatsapp-groups', { body });
  if (data?.error) throw new Error(data.error);
  if (error) {
    const detail = await (error as any).context?.json?.().catch(() => null);
    throw new Error(detail?.error ?? error.message);
  }
  return data;
};

function MeetingSection({ contact, name, vehicle, scheduledAt }: { contact: CrmContact; name: string; vehicle: string; /** reunión agendada, en hora local (datetime-local) */ scheduledAt?: string }) {
  const qc = useQueryClient();
  const [checks, setChecks] = useState<Record<string, boolean>>(contact.meeting?.checks ?? {});
  const [sent, setSent] = useState<Record<string, string>>(contact.meeting?.sent ?? {});
  const [answers, setAnswers] = useState<Record<string, MeetingAnswer>>(contact.meeting?.answers ?? {});
  const [firstAt, setFirstAt] = useState(toLocalInput(contact.meeting?.first_at ?? null));
  const [group, setGroup] = useState({ id: contact.whatsapp_group_id, name: contact.whatsapp_group_name });
  const [busy, setBusy] = useState<string | null>(null);
  const [referredBy, setReferredBy] = useState(contact.referred_by ?? '');

  /** Quién lo refirió: se guarda al salir del campo; escribir un nombre marca "Referido" */
  const saveReferredBy = async () => {
    const value = referredBy.trim();
    if (value === (contact.referred_by ?? '')) return;
    const nextChecks = value && !checks.referido ? { ...checks, referido: true } : checks;
    if (nextChecks !== checks) setChecks(nextChecks);
    const { error } = await supabase.from('crm_contacts' as any)
      .update({ referred_by: value || null, meeting: { ...contact.meeting, checks: nextChecks, sent, answers, first_at: firstAt ? new Date(firstAt).toISOString() : null } } as any).eq('id', contact.id);
    if (error) { toast.error(error.message); return; }
    qc.invalidateQueries({ queryKey: ['crm_contacts'] });
  };

  // Se guarda solo al dejar de escribir y al cerrar la ventana (antes solo al salir del campo y se perdía)
  const saveRefLatest = useRef(saveReferredBy);
  saveRefLatest.current = saveReferredBy;
  useEffect(() => {
    const t = setTimeout(() => saveRefLatest.current(), 800);
    return () => clearTimeout(t);
  }, [referredBy]);
  useEffect(() => () => { saveRefLatest.current(); }, []);

  const suggested = suggestedGroupName(name, vehicle, !!checks.referido);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['crm_contacts'] });
    qc.invalidateQueries({ queryKey: ['crm_notes', contact.id] });
    qc.invalidateQueries({ queryKey: ['crm_calls'] });
  };

  /** Fecha y hora de la primera reunión */
  const saveFirstAt = async (value: string) => {
    setFirstAt(value);
    const { error } = await supabase.from('crm_contacts' as any)
      .update({ meeting: { ...contact.meeting, checks, sent, answers, first_at: value ? new Date(value).toISOString() : null } } as any).eq('id', contact.id);
    if (error) toast.error(error.message);
    else qc.invalidateQueries({ queryKey: ['crm_contacts'] });
  };

  /** Guarda la respuesta (SÍ/NO y comentario); SÍ marca el paso como hecho */
  const saveAnswer = async (id: string, patch: MeetingAnswer) => {
    const nextAnswers = { ...answers, [id]: { ...answers[id], ...patch } };
    const nextChecks = patch.a ? { ...checks, [id]: patch.a === 'yes' } : checks;
    setAnswers(nextAnswers);
    setChecks(nextChecks);
    const { error } = await supabase.from('crm_contacts' as any)
      .update({ meeting: { ...contact.meeting, checks: nextChecks, sent, answers: nextAnswers, first_at: firstAt ? new Date(firstAt).toISOString() : null } } as any).eq('id', contact.id);
    if (error) toast.error(error.message);
    else qc.invalidateQueries({ queryKey: ['crm_contacts'] });
  };

  /** Vincular un grupo que ya existe (o quitarlo) */
  const linkGroup = async (id: string | null, gName: string | null) => {
    const { error } = await supabase.from('crm_contacts' as any)
      .update({ whatsapp_group_id: id, whatsapp_group_name: gName } as any).eq('id', contact.id);
    if (error) { toast.error(error.message); return; }
    const tenantId = await getTenantId();
    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from('crm_notes' as any).insert({
      tenant_id: tenantId, contact_id: contact.id, kind: 'system', created_by: user?.id ?? null,
      body: id ? `Grupo de WhatsApp vinculado: ${gName ?? id}` : 'Se quitó el grupo de WhatsApp',
    } as any);
    setGroup({ id, name: gName });
    toast.success(id ? 'Grupo vinculado' : 'Grupo quitado');
    refresh();
  };

  const sendStep = async (id: string, label: string) => {
    if (sent[id] && !window.confirm(`"${label}" ya se envió. ¿Enviarlo de nuevo?`)) return;
    setBusy(id);
    try {
      const r = await invokeGroups(id === 'welcome'
        ? { action: 'crm_send_welcome', contact_id: contact.id }
        : { action: 'crm_send_step', contact_id: contact.id, step: id });
      setSent(s => ({ ...s, [id]: r.sent_at }));
      if (id !== 'welcome') setChecks(c => ({ ...c, [id]: true }));
      toast.success(`${label} enviado al grupo`);
      refresh();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  // Preguntas respondidas (las de antes, marcadas con el check, cuentan como SÍ)
  const answerOf = (id: string) => answers[id]?.a ?? (checks[id] ? 'yes' : undefined);
  const answered = (st: typeof MEETING_STEPS[number]) => (st.textOnly ? !!answers[st.id]?.c : !!answerOf(st.id));
  const done = MEETING_STEPS.filter(answered).length;

  return (
    <div className={G_CARD + ' space-y-2'}>
      <div className="flex items-center gap-3">
        <p className="text-base font-medium text-[#1f1f1f] dark:text-foreground flex-1">Primera reunión</p>
        <span className="text-xs font-medium text-[#444746] dark:text-muted-foreground">{done} de {MEETING_STEPS.length}</span>
      </div>
      <div className="h-1 rounded-full bg-[#e3e3e3] dark:bg-muted overflow-hidden">
        <div className="h-full rounded-full bg-[#0b57d0] transition-all" style={{ width: `${(done / MEETING_STEPS.length) * 100}%` }} />
      </div>

      {/* Fecha y hora de la primera reunión: calendario del navegador + atajos de un clic */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-[#f0f4f9] dark:bg-muted/60 px-3 py-2">
        <CalendarClock className="h-4 w-4 text-[#0b57d0] dark:text-blue-300 shrink-0" />
        <span className="text-xs font-medium text-[#444746] dark:text-muted-foreground">Fecha y hora</span>
        <Input type="datetime-local" value={firstAt} onChange={e => saveFirstAt(e.target.value)}
          className="h-8 w-[210px] text-sm rounded-lg shadow-none bg-white dark:bg-card border-[#c4c7c5] dark:border-border" />
        <button type="button" onClick={() => saveFirstAt(toLocalInput(new Date().toISOString()))}
          className="h-7 px-3 rounded-full text-xs font-medium border border-[#747775] dark:border-border text-[#0b57d0] dark:text-blue-300 hover:bg-[#e8f0fe]">Ahora</button>
        {scheduledAt && scheduledAt !== firstAt && (
          <button type="button" onClick={() => saveFirstAt(scheduledAt)}
            className="h-7 px-3 rounded-full text-xs font-medium border border-[#747775] dark:border-border text-[#0b57d0] dark:text-blue-300 hover:bg-[#e8f0fe]">La agendada</button>
        )}
        {firstAt && (
          <button type="button" onClick={() => saveFirstAt('')} title="Quitar fecha"
            className="h-7 w-7 rounded-full flex items-center justify-center text-[#444746] hover:bg-[#e3e8ef]"><X className="h-3.5 w-3.5" /></button>
        )}
      </div>

      {group.id ? (
        <div className="space-y-1">
          <p className="text-xs flex items-center gap-1.5 text-green-700 dark:text-green-400">
            <MessageCircle className="h-3.5 w-3.5" /> Grupo de WhatsApp
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex-1 min-w-[220px]">
              <WhatsAppGroupSelect compact className="" groupId={group.id} groupName={group.name} onChange={linkGroup} />
            </div>
            <Button
              size="sm"
              onClick={() => sendStep('welcome', 'Bienvenida')}
              disabled={busy !== null}
              title={sent.welcome ? `Enviada ${fmt(sent.welcome)} — clic para reenviar` : 'Enviar el mensaje de bienvenida al grupo'}
              className={cn('h-8 rounded-full px-3 gap-1.5 text-xs font-medium shadow-none',
                sent.welcome ? 'bg-[#c4eed0] text-[#0d652d] hover:bg-[#b3e6c2]' : 'bg-[#0b57d0] hover:bg-[#0842a0] text-white')}
            >
              {busy === 'welcome' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : sent.welcome ? <Check className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />}
              {sent.welcome ? 'Bienvenida enviada' : 'Enviar bienvenida'}
            </Button>
          </div>
          {sent.welcome && <p className="text-[11px] text-[#188038] dark:text-emerald-400">Bienvenida enviada {fmt(sent.welcome)}</p>}
        </div>
      ) : (
        <div className="space-y-2">
        {suggested && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">Crea el grupo desde el teléfono con el nombre:</span>
            <button
              type="button"
              className="font-medium underline decoration-dotted"
              title="Copiar"
              onClick={() => { navigator.clipboard?.writeText(suggested); toast.success('Nombre copiado'); }}
            >
              {suggested}
            </button>
          </div>
        )}
        <div className="space-y-1">
          <p className="text-[11px] text-muted-foreground">Después vincúlalo aquí:</p>
          <WhatsAppGroupSelect compact className="" groupId={null} groupName={null} onChange={linkGroup} />
        </div>
        </div>
      )}

      <div className="divide-y divide-[#f0f0f0] dark:divide-border">
        {MEETING_STEPS.map(step => {
          const a = answerOf(step.id);
          return (
            <div key={step.id} className="flex flex-wrap md:flex-nowrap items-center gap-2 py-1.5">
                <span className="w-full md:w-60 shrink-0 text-sm font-medium text-[#1f1f1f] dark:text-foreground">{step.label}</span>
                {/* SÍ / NO */}
                {step.textOnly ? <span className="hidden md:block w-[94px] shrink-0" /> : <div className="inline-flex rounded-full border border-[#c4c7c5] dark:border-border overflow-hidden shrink-0">
                  {(['yes', 'no'] as const).map((v, k) => (
                    <button key={v} type="button" onClick={() => saveAnswer(step.id, { a: v })}
                      className={cn('h-7 px-3 text-xs font-medium inline-flex items-center gap-1 transition-colors', k > 0 && 'border-l border-[#c4c7c5] dark:border-border',
                        a === v
                          ? (v === 'yes' ? 'bg-[#188038] text-white' : 'bg-[#d93025] text-white')
                          : 'text-[#444746] dark:text-muted-foreground hover:bg-[#f0f4f9] dark:hover:bg-muted')}>
                      {a === v && <Check className="h-3.5 w-3.5" />} {v === 'yes' ? 'SÍ' : 'NO'}
                    </button>
                  ))}
                </div>}
                {/* Comentario (en Referido: quién lo refirió) */}
                <div className="flex-1 min-w-[180px]">
                {step.id === 'referido' ? (
                  <Input
                    value={referredBy}
                    onChange={e => setReferredBy(e.target.value)}
                    onBlur={saveReferredBy}
                    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                    placeholder="¿Quién lo refirió?"
                    className="h-7 text-sm rounded-lg shadow-none bg-[#f8fafd] dark:bg-muted/40 border-[#e3e3e3] dark:border-border"
                  />
                ) : (
                  <CommentInput value={answers[step.id]?.c ?? ''} placeholder={step.placeholder} onSave={c => saveAnswer(step.id, { c })} />
                )}
                </div>
                {step.send && (
                  <Button
                    size="sm" variant="outline"
                    className={cn('h-7 px-2.5 gap-1 text-xs rounded-full shadow-none shrink-0',
                      sent[step.id] ? 'bg-[#188038] text-white border-[#188038] hover:bg-[#137333] hover:text-white' : 'border-[#747775] text-[#0b57d0] hover:bg-[#e8f0fe] hover:text-[#0b57d0]')}
                    onClick={() => sendStep(step.id, step.label)}
                    disabled={busy !== null || !group.id}
                    title={!group.id ? 'Primero vincula el grupo de WhatsApp' : sent[step.id] ? `Enviado ${fmt(sent[step.id])} — clic para reenviar` : 'Enviar al grupo de WhatsApp'}
                  >
                    {busy === step.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : sent[step.id] ? <Check className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />}
                    {sent[step.id] ? 'Enviado' : 'Enviar'}
                  </Button>
                )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Comentario de una pregunta: se guarda al salir del campo o con Enter */
function CommentInput({ value, onSave, placeholder }: { value: string; onSave: (v: string) => void; placeholder?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  // Guarda al dejar de escribir y al cerrar la ventana, no solo al salir del campo
  const saved = useRef(value);
  useEffect(() => { saved.current = value; }, [value]);
  const latest = useRef({ v, onSave });
  latest.current = { v, onSave };
  const flush = () => {
    const t = latest.current.v.trim();
    if (t !== saved.current) { saved.current = t; latest.current.onSave(t); }
  };
  useEffect(() => {
    const t = setTimeout(flush, 800);
    return () => clearTimeout(t);
  }, [v]);
  useEffect(() => () => flush(), []);
  return (
    <Input
      value={v}
      onChange={e => setV(e.target.value)}
      onBlur={flush}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      placeholder={placeholder ?? 'Comentario...'}
      className="h-7 text-sm rounded-lg shadow-none bg-[#f8fafd] dark:bg-muted/40 border-[#e3e3e3] dark:border-border"
    />
  );
}

const CALL_RESULTS: Record<string, { label: string; icon: string }> = {
  answered: { label: 'Contestó', icon: '✅' },
  no_answer: { label: 'No contestó', icon: '❌' },
  voicemail: { label: 'Buzón de voz', icon: '📩' },
  call_back: { label: 'Pidió que lo llamen después', icon: '⏰' },
  not_interested: { label: 'No le interesa', icon: '🚫' },
};

/** "hoy", "ayer", "hace 2 días" */
const ago = (iso: string) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return 'hoy';
  if (days === 1) return 'ayer';
  return `hace ${days} días`;
};

interface CallSummary { count: number; last: string }

/** Formulario para registrar o editar una llamada */
/** Motivos por los que no se le puede dar el servicio */
const LOST_REASONS = [
  'No tiene MC/DOT', 'Seguro', 'Equipo no compatible', 'Zona que no cubrimos',
  'Sin experiencia', 'No le interesa el precio', 'No contesta', 'Otro',
];

function NotQualifiedDialog({ open, name, onClose, onConfirm }: {
  open: boolean; name: string; onClose: () => void; onConfirm: (reason: string, note: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) { setReason(''); setNote(''); } }, [open]);
  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="sm:max-w-md rounded-[28px] border-0 bg-[#f8fafd] dark:bg-background">
        <DialogHeader className="space-y-0">
          <div className="flex items-center gap-3">
            <span className="h-11 w-11 rounded-full bg-[#f9dedc] dark:bg-red-900/40 text-[#410e0b] dark:text-red-200 flex items-center justify-center shrink-0">
              <UserX className="h-5 w-5" />
            </span>
            <div>
              <DialogTitle className="text-[22px] leading-7 font-normal text-[#1f1f1f] dark:text-foreground">No calificado</DialogTitle>
              <p className="text-sm text-[#444746] dark:text-muted-foreground">{name} sale del tablero. Lo puedes reactivar cuando quieras.</p>
            </div>
          </div>
        </DialogHeader>
        <div className="rounded-3xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border px-4 py-3 space-y-3">
          <p className="text-xs font-medium text-[#444746] dark:text-muted-foreground">Motivo</p>
          <div className="flex flex-wrap gap-2">
            {LOST_REASONS.map(r => (
              <button key={r} type="button" onClick={() => setReason(r)}
                className={cn('inline-flex items-center gap-1.5 rounded-lg h-8 px-3 text-sm font-medium border transition-colors',
                  reason === r ? 'bg-[#c2e7ff] border-[#c2e7ff] text-[#001d35] dark:bg-blue-900/50 dark:border-blue-900/50 dark:text-blue-100'
                    : 'border-[#c4c7c5] dark:border-border text-[#444746] dark:text-muted-foreground hover:bg-[#f0f4f9] dark:hover:bg-muted')}>
                {reason === r && <Check className="h-4 w-4" />} {r}
              </button>
            ))}
          </div>
          <div className="space-y-1">
            <p className="text-xs font-medium text-[#444746] dark:text-muted-foreground">Comentario (opcional)</p>
            <Textarea rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="Ej: tiene el MC con menos de 6 meses"
              className="rounded-lg shadow-none bg-white dark:bg-card border-[#c4c7c5] dark:border-border focus-visible:ring-1 focus-visible:ring-[#0b57d0]" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" className="h-10 rounded-full px-5 text-[#0b57d0] hover:text-[#0b57d0] hover:bg-[#e8f0fe] dark:text-blue-300 font-medium" onClick={onClose}>Cancelar</Button>
          <Button className="h-10 rounded-full px-6 bg-[#d93025] hover:bg-[#b3261e] text-white font-medium" disabled={!reason || saving}
            onClick={async () => { setSaving(true); try { await onConfirm(reason, note.trim()); } finally { setSaving(false); } }}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />} Marcar como no calificado
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Lista de contactos no calificados: motivo, fecha, abrir y reactivar */
function NotQualifiedList({ open, contacts, onClose, onOpen }: {
  open: boolean; contacts: CrmContact[]; onClose: () => void; onOpen: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<string | null>(null);
  const list = contacts.filter(c => c.stage === 'not_qualified')
    .sort((a, b) => (b.lost_at ?? b.updated_at).localeCompare(a.lost_at ?? a.updated_at));
  const counts = list.reduce<Record<string, number>>((m, c) => { const r = c.lost_reason || 'Otro'; m[r] = (m[r] ?? 0) + 1; return m; }, {});
  const shown = filter ? list.filter(c => (c.lost_reason || 'Otro') === filter) : list;
  const reactivate = async (c: CrmContact) => {
    const back = (c.lost_from_stage && c.lost_from_stage !== 'not_qualified' ? c.lost_from_stage : 'meeting_done') as Stage;
    const { error } = await supabase.from('crm_contacts' as any)
      .update({ stage: back, lost_reason: null, lost_note: null, lost_at: null, lost_from_stage: null } as any).eq('id', c.id);
    if (error) { toast.error(error.message); return; }
    toast.success(`${c.name} volvió al tablero (${STAGE_LABEL[back] ?? back})`);
    qc.invalidateQueries({ queryKey: ['crm_contacts'] });
  };
  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] flex flex-col rounded-[28px] border-0 bg-[#f8fafd] dark:bg-background">
        <DialogHeader className="space-y-0">
          <div className="flex items-center gap-3">
            <span className="h-11 w-11 rounded-full bg-[#f9dedc] dark:bg-red-900/40 text-[#410e0b] dark:text-red-200 flex items-center justify-center shrink-0">
              <UserX className="h-5 w-5" />
            </span>
            <div>
              <DialogTitle className="text-[22px] leading-7 font-normal text-[#1f1f1f] dark:text-foreground">No calificados · {list.length}</DialogTitle>
              <p className="text-sm text-[#444746] dark:text-muted-foreground">Prospectos a los que no se les pudo dar el servicio</p>
            </div>
          </div>
        </DialogHeader>
        {/* Cuántos por motivo (clic para filtrar) */}
        {list.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([r, n]) => (
              <button key={r} type="button" onClick={() => setFilter(f => (f === r ? null : r))}
                className={cn('inline-flex items-center gap-1.5 rounded-lg h-8 px-3 text-xs font-medium border transition-colors',
                  filter === r ? 'bg-[#c2e7ff] border-[#c2e7ff] text-[#001d35]' : 'bg-white dark:bg-card border-[#c4c7c5] dark:border-border text-[#444746] dark:text-muted-foreground hover:bg-[#f0f4f9]')}>
                {filter === r && <Check className="h-3.5 w-3.5" />} {r}
                <span className="rounded-full bg-[#d93025] text-white px-1.5 text-[10px] leading-4">{n}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5">
          {shown.length === 0 && <p className="text-sm text-[#444746] dark:text-muted-foreground py-6 text-center">No hay contactos no calificados.</p>}
          {shown.map(c => (
            <div key={c.id} className="rounded-2xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border px-4 py-3 flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => onOpen(c.id)} className="text-[15px] text-[#1f1f1f] dark:text-foreground hover:underline text-left">{c.name || c.phone}</button>
                  <span className="rounded-md bg-[#d93025] text-white px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide">{c.lost_reason || 'Otro'}</span>
                </div>
                <p className="text-xs text-[#444746] dark:text-muted-foreground">
                  {[c.phone, c.vehicle, c.lost_at ? `Descartado ${fmt(c.lost_at)}` : null].filter(Boolean).join(' · ')}
                </p>
                {c.lost_note && <p className="text-sm text-[#1f1f1f] dark:text-foreground mt-1">{c.lost_note}</p>}
              </div>
              <Button size="sm" variant="outline" onClick={() => reactivate(c)}
                className="h-8 rounded-full px-3 gap-1.5 shadow-none border-[#747775] dark:border-border text-[#0b57d0] dark:text-blue-300 hover:bg-[#e8f0fe] hover:text-[#0b57d0] font-medium shrink-0">
                <Undo2 className="h-3.5 w-3.5" /> Reactivar
              </Button>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CallDialog({ open, initial, onClose, onSave }: {
  open: boolean;
  initial?: { call_at: string; call_result: string; body: string };
  onClose: () => void;
  onSave: (v: { call_at: string; call_result: string; body: string; next_call: string }) => Promise<void>;
}) {
  const [v, setV] = useState({ call_at: '', call_result: 'answered', body: '', next_call: '' });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setV({
      call_at: initial?.call_at ?? toLocalInput(new Date().toISOString()),
      call_result: initial?.call_result ?? 'answered',
      body: initial?.body ?? '',
      next_call: '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = async () => {
    if (!v.call_at) { toast.error('Indica la fecha y hora de la llamada'); return; }
    setSaving(true);
    try { await onSave(v); onClose(); } catch { /* el error ya se mostró */ } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={o => !o && onClose()}>
      <DialogContent className="sm:max-w-md rounded-[28px] border-0 bg-[#f8fafd] dark:bg-background">
        <DialogHeader className="space-y-0">
          <div className="flex items-center gap-3">
            <span className="h-11 w-11 rounded-full bg-[#d3e3fd] dark:bg-blue-900/40 text-[#041e49] dark:text-blue-200 flex items-center justify-center shrink-0">
              <Phone className="h-5 w-5" />
            </span>
            <div>
              <DialogTitle className="text-[22px] leading-7 font-normal text-[#1f1f1f] dark:text-foreground">{initial ? 'Editar llamada' : 'Registrar llamada'}</DialogTitle>
              <p className="text-sm text-[#444746] dark:text-muted-foreground">Resultado y lo que se habló</p>
            </div>
          </div>
        </DialogHeader>
        <div className="grid gap-2.5 rounded-3xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border px-4 py-3">
          <div className="space-y-1">
            <Label className="text-xs font-medium text-[#444746] dark:text-muted-foreground">Fecha y hora de la llamada</Label>
            <Input className={INPUT} type="datetime-local" value={v.call_at} onChange={e => setV(x => ({ ...x, call_at: e.target.value }))} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-[#444746] dark:text-muted-foreground">Resultado</Label>
            <Select value={v.call_result} onValueChange={r => setV(x => ({ ...x, call_result: r }))}>
              <SelectTrigger className={INPUT}><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(CALL_RESULTS).map(([k, r]) => <SelectItem key={k} value={k}>{r.icon} {r.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-[#444746] dark:text-muted-foreground">Anotaciones</Label>
            <Textarea className="rounded-lg shadow-none border-[#c4c7c5] dark:border-border focus-visible:ring-1 focus-visible:ring-[#0b57d0]" rows={4} placeholder="Qué se habló, qué necesita, qué quedó pendiente..." value={v.body} onChange={e => setV(x => ({ ...x, body: e.target.value }))} />
          </div>
          {!initial && (
            <div className="space-y-1">
              <Label className="text-xs font-medium text-[#444746] dark:text-muted-foreground">Próxima llamada (opcional)</Label>
              <Input className={INPUT} type="datetime-local" value={v.next_call} onChange={e => setV(x => ({ ...x, next_call: e.target.value }))} />
              <p className="text-[11px] text-muted-foreground">Queda como próxima acción y te llega el recordatorio al grupo de administración.</p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" className="h-10 rounded-full px-5 text-[#0b57d0] hover:text-[#0b57d0] hover:bg-[#e8f0fe] dark:text-blue-300 font-medium" onClick={onClose}>Cancelar</Button>
          <Button className="h-10 rounded-full px-6 bg-[#0b57d0] hover:bg-[#0842a0] text-white font-medium" onClick={save} disabled={saving}>{saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}Guardar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Nota o llamada del historial, con editar y borrar (las del sistema no se tocan) */
function NoteItem({ n, userName, onChanged }: { n: CrmNote; userName?: string; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(n.body);
  const [callEdit, setCallEdit] = useState(false);
  const editable = ['note', 'meeting', 'call'].includes(n.kind);
  const isCall = n.kind === 'call';
  const result = n.call_result ? CALL_RESULTS[n.call_result] : null;

  const update = async (changes: Record<string, unknown>) => {
    const { error } = await supabase.from('crm_notes' as any)
      .update({ ...changes, updated_at: new Date().toISOString() } as any).eq('id', n.id);
    if (error) { toast.error(error.message); throw error; }
    onChanged();
  };
  const remove = async () => {
    if (!window.confirm(isCall ? '¿Borrar esta llamada?' : '¿Borrar esta nota?')) return;
    const { error } = await supabase.from('crm_notes' as any).delete().eq('id', n.id);
    if (error) { toast.error(error.message); return; }
    onChanged();
  };

  return (
    <div className={cn('group rounded-md border p-2 text-sm', !editable && 'bg-muted/40 text-muted-foreground text-xs')}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] text-muted-foreground mb-0.5">
          {isCall
            ? <><span className="text-foreground font-medium">{result ? `${result.icon} ${result.label}` : 'Llamada'}</span> · {fmt(n.call_at ?? n.created_at)}</>
            : <>{NOTE_KINDS[n.kind] ?? n.kind} · {fmt(n.created_at)}</>}
          {userName ? ` · ${userName}` : ''}
        </p>
        {editable && !editing && (
          <div className="flex gap-1.5 shrink-0 opacity-60 group-hover:opacity-100">
            <button type="button" title="Editar" onClick={() => (isCall ? setCallEdit(true) : setEditing(true))}><PenLine className="h-3.5 w-3.5" /></button>
            <button type="button" title="Borrar" onClick={remove}><Trash2 className="h-3.5 w-3.5 text-destructive" /></button>
          </div>
        )}
      </div>
      {editing ? (
        <div className="space-y-1.5">
          <Textarea rows={3} value={body} onChange={e => setBody(e.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" className="h-7 text-xs" onClick={async () => {
              if (!body.trim()) return;
              try { await update({ body: body.trim() }); setEditing(false); } catch { /* ya avisado */ }
            }}>Guardar</Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setBody(n.body); setEditing(false); }}>Cancelar</Button>
          </div>
        </div>
      ) : (
        n.body && <p className="whitespace-pre-wrap">{n.body}</p>
      )}
      {isCall && (
        <CallDialog
          open={callEdit}
          initial={{ call_at: toLocalInput(n.call_at ?? n.created_at), call_result: n.call_result ?? 'answered', body: n.body }}
          onClose={() => setCallEdit(false)}
          onSave={v => update({ body: v.body.trim(), call_result: v.call_result, call_at: new Date(v.call_at).toISOString() })}
        />
      )}
    </div>
  );
}

const NOTE_KINDS: Record<string, string> = {
  note: 'Nota', meeting: 'Reunión', call: 'Llamada', stage: 'Etapa', system: 'Sistema', whatsapp: 'WhatsApp',
};

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit' });

/** datetime-local ↔ ISO, en la hora local del navegador */
const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** El mensaje automático al cliente ya salió: no queda nada pendiente */
const followupSent = (c: CrmContact) => c.next_action_type === 'client_message' && !!c.reminder_sent_at;

/** El mensaje automático ya está en hora pero todavía no sale (el sistema revisa cada 15 minutos) */
const followupQueued = (c: CrmContact) =>
  c.next_action_type === 'client_message' && !c.reminder_sent_at && !!c.next_action_at && new Date(c.next_action_at) <= new Date();

const isOverdue = (c: CrmContact) =>
  !!c.next_action_at && new Date(c.next_action_at) <= new Date() && c.stage !== 'client' && c.stage !== 'active_client' && !followupSent(c) && !followupQueued(c);

// ─── Estilo de la ficha del contacto (al estilo de las páginas de Google / Material 3) ───
const G_CARD = 'rounded-3xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border px-4 py-3';
const G_LABEL = 'text-xs font-medium text-[#444746] dark:text-muted-foreground';
const INPUT = 'h-9 text-sm rounded-lg shadow-none border-[#c4c7c5] dark:border-border bg-transparent focus-visible:ring-1 focus-visible:ring-[#0b57d0] focus-visible:border-[#0b57d0]';

/** Tarjeta de sección de la ficha del contacto */
function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={G_CARD}>
      <p className="text-base font-medium text-[#1f1f1f] dark:text-foreground mb-2">{title}</p>
      {children}
    </div>
  );
}

/** Botón redondo con texto debajo, como en Google Contacts */
function ActionButton({ icon: Icon, label, onClick, danger }: { icon: typeof Bell; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick} className="group flex flex-col items-center gap-1.5 w-16">
      <span className={cn('h-11 w-11 rounded-full flex items-center justify-center transition-colors',
        danger ? 'bg-[#fce8e6] text-[#b3261e] group-hover:bg-[#f9dedc] dark:bg-red-900/30 dark:text-red-300'
          : 'bg-[#d3e3fd] text-[#041e49] group-hover:bg-[#c2d6fb] dark:bg-blue-900/40 dark:text-blue-200')}>
        <Icon className="h-5 w-5" />
      </span>
      <span className="text-xs font-medium text-[#1f1f1f] dark:text-foreground">{label}</span>
    </button>
  );
}

/** Colores del avatar según el nombre (como los de Google) */
const AVATAR_COLORS = ['bg-[#1a73e8]', 'bg-[#e8710a]', 'bg-[#188038]', 'bg-[#d93025]', 'bg-[#9334e6]', 'bg-[#129eaf]', 'bg-[#e52592]'];

function useContacts() {
  return useQuery({
    queryKey: ['crm_contacts'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('crm_contacts' as any).select('*').order('updated_at', { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as CrmContact[];
    },
  });
}

interface MeetingSummary { date: string; time: string; token: string }

// '2026-10-16' → 'Vie 10/16/2026'
const fmtMeetingDate = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  const wd = new Date(y, m - 1, day).toLocaleDateString('es-US', { weekday: 'short' });
  return `${wd.charAt(0).toUpperCase()}${wd.slice(1).replace('.', '')} ${String(m).padStart(2, '0')}/${String(day).padStart(2, '0')}/${y}`;
};

/** Color del avatar según el nombre (como en Google) */
const avatarColor = (name: string) => AVATAR_COLORS[[...name].reduce((n, ch) => n + ch.charCodeAt(0), 0) % AVATAR_COLORS.length];

/** Reagendar: abre la página de la reunión (la misma del enlace del email) con "Reagendar";
 *  ahí se elige el nuevo horario, se mueve en Google Calendar y al cliente le llega la invitación nueva. */
const openReschedule = (token: string, qc: ReturnType<typeof useQueryClient>) => {
  window.open(`/agendar/${token}`, '_blank', 'noopener');
  // Al volver a esta pestaña se recargan las reuniones (la app no recarga sola al enfocar)
  window.addEventListener('focus', () => {
    for (const k of ['crm_meetings', 'crm_contacts', 'crm_extra', 'booking_upcoming']) qc.invalidateQueries({ queryKey: [k] });
  }, { once: true });
};

function ContactCard({ c, calls, meeting, onOpen }: { c: CrmContact; calls?: CallSummary; meeting?: MeetingSummary; onOpen: () => void }) {
  const src = SOURCE[c.source] ?? SOURCE.manual;
  const overdue = isOverdue(c);
  const qc = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

  // Cancela la reunión en todos lados: libera el horario, borra el evento de Google Calendar,
  // avisa al prospecto por email y al grupo de reuniones; el contacto vuelve a "Nuevo"
  const cancelMeeting = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!meeting || !window.confirm(`¿Cancelar la reunión de ${c.name || c.phone} del ${fmtMeetingDate(meeting.date)} a las ${meeting.time}?

Se borra de Google Calendar, se libera el horario y se le avisa por email.`)) return;
    setCancelling(true);
    const { data, error } = await supabase.functions.invoke('booking', { body: { action: 'cancel', token: meeting.token, source: 'crm' } });
    if (error || data?.error) { setCancelling(false); toast.error(data?.error ?? error?.message); return; }
    // La nota y el regreso a "Nuevo" los hace la base de datos (trigger crm_sync_meeting_change)
    setCancelling(false);
    toast.success('Reunión cancelada');
    qc.invalidateQueries({ queryKey: ['crm_meetings'] });
    qc.invalidateQueries({ queryKey: ['crm_contacts'] });
    qc.invalidateQueries({ queryKey: ['booking_upcoming'] });
  };

  return (
    <div
      draggable
      onDragStart={e => e.dataTransfer.setData('text/plain', c.id)}
      onClick={onOpen}
      className={cn(
        'rounded-2xl bg-white dark:bg-card p-3 cursor-pointer transition-shadow space-y-1.5 border border-transparent shadow-[0_1px_2px_rgba(60,64,67,.3),0_1px_3px_1px_rgba(60,64,67,.15)] hover:shadow-[0_1px_3px_rgba(60,64,67,.3),0_4px_8px_3px_rgba(60,64,67,.15)]',
        overdue && 'border-[#f9dedc] bg-[#fff8f7] dark:bg-red-950/30',
      )}
    >
      <div className="flex items-center gap-2.5">
        <span className={cn('h-8 w-8 shrink-0 rounded-full flex items-center justify-center text-sm text-white', avatarColor(c.name || c.phone || '?'))}>
          {(c.name || c.phone || '?').trim().charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium leading-tight truncate text-[#1f1f1f] dark:text-foreground">{c.name || c.phone}</p>
          {c.phone && <p className="text-xs text-[#444746] dark:text-muted-foreground">{c.phone}</p>}
        </div>
        <src.icon className="h-4 w-4 text-[#444746] dark:text-muted-foreground shrink-0" aria-label={src.label} />
      </div>
      {(c.vehicle || c.service) && (
        <div className="flex flex-wrap gap-1">
          {[c.vehicle, c.service].filter(Boolean).map(t => (
            <span key={t} className="rounded-md bg-[#f0f4f9] dark:bg-muted px-1.5 py-0.5 text-[10.5px] font-medium text-[#444746] dark:text-muted-foreground">{t}</span>
          ))}
        </div>
      )}
      {meeting && c.stage === 'meeting_scheduled' && (
        <div className="text-[11px] flex flex-wrap items-center gap-x-1 gap-y-0.5 font-medium rounded-lg bg-[#e8f0fe] dark:bg-blue-950/40 text-[#0b57d0] dark:text-blue-300 px-2 py-1">
          <CalendarCheck className="h-3 w-3 shrink-0" /> <span className="whitespace-nowrap">{fmtMeetingDate(meeting.date)} · {meeting.time}</span>
          {meeting.date >= today && meeting.token && (
            <button
              type="button"
              onClick={e => { e.stopPropagation(); openReschedule(meeting.token!, qc); }}
              title="Cambiar día u hora de la reunión"
              className="ml-auto shrink-0 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-[#0b57d0] hover:bg-[#d3e3fd] dark:hover:bg-blue-900/40"
            >
              <CalendarClock className="h-3 w-3" /> Reagendar
            </button>
          )}
          {meeting.date >= today && meeting.token && (
            <button
              type="button"
              onClick={cancelMeeting}
              disabled={cancelling}
              title="Cancelar reunión"
              className="shrink-0 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-[#b3261e] hover:bg-[#fce8e6] dark:hover:bg-red-950/40"
            >
              {cancelling ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />} Cancelar Reunión
            </button>
          )}
        </div>
      )}
      {c.referred_by?.trim() && (
        <p className="text-[11px] flex items-center gap-1 text-[#444746] dark:text-muted-foreground truncate">
          <UsersIcon className="h-3 w-3 shrink-0" /> Referido por <span className="font-medium text-[#1f1f1f] dark:text-foreground truncate">{c.referred_by.trim()}</span>
        </p>
      )}
      {calls && (
        <p className="text-[11px] flex items-center gap-1 text-[#444746] dark:text-muted-foreground">
          <Phone className="h-3 w-3" /> Última llamada: {ago(calls.last)} · {calls.count} {calls.count === 1 ? 'intento' : 'intentos'}
        </p>
      )}
      {c.next_action_at && (
        followupSent(c) ? (
          <p className="text-[11px] flex items-center gap-1 text-green-600">
            <Check className="h-3 w-3 shrink-0" /> Seguimiento enviado {fmt(c.reminder_sent_at!)}{c.next_action ? ` · ${c.next_action}` : ''}
          </p>
        ) : followupQueued(c) ? (
          <p className="text-[11px] flex items-center gap-1 text-amber-600">
            <Send className="h-3 w-3 shrink-0" /> Seguimiento: se envía en los próximos minutos{c.next_action ? ` · ${c.next_action}` : ''}
          </p>
        ) : (
          <p className={cn('text-[11px] flex items-center gap-1', overdue ? 'text-[#b3261e] font-medium' : 'text-[#0b57d0] dark:text-blue-300')}>
            {overdue ? <AlertCircle className="h-3 w-3 shrink-0" /> : <CalendarClock className="h-3 w-3 shrink-0" />}
            <span><span className="font-semibold">Próximo seguimiento:</span> {fmt(c.next_action_at)}{c.next_action ? ` · ${c.next_action}` : ''}</span>
          </p>
        )
      )}
    </div>
  );
}

function ContactDetail({ contact, onClose }: { contact: CrmContact; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    name: contact.name, phone: contact.phone ?? '', email: contact.email ?? '', city: contact.city ?? '',
    vehicle: contact.vehicle ?? '', service: contact.service ?? '', stage: contact.stage,
    next_action: contact.next_action ?? '', next_action_at: toLocalInput(contact.next_action_at),
    next_action_type: contact.next_action_type ?? 'reminder',
    has_medical_card: contact.has_medical_card, has_active_mc: contact.has_active_mc, has_eld: contact.has_eld,
  });
  const [noteKind, setNoteKind] = useState('note');
  const [callOpen, setCallOpen] = useState(false);
  const [noteBody, setNoteBody] = useState('');
  const [saving, setSaving] = useState(false);

  const { data: notes = [] } = useQuery({
    queryKey: ['crm_notes', contact.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('crm_notes' as any).select('*').eq('contact_id', contact.id).order('created_at', { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as CrmNote[];
    },
  });

  const { data: extra } = useQuery({
    queryKey: ['crm_extra', contact.id, contact.phone_key],
    enabled: !!contact.phone_key && contact.phone_key.length === 10,
    queryFn: async () => {
      const key = contact.phone_key!;
      const [{ data: meetings }, { data: leads }] = await Promise.all([
        supabase.from('meeting_requests' as any).select('id, phone, meeting_date, meeting_time, status, comments, manage_token').order('meeting_date', { ascending: false }),
        supabase.from('whatsapp_leads' as any).select('phone, history, summary'),
      ]);
      const match = (p: string) => (p ?? '').replace(/\D/g, '').slice(-10) === key;
      const lead = ((leads as any[]) ?? []).find(l => match(l.phone));
      return {
        meetings: ((meetings as any[]) ?? []).filter(m => match(m.phone)),
        chat: (lead?.history ?? []) as { role: string; content: string }[],
        summary: (lead?.summary ?? '') as string,
      };
    },
  });

  const { data: users = {} } = useQuery({
    queryKey: ['crm_profiles'],
    queryFn: async () => {
      const { data } = await supabase.from('profiles').select('id, full_name');
      return Object.fromEntries(((data as any[]) ?? []).map(p => [p.id, p.full_name])) as Record<string, string>;
    },
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['crm_contacts'] });
    qc.invalidateQueries({ queryKey: ['crm_notes', contact.id] });
    qc.invalidateQueries({ queryKey: ['crm_calls'] });
  };

  // Guardado automático: cada cambio se guarda solo, y lo pendiente se guarda al cerrar la ficha
  const [status, setStatus] = useState<'idle' | 'pending' | 'saved' | 'error'>('idle');
  const formRef = useRef(form);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const save = async () => {
    clearTimeout(timer.current);
    if (!dirty.current) return;
    dirty.current = false;
    const form = formRef.current;
    if (!form.name.trim()) { setStatus('error'); toast.error('El nombre no puede quedar vacío'); return; }
    setSaving(true);
    const { data, error } = await supabase.from('crm_contacts' as any).update({
      name: form.name.trim(), phone: form.phone.trim() || null, email: form.email.trim() || null,
      city: form.city.trim() || null, vehicle: form.vehicle.trim() || null, service: form.service.trim() || null,
      stage: form.stage, has_medical_card: form.has_medical_card, has_active_mc: form.has_active_mc, has_eld: form.has_eld,
      next_action: form.next_action.trim() || null, next_action_type: form.next_action_type,
      next_action_at: form.next_action_at ? new Date(form.next_action_at).toISOString() : null,
    } as any).eq('id', contact.id).select('id');
    setSaving(false);
    if (error || !data?.length) {
      setStatus('error');
      toast.error(`No se pudo guardar: ${error?.message ?? 'sin permiso para editar este contacto'}`);
      return;
    }
    setStatus('saved');
    refresh();
  };

  useEffect(() => {
    formRef.current = form;
    if (!dirty.current) return;
    setStatus('pending');
    clearTimeout(timer.current);
    timer.current = setTimeout(save, 800);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form]);

  useEffect(() => () => { save(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (changes: Partial<typeof form>) => {
    dirty.current = true;
    setForm(f => ({ ...f, ...changes }));
  };

  const addNote = async () => {
    if (!noteBody.trim()) return;
    const { data: { user } } = await supabase.auth.getUser();
    const tenantId = await getTenantId();
    const { error } = await supabase.from('crm_notes' as any).insert({
      tenant_id: tenantId, contact_id: contact.id, kind: noteKind, body: noteBody.trim(), created_by: user?.id ?? null,
    } as any);
    if (error) { toast.error(error.message); return; }
    // Las notas de la reunión pasan el contacto a "Reunión hecha"
    if (noteKind === 'meeting' && ['new', 'meeting_scheduled'].includes(form.stage)) {
      await supabase.from('crm_contacts' as any).update({ stage: 'meeting_done' } as any).eq('id', contact.id);
      setForm(f => ({ ...f, stage: 'meeting_done' }));
    }
    setNoteBody('');
    refresh();
  };

  const saveCall = async (v: { call_at: string; call_result: string; body: string; next_call: string }) => {
    const { data: { user } } = await supabase.auth.getUser();
    const tenantId = await getTenantId();
    const { error } = await supabase.from('crm_notes' as any).insert({
      tenant_id: tenantId, contact_id: contact.id, kind: 'call', body: v.body.trim(),
      call_at: new Date(v.call_at).toISOString(), call_result: v.call_result, created_by: user?.id ?? null,
    } as any);
    if (error) { toast.error(error.message); throw error; }
    // La próxima llamada queda como próxima acción (recordatorio al grupo de administración)
    if (v.next_call) edit({ next_action_type: 'reminder', next_action: 'Llamar de nuevo', next_action_at: v.next_call });
    toast.success('Llamada registrada');
    refresh();
  };

  const remove = async () => {
    // Reuniones pendientes del contacto (por teléfono): se cancelan para liberar el horario y el Google Calendar
    const key = (contact.phone ?? '').replace(/\D/g, '').slice(-10);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const { data: pending } = key.length === 10
      ? await supabase.from('meeting_requests' as any).select('manage_token, phone')
        .gte('meeting_date', today).neq('status', 'cancelled').ilike('phone', `%${key.slice(-4)}`)
      : { data: [] };
    const meetings = ((pending as any[]) ?? []).filter(m => String(m.phone ?? '').replace(/\D/g, '').slice(-10) === key);
    const extra = meetings.length ? `\n\nTiene ${meetings.length} reunión(es) pendiente(s): se cancelan, se borran de Google Calendar y se le avisa por email.` : '';
    if (!window.confirm(`¿Eliminar a ${contact.name || contact.phone} del CRM? Se borran también sus notas.${extra}`)) return;
    dirty.current = false;
    clearTimeout(timer.current);
    for (const m of meetings) {
      await supabase.functions.invoke('booking', { body: { action: 'cancel', token: m.manage_token, source: 'crm' } });
    }
    const { error } = await supabase.from('crm_contacts' as any).delete().eq('id', contact.id);
    if (error) { toast.error(error.message); return; }
    qc.invalidateQueries({ queryKey: ['crm_contacts'] });
    qc.invalidateQueries({ queryKey: ['crm_meetings'] });
    qc.invalidateQueries({ queryKey: ['booking_upcoming'] });
    onClose();
  };

  // Llamar por Google Voice con la cuenta de la empresa activa (su email), listo para marcar
  const { companies } = useCompanies();
  const voiceEmail = companies.filter(c => c.status !== 'inactive' && c.email).sort((a, b) => a.name.localeCompare(b.name))[0]?.email;
  const callWithVoice = () => {
    let digits = form.phone.replace(/\D/g, '');
    if (digits.length === 10) digits = '1' + digits;
    if (digits.length < 11) { toast.error('Teléfono inválido'); return; }
    const account = voiceEmail ? `&authuser=${encodeURIComponent(voiceEmail)}` : '';
    window.open(`https://voice.google.com/calls?a=nc,%2B${digits}${account}`, 'du-google-voice');
  };

  const ROW = 'grid grid-cols-[76px_minmax(0,1fr)] items-center gap-2';
  const field = (key: 'name' | 'phone' | 'email' | 'city', label: string, type = 'text') => (
    <div className={ROW}>
      <Label className={G_LABEL}>{label}</Label>
      <Input type={type} value={form[key]} onChange={e => edit({ [key]: e.target.value })} className={INPUT} />
    </div>
  );

  // No calificado: sale del tablero, se cancela lo pendiente y queda el motivo
  const [nqOpen, setNqOpen] = useState(false);
  const markNotQualified = async (reason: string, note: string) => {
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from('crm_contacts' as any).update({
      stage: 'not_qualified', lost_reason: reason, lost_note: note || null, lost_at: new Date().toISOString(),
      lost_from_stage: form.stage, next_action: null, next_action_at: null,
    } as any).eq('id', contact.id);
    if (error) { toast.error(error.message); return; }
    await supabase.from('crm_notes' as any).insert({
      tenant_id: (contact as any).tenant_id, contact_id: contact.id, kind: 'system',
      body: `No calificado: ${reason}${note ? ` — ${note}` : ''}`, created_by: user?.id ?? null,
    } as any);
    // Sin marcar como "editado": así el guardado automático no regresa la etapa anterior
    setForm(f => ({ ...f, stage: 'not_qualified', next_action: '', next_action_at: '' }));
    setNqOpen(false);
    toast.success('Marcado como no calificado');
    refresh();
  };
  const reactivate = async () => {
    const back = (contact.lost_from_stage && contact.lost_from_stage !== 'not_qualified' ? contact.lost_from_stage : 'meeting_done') as Stage;
    const { error } = await supabase.from('crm_contacts' as any)
      .update({ stage: back, lost_reason: null, lost_note: null, lost_at: null, lost_from_stage: null } as any).eq('id', contact.id);
    if (error) { toast.error(error.message); return; }
    setForm(f => ({ ...f, stage: back }));
    toast.success(`Reactivado (${STAGE_LABEL[back] ?? back})`);
    refresh();
  };

  // Próxima reunión agendada (para el encabezado)
  const todayEt = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const upcoming = (extra?.meetings ?? [])
    .filter((m: any) => m.status !== 'cancelled' && m.meeting_date >= todayEt)
    .sort((a: any, b: any) => a.meeting_date.localeCompare(b.meeting_date))[0] as any;
  const [cancellingMeeting, setCancellingMeeting] = useState(false);
  const cancelUpcoming = async () => {
    if (!upcoming || !window.confirm(`¿Cancelar la reunión del ${fmtMeetingDate(upcoming.meeting_date)} a las ${upcoming.meeting_time}?\n\nSe borra de Google Calendar, se libera el horario y se le avisa por email.`)) return;
    setCancellingMeeting(true);
    const { data, error } = await supabase.functions.invoke('booking', { body: { action: 'cancel', token: upcoming.manage_token, source: 'crm' } });
    setCancellingMeeting(false);
    if (error || data?.error) { toast.error(data?.error ?? error?.message); return; }
    if (form.stage === 'meeting_scheduled') edit({ stage: 'new' });
    toast.success('Reunión cancelada');
    qc.invalidateQueries({ queryKey: ['crm_extra', contact.id] });
    qc.invalidateQueries({ queryKey: ['crm_meetings'] });
    qc.invalidateQueries({ queryKey: ['booking_upcoming'] });
  };

  // Última reunión agendada (no cancelada), para llenar la fecha de la primera reunión con un clic
  const lastBooked = (extra?.meetings ?? []).find((m: any) => m.status !== 'cancelled') as any;
  const scheduledLocal = (() => {
    if (!lastBooked?.meeting_date || !lastBooked?.meeting_time) return undefined;
    const t = String(lastBooked.meeting_time).match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (!t) return undefined;
    const h = (Number(t[1]) % 12) + (t[3].toUpperCase() === 'PM' ? 12 : 0);
    return `${lastBooked.meeting_date}T${String(h).padStart(2, '0')}:${t[2]}`;
  })();

  const src = SOURCE[contact.source] ?? SOURCE.manual;
  const displayName = form.name || form.phone || 'Sin nombre';
  const initial = displayName.trim().charAt(0).toUpperCase();
  const avatarColor = AVATAR_COLORS[[...displayName].reduce((n, ch) => n + ch.charCodeAt(0), 0) % AVATAR_COLORS.length];
  const calls = notes.filter(n => n.kind === 'call').sort((a, b) => (b.call_at ?? b.created_at).localeCompare(a.call_at ?? a.created_at));
  const otherNotes = notes.filter(n => n.kind !== 'call');
  const tabs: [string, string][] = [
    ['notes', `Notas · ${otherNotes.length}`],
    ['calls', `Llamadas · ${calls.length}`],
    ...(extra && extra.meetings.length ? [['meetings', `Reuniones · ${extra.meetings.length}`] as [string, string]] : []),
    ...(extra && extra.chat.length ? [['chat', 'WhatsApp'] as [string, string]] : []),
  ];

  return (
    <div className="flex flex-col min-h-0 flex-1 bg-[#f8fafd] dark:bg-background">
      {/* ── Encabezado tipo Google Contacts ── */}
      <div className="shrink-0 bg-white dark:bg-card border-b border-[#e3e3e3] dark:border-border px-5 sm:px-8 pt-6 pb-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-5 pr-8">
          <div className={cn('h-20 w-20 shrink-0 rounded-full flex items-center justify-center text-4xl font-normal text-white', avatarColor)}>
            {initial}
          </div>
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-[28px] leading-9 font-normal text-[#1f1f1f] dark:text-foreground truncate">{displayName}</DialogTitle>
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <span className="inline-flex items-center gap-1 rounded-lg border border-[#c4c7c5] dark:border-border px-2.5 h-7 text-xs font-medium text-[#444746] dark:text-muted-foreground">
                <src.icon className="h-3.5 w-3.5" /> {src.label} · {fmt(contact.created_at)}
              </span>
              {form.vehicle && <span className="inline-flex items-center rounded-lg bg-[#f0f4f9] dark:bg-muted px-2.5 h-7 text-xs font-medium text-[#1f1f1f] dark:text-foreground">{form.vehicle}</span>}
              {form.service && <span className="inline-flex items-center rounded-lg bg-[#f0f4f9] dark:bg-muted px-2.5 h-7 text-xs font-medium text-[#1f1f1f] dark:text-foreground">{form.service}</span>}
            </div>
          </div>
          <div className="flex gap-1 sm:gap-2">
            {form.phone && <ActionButton icon={Phone} label="Llamar" onClick={callWithVoice} />}
            <ActionButton icon={PenLine} label="Registrar" onClick={() => setCallOpen(true)} />
            {form.stage !== 'not_qualified' && <ActionButton icon={UserX} label="No calificado" onClick={() => setNqOpen(true)} danger />}
            <ActionButton icon={Trash2} label="Eliminar" onClick={remove} danger />
          </div>
        </div>

        {form.stage === 'not_qualified' && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-[#fce8e6] dark:bg-red-950/40 px-4 py-2.5">
            <UserX className="h-5 w-5 text-[#b3261e] dark:text-red-300" />
            <div className="flex-1 min-w-0 text-sm text-[#410e0b] dark:text-red-100">
              <p><span className="font-medium">No calificado</span> · {contact.lost_reason || 'Otro'}{contact.lost_at ? ` · ${fmt(contact.lost_at)}` : ''}</p>
              {contact.lost_note && <p className="text-[#601410] dark:text-red-200">{contact.lost_note}</p>}
            </div>
            <Button size="sm" variant="ghost" onClick={reactivate}
              className="h-8 rounded-full px-3 text-[#0b57d0] hover:bg-[#e8f0fe] hover:text-[#0b57d0] gap-1.5 font-medium">
              <Undo2 className="h-4 w-4" /> Reactivar
            </Button>
          </div>
        )}

        {upcoming && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-[#e8f0fe] dark:bg-blue-950/40 px-4 py-2.5">
            <CalendarCheck className="h-5 w-5 text-[#0b57d0] dark:text-blue-300" />
            <p className="text-sm text-[#041e49] dark:text-blue-100 flex-1">
              <span className="font-medium">Reunión agendada</span> · {fmtMeetingDate(upcoming.meeting_date)} a las {upcoming.meeting_time}
            </p>
            {upcoming.manage_token && (
              <Button size="sm" variant="ghost" onClick={() => openReschedule(upcoming.manage_token, qc)}
                title="Cambiar día u hora de la reunión"
                className="h-8 rounded-full px-3 text-[#0b57d0] hover:bg-[#d3e3fd] hover:text-[#0b57d0] gap-1.5 font-medium">
                <CalendarClock className="h-4 w-4" /> Reagendar
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={cancelUpcoming} disabled={cancellingMeeting}
              className="h-8 rounded-full px-3 text-[#b3261e] hover:bg-[#fce8e6] hover:text-[#b3261e] gap-1.5 font-medium">
              {cancellingMeeting ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />} Cancelar Reunión
            </Button>
          </div>
        )}

        {/* Etapa: chips de un clic */}
        <div className="mt-4 flex flex-wrap gap-2">
          {STAGES.map(st => {
            const on = form.stage === st.id;
            return (
              <button key={st.id} type="button" onClick={() => edit({ stage: st.id })}
                className={cn('inline-flex items-center gap-1.5 rounded-lg h-8 px-3 text-sm font-medium border transition-colors',
                  on ? 'bg-[#c2e7ff] border-[#c2e7ff] text-[#001d35] dark:bg-blue-900/50 dark:border-blue-900/50 dark:text-blue-100'
                    : 'border-[#c4c7c5] dark:border-border text-[#444746] dark:text-muted-foreground hover:bg-[#f0f4f9] dark:hover:bg-muted')}>
                {on && <Check className="h-4 w-4" />} {st.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── Cuerpo ── */}
      <div className="p-3 sm:p-4 overflow-y-auto flex-1 min-h-0 space-y-3">
        <div className="grid md:grid-cols-2 gap-3 items-start">
          <div className="space-y-2">
            <Card title="Datos de contacto">
              <div className="space-y-2">
                {field('name', 'Nombre')}
                {field('phone', 'Teléfono')}
                {field('city', 'Ciudad')}
                {field('email', 'Email', 'email')}
                <div className={ROW}>
                  <Label className={G_LABEL}>Vehículo</Label>
                  <Select value={form.vehicle || undefined} onValueChange={v => edit({ vehicle: v })}>
                    <SelectTrigger className={INPUT}><SelectValue placeholder="Seleccionar" /></SelectTrigger>
                    <SelectContent>
                      {VEHICLES.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                      {form.vehicle && !VEHICLES.includes(form.vehicle) && <SelectItem value={form.vehicle}>{form.vehicle}</SelectItem>}
                    </SelectContent>
                  </Select>
                </div>
                <div className={ROW}>
                  <Label className={G_LABEL}>Servicio</Label>
                  <Select value={form.service || undefined} onValueChange={v => edit({ service: v })}>
                    <SelectTrigger className={INPUT}><SelectValue placeholder="Seleccionar" /></SelectTrigger>
                    <SelectContent>
                      {SERVICES.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                      {form.service && !SERVICES.includes(form.service) && <SelectItem value={form.service}>{form.service}</SelectItem>}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </Card>
            <p className={cn('text-xs text-right pr-2', status === 'error' ? 'text-destructive' : 'text-[#444746] dark:text-muted-foreground')}>
              {saving || status === 'pending' ? 'Guardando…' : status === 'saved' ? '✓ Cambios guardados' : status === 'error' ? 'No se guardó' : 'Los cambios se guardan solos'}
            </p>
          </div>
          <div className="space-y-3">
            <Card title="Próxima acción">
              <div className="inline-flex rounded-full border border-[#c4c7c5] dark:border-border overflow-hidden mb-2">
                {([['reminder', 'Recordarme a mí', Bell], ['client_message', 'Mensaje al cliente', Send]] as const).map(([v, l, I], i) => (
                  <button key={v} type="button" onClick={() => edit({ next_action_type: v })}
                    className={cn('h-9 px-4 text-sm font-medium inline-flex items-center gap-1.5 transition-colors', i > 0 && 'border-l border-[#c4c7c5] dark:border-border',
                      form.next_action_type === v ? 'bg-[#c2e7ff] text-[#001d35] dark:bg-blue-900/50 dark:text-blue-100' : 'text-[#444746] dark:text-muted-foreground hover:bg-[#f0f4f9] dark:hover:bg-muted')}>
                    {form.next_action_type === v ? <Check className="h-4 w-4" /> : <I className="h-4 w-4" />} {l}
                  </button>
                ))}
              </div>
              <div className="space-y-2">
                <Input
                  placeholder={form.next_action_type === 'client_message' ? 'Nota interna (opcional)' : 'Ej: Llamar para enviar el link de onboarding'}
                  value={form.next_action}
                  onChange={e => edit({ next_action: e.target.value })}
                  className={INPUT}
                />
                <div className="flex gap-2 items-center">
                  <Input type="datetime-local" value={form.next_action_at} onChange={e => edit({ next_action_at: e.target.value })} className={INPUT} />
                  {form.next_action_at && (
                    <Button size="sm" variant="ghost" className="h-10 rounded-full text-[#0b57d0] hover:text-[#0b57d0] hover:bg-[#e8f0fe]" onClick={() => edit({ next_action_at: '', next_action: '' })}>Quitar</Button>
                  )}
                </div>
                <p className="text-xs text-[#444746] dark:text-muted-foreground leading-relaxed">
                  {form.next_action_type === 'client_message'
                    ? (contact.whatsapp_group_id
                      ? 'A esa hora se le envía al cliente el mensaje de seguimiento a su grupo de WhatsApp. El texto se edita en WhatsApp → Automatizaciones → Seguimientos del CRM al cliente.'
                      : '⚠️ Este cliente no tiene grupo de WhatsApp: el seguimiento no se envía (solo se escribe a grupos). Vincula su grupo en Reunión.')
                    : 'A esa hora llega un recordatorio al grupo de administración por WhatsApp.'}
                  {contact.reminder_sent_at && contact.next_action_at === (form.next_action_at ? new Date(form.next_action_at).toISOString() : null)
                    ? ` Enviado ${fmt(contact.reminder_sent_at)}.` : ''}
                </p>
              </div>
            </Card>
  
            <div className="rounded-3xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border overflow-hidden">
              <Tabs defaultValue="notes">
                <TabsList className="w-full justify-start rounded-none sm:rounded-none border-x-0 border-t-0 flex-nowrap border-b border-[#e3e3e3] dark:border-border bg-transparent h-12 p-0 px-3 overflow-x-auto overflow-y-hidden">
                  {tabs.map(([v, l]) => (
                    <TabsTrigger key={v} value={v}
                      className="h-12 rounded-none border-b-[3px] border-transparent px-4 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent">
                      {l}
                    </TabsTrigger>
                  ))}
                </TabsList>
  
                <TabsContent value="calls" className="p-5 mt-0 space-y-2">
                  <Button size="sm" className="h-10 gap-2 rounded-full bg-[#0b57d0] hover:bg-[#0842a0] text-white px-5" onClick={() => setCallOpen(true)}>
                    <Phone className="h-4 w-4" /> Registrar llamada
                  </Button>
                  {calls.map(n => <NoteItem key={n.id} n={n} userName={n.created_by ? users[n.created_by] : undefined} onChanged={refresh} />)}
                  {!calls.length && <p className="text-sm text-[#444746] dark:text-muted-foreground py-2">Sin llamadas registradas.</p>}
                </TabsContent>
  
                <TabsContent value="notes" className="p-5 mt-0 space-y-3">
                  <div className="rounded-2xl border border-[#c4c7c5] dark:border-border focus-within:border-[#0b57d0] focus-within:ring-1 focus-within:ring-[#0b57d0] p-2 space-y-2">
                    <Textarea rows={3} placeholder="Qué se habló, qué necesita, próximos pasos..." value={noteBody}
                      onChange={e => setNoteBody(e.target.value)} className="border-0 bg-transparent shadow-none focus-visible:ring-0 resize-none" />
                    <div className="flex items-center gap-2">
                      {([['note', 'Nota'], ['meeting', 'Reunión']] as const).map(([v, l]) => (
                        <button key={v} type="button" onClick={() => setNoteKind(v)}
                          className={cn('inline-flex items-center gap-1 rounded-lg h-7 px-2.5 text-xs font-medium border',
                            noteKind === v ? 'bg-[#c2e7ff] border-[#c2e7ff] text-[#001d35] dark:bg-blue-900/50 dark:border-blue-900/50 dark:text-blue-100' : 'border-[#c4c7c5] dark:border-border text-[#444746] dark:text-muted-foreground')}>
                          {noteKind === v && <Check className="h-3.5 w-3.5" />} {l}
                        </button>
                      ))}
                      {noteKind === 'meeting' && <p className="text-[11px] text-[#444746] dark:text-muted-foreground">Pasa el contacto a "Reunión hecha"</p>}
                      <Button size="sm" className="h-8 rounded-full ml-auto bg-[#0b57d0] hover:bg-[#0842a0] text-white px-4" onClick={addNote} disabled={!noteBody.trim()}>Agregar</Button>
                    </div>
                  </div>
                  {otherNotes.map(n => <NoteItem key={n.id} n={n} userName={n.created_by ? users[n.created_by] : undefined} onChanged={refresh} />)}
                  {!otherNotes.length && <p className="text-sm text-[#444746] dark:text-muted-foreground">Sin notas todavía.</p>}
                </TabsContent>
  
                {extra && extra.meetings.length > 0 && (
                  <TabsContent value="meetings" className="p-5 mt-0 space-y-2">
                    {extra.meetings.map((m: any) => (
                      <div key={m.id} className={cn('flex items-center gap-3 rounded-2xl bg-[#f0f4f9] dark:bg-muted px-4 py-3', m.status === 'cancelled' && 'opacity-60')}>
                        <CalendarCheck className={cn('h-5 w-5', m.status === 'cancelled' ? 'text-[#444746]' : 'text-[#0b57d0] dark:text-blue-300')} />
                        <div className="text-sm flex-1 min-w-0">
                          <p className={cn('font-medium text-[#1f1f1f] dark:text-foreground', m.status === 'cancelled' && 'line-through')}>{fmtMeetingDate(m.meeting_date)} · {m.meeting_time}</p>
                          {m.comments && <p className="text-xs text-[#444746] dark:text-muted-foreground truncate">{m.comments}</p>}
                        </div>
                        {m.status === 'cancelled' && <span className="text-xs font-medium text-[#444746] dark:text-muted-foreground">Cancelada</span>}
                      </div>
                    ))}
                  </TabsContent>
                )}
  
                {extra && extra.chat.length > 0 && (
                  <TabsContent value="chat" className="p-5 mt-0 space-y-2">
                    {extra.summary && (
                      <p className="text-sm rounded-2xl bg-[#e8f0fe] dark:bg-blue-950/40 text-[#041e49] dark:text-blue-100 px-4 py-3 whitespace-pre-wrap">
                        <span className="font-medium">Lo que sabe el asistente:</span> {extra.summary}
                      </p>
                    )}
                    <div className="space-y-1.5 max-h-80 overflow-y-auto rounded-2xl bg-[#f0f4f9] dark:bg-muted p-3">
                      {extra.chat.map((m, i) => (
                        <p key={i} className={cn('text-xs rounded-2xl px-3 py-1.5 max-w-[85%] w-fit whitespace-pre-wrap', m.role === 'user' ? 'bg-white dark:bg-card' : 'bg-[#d3e3fd] dark:bg-blue-900/40 ml-auto')}>
                          {m.content}
                        </p>
                      ))}
                    </div>
                  </TabsContent>
                )}
              </Tabs>
            </div>
          </div>
        </div>

        {/* Primera reunión: a todo el ancho */}
  <MeetingSection contact={contact} name={form.name} vehicle={form.vehicle} scheduledAt={scheduledLocal} />
        <CallDialog open={callOpen} onClose={() => setCallOpen(false)} onSave={saveCall} />
        <NotQualifiedDialog open={nqOpen} name={form.name || form.phone || 'El contacto'} onClose={() => setNqOpen(false)} onConfirm={markNotQualified} />
      </div>
    </div>
  );
}

function NewContactDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: '', phone: '', vehicle: '', service: '' });
  const [saving, setSaving] = useState(false);

  const create = async () => {
    if (!form.name.trim()) { toast.error('Escribe el nombre'); return; }
    const key = form.phone.replace(/\D/g, '').slice(-10);
    const contacts = qc.getQueryData<CrmContact[]>(['crm_contacts']) ?? [];
    if (key.length === 10 && contacts.some(c => c.phone_key === key)) { toast.error('Ya hay un contacto con ese teléfono'); return; }
    setSaving(true);
    const tenantId = await getTenantId();
    const { error } = await supabase.from('crm_contacts' as any).insert({
      tenant_id: tenantId, name: form.name.trim(), phone: form.phone.trim() || null,
      vehicle: form.vehicle.trim() || null, service: form.service.trim() || null, source: 'manual', stage: 'new',
    } as any);
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    setForm({ name: '', phone: '', vehicle: '', service: '' });
    qc.invalidateQueries({ queryKey: ['crm_contacts'] });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md rounded-[28px] border-0 p-0 gap-0 overflow-hidden bg-white dark:bg-background">
        <DialogHeader className="px-6 pt-6 pb-4 space-y-0">
          <div className="flex items-center gap-3">
            <span className={cn('h-12 w-12 rounded-full flex items-center justify-center text-xl text-white transition-colors',
              form.name.trim() ? avatarColor(form.name) : 'bg-[#d3e3fd] text-[#041e49] dark:bg-blue-900/40 dark:text-blue-200')}>
              {form.name.trim() ? form.name.trim().charAt(0).toUpperCase() : <UserCheck className="h-5 w-5" />}
            </span>
            <div>
              <DialogTitle className="text-[22px] leading-7 font-normal text-[#1f1f1f] dark:text-foreground">Nuevo contacto</DialogTitle>
              <p className="text-sm text-[#444746] dark:text-muted-foreground">Entra al CRM en la columna "Nuevo"</p>
            </div>
          </div>
        </DialogHeader>
        <div className="px-6 pb-2 grid gap-4">
          {(['name', 'phone'] as const).map(k => (
            <div key={k} className="space-y-1">
              <Label className={G_LABEL}>{{ name: 'Nombre', phone: 'Teléfono' }[k]}</Label>
              <Input value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} className={INPUT}
                type={k === 'phone' ? 'tel' : 'text'} placeholder={k === 'phone' ? '(704) 555-1234' : 'Nombre y apellido'} autoFocus={k === 'name'} />
            </div>
          ))}
          {([['vehicle', 'Vehículo', VEHICLES], ['service', 'Servicio de interés', SERVICES]] as const).map(([k, label, options]) => (
            <div key={k} className="space-y-1.5">
              <Label className={G_LABEL}>{label}</Label>
              <div className="flex flex-wrap gap-2">
                {options.map(o => {
                  const on = form[k] === o;
                  return (
                    <button key={o} type="button" onClick={() => setForm(f => ({ ...f, [k]: on ? '' : o }))}
                      className={cn('inline-flex items-center gap-1.5 rounded-lg h-8 px-3 text-xs font-medium border transition-colors',
                        on ? 'bg-[#c2e7ff] border-[#c2e7ff] text-[#001d35] dark:bg-blue-900/50 dark:border-blue-900/50 dark:text-blue-100'
                          : 'border-[#c4c7c5] dark:border-border text-[#444746] dark:text-muted-foreground hover:bg-[#f0f4f9] dark:hover:bg-muted')}>
                      {on && <Check className="h-3.5 w-3.5" />} {o}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <DialogFooter className="px-6 py-4">
          <Button variant="ghost" className="h-10 rounded-full px-5 text-[#0b57d0] hover:text-[#0b57d0] hover:bg-[#e8f0fe] font-medium" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button onClick={create} disabled={saving} className="h-10 rounded-full px-6 bg-[#0b57d0] hover:bg-[#0842a0] text-white font-medium">{saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}Crear</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function CRM() {
  const qc = useQueryClient();
  const { data: contacts = [], isLoading } = useContacts();
  // Clientes que ya tienen cargas: dejan el tablero (siguen apareciendo al buscarlos)
  // Resumen de llamadas por contacto para las tarjetas del tablero
  const { data: calls = {} } = useQuery({
    queryKey: ['crm_calls'],
    queryFn: async () => {
      const { data } = await supabase.from('crm_notes' as any).select('contact_id, call_at, created_at').eq('kind', 'call');
      const out: Record<string, CallSummary> = {};
      for (const r of ((data as any[]) ?? [])) {
        const at = r.call_at ?? r.created_at;
        const cur = out[r.contact_id];
        out[r.contact_id] = { count: (cur?.count ?? 0) + 1, last: !cur || at > cur.last ? at : cur.last };
      }
      return out;
    },
  });
  // Reunión agendada por contacto (por teléfono): la próxima, o la última si ya pasaron todas
  const { data: meetings = {} } = useQuery({
    queryKey: ['crm_meetings'],
    queryFn: async () => {
      const { data } = await supabase.from('meeting_requests' as any)
        .select('phone, meeting_date, meeting_time, status, manage_token').neq('status', 'cancelled').order('meeting_date');
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      const out: Record<string, MeetingSummary> = {};
      for (const r of ((data as any[]) ?? [])) {
        const key = String(r.phone ?? '').replace(/\D/g, '').slice(-10);
        if (key.length !== 10 || !r.meeting_date) continue;
        const cur = out[key];
        // Ordenadas por fecha: se queda con la primera que no ha pasado
        if (!cur || cur.date < today) out[key] = { date: r.meeting_date, time: r.meeting_time, token: r.manage_token };
      }
      return out;
    },
  });
  const { data: working = new Set<string>() } = useQuery({
    queryKey: ['crm_working'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('crm_working_contact_ids' as any);
      if (error) throw error;
      return new Set(((data as any[]) ?? []).map(r => (typeof r === 'string' ? r : r.crm_working_contact_ids)));
    },
  });
  // Teléfonos (últimos 10 dígitos) de drivers Inactive sin otro driver activo con el mismo número:
  // esos contactos no salen en "Cliente activo" (si el driver se reactiva, vuelven a aparecer)
  const { data: inactiveKeys = new Set<string>() } = useQuery({
    queryKey: ['crm_inactive_driver_keys'],
    queryFn: async () => {
      const { data, error } = await supabase.from('drivers').select('phone, status');
      if (error) throw error;
      const key = (p: string | null) => (p ?? '').replace(/\D/g, '').slice(-10);
      const active = new Set<string>(), inactive = new Set<string>();
      for (const d of (data as any[]) ?? []) {
        const k = key(d.phone);
        if (k.length !== 10) continue;
        (d.status === 'inactive' ? inactive : active).add(k);
      }
      for (const k of active) inactive.delete(k);
      return inactive;
    },
  });
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [nqListOpen, setNqListOpen] = useState(false);
  const [dragOver, setDragOver] = useState<Stage | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qd = q.replace(/\D/g, '');
    if (!q) return contacts.filter(c => !working.has(c.id));
    return contacts.filter(c =>
      c.name.toLowerCase().includes(q) ||
      (qd.length >= 3 && (c.phone ?? '').replace(/\D/g, '').includes(qd)) ||
      (c.vehicle ?? '').toLowerCase().includes(q) ||
      (c.service ?? '').toLowerCase().includes(q));
  }, [contacts, search, working]);

  const byStage = useMemo(() => {
    const map = Object.fromEntries(STAGES.map(s => [s.id, [] as CrmContact[]])) as Record<Stage, CrmContact[]>;
    for (const c of filtered) {
      if (c.stage === 'not_qualified') continue;
      if (c.stage === 'active_client' && c.phone_key && inactiveKeys.has(c.phone_key)) continue;
      (map[c.stage] ?? map.new).push(c);
    }
    // Primero los vencidos, luego por próxima acción, luego los más recientes
    for (const list of Object.values(map)) {
      list.sort((a, b) => {
        const oa = isOverdue(a) ? 0 : 1, ob = isOverdue(b) ? 0 : 1;
        if (oa !== ob) return oa - ob;
        if (a.next_action_at && b.next_action_at) return a.next_action_at.localeCompare(b.next_action_at);
        if (a.next_action_at || b.next_action_at) return a.next_action_at ? -1 : 1;
        return b.updated_at.localeCompare(a.updated_at);
      });
    }
    return map;
  }, [filtered, inactiveKeys]);

  const moveTo = async (id: string, stage: Stage) => {
    const c = contacts.find(x => x.id === id);
    if (!c || c.stage === stage) return;
    qc.setQueryData<CrmContact[]>(['crm_contacts'], list => (list ?? []).map(x => x.id === id ? { ...x, stage } : x));
    const { error } = await supabase.from('crm_contacts' as any).update({ stage } as any).eq('id', id);
    if (error) toast.error(error.message);
    qc.invalidateQueries({ queryKey: ['crm_contacts'] });
  };

  const openContact = contacts.find(c => c.id === openId) ?? null;
  const active = contacts.filter(c => !['client', 'active_client', 'not_qualified'].includes(c.stage));
  const boardContacts = contacts.filter(c => c.stage !== 'not_qualified');
  const notQualifiedCount = contacts.length - boardContacts.length;
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);

  return (
    <div className="space-y-5">
      {/* Encabezado estilo Google: título, buscador tipo Gmail y acciones */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-4">
        <div className="flex items-center gap-3 shrink-0">
          <span className="h-11 w-11 rounded-full bg-[#d3e3fd] dark:bg-blue-900/40 text-[#041e49] dark:text-blue-200 flex items-center justify-center">
            <Contact className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-[28px] leading-9 font-normal text-[#1f1f1f] dark:text-foreground">CRM</h1>
            <p className="text-sm text-[#444746] dark:text-muted-foreground">Personas que nos contactan, reuniones, notas y seguimiento</p>
          </div>
        </div>
        <div className="relative flex-1 lg:max-w-xl lg:mx-auto">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-[#444746] dark:text-muted-foreground" />
          <input
            placeholder="Buscar nombre, teléfono, vehículo..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className={`w-full pl-12 pr-10 ${SEARCH_PILL} !h-12 !text-[15px]`}
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 h-7 w-7 rounded-full hover:bg-black/5 flex items-center justify-center">
              <X className="h-4 w-4 text-[#444746]" />
            </button>
          )}
        </div>
        <div className="flex gap-2 shrink-0">
          <BookingAgenda />
          <Button className="h-12 rounded-2xl px-5 gap-2 bg-[#c2e7ff] hover:bg-[#b3dcf5] text-[#001d35] font-medium shadow-[0_1px_2px_rgba(60,64,67,.3),0_1px_3px_1px_rgba(60,64,67,.15)]" onClick={() => setCreating(true)}>
            <Plus className="h-5 w-5" /> Contacto
          </Button>
        </div>
      </div>

      {/* Resumen */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          { label: 'En proceso', value: active.length, icon: UsersIcon, tone: 'bg-[#d3e3fd] text-[#041e49] dark:bg-blue-900/40 dark:text-blue-200' },
          { label: 'Reuniones agendadas', value: contacts.filter(c => c.stage === 'meeting_scheduled').length, icon: CalendarCheck, tone: 'bg-[#c2e7ff] text-[#001d35] dark:bg-sky-900/40 dark:text-sky-200' },
          { label: 'Seguimientos vencidos', value: contacts.filter(isOverdue).length, icon: AlertCircle, tone: 'bg-[#f9dedc] text-[#410e0b] dark:bg-red-900/40 dark:text-red-200' },
          { label: 'Clientes este mes', value: contacts.filter(c => c.stage === 'client' && new Date(c.updated_at) >= monthStart).length, icon: Trophy, tone: 'bg-[#c4eed0] text-[#072711] dark:bg-emerald-900/40 dark:text-emerald-200' },
          { label: 'No calificados', value: notQualifiedCount, icon: UserX, tone: 'bg-[#f9dedc] text-[#410e0b] dark:bg-red-900/40 dark:text-red-200', onClick: () => setNqListOpen(true) },
        ].map((t: any) => (
          <div key={t.label} onClick={t.onClick} title={t.onClick ? 'Ver la lista' : undefined}
            role={t.onClick ? 'button' : undefined}
            className={cn('rounded-3xl px-5 py-4 flex items-center gap-4',
              t.onClick
                // Se puede pulsar: borde rojo, fondo rosado, sombra que sube al pasar el mouse y "Ver lista"
                ? 'group cursor-pointer bg-[#fff8f7] dark:bg-red-950/20 border-2 border-[#f2b8b5] dark:border-red-900/60 stat-tile-3d hover:border-[#d93025]'
                : 'bg-white dark:bg-card border border-[#e3e3e3] dark:border-border')}>
            <span className={cn('h-11 w-11 rounded-full flex items-center justify-center shrink-0', t.tone)}><t.icon className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-[28px] leading-8 font-normal text-[#1f1f1f] dark:text-foreground">{t.value}</p>
              <p className="text-xs font-medium text-[#444746] dark:text-muted-foreground truncate">{t.label}</p>
              {t.onClick && (
                <p className="mt-1 inline-flex items-center gap-0.5 text-xs font-medium text-[#b3261e] dark:text-red-300 group-hover:underline">
                  Ver lista <ChevronRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                </p>
              )}
            </div>
            {t.onClick && <ChevronRight className="h-5 w-5 shrink-0 text-[#b3261e] dark:text-red-300 transition-transform group-hover:translate-x-1" />}
          </div>
        ))}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : (
        <div className="flex gap-3 items-start">
        <div className="flex gap-3 overflow-x-auto pb-4 flex-1 min-w-0">
          {STAGES.map(s => (
            <div
              key={s.id}
              onDragOver={e => { e.preventDefault(); setDragOver(s.id); }}
              onDragLeave={() => setDragOver(d => (d === s.id ? null : d))}
              onDrop={e => { e.preventDefault(); setDragOver(null); moveTo(e.dataTransfer.getData('text/plain'), s.id); }}
              className={cn('flex-1 min-w-[190px] rounded-3xl bg-[#f0f4f9] dark:bg-muted/40 flex flex-col max-h-[70vh] transition-colors', dragOver === s.id && 'bg-[#d3e3fd] dark:bg-blue-950/40 ring-2 ring-[#0b57d0]/40')}
            >
              <div className="px-4 pt-3.5 pb-2.5 flex items-center gap-2">
                <span className={cn('h-2.5 w-2.5 rounded-full', s.tint)} />
                <p className="text-sm font-medium text-[#1f1f1f] dark:text-foreground flex-1 truncate">{s.label}</p>
                <span className="min-w-6 h-6 px-2 rounded-full bg-white dark:bg-card text-xs font-medium text-[#444746] dark:text-muted-foreground flex items-center justify-center">{byStage[s.id].length}</span>
              </div>
              <div className="px-2.5 pb-2.5 space-y-2 overflow-y-auto flex-1">
                {s.id === 'active_client' ? (
                  // Clientes activos: lista compacta (una línea por cliente) para que no ocupe espacio
                  byStage[s.id].length > 0 && (
                    <div className="rounded-2xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border divide-y divide-[#f0f4f9] dark:divide-border overflow-hidden">
                      {byStage[s.id].map(c => (
                        <button
                          key={c.id}
                          type="button"
                          draggable
                          onDragStart={e => e.dataTransfer.setData('text/plain', c.id)}
                          onClick={() => setOpenId(c.id)}
                          className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-[#f0f4f9] dark:hover:bg-muted/50"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-[#0d652d] shrink-0" />
                          <span className="text-[13px] text-[#1f1f1f] dark:text-foreground truncate flex-1">{c.name}</span>
                          {c.vehicle && <span className="text-[11px] text-[#444746] dark:text-muted-foreground truncate max-w-[70px]">{c.vehicle}</span>}
                        </button>
                      ))}
                    </div>
                  )
                ) : byStage[s.id].map(c => <ContactCard key={c.id} c={c} calls={calls[c.id]} meeting={c.phone_key ? meetings[c.phone_key] : undefined} onOpen={() => setOpenId(c.id)} />)}
              </div>
            </div>
          ))}
        </div>
        <div className="w-1/4 min-w-[300px] shrink-0 hidden lg:block">
          <CrmCalendar contacts={boardContacts} onOpen={setOpenId} />
        </div>
        </div>
      )}
      {/* En pantallas pequeñas el calendario va debajo del tablero */}
      {!isLoading && <div className="lg:hidden max-w-sm"><CrmCalendar contacts={boardContacts} onOpen={setOpenId} /></div>}

      <NotQualifiedList open={nqListOpen} contacts={contacts} onClose={() => setNqListOpen(false)} onOpen={id => { setNqListOpen(false); setOpenId(id); }} />

      <Dialog open={!!openContact} onOpenChange={v => !v && setOpenId(null)}>
        <DialogContent className="max-w-6xl w-[96vw] h-[92vh] p-0 gap-0 overflow-hidden flex flex-col rounded-[28px] border-0 bg-white dark:bg-background">
          {openContact && <ContactDetail key={openContact.id} contact={openContact} onClose={() => setOpenId(null)} />}
        </DialogContent>
      </Dialog>

      <NewContactDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}
