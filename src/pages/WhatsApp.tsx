import { useCallback, useEffect, useMemo, useState } from 'react';
import { SEARCH_PILL } from '@/components/FilterChip';
import { MessageCircle, RefreshCw, Search, CheckCircle2, XCircle, Loader2, Smartphone } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useDrivers } from '@/hooks/useDrivers';
import { useInvestors } from '@/hooks/useInvestors';
import { useDispatchers } from '@/hooks/useDispatchers';
import { WhatsAppGroupSelect, fetchWhatsAppGroupsWithMembers, type WhatsAppGroup } from '@/components/WhatsAppGroupSelect';
import { AutomationsPanel } from '@/components/whatsapp/AutomationsPanel';
import { MessageHistory } from '@/components/whatsapp/MessageHistory';
import { BrokerEmailHistory } from '@/components/whatsapp/BrokerEmailHistory';
import { BroadcastPanel } from '@/components/whatsapp/BroadcastPanel';
import { AutomationHealth } from '@/components/whatsapp/AutomationHealth';
import { StatTiles } from '@/components/StatTiles';
import { Users as UsersIcon, Landmark, Headset, LayoutGrid } from 'lucide-react';
import { toast } from 'sonner';

type EntityType = 'drivers' | 'investors' | 'dispatchers';

interface Row {
  id: string;
  name: string;
  detail: string;
  inactive: boolean;
  groupId: string | null;
  groupName: string | null;
  /** Driver sin el permiso de ubicación "todo el tiempo", o que nunca lo reportó */
  gpsMissing?: boolean;
}

interface Connection {
  connected: boolean;
  status: string;
  phone: string | null;
  /** Whapi rechazando envíos (límite, pago, token) aunque el número figure conectado */
  blocked?: { error: string; at: string } | null;
}

const formatET = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit' });

const SERVICE_LABELS: Record<string, string> = {
  company_driver: 'Company Driver',
  owner_operator: 'Owner Operator',
  dispatch_service: 'Dispatch Service',
};

