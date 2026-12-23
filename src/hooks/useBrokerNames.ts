import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { brokerBase, brokerKey } from '@/lib/brokerKey';

const KEY = ['broker_aliases'];
interface Alias { id: string; alias_key: string; broker_name: string | null }

/** Nombre unificado de cada broker (tabla broker_aliases). La base de datos lo aplica sola al guardar una carga. */
export function useBrokerNames() {
  const queryClient = useQueryClient();
  const { data: aliases = [] } = useQuery({
    queryKey: KEY,
    staleTime: 5 * 60_000,
    queryFn: () => fetchAllRows<Alias>((from, to, count) => supabase.from('broker_aliases' as any)
      .select('id:alias_key, alias_key, broker_name', count).order('alias_key').range(from, to) as any),
  });
  const byKey = useMemo(() => new Map(aliases.map(a => [a.alias_key, a.broker_name])), [aliases]);
  const canonical = (name: string) => byKey.get(brokerKey(name)) || name;

  const done = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: KEY }),
    queryClient.invalidateQueries({ queryKey: ['loads'] }),
  ]);
  const merge = async (names: string[], main: string) => {
    const { data, error } = await supabase.rpc('merge_brokers' as any, { p_names: names, p_main: main } as any);
    if (error) throw error;
    await done();
    return Number(data) || 0;
  };
  const split = async (name: string) => {
    const { data, error } = await supabase.rpc('split_broker' as any, { p_name: name } as any);
    if (error) throw error;
    await done();
    return Number(data) || 0;
  };
  return { canonical, merge, split };
}

/** Grupos de nombres que podrían ser el mismo broker: uno empieza igual que el otro */
export function similarBrokers(names: string[]): string[][] {
  const items = names.map(name => ({ name, base: brokerBase(name) })).filter(i => i.base.length >= 4).sort((a, b) => a.base < b.base ? -1 : a.base > b.base ? 1 : 0);
  const groups: string[][] = [];
  let head = '';
  for (const { name, base } of items) {
    if (head && base.startsWith(head)) groups[groups.length - 1].push(name);
    else { groups.push([name]); head = base; }
  }
  return groups.filter(g => g.length > 1);
}
