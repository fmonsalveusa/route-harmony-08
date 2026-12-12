import { supabase } from '@/integrations/supabase/client';

export type BroadcastVars = Record<string, string>;

/** Variables del mensaje masivo: cada grupo recibe los datos de su dueño */
export const BROADCAST_VARIABLES: { section: string; items: { key: string; label: string; description: string }[] }[] = [
  {
    section: 'Persona',
    items: [
      { key: 'saludo', label: 'Saludo', description: 'Buenos días / Buenas tardes / Buenas noches, según la hora del Este' },
      { key: 'nombre', label: 'Nombre', description: 'Primer nombre' },
      { key: 'driver', label: 'Nombre completo', description: 'Nombre completo del dueño del grupo' },
      { key: 'telefono', label: 'Teléfono', description: 'Su teléfono registrado en el TMS' },
      { key: 'email', label: 'Email', description: 'Su email registrado en el TMS' },
      { key: 'dispatcher', label: 'Dispatcher', description: 'Dispatcher asignado al driver' },
    ],
  },
  {
    section: 'Camión',
    items: [
      { key: 'camion', label: 'Camión #', description: 'Número de unidad' },
      { key: 'tipo_camion', label: 'Tipo', description: 'Box Truck, Hotshot...' },
      { key: 'marca', label: 'Marca y modelo', description: 'Ej: Freightliner M2' },
      { key: 'placa', label: 'Placa', description: 'Placa del camión' },
    ],
  },
  {
    section: 'Carga actual',
    items: [
      { key: 'carga', label: 'Carga #', description: 'Número de la carga activa del driver' },
      { key: 'origen', label: 'Origen', description: 'Ciudad y estado del pickup' },
      { key: 'destino', label: 'Destino', description: 'Ciudad y estado de la entrega' },
      { key: 'fecha_entrega', label: 'Fecha de entrega', description: 'Fecha de entrega de la carga activa' },
    ],
  },
  {
    section: 'Vencimientos',
    items: [
      { key: 'vence_licencia', label: 'Licencia', description: 'Vencimiento de la licencia' },
      { key: 'vence_medical', label: 'Medical Card', description: 'Vencimiento de la medical card' },
      { key: 'vence_seguro', label: 'Seguro', description: 'Vencimiento del seguro del camión' },
      { key: 'vence_registro', label: 'Registro', description: 'Vencimiento del registro del camión' },
      { key: 'vence_inspeccion', label: 'Inspección anual', description: 'Vencimiento de la inspección anual' },
    ],
  },
];

export const BROADCAST_KEYS = new Map(BROADCAST_VARIABLES.flatMap(s => s.items.map(i => [i.key, i.label] as const)));

/** Variables escritas en el mensaje, sin repetir */
export const usedVariables = (message: string) => [...new Set([...message.matchAll(/\{(\w+)\}/g)].map(m => m[1]))];

const ACTIVE_LOADS = ['dispatched', 'in_transit', 'on_site_pickup', 'picked_up', 'on_site_delivery'];

const fmtDate = (d?: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? '');
  return m ? `${m[2]}/${m[3]}/${m[1]}` : '';
};

const cityOf = (address?: string | null) => {
  const parts = (address ?? '').split(',').map(p => p.trim()).filter(p => p && !/^(usa|united states)$/i.test(p));
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts[parts.length - 2]}, ${parts[parts.length - 1].replace(/\s+\d{5}(-\d{4})?$/, '')}`;
};

const greeting = () => {
  const h = Number(new Date().toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }));
  return h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
};

const personVars = (p: any): BroadcastVars => {
  const name = (p.name ?? '').trim();
  return { saludo: greeting(), nombre: name.split(/\s+/)[0] ?? '', driver: name, telefono: p.phone ?? '', email: p.email ?? '' };
};

/** Datos de cada grupo asignado (activos), por id de grupo. Un grupo sin dato deja la variable vacía. */
export async function fetchBroadcastVars(): Promise<Map<string, BroadcastVars>> {
  const [drivers, investors, dispatchers, trucks, loads] = await Promise.all([
    supabase.from('drivers').select('*').neq('status', 'inactive'),
    supabase.from('investors').select('*'),
    supabase.from('dispatchers').select('*'),
    supabase.from('trucks').select('*'),
    supabase.from('loads').select('reference_number, origin, destination, delivery_date, driver_id, status')
      .in('status', ACTIVE_LOADS).order('pickup_date', { ascending: true }),
  ]);
  const failed = [drivers, investors, dispatchers, trucks, loads].find(r => r.error);
  if (failed?.error) throw new Error(failed.error.message);

  const out = new Map<string, BroadcastVars>();
  // Mismo orden que la lista de grupos: driver, investor, dispatcher
  (drivers.data as any[]).forEach(d => {
    if (!d.whatsapp_group_id || out.has(d.whatsapp_group_id)) return;
    const truck = (trucks.data as any[]).find(t => String(t.id) === String(d.truck_id));
    // Si tiene varias, la más avanzada; a igual status, la de pickup más próximo
    const load = (loads.data as any[])
      .filter(l => String(l.driver_id) === String(d.id))
      .sort((a, b) => ACTIVE_LOADS.indexOf(b.status) - ACTIVE_LOADS.indexOf(a.status))[0];
    out.set(d.whatsapp_group_id, {
      ...personVars(d),
      dispatcher: (dispatchers.data as any[]).find(x => String(x.id) === String(d.dispatcher_id))?.name ?? '',
      camion: truck?.unit_number ?? '',
      tipo_camion: truck?.truck_type ?? '',
      marca: [truck?.make, truck?.model].map(s => (s ?? '').trim()).filter(Boolean).join(' '),
      placa: truck?.license_plate ?? '',
      carga: load?.reference_number ?? '',
      origen: cityOf(load?.origin),
      destino: cityOf(load?.destination),
      fecha_entrega: fmtDate(load?.delivery_date),
      vence_licencia: fmtDate(d.license_expiry),
      vence_medical: fmtDate(d.medical_card_expiry),
      vence_seguro: fmtDate(truck?.insurance_expiry),
      vence_registro: fmtDate(truck?.registration_expiry),
      vence_inspeccion: fmtDate(truck?.annual_inspection_expiry),
    });
  });
  [...(investors.data as any[]), ...(dispatchers.data as any[])].forEach(p => {
    if (p.status === 'inactive' || !p.whatsapp_group_id || out.has(p.whatsapp_group_id)) return;
    out.set(p.whatsapp_group_id, personVars(p));
  });
  return out;
}
