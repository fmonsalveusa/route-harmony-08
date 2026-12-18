import { useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Loader2, Navigation, Truck } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { mapboxGeocode, mapboxMatrixToPoint } from '@/lib/mapConfig';
import { cn } from '@/lib/utils';

/**
 * "¿Quién llega antes?" — ordena a los drivers por tiempo real de manejo (con tráfico en vivo)
 * desde su última ubicación hasta el primer pickup de la carga. Clic en uno = lo asigna.
 */

interface DriverLite { id: string; name: string; truck_id?: string | null }
interface TruckLite { id: string; unit_number?: string | null }

interface Row {
  driver: DriverLite;
  unit: string;
  miles: number | null;
  minutes: number | null;
  ageMin: number;
  source: string | null;
  busy: { ref: string; destination: string; delivery_date: string | null } | null;
}

const ACTIVE = ['dispatched', 'in_transit', 'on_site_pickup', 'picked_up', 'on_site_delivery'];

const fmtDur = (m: number) => {
  const h = Math.floor(m / 60), mm = Math.round(m % 60);
  return h ? `${h} h ${mm.toString().padStart(2, '0')} min` : `${mm} min`;
};
const fmtAge = (m: number) => (m < 60 ? `hace ${Math.max(1, Math.round(m))} min` : m < 48 * 60 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`);
const cityOf = (addr: string) => {
  const p = (addr || '').split(',').map(s => s.trim()).filter(Boolean);
  return p.length >= 2 ? `${p[p.length - 2]}, ${p[p.length - 1].split(' ')[0]}` : addr;
};

export function NearestDriversButton({ pickupAddress, drivers, trucks, onPick }: {
  pickupAddress: string;
  drivers: DriverLite[];
  trucks: TruckLite[];
  onPick: (driverId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [noLoc, setNoLoc] = useState<string[]>([]);

  const run = async () => {
    setLoading(true); setError(''); setRows([]); setNoLoc([]);
    try {
      const dest = await mapboxGeocode(pickupAddress);
      if (!dest) { setError('No se pudo ubicar la dirección del pickup.'); return; }
      const ids = drivers.map(d => d.id);
      const [{ data: locs }, { data: loads }] = await Promise.all([
        supabase.from('driver_locations').select('driver_id, lat, lng, updated_at, source').in('driver_id', ids),
        supabase.from('loads').select('driver_id, reference_number, destination, delivery_date, status').in('driver_id', ids).in('status', ACTIVE),
      ]);
      const locBy = new Map((locs || []).map((l: any) => [String(l.driver_id), l]));
      const busyBy = new Map<string, Row['busy']>();
      for (const l of (loads || []) as any[]) {
        const prev = busyBy.get(String(l.driver_id));
        if (!prev || (l.delivery_date || '') > (prev.delivery_date || '')) {
          busyBy.set(String(l.driver_id), { ref: l.reference_number, destination: l.destination, delivery_date: l.delivery_date });
        }
      }
      const withLoc = drivers.filter(d => locBy.has(d.id));
      setNoLoc(drivers.filter(d => !locBy.has(d.id)).map(d => d.name));
      const origins = withLoc.map(d => { const l: any = locBy.get(d.id); return [Number(l.lat), Number(l.lng)] as [number, number]; });
      const res = origins.length ? await mapboxMatrixToPoint(origins, dest, true) : [];
      const now = Date.now();
      const out: Row[] = withLoc.map((d, i) => {
        const l: any = locBy.get(d.id);
        return {
          driver: d,
          unit: trucks.find(t => String(t.id) === String(d.truck_id))?.unit_number || '',
          miles: res[i]?.miles ?? null,
          minutes: res[i]?.minutes ?? null,
          ageMin: (now - new Date(l.updated_at).getTime()) / 60000,
          source: l.source || null,
          busy: busyBy.get(d.id) || null,
        };
      });
      // Libres primero, luego por tiempo de manejo; ubicaciones de más de 24 h al final
      const stale = (r: Row) => r.ageMin > 24 * 60;
      out.sort((a, b) =>
        Number(!!a.busy) - Number(!!b.busy) ||
        Number(stale(a)) - Number(stale(b)) ||
        (a.minutes ?? Infinity) - (b.minutes ?? Infinity));
      setRows(out);
    } catch (e: any) {
      setError(e?.message || 'Error al calcular');
    } finally {
      setLoading(false);
    }
  };

  const disabled = !pickupAddress.trim();

  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (o) run(); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          title={disabled ? 'Primero escribe la dirección del pickup' : 'Ordena a los drivers por tiempo de manejo con tráfico hasta el pickup'}
          className="text-[11px] font-medium text-[#0b57d0] hover:underline disabled:text-muted-foreground disabled:no-underline inline-flex items-center gap-1"
        >
          <Navigation className="h-3 w-3" /> ¿Quién llega antes?
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[420px] p-0">
        <div className="px-3 py-2 border-b">
          <div className="text-sm font-semibold">¿Quién llega antes al pickup?</div>
          <div className="text-[11px] text-muted-foreground truncate">{pickupAddress} · manejo con tráfico en vivo, desde la última ubicación</div>
        </div>
        <div className="max-h-[340px] overflow-y-auto">
          {loading && <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Calculando…</div>}
          {error && <div className="p-4 text-sm text-[#b3261e]">{error}</div>}
          {!loading && !error && rows.length === 0 && <div className="p-4 text-sm text-muted-foreground">Ningún driver tiene ubicación.</div>}
          {rows.map((r, i) => (
            <button
              key={r.driver.id}
              type="button"
              onClick={() => { onPick(r.driver.id); setOpen(false); }}
              className={cn('w-full text-left px-3 py-2 border-b last:border-0 hover:bg-muted/60 flex items-start gap-2', r.busy && 'opacity-80')}
            >
              <div className={cn('mt-0.5 h-5 w-5 shrink-0 rounded-full text-[10px] font-bold flex items-center justify-center',
                i === 0 && !r.busy ? 'bg-[#146c2e] text-white' : 'bg-muted text-foreground')}>{i + 1}</div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <span className="truncate">{r.driver.name}</span>
                  {r.unit && <span className="text-[11px] text-muted-foreground inline-flex items-center gap-0.5"><Truck className="h-3 w-3" />{r.unit}</span>}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Ubicación {fmtAge(r.ageMin)}{r.source === 'eld' ? ' (libro)' : ''}{r.ageMin > 24 * 60 ? ' · vieja' : ''}
                </div>
                {r.busy && (
                  <div className="text-[11px] text-[#8a5300]">
                    Con carga #{r.busy.ref} → {cityOf(r.busy.destination)}{r.busy.delivery_date ? ` (entrega ${r.busy.delivery_date.slice(5).replace('-', '/')})` : ''}
                  </div>
                )}
              </div>
              <div className="text-right shrink-0">
                {r.minutes != null
                  ? <><div className="text-sm font-semibold">{fmtDur(r.minutes)}</div><div className="text-[11px] text-muted-foreground">{Math.round(r.miles!)} mi</div></>
                  : <div className="text-[11px] text-muted-foreground">sin ruta</div>}
              </div>
            </button>
          ))}
          {!loading && noLoc.length > 0 && (
            <div className="px-3 py-2 text-[11px] text-muted-foreground">Sin ubicación: {noLoc.join(', ')}</div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
