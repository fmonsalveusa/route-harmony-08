import { useState } from 'react';
import { Pencil, Trash2, RotateCcw, History, Calendar, Gauge, DollarSign, MessageCircle, Loader2, BellOff, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Input } from '@/components/ui/input';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { getStatusColor } from './maintenanceConstants';
import { formatDate } from '@/lib/dateUtils';
import type { DbTruckMaintenance } from '@/hooks/useTruckMaintenance';

interface Props {
  item: DbTruckMaintenance;
  onEdit: () => void;
  onDelete: () => void;
  onLogService: () => void;
  onViewHistory: () => void;
}

export function MaintenanceCard({ item, onEdit, onDelete, onLogService, onViewHistory }: Props) {
  // Recordatorio por WhatsApp al grupo del driver del camión (solo en DUE)
  const [reminding, setReminding] = useState(false);
  const sendReminder = async () => {
    if (!window.confirm(`¿Enviar el recordatorio de "${item.maintenance_type}" al grupo de WhatsApp del driver de este camión?`)) return;
    setReminding(true);
    try {
      const { data, error } = await supabase.functions.invoke('maintenance-whatsapp-notify', { body: { maintenance_id: item.id } });
      if (error || data?.error) throw new Error(data?.error || error?.message);
      if (data?.sent) toast.success(`Recordatorio enviado a ${data.driver}`);
      else toast.error('No se envió', {
        description: data?.skipped === 'no driver' ? 'El camión no tiene driver asignado'
          : data?.skipped === 'driver without whatsapp group' ? `${data.driver} no tiene grupo de WhatsApp (Drivers → editar)`
          : String(data?.skipped ?? ''),
      });
    } catch (e: any) {
      toast.error('No se envió', { description: e?.message });
    } finally {
      setReminding(false);
    }
  };
  // Pausar los avisos automáticos de WhatsApp hasta una fecha (driver de vacaciones, camión parado)
  const qc = useQueryClient();
  const todayEt = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const pausedUntil = item.reminders_paused_until && item.reminders_paused_until >= todayEt ? item.reminders_paused_until : null;
  const [pauseOpen, setPauseOpen] = useState(false);
  const [pauseDate, setPauseDate] = useState('');
  const setPause = async (date: string | null) => {
    const { error } = await supabase.from('truck_maintenance').update({ reminders_paused_until: date } as any).eq('id', item.id);
    if (error) { toast.error('No se guardó', { description: error.message }); return; }
    toast.success(date ? `Avisos pausados hasta el ${formatDate(date)}` : 'Avisos reactivados');
    setPauseOpen(false);
    qc.invalidateQueries();
  };
  const isRecurring = !!(item.interval_miles || item.interval_days);

  const milesPercent = item.interval_miles && item.interval_miles > 0
    ? Math.min((item.miles_accumulated / item.interval_miles) * 100, 100)
    : null;

  const daysRemaining = item.next_due_date
    ? Math.ceil((new Date(item.next_due_date).getTime() - Date.now()) / 86400000)
    : null;

  const borderColor = item.status === 'due'
    ? 'border-l-[#E24B4A]'
    : item.status === 'warning'
    ? 'border-l-[#EF9F27]'
    : 'border-l-[#639922]';

  const badgeCls = item.status === 'due'
    ? 'bg-[#FCEBEB] text-[#A32D2D]'
    : item.status === 'warning'
    ? 'bg-[#FAEEDA] text-[#854F0B]'
    : 'bg-[#EAF3DE] text-[#3B6D11]';

  const progressColor = item.status === 'due'
    ? 'bg-[#E24B4A]'
    : item.status === 'warning'
    ? 'bg-[#EF9F27]'
    : 'bg-[#639922]';

  const badgeLabel = isRecurring ? item.status.toUpperCase() : 'ONE-TIME';

  return (
    <div className={`bg-card border border-border rounded-lg p-3 border-l-[3px] ${borderColor} space-y-2.5`}>

      {/* Top row: type + badge */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <p className="font-medium text-sm truncate">{item.maintenance_type}</p>
          {item.description && (
            <p className="text-[11px] text-muted-foreground truncate">{item.description}</p>
          )}
        </div>
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-sm flex-shrink-0 ${badgeCls}`}>
          {badgeLabel}
        </span>
      </div>

      {/* Miles progress */}
      {milesPercent !== null && (
        <div className="space-y-1">
          <div className="flex justify-between text-[10px] text-muted-foreground">
            <span>{item.miles_accumulated.toLocaleString()} mi</span>
            <span>{item.interval_miles?.toLocaleString()} mi interval</span>
          </div>
          <div className="h-3 bg-muted rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${progressColor}`}
              style={{ width: `${milesPercent}%` }}
            />
          </div>
        </div>
      )}

      {/* Meta info */}
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <Calendar className="h-3 w-3" />
          {formatDate(item.last_performed_at)}
        </span>
        <span className="flex items-center gap-1">
          <Gauge className="h-3 w-3" />
          {item.last_miles.toLocaleString()} mi
        </span>
        {item.cost && (
          <span className="flex items-center gap-1">
            <DollarSign className="h-3 w-3" />
            ${Number(item.cost).toFixed(2)}
          </span>
        )}
        {daysRemaining !== null && (
          <span className={daysRemaining <= 0 ? 'text-red-600 font-medium' : daysRemaining <= 30 ? 'text-amber-600' : ''}>
            {daysRemaining <= 0 ? `${Math.abs(daysRemaining)}d overdue` : `${daysRemaining}d left`}
          </span>
        )}
      </div>

      {/* Actions */}
      <div className="flex items-center gap-1.5 pt-0.5">
        {isRecurring && (
          <Button size="sm" variant="outline" className="h-7 px-2 text-[11px] gap-1 border-primary/30 text-primary hover:bg-primary/5" onClick={onLogService}>
            <RotateCcw className="h-3 w-3" /> Log Service
          </Button>
        )}
        {isRecurring && (
          <Button size="sm" variant="outline" className="h-7 px-2 text-[11px] gap-1" onClick={onViewHistory}>
            <History className="h-3 w-3" /> History
          </Button>
        )}
        {item.status === 'due' && (
          <Button size="sm" className="h-7 px-2 text-[11px] gap-1 bg-[#188038] hover:bg-[#137333] text-white" onClick={sendReminder} disabled={reminding} title="Enviar recordatorio al grupo de WhatsApp del driver">
            {reminding ? <Loader2 className="h-3 w-3 animate-spin" /> : <MessageCircle className="h-3 w-3" />} Recordatorio
          </Button>
        )}
        {item.status !== 'ok' && (pausedUntil ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-[#f1f3f4] px-2 py-1 text-[11px] font-medium text-[#444746]"
            title="Los avisos automáticos de WhatsApp no salen hasta esa fecha (incluida)">
            <BellOff className="h-3 w-3" /> Pausado hasta {formatDate(pausedUntil)}
            <button type="button" onClick={() => setPause(null)} title="Reactivar avisos" className="ml-0.5 rounded-full hover:bg-black/10 p-0.5">
              <X className="h-3 w-3" />
            </button>
          </span>
        ) : (
          <Popover open={pauseOpen} onOpenChange={setPauseOpen}>
            <PopoverTrigger asChild>
              <Button size="sm" variant="outline" className="h-7 px-2 text-[11px] gap-1" title="Pausar los avisos automáticos de WhatsApp hasta una fecha">
                <BellOff className="h-3 w-3" /> Pausar avisos
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-64 space-y-2">
              <p className="text-sm font-medium">Pausar avisos hasta</p>
              <p className="text-[11px] text-muted-foreground">El driver no recibe el recordatorio diario hasta esa fecha (incluida). Después vuelve solo.</p>
              <Input type="date" min={todayEt} value={pauseDate} onChange={e => setPauseDate(e.target.value)} className="h-8" />
              <Button size="sm" className="w-full h-8" disabled={!pauseDate} onClick={() => setPause(pauseDate)}>Pausar</Button>
            </PopoverContent>
          </Popover>
        ))}
        <div className="ml-auto flex gap-1">
          <Button size="sm" variant="ghost" className="h-8 px-2.5 gap-1 rounded-full text-xs font-medium" onClick={onEdit}>
            <Pencil className="h-3.5 w-3.5" /> Editar
          </Button>
          <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-destructive hover:text-destructive" onClick={onDelete}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