function GroupsTable({ rows, groups, memberIds, onAssign }: {
  rows: Row[];
  groups: WhatsAppGroup[] | null;
  memberIds: Set<string> | null;
  onAssign: (row: Row, id: string | null, name: string | null) => void;
}) {
  const [search, setSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  // Grupo asignado donde el número conectado no está: los avisos a ese grupo fallan
  const notMember = (r: Row) => !!r.groupId && !!memberIds && !memberIds.has(r.groupId);
  const [showInactive, setShowInactive] = useState(false);

  const visible = rows
    .filter(r => showInactive || !r.inactive)
    .filter(r => !onlyMissing || !r.groupId || notMember(r))
    .filter(r => !search || r.name.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => Number(Boolean(a.groupId)) - Number(Boolean(b.groupId)) || a.name.localeCompare(b.name));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#444746] dark:text-muted-foreground" />
          <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar..." className={`w-56 pl-9 ${SEARCH_PILL} !h-9 !text-xs`} />
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
          <Switch checked={onlyMissing} onCheckedChange={setOnlyMissing} className="scale-75" /> Solo con problemas
        </label>
        <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
          <Switch checked={showInactive} onCheckedChange={setShowInactive} className="scale-75" /> Mostrar inactivos
        </label>
      </div>

      <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card shadow-none divide-y overflow-hidden">
        {visible.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-8">Sin resultados</p>
        )}
        {visible.map(row => (
          <div key={row.id} className={`flex flex-col sm:flex-row sm:items-center gap-2 px-3 py-2 ${row.inactive ? 'opacity-60' : ''}`}>
            <div className="flex items-center gap-2 sm:w-64 min-w-0">
              {row.groupId && !notMember(row)
                ? <CheckCircle2 className="h-4 w-4 text-green-600 flex-shrink-0" />
                : <XCircle className={`h-4 w-4 flex-shrink-0 ${notMember(row) ? 'text-red-600' : 'text-amber-500'}`} />}
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{row.name}</p>
                <p className="text-[11px] text-muted-foreground truncate">{row.detail}</p>
                {notMember(row) && <p className="text-[11px] text-red-600 font-medium">El número no está en este grupo</p>}
              </div>
            </div>
            <WhatsAppGroupSelect
              compact
              className="flex-1 min-w-0"
              groups={groups}
              groupId={row.groupId}
              groupName={row.groupName}
              onChange={(id, name) => onAssign(row, id, name)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

export default function WhatsAppPage() {
  const { drivers, refetch: refetchDrivers } = useDrivers();
  const { investors, refetch: refetchInvestors } = useInvestors();
  const { dispatchers, refetch: refetchDispatchers } = useDispatchers();

  const [groups, setGroups] = useState<WhatsAppGroup[] | null>(null);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [connection, setConnection] = useState<Connection | null>(null);
  // QR para vincular el número desde el TMS (la página de Whapi a veces se queda pegada)
  const [qr, setQr] = useState<{ img: string | null; error?: string; loading: boolean } | null>(null);
  const [checking, setChecking] = useState(false);

  const [memberIds, setMemberIds] = useState<Set<string> | null>(null);
  const loadGroups = useCallback(async () => {
    setLoadingGroups(true);
    try {
      const { groups: list, memberIds: members } = await fetchWhatsAppGroupsWithMembers();
      setGroups(list);
      setMemberIds(members);
    } catch (e: any) {
      toast.error(`No se pudieron cargar los grupos: ${e.message}`);
    } finally {
      setLoadingGroups(false);
    }
  }, []);

  const loadQr = useCallback(async () => {
    setQr(prev => ({ img: prev?.img ?? null, loading: true }));
    try {
      const { data, error } = await supabase.functions.invoke('whatsapp-groups', { body: { action: 'qr' } });
      if (error) throw new Error(error.message);
      if (data?.authorized) { setQr(null); return; }
      setQr({ img: data?.qr ?? null, error: data?.error || (!data?.qr ? `Whapi todavía no tiene el QR (${data?.status ?? 'sin estado'}). Dale "Actualizar QR" en unos segundos.` : undefined), loading: false });
    } catch (e: any) {
      setQr({ img: null, error: e.message, loading: false });
    }
  }, []);

  const checkConnection = useCallback(async () => {
    setChecking(true);
    try {
      const { data, error } = await supabase.functions.invoke('whatsapp-groups', { body: { action: 'status' } });
      if (error || data?.error) throw new Error(data?.error || error?.message);
      setConnection(data);
    } catch (e: any) {
      setConnection({ connected: false, status: e.message, phone: null });
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkConnection();
    void loadGroups();
  }, [checkConnection, loadGroups]);

  const rows = useMemo(() => ({
    drivers: drivers.map((d: any): Row => ({
      id: d.id,
      name: d.name,
      detail: [SERVICE_LABELS[d.service_type] || d.service_type, d.status].filter(Boolean).join(' · '),
      inactive: d.status === 'inactive',
      groupId: d.whatsapp_group_id ?? null,
      groupName: d.whatsapp_group_name ?? null,
      gpsMissing: d.gps_background_granted !== true,
    })),
    investors: investors.map((i: any): Row => ({
      id: i.id,
      name: i.name,
      detail: i.business_name || i.email || '',
      inactive: i.status === 'inactive',
      groupId: i.whatsapp_group_id ?? null,
      groupName: i.whatsapp_group_name ?? null,
    })),
    dispatchers: dispatchers.map((d: any): Row => ({
      id: d.id,
      name: d.name,
      detail: d.status || '',
      inactive: d.status === 'inactive',
      groupId: d.whatsapp_group_id ?? null,
      groupName: d.whatsapp_group_name ?? null,
    })),
  }), [drivers, investors, dispatchers]);

  // Grupos ya asignados en la pestaña Grupos, solo de drivers, investors y dispatchers activos
  const assignedGroups = useMemo(() => {
    const labels: Record<EntityType, string> = { drivers: 'Driver', investors: 'Investor', dispatchers: 'Dispatcher' };
    const out: { id: string; name: string; type: string; person: string; gpsMissing?: boolean }[] = [];
    (Object.keys(rows) as EntityType[]).forEach(type => {
      rows[type].forEach(r => {
        if (r.inactive || !r.groupId) return;
        if (out.some(g => g.id === r.groupId)) return;
        out.push({ id: r.groupId, name: r.groupName || r.name, type: labels[type], person: r.name, gpsMissing: r.gpsMissing });
      });
    });
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);

  const assign = async (type: EntityType, row: Row, id: string | null, name: string | null) => {
    const { error } = await supabase
      .from(type as any)
      .update({ whatsapp_group_id: id, whatsapp_group_name: name } as any)
      .eq('id', row.id);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(id ? `${row.name}: grupo asignado` : `${row.name}: grupo quitado`);
    if (type === 'drivers') await refetchDrivers();
    else if (type === 'investors') await refetchInvestors();
    else await refetchDispatchers();
  };

  const counter = (list: Row[]) => {
    const active = list.filter(r => !r.inactive);
    return `${active.filter(r => r.groupId).length}/${active.length}`;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="page-header flex items-center gap-3 text-[#1f1f1f] dark:text-foreground">
            <span className="page-icon"><MessageCircle className="h-5 w-5" /></span> WhatsApp
          </h1>
          <p className="page-description pl-[52px]">Grupos, avisos automáticos y conexión del número</p>
        </div>
        <Button variant="outline" size="sm" className="gap-2 rounded-full px-4 shadow-none border-[#747775] dark:border-border text-[#0b57d0] dark:text-blue-300 hover:bg-[#e8f0fe] hover:text-[#0b57d0] font-medium bg-transparent" onClick={loadGroups} disabled={loadingGroups}>
          <RefreshCw className={`h-4 w-4 ${loadingGroups ? 'animate-spin' : ''}`} /> Recargar grupos
        </Button>
      </div>

      {/* Conexión */}
      <div className={`rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card shadow-none p-4 flex flex-col sm:flex-row sm:items-center gap-3 border-l-4 ${
        !connection ? 'border-l-muted' : connection.connected ? 'border-l-green-600' : 'border-l-destructive'
      }`}>
        <Smartphone className="h-8 w-8 text-muted-foreground flex-shrink-0" />
        <div className="flex-1 min-w-0">
          {!connection ? (
            <p className="text-sm text-muted-foreground">Verificando conexión...</p>
          ) : connection.connected ? (
            <>
              <p className="text-sm font-semibold text-green-700">Número conectado</p>
              <p className="text-xs text-muted-foreground">
                {connection.phone ? `+${String(connection.phone).replace(/^\+/, '')} · ` : ''}
                {groups ? `${groups.length} grupos disponibles` : 'Cargando grupos...'}
              </p>
            </>
          ) : connection.blocked ? (
            <>
              <p className="text-sm font-semibold text-[#b3261e]">Whapi está rechazando los mensajes — no se están enviando avisos</p>
              <p className="text-xs text-muted-foreground">
                {/402|limit|trial|payment|subscription/i.test(connection.blocked.error)
                  ? 'Límite de mensajes o falta de pago. Revisa el plan en whapi.cloud.'
                  : 'Problema de autorización. Revisa el token o vuelve a conectar el número en whapi.cloud.'}
                {' '}Último error: {formatET(connection.blocked.at)}. Cuando se resuelva, envía un mensaje de prueba y dale Verificar.
              </p>
              <p className="text-[11px] text-muted-foreground/80 mt-0.5 break-all">{connection.blocked.error}</p>
            </>
          ) : (
            <>
              <p className="text-sm font-semibold text-[#b3261e]">Número desconectado — no se están enviando avisos</p>
              <p className="text-xs text-muted-foreground">
                Estado: {connection.status}. Escanea el QR con el teléfono del número dedicado: WhatsApp Business → ⋮ → Dispositivos vinculados → Vincular un dispositivo.
              </p>
              <div className="mt-2 flex flex-wrap items-start gap-3">
                <Button size="sm" variant="outline" className="rounded-full gap-2" onClick={loadQr} disabled={qr?.loading}>
                  {qr?.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} {qr ? 'Actualizar QR' : 'Mostrar QR'}
                </Button>
                {qr?.img && (
                  <div className="space-y-1">
                    <img src={qr.img} alt="QR de Whapi" className="h-56 w-56 rounded-lg border bg-white p-2" />
                    <p className="text-[11px] text-muted-foreground">El QR vence en ~1 minuto: si no funciona, dale "Actualizar QR". Después, "Verificar".</p>
                  </div>
                )}
                {qr?.error && <p className="text-xs text-[#b3261e] max-w-md">{qr.error}</p>}
              </div>
            </>
          )}
        </div>
        <Button variant="outline" size="sm" className="gap-2 rounded-full px-4 shadow-none border-[#747775] dark:border-border text-[#0b57d0] dark:text-blue-300 hover:bg-[#e8f0fe] hover:text-[#0b57d0] font-medium bg-transparent" onClick={checkConnection} disabled={checking}>
          {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Verificar
        </Button>
      </div>

      {/* Resumen: cuántos activos ya tienen su grupo asignado */}
      {(() => {
        const withGroup = (list: Row[]) => {
          const active = list.filter(r => !r.inactive);
          return { done: active.filter(r => r.groupId).length, total: active.length };
        };
        const d = withGroup(rows.drivers);
        const i = withGroup(rows.investors);
        const p = withGroup(rows.dispatchers);
        return (
          <StatTiles tiles={[
            { label: 'Drivers con grupo', value: `${d.done}/${d.total}`, hint: d.total - d.done > 0 ? `${d.total - d.done} sin grupo` : 'todos asignados', icon: UsersIcon, tint: 'bg-[#c4eed0] text-[#072711] dark:bg-emerald-900/40 dark:text-emerald-200' },
            { label: 'Investors con grupo', value: `${i.done}/${i.total}`, hint: i.total - i.done > 0 ? `${i.total - i.done} sin grupo` : 'todos asignados', icon: Landmark, tint: 'bg-[#f3e8fd] text-[#4a148c] dark:bg-violet-900/40 dark:text-violet-200' },
            { label: 'Dispatchers con grupo', value: `${p.done}/${p.total}`, hint: p.total - p.done > 0 ? `${p.total - p.done} sin grupo` : 'todos asignados', icon: Headset, tint: 'bg-[#c2e7ff] text-[#001d35] dark:bg-sky-900/40 dark:text-sky-200' },
            { label: 'Grupos del número', value: groups ? groups.length : '…', icon: LayoutGrid, tint: 'bg-[#d3e3fd] text-[#041e49] dark:bg-blue-900/40 dark:text-blue-200' },
          ]} />
        );
      })()}

      <Tabs defaultValue="groups">
        <TabsList className="w-full justify-start rounded-none sm:rounded-none border-x-0 border-t-0 flex-nowrap border-b border-[#e3e3e3] dark:border-border bg-transparent h-12 p-0 px-1 overflow-x-auto overflow-y-hidden">
          <TabsTrigger className="h-12 rounded-none border-b-[3px] border-transparent px-4 gap-2 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent" value="groups">Grupos</TabsTrigger>
          <TabsTrigger className="h-12 rounded-none border-b-[3px] border-transparent px-4 gap-2 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent" value="automations">Avisos</TabsTrigger>
          <TabsTrigger className="h-12 rounded-none border-b-[3px] border-transparent px-4 gap-2 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent" value="broadcast">Mensaje masivo</TabsTrigger>
          <TabsTrigger className="h-12 rounded-none border-b-[3px] border-transparent px-4 gap-2 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent" value="history">Historial</TabsTrigger>
          <TabsTrigger className="h-12 rounded-none border-b-[3px] border-transparent px-4 gap-2 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent" value="broker_email">Emails al broker</TabsTrigger>
          <TabsTrigger className="h-12 rounded-none border-b-[3px] border-transparent px-4 gap-2 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent" value="health">Estado</TabsTrigger>
        </TabsList>

        <TabsContent value="groups" className="mt-4">
          <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card shadow-none p-4">
            <Tabs defaultValue="drivers">
              <TabsList className="w-full justify-start rounded-none sm:rounded-none border-x-0 border-t-0 flex-nowrap border-b border-[#e3e3e3] dark:border-border bg-transparent h-12 p-0 px-1 overflow-x-auto overflow-y-hidden">
                <TabsTrigger className="h-12 rounded-none border-b-[3px] border-transparent px-4 gap-2 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent" value="drivers">Drivers ({counter(rows.drivers)})</TabsTrigger>
                <TabsTrigger className="h-12 rounded-none border-b-[3px] border-transparent px-4 gap-2 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent" value="investors">Investors ({counter(rows.investors)})</TabsTrigger>
                <TabsTrigger className="h-12 rounded-none border-b-[3px] border-transparent px-4 gap-2 text-sm font-medium text-[#444746] dark:text-muted-foreground data-[state=active]:border-[#0b57d0] data-[state=active]:text-[#0b57d0] dark:data-[state=active]:text-blue-300 data-[state=active]:shadow-none data-[state=active]:bg-transparent" value="dispatchers">Dispatchers ({counter(rows.dispatchers)})</TabsTrigger>
              </TabsList>
              {(['drivers', 'investors', 'dispatchers'] as EntityType[]).map(type => (
                <TabsContent key={type} value={type} className="mt-3">
                  <GroupsTable rows={rows[type]} groups={groups} memberIds={memberIds} onAssign={(row, id, name) => assign(type, row, id, name)} />
                </TabsContent>
              ))}
            </Tabs>
          </div>
        </TabsContent>

        <TabsContent value="automations" className="mt-4">
          <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card shadow-none p-4 max-w-4xl">
            <p className="text-sm text-muted-foreground mb-3">
              Prende o apaga cada aviso y edita sus mensajes. Haz clic en un aviso para ver sus textos; las variables entre llaves se reemplazan con los datos reales.
            </p>
            <AutomationsPanel groups={groups} />
          </div>
        </TabsContent>

        <TabsContent value="broadcast" className="mt-4">
          <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card shadow-none p-4">
            <BroadcastPanel groups={groups} assigned={assignedGroups} />
          </div>
        </TabsContent>

        <TabsContent value="history" className="mt-4">
          <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card shadow-none p-4">
            <MessageHistory />
          </div>
        </TabsContent>

        <TabsContent value="broker_email" className="mt-4 space-y-4">
          <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card shadow-none p-4 space-y-3">
            <p className="text-xs text-muted-foreground">
              Respuestas automáticas dentro del hilo de Gmail de cada carga (el del Rate Confirmation), a todos los del broker.
              El hilo se busca solo por el número de carga; si no aparece o hay más de uno, se elige en el detalle de la carga.
            </p>
            <AutomationsPanel groups={groups} channel="email" />
          </div>
          <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card shadow-none p-4">
            <BrokerEmailHistory />
          </div>
        </TabsContent>

        <TabsContent value="health" className="mt-4">
          <div className="rounded-3xl border border-[#e3e3e3] dark:border-border bg-white dark:bg-card shadow-none p-4 max-w-4xl">
            <p className="text-sm text-muted-foreground mb-3">
              Todo lo que corre solo, en un solo lugar. Verde es que funciona, ámbar que hay algo que mirar,
              rojo que algo se cayó. Esta pantalla solo lee: no manda ni cambia nada.
            </p>
            <AutomationHealth />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
