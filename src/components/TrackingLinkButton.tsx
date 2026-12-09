import { useState } from 'react';
import { MapPin, Check, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';

const ACTIVE = ['dispatched', 'in_transit', 'on_site_pickup', 'picked_up', 'on_site_delivery'];

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Link público de tracking de la carga para el broker (/track/<token>). Se crea la primera vez y después es siempre el mismo. */
export async function getTrackingUrl(loadId: string): Promise<string> {
  const { data, error } = await (supabase.from('loads') as any).select('tracking_token').eq('id', loadId).maybeSingle();
  if (error) throw error;
  let token: string | null = data?.tracking_token ?? null;
  if (!token) {
    const candidate = newToken();
    const { error: upErr } = await (supabase.from('loads') as any)
      .update({ tracking_token: candidate }).eq('id', loadId).is('tracking_token', null);
    if (upErr) throw upErr;
    // Si otro usuario lo creó al mismo tiempo, vale el que quedó guardado
    const { data: again } = await (supabase.from('loads') as any).select('tracking_token').eq('id', loadId).maybeSingle();
    token = again?.tracking_token ?? candidate;
  }
  return `https://www.dispatch-up.com/track/${token}`;
}

/** Botón "Tracking link": solo con driver asignado y la carga activa (no entregada ni cancelada). */
export function TrackingLinkButton({ load, className }: { load: { id: string; status: string; driver_id?: string | null }; className?: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'copied'>('idle');
  if (!load.driver_id || !ACTIVE.includes(load.status)) return null;

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setState('busy');
    try {
      const url = await getTrackingUrl(load.id);
      await navigator.clipboard.writeText(url);
      setState('copied');
      toast.success('Link de tracking copiado');
      setTimeout(() => setState('idle'), 2000);
    } catch (err: any) {
      setState('idle');
      toast.error(err?.message || 'No se pudo crear el link');
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={state === 'busy'}
      className={cn('inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium bg-[#e6f4ea] text-[#0d652d] hover:bg-[#ceead6] dark:bg-green-900/30 dark:text-green-200 transition-colors', className)}
      title="Copiar el link de tracking para el broker"
    >
      {state === 'busy' ? <Loader2 className="h-4 w-4 animate-spin" /> : state === 'copied' ? <Check className="h-4 w-4" /> : <MapPin className="h-4 w-4" />}
      {state === 'copied' ? 'Copiado' : 'Tracking link'}
    </button>
  );
}
