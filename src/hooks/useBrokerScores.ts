import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useBrokerNames } from '@/hooks/useBrokerNames';
import { brokerKey } from '@/lib/brokerKey';

export interface BrokerCreditScore {
  id: string;
  name: string;
  score: number | null;
  days_to_pay: number | null;
  rating: string | null;
  notes: string | null;
  mc_number: string | null;
  updated_at: string;
  created_at: string;
  // Map old field names for compatibility
  broker_name: string;
}

const QUERY_KEY = ['brokers'];

export function useBrokerScores() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { canonical } = useBrokerNames();

  const { data: scores = [], isLoading } = useQuery({
    queryKey: [...QUERY_KEY, 'scores'],
    queryFn: async (): Promise<BrokerCreditScore[]> => {
      const { data, error } = await supabase
        .from('brokers' as any)
        .select('*')
        .order('name');
      if (error) throw error;
      return ((data as any[]) ?? []).map((b: any) => ({
        ...b,
        broker_name: b.name,
        score: b.score ?? null,
      }));
    },
  });

  const getScoreForBroker = (brokerName: string | null | undefined): BrokerCreditScore | undefined => {
    if (!brokerName) return undefined;
    // El score pudo guardarse con otro nombre del mismo broker
    const key = brokerKey(canonical(brokerName));
    const same = scores.filter(s => brokerKey(canonical(s.name)) === key);
    return same.sort((a, b) => Number(!!b.rating) - Number(!!a.rating) || (b.updated_at || '').localeCompare(a.updated_at || ''))[0];
  };

  const upsertScore = useMutation({
    mutationFn: async (input: { broker_name: string; score?: number; days_to_pay?: number; rating?: string; notes?: string }) => {
      const { broker_name, ...rest } = input;
      const row = { ...rest, updated_at: new Date().toISOString() };
      // brokers no tiene UNIQUE en name: se actualiza por id si ya existe, si no se crea
      const existing = getScoreForBroker(broker_name);
      const { data, error } = existing
        ? await supabase.from('brokers' as any).update(row as any).eq('id', existing.id).select().single()
        : await supabase.from('brokers' as any).insert({ name: broker_name.trim(), ...row } as any).select().single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast({ title: 'RTS Score guardado' });
    },
    onError: (e: any) => {
      toast({ title: 'Error', description: `No se pudo guardar el score: ${e?.message ?? ''}`, variant: 'destructive' });
    },
  });

  return { scores, isLoading, getScoreForBroker, upsertScore };
}
