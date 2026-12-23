import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

export interface DriverLocation {
  driver_id: string; lat: number; lng: number; speed: number | null; heading: number | null; updated_at: string;
}

const time = (l: DriverLocation) => new Date(l.updated_at).getTime();

/** Junta ubicaciones por driver y se queda con la más reciente de cada uno */
export function mergeLocations(prev: DriverLocation[], incoming: DriverLocation[]): DriverLocation[] {
  const map = new Map(prev.map(l => [l.driver_id, l]));
  let changed = false;
  for (const l of incoming) {
    const old = map.get(l.driver_id);
    if (old && time(old) > time(l)) continue;
    map.set(l.driver_id, l);
    changed = true;
  }
  return changed ? [...map.values()] : prev;
}

/**
 * Última ubicación de cada driver, en vivo. Cada señal de GPS actualiza solo a ese driver con los datos
 * que trae el aviso (antes se volvía a pedir la tabla completa con cada señal). La tabla se pide al entrar,
 * al reconectarse el canal y al volver a la pestaña, por si se perdió algún aviso.
 */
export function useDriverLocations(channelName: string): DriverLocation[] {
  const [locations, setLocations] = useState<DriverLocation[]>([]);

  useEffect(() => {
    let off = false;
    const fetchAll = async () => {
      const { data } = await supabase.from('driver_locations').select('*');
      if (data && !off) setLocations(prev => mergeLocations(prev, data as unknown as DriverLocation[]));
    };
    void fetchAll();

    const channel = supabase
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_locations' }, payload => {
        const row = payload.new as Partial<DriverLocation>;
        if (row?.driver_id && row.updated_at && row.lat != null && row.lng != null) {
          setLocations(prev => mergeLocations(prev, [row as DriverLocation]));
        } else if (payload.eventType !== 'DELETE') {
          void fetchAll();
        }
      })
      .subscribe(status => { if (status === 'SUBSCRIBED') void fetchAll(); });

    const onVisible = () => { if (document.visibilityState === 'visible') void fetchAll(); };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      off = true;
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }, [channelName]);

  return locations;
}

/** Drivers con señal de GPS en los últimos 5 minutos; se recalcula cada minuto */
export function useActiveDriverIds(channelName: string): Set<string> {
  const locations = useDriverLocations(channelName);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return useMemo(
    () => new Set(locations.filter(l => now - time(l) < 5 * 60_000).map(l => l.driver_id)),
    [locations, now],
  );
}
