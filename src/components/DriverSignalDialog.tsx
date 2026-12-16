import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, MapPin, Phone, Send } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { getGpsHealth } from '@/lib/gpsHealth';

/** Avisos de "sin GPS" y "libro sin registrar": solo los ve el equipo; desde aquí decide si avisarle al driver. */
export interface SignalNotice { type: string; title: string; message: string; subject_driver_id: string | null }
export const isSignalNotice = (type: string) => type === 'gps_alert' || type === 'eld_alert';

const EVENT = 'driver-signal-open';
export const openSignalNotice = (n: SignalNotice) => window.dispatchEvent(new CustomEvent(EVENT, { detail: n }));

export function DriverSignalDialog() {
  const [notice, setNotice] = useState<SignalNotice | null>(null);
  const [driver, setDriver] = useState<any>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    const onOpen = (e: Event) => setNotice((e as CustomEvent<SignalNotice>).detail);
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);

  useEffect(() => {
    setDriver(null);
    setText('');
    if (!notice?.subject_driver_id) return;
    let cancelled = false;
    supabase.from('drivers').select('*').eq('id', notice.subject_driver_id).maybeSingle().then(({ data }) => {
      if (cancelled || !data) return;
      const d = data as any;
      setDriver(d);
      const first = (d.name || '').trim().split(/\s+/)[0] || '';
      setText(notice.type === 'eld_alert'
        ? `Hola ${first} 👋\nTu libro electrónico no está registrando el movimiento del camión. Cuando estés detenido en un lugar seguro, revisa que esté conectado al camión y corrige las horas que falten. ¡Gracias!`
        : getGpsHealth(d, undefined).fix || '');
    });
    return () => { cancelled = true; };
  }, [notice]);

  const send = async () => {
    if (!driver?.whatsapp_group_id || !text.trim()) return;
    setSending(true);
    try {
      const { data, error } = await supabase.functions.invoke('whatsapp-groups', {
        body: { action: 'broadcast', group_ids: [{ id: driver.whatsapp_group_id, name: driver.whatsapp_group_name || '' }], message: text.trim() },
      });
      if (error || data?.error || (data?.failed?.length ?? 0) > 0) {
        throw new Error(data?.error || data?.failed?.[0]?.error || error?.message || 'No se pudo enviar');
      }
      toast.success('Mensaje enviado al grupo del driver');
      setNotice(null);
    } catch (e: any) {
      toast.error('No se pudo enviar', { description: e?.message });
    } finally {
      setSending(false);
    }
  };

  const pill = 'inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-sm font-medium transition-colors';
  return (
    <Dialog open={!!notice} onOpenChange={(o) => { if (!o) setNotice(null); }}>
      <DialogContent className="sm:max-w-md rounded-3xl">
        <DialogHeader>
          <DialogTitle className="pr-6">{notice?.title}</DialogTitle>
          <DialogDescription>{notice?.message}</DialogDescription>
        </DialogHeader>
        {driver && (driver.whatsapp_group_id ? (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Mensaje para {driver.whatsapp_group_name || 'su grupo de WhatsApp'} (opcional)</p>
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} className="text-sm rounded-xl" />
          </div>
        ) : (
          <p className="text-xs text-[#c5221f]">Este driver no tiene grupo de WhatsApp asignado (Drivers → editar).</p>
        ))}
        <div className="flex flex-wrap justify-end gap-2">
          {driver?.phone && (
            <a href={`tel:${driver.phone}`} className={`${pill} bg-[#f0f4f9] text-[#444746] hover:bg-[#e3e8ef]`}><Phone className="h-4 w-4" /> Llamar</a>
          )}
          <button type="button" onClick={() => { setNotice(null); navigate('/tracking'); }} className={`${pill} bg-[#f0f4f9] text-[#444746] hover:bg-[#e3e8ef]`}>
            <MapPin className="h-4 w-4" /> Tracking
          </button>
          {driver?.whatsapp_group_id && (
            <button type="button" onClick={send} disabled={sending || !text.trim()} className={`${pill} bg-[#0b57d0] text-white hover:bg-[#0842a0] disabled:opacity-60`}>
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Avisar al driver
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
