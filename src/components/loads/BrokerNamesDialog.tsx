import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SEARCH_PILL } from '@/components/FilterChip';
import { useBrokerNames, similarBrokers } from '@/hooks/useBrokerNames';
import { brokerKey } from '@/lib/brokerKey';
import { cn } from '@/lib/utils';
import type { DbLoad } from '@/hooks/useLoads';

interface Broker { name: string; count: number; variants: string[] }

/** Unir nombres de un mismo broker, o separar uno que se unió por error */
export function BrokerNamesDialog({ open, onOpenChange, loads }: { open: boolean; onOpenChange: (o: boolean) => void; loads: DbLoad[] }) {
  const { merge, split } = useBrokerNames();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [main, setMain] = useState('');
  const [busy, setBusy] = useState(false);

  const brokers = useMemo(() => {
    const map = new Map<string, { count: number; variants: Map<string, string> }>();
    for (const l of loads) {
      if (!l.broker_client) continue;
      const b = map.get(l.broker_client) ?? { count: 0, variants: new Map() };
      b.count++;
      const raw = l.broker_name_rc;
      if (raw && brokerKey(raw) !== brokerKey(l.broker_client)) b.variants.set(brokerKey(raw), raw);
      map.set(l.broker_client, b);
    }
    return new Map<string, Broker>([...map].map(([name, b]) => [name, { name, count: b.count, variants: [...b.variants.values()].sort() }]));
  }, [loads]);
  const suggestions = useMemo(() => similarBrokers([...brokers.keys()]), [brokers]);

  const q = search.trim().toLowerCase();
  const found = useMemo(() => [...brokers.values()]
    .filter(b => !q || b.name.toLowerCase().includes(q) || b.variants.some(v => v.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name)), [brokers, q]);

  const toggle = (name: string) => {
    const next = picked.includes(name) ? picked.filter(n => n !== name) : [...picked, name];
    setPicked(next);
    // Por defecto queda el que más cargas tiene
    setMain([...next].sort((a, b) => (brokers.get(b)?.count ?? 0) - (brokers.get(a)?.count ?? 0))[0] ?? '');
  };

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    try { toast.success(await action()); setPicked([]); setMain(''); }
    catch (e: any) { toast.error(e?.message || 'No se pudo guardar'); }
    finally { setBusy(false); }
  };

  const row = (b: Broker) => (
    <div key={b.name} className="px-3 py-1.5">
      <label className="flex cursor-pointer items-center gap-2.5 text-sm">
        <Checkbox checked={picked.includes(b.name)} onCheckedChange={() => toggle(b.name)} />
        <span className="min-w-0 flex-1 truncate" title={b.name}>{b.name}</span>
        <span className="text-xs text-muted-foreground">{b.count} {b.count === 1 ? 'carga' : 'cargas'}</span>
      </label>
      {b.variants.length > 0 && (
        <div className="ml-7 mt-1 flex flex-wrap gap-1.5">
          {b.variants.map(v => (
            <span key={v} className="inline-flex items-center gap-1.5 rounded-full bg-[#f0f4f9] dark:bg-muted px-2.5 py-0.5 text-[11px] text-[#444746] dark:text-muted-foreground">
              {v}
              <button type="button" disabled={busy} className="font-medium text-[#0b57d0] dark:text-blue-300 hover:underline"
                onClick={() => run(async () => { const n = await split(v); return `"${v}" quedó aparte (${n} cargas)`; })}>Separar</button>
            </span>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={o => { onOpenChange(o); if (!o) { setPicked([]); setMain(''); setSearch(''); } }}>
      <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-3">
        <DialogHeader>
          <DialogTitle>Nombres de brokers</DialogTitle>
          <DialogDescription>Marca los que son el mismo broker y únelos. Las cargas viejas también cambian y las nuevas entran solas con el nombre unido.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#444746]" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar broker..." className={cn(SEARCH_PILL, 'w-full pl-10 pr-4')} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-[#e3e3e3] dark:border-border py-1">
          {!q && suggestions.length > 0 && (
            <>
              <p className="px-3 py-1.5 text-xs font-medium text-[#b06000] dark:text-amber-300">Nombres parecidos, para revisar ({suggestions.length})</p>
              {suggestions.map(g => (
                <div key={g.join('|')} className="mx-2 mb-2 rounded-lg border border-[#e3e3e3] dark:border-border py-1">{g.map(n => row(brokers.get(n)!))}</div>
              ))}
              <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">Todos</p>
            </>
          )}
          {found.map(row)}
          {found.length === 0 && <p className="px-3 py-4 text-center text-sm text-muted-foreground">Ningún broker con ese nombre</p>}
        </div>
        {picked.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Unir {picked.length} como</span>
            <select value={main} onChange={e => setMain(e.target.value)} className="h-9 min-w-0 flex-1 rounded-lg border border-[#c4c7c5] bg-background px-2 text-sm">
              {picked.map(n => <option key={n} value={n}>{n}</option>)}
            </select>
            <Button disabled={busy || !main} className="h-9 rounded-full px-5"
              onClick={() => run(async () => { await merge(picked, main); return `${picked.length} nombres unidos como ${main}`; })}>Unir</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
