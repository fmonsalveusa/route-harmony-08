import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

export interface LoadStop {
  id: string;
  load_id: string;
  stop_type: 'pickup' | 'delivery';
  address: string;
  stop_order: number;
  date: string | null;
  lat: number | null;
  lng: number | null;
  distance_from_prev: number | null;
  shipper: string | null;
  has_detention?: boolean;
  consignee: string | null;
  arrived_at: string | null;
  created_at: string;
}

export interface StopInput {
  /** Parada que ya existía: se actualiza en su sitio y conserva fotos, POD, llegada y detention */
  id?: string;
  stop_type: 'pickup' | 'delivery';
  address: string;
  date?: string;
  time?: string;
  shipper?: string;
  consignee?: string;
}

const stopsQueryKey = (loadId: string) => ['load_stops', loadId];

async function fetchStopsFromDb(loadId: string): Promise<LoadStop[]> {
  const { data, error } = await supabase
    .from('load_stops')
    .select('*')
    .eq('load_id', loadId)
    .order('stop_order', { ascending: true });

  if (error) {
    console.error('Error fetching load stops:', error);
    throw error;
  }
  return (data as LoadStop[]) ?? [];
}

export function useLoadStops(loadId?: string) {
  const queryClient = useQueryClient();

  const { data: stops = [], isLoading: loading } = useQuery({
    queryKey: stopsQueryKey(loadId ?? ''),
    queryFn: () => fetchStopsFromDb(loadId!),
    // Solo ejecuta si hay un loadId válido
    enabled: !!loadId,
    // Stops no cambian frecuentemente — caché de 5 minutos evita
    // refetches innecesarios al abrir y cerrar el mismo detalle
    staleTime: 5 * 60 * 1000,
  });

  const fetchStops = useCallback(async (id?: string) => {
    const targetId = id || loadId;
    if (!targetId) return [];
    const data = await queryClient.fetchQuery({
      queryKey: stopsQueryKey(targetId),
      queryFn: () => fetchStopsFromDb(targetId),
    });
    return data;
  }, [loadId, queryClient]);

  /** Guarda las paradas en el orden recibido (función save_load_stops: todo o nada). `knownIds` = las que tenía el formulario. */
  const saveStops = useCallback(async (targetLoadId: string, newStops: StopInput[], knownIds: string[]) => {
    const { error } = await supabase.rpc('save_load_stops' as any, { p_load: targetLoadId, p_stops: newStops, p_known: knownIds } as any);
    await queryClient.invalidateQueries({ queryKey: stopsQueryKey(targetLoadId) });
    if (error) throw error;
  }, [queryClient]);

  const updateStopGeodata = useCallback(async (
    stopId: string,
    lat: number,
    lng: number,
    distanceFromPrev?: number
  ) => {
    const updateData: any = { lat, lng };
    if (distanceFromPrev !== undefined) updateData.distance_from_prev = distanceFromPrev;
    await supabase.from('load_stops').update(updateData).eq('id', stopId);

    // Invalidar caché del load correspondiente
    if (loadId) {
      await queryClient.invalidateQueries({ queryKey: stopsQueryKey(loadId) });
    }
  }, [loadId, queryClient]);

  return { stops, loading, fetchStops, saveStops, updateStopGeodata };
}
