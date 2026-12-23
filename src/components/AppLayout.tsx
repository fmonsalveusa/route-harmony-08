import { ReactNode, Suspense, useState, useEffect, useRef } from 'react';
import logoImg from '@/assets/logo.png';
import { useAuth } from '@/contexts/AuthContext';
import { Link, useLocation } from 'react-router-dom';
import {
  LayoutDashboard, Truck, Users, Package, MapPin, FileText,
  LogOut, DollarSign, UserCog,
  Headphones, Menu, Building2, Plus, Receipt, Trophy, Wrench, X, FileSignature, MoreHorizontal, ChevronLeft, ChevronRight, Landmark, MessageCircle, Contact } from
'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { LoadFormDialog } from '@/components/LoadFormDialog';
import { useLoads } from '@/hooks/useLoads';
import { NotificationBell } from '@/components/NotificationBell';
import { LiveNotificationToasts } from '@/components/LiveNotificationToasts';
import { DriverSignalDialog } from '@/components/DriverSignalDialog';
import { MaintenanceReminder } from '@/components/MaintenanceReminder';
import { MeetingAlertModal } from '@/components/MeetingAlertModal';
import { ThemeToggle } from '@/components/ThemeToggle';
import { GlobalSearch } from '@/components/GlobalSearch';
import { supabase } from '@/integrations/supabase/client';
import { useMaintenanceAutoCheck } from '@/hooks/useMaintenanceAutoCheck';

interface NavItem {
  label: string;
  icon: any;
  path: string;
  permission: string;
  hideForDispatcher?: boolean;
  adminAndAccountingOnly?: boolean;
}

const topLevelItems: NavItem[] = [
  { label: 'Dashboard', icon: LayoutDashboard, path: '/dashboard', permission: 'dashboard' },
  { label: 'Loads', icon: Package, path: '/loads', permission: 'loads' },
  { label: 'Tracking', icon: MapPin, path: '/tracking', permission: 'tracking' },
];

const teamItems: NavItem[] = [
  { label: 'Fleet', icon: Truck, path: '/fleet', permission: 'fleet' },
  { label: 'Drivers', icon: Users, path: '/drivers', permission: 'drivers' },
  { label: 'Investors', icon: Landmark, path: '/investors', permission: 'drivers', adminAndAccountingOnly: true },
  { label: 'Dispatchers', icon: Headphones, path: '/dispatchers', permission: 'dispatchers' },
];

const accountingItems: NavItem[] = [
  { label: 'Payments', icon: DollarSign, path: '/payments', permission: 'payments.drivers' },
  { label: 'Expenses', icon: Receipt, path: '/expenses', permission: 'expenses' },
  { label: 'Invoices', icon: FileText, path: '/invoices', permission: 'invoices' },
  { label: 'Performance', icon: Trophy, path: '/performance', permission: 'performance' },
];

const moreItems: NavItem[] = [
  { label: 'Maintenance', icon: Wrench, path: '/maintenance', permission: 'fleet', hideForDispatcher: true },
  { label: 'Route History', icon: MapPin, path: '/driver-route-history', permission: 'tracking' },
  { label: 'Documents', icon: FileSignature, path: '/documents', permission: 'dashboard', hideForDispatcher: true },
];

const adminItems: NavItem[] = [
  { label: 'Companies', icon: Building2, path: '/companies', permission: 'companies' },
  { label: 'Users', icon: UserCog, path: '/users', permission: 'users.view.own' },
  { label: 'WhatsApp', icon: MessageCircle, path: '/whatsapp', permission: 'companies', adminAndAccountingOnly: true },
  { label: 'CRM', icon: Contact, path: '/crm', permission: 'companies', adminAndAccountingOnly: true },
];

const allNavItems: NavItem[] = [
  ...topLevelItems,
  ...teamItems,
  ...accountingItems,
  ...moreItems,
  ...adminItems,
];

// Menú lateral oscuro (estilo RouteOne) con el azul de la marca
const SIDEBAR_BG = 'bg-[#eef2f7] dark:bg-[#1b1f24]';
const SIDEBAR_LINK = 'text-[#1f1f1f] hover:bg-[#e1e6ee] dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white';
// Color fijo (no bg-sky-100): el menú es oscuro en los dos modos y el resaltado debe verse igual
const SIDEBAR_ACTIVE = 'bg-[#d3e3fd] text-[#041e49] font-semibold dark:bg-blue-900/50 dark:text-blue-100';

const roleBadgeStyles: Record<string, string> = {
  admin: 'bg-[#d3e3fd] text-[#041e49] hover:bg-[#d3e3fd] dark:bg-blue-900/50 dark:text-blue-100',
  accounting: 'bg-[#feefc3] text-[#3d2a00] hover:bg-[#feefc3] dark:bg-amber-900/50 dark:text-amber-100',
  dispatcher: 'bg-[#c4eed0] text-[#072711] hover:bg-[#c4eed0] dark:bg-emerald-900/50 dark:text-emerald-100',
  driver: 'bg-[#e9ddff] text-[#22005d] hover:bg-[#e9ddff] dark:bg-violet-900/50 dark:text-violet-100',
};

const roleLabels: Record<string, string> = {
  admin: 'ADMIN',
  accounting: 'ACCOUNTING',
  dispatcher: 'DISPATCHER',
  driver: 'DRIVER',
};

export const AppLayout = ({ children }: { children: ReactNode }) => {
  const { profile, role, tenant, signOut, hasPermission } = useAuth();
  const location = useLocation();

  // Cada página abre desde arriba: sin esto se hereda el scroll de la anterior
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => { mainRef.current?.scrollTo({ top: 0 }); }, [location.pathname]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loadDialogOpen, setLoadDialogOpen] = useState(false);
  const [presetDriverId, setPresetDriverId] = useState<string | null>(null);
  // Otras páginas (ej. Tracking) abren "Nueva carga" con un driver precargado
  useEffect(() => {
    const onOpen = (e: Event) => {
      setPresetDriverId((e as CustomEvent).detail?.driverId ?? null);
      setLoadDialogOpen(true);
    };
    window.addEventListener('open-new-load', onOpen);
    return () => window.removeEventListener('open-new-load', onOpen);
  }, []);
  const [collapsed, setCollapsed] = useState(false);
  const [pendingDrivers, setPendingDrivers] = useState(0);
  const [pendingPaymentsCount, setPendingPaymentsCount] = useState(0);
  const { createLoad } = useLoads();

  // Auto-check de mantenimiento al iniciar y cada día a las 8am
  useMaintenanceAutoCheck();

  useEffect(() => {
    if (!profile?.tenant_id) return;
    const fetchPending = async () => {
      const { count } = await supabase
        .from('drivers')
        .select('*', { count: 'exact', head: true })
        .eq('tenant_id', profile.tenant_id)
        .eq('status', 'pending');
      setPendingDrivers(count || 0);
    };
    fetchPending();
    const channel = supabase
      .channel('pending-drivers-sidebar')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drivers' }, () => fetchPending())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [profile?.tenant_id]);

  useEffect(() => {
    if (!profile?.tenant_id) return;
    const fetchPendingPayments = async () => {
      const { count } = await supabase
        .from('payments')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'pending')
        .in('recipient_type', ['driver', 'investor']);
      setPendingPaymentsCount(count || 0);
    };
    fetchPendingPayments();
    const channel = supabase
      .channel('pending-payments-sidebar')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payments' }, () => fetchPendingPayments())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [profile?.tenant_id]);

  if (!profile) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-background gap-4">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
        <p className="text-sm text-muted-foreground">Connecting…</p>
        <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Retry</Button>
      </div>
    );
  }

  const handleCreateLoad = async (input: any) => {
    const result = await createLoad(input);
    return result;
  };

  const isDispatcher = role === 'dispatcher';
  const isAdminOrAccounting = role === 'admin' || role === 'accounting';
  const initials = profile.full_name.split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase();

  const filterVisible = (items: NavItem[]) =>
    items.filter((i) =>
      hasPermission(i.permission) &&
      (!i.hideForDispatcher || !isDispatcher) &&
      (!i.adminAndAccountingOnly || isAdminOrAccounting)
    );

  // Mobile items
  const mobileItems = filterVisible(allNavItems);

  // Sidebar section render helpers
  const renderSidebarLink = (item: NavItem) => {
    const active = location.pathname === item.path;
    if (collapsed) {
      return (
        <Tooltip key={item.path}>
          <TooltipTrigger asChild>
            <Link
              to={item.path}
              className={`flex justify-center items-center h-10 w-10 mx-auto rounded-full transition-colors ${
                active ? SIDEBAR_ACTIVE : SIDEBAR_LINK
              }`}
            >
              <item.icon className="h-5 w-5 flex-shrink-0" />
            </Link>
          </TooltipTrigger>
          <TooltipContent side="right">{item.label}</TooltipContent>
        </Tooltip>
      );
    }
    return (
      <Link
        key={item.path}
        to={item.path}
        className={`flex items-center gap-3 px-4 h-9 rounded-full text-sm font-medium transition-colors ${
          active ? SIDEBAR_ACTIVE : SIDEBAR_LINK
        }`}
      >
        <item.icon className="h-[18px] w-[18px] flex-shrink-0" />
        <span className="flex-1 truncate">{item.label}</span>
        {item.path === '/drivers' && pendingDrivers > 0 && (
          <span className="inline-flex items-center justify-center h-4 min-w-[16px] px-1 rounded-full bg-[#d93025] text-white text-[10px] font-medium leading-none">
            {pendingDrivers}
          </span>
        )}
        {item.path === '/payments' && pendingPaymentsCount > 0 && (
          <span className="inline-flex items-center justify-center h-4 min-w-[16px] px-1 rounded-full bg-[#d93025] text-white text-[10px] font-medium leading-none">
            {pendingPaymentsCount}
          </span>
        )}
      </Link>
    );
  };

  const renderSectionLabel = (label: string) => {
    if (collapsed) return <div className="my-2 border-t border-[#e3e3e3] dark:border-white/10 mx-2" />;
    return (
      <div className="pt-3">
        <p className="px-4 pb-1 text-[11px] font-medium text-[#444746] dark:text-slate-400">
          {label}
        </p>
      </div>
    );
  };

  return (
    <div className="flex h-screen overflow-hidden bg-[#f8fafd] dark:bg-background">

      {/* ── Sidebar (desktop) ── */}
      <aside
        className={`hidden lg:flex flex-col ${SIDEBAR_BG} shrink-0 transition-all duration-300 ${
          collapsed ? 'w-[68px]' : 'w-60'
        }`}
      >
        {/* Logo / brand */}
        <div className={`flex items-center gap-3 h-16 shrink-0 ${collapsed ? 'justify-center px-2' : 'px-5'}`}>
          {tenant?.logo_url
            ? <img src={tenant.logo_url} alt="" className="h-7 w-7 rounded flex-shrink-0 object-cover" />
            : <img src={logoImg} alt="Dispatch Up" className="h-7 w-7 rounded flex-shrink-0 object-cover" />
          }
          {!collapsed && (
            <span className="text-[20px] font-normal tracking-tight truncate text-[#1f1f1f] dark:text-white">
              Dispatch Up TMS
            </span>
          )}
        </div>

        {/* Nav items */}
        <nav className="flex-1 overflow-y-auto py-1 px-3 space-y-0.5">
          {filterVisible(topLevelItems).map(renderSidebarLink)}

          {filterVisible(teamItems).length > 0 && (
            <>
              {renderSectionLabel('Team')}
              {filterVisible(teamItems).map(renderSidebarLink)}
            </>
          )}

          {filterVisible(accountingItems).length > 0 && (
            <>
              {renderSectionLabel('Accounting')}
              {filterVisible(accountingItems).map(renderSidebarLink)}
            </>
          )}

          {filterVisible(moreItems).length > 0 && (
            <>
              {renderSectionLabel('More')}
              {filterVisible(moreItems).map(renderSidebarLink)}
            </>
          )}

          {filterVisible(adminItems).length > 0 && (
            <>
              {renderSectionLabel('Admin')}
              {filterVisible(adminItems).map(renderSidebarLink)}
            </>
          )}
        </nav>

        {/* User profile + collapse */}
        <div className="border-t border-[#e3e3e3] dark:border-white/10 p-3 shrink-0">
          {collapsed ? (
            <div className="flex flex-col items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Avatar className="h-8 w-8 cursor-pointer">
                    <AvatarFallback className="text-[11px] font-medium bg-[#0b57d0] text-white">
                      {initials}
                    </AvatarFallback>
                  </Avatar>
                </TooltipTrigger>
                <TooltipContent side="right">{profile.full_name}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button onClick={signOut} className="p-2 rounded-full hover:bg-[#e1e6ee] dark:hover:bg-white/10 text-[#444746] dark:text-slate-400 transition-colors">
                    <LogOut className="h-4 w-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">Sign Out</TooltipContent>
              </Tooltip>
            </div>
          ) : (
            <div className="flex items-center gap-2 mb-2">
              <Avatar className="h-8 w-8 flex-shrink-0">
                <AvatarFallback className="text-[11px] font-medium bg-[#0b57d0] text-white">
                  {initials}
                </AvatarFallback>
              </Avatar>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium truncate text-[#1f1f1f] dark:text-white">{profile.full_name}</p>
                <p className="text-[11px] text-[#444746] dark:text-slate-400 truncate">{profile.email}</p>
              </div>
              <button onClick={signOut} className="p-2 rounded-full hover:bg-[#e1e6ee] dark:hover:bg-white/10 text-[#444746] dark:text-slate-400 transition-colors flex-shrink-0">
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Collapse toggle */}
          <button
            onClick={() => setCollapsed(!collapsed)}
            className={`w-full flex items-center gap-2 px-3 h-8 rounded-full text-xs text-[#444746] dark:text-slate-400 hover:bg-[#e1e6ee] dark:hover:bg-white/10 transition-colors ${collapsed ? 'justify-center' : ''}`}
          >
            {collapsed
              ? <ChevronRight className="h-4 w-4" />
              : <><ChevronLeft className="h-3.5 w-3.5" /><span>Collapse</span></>
            }
          </button>
        </div>
      </aside>

      {/* ── Main area (header + content) ── */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">

        {/* Top bar */}
        {/* Alto = 64px + muesca del iPhone (antes h-16 fijo: la muesca se comía el alto y el contenido tapaba el menú) */}
        <header className="top-header flex items-center justify-between px-4 lg:px-5 shrink-0" style={{ paddingTop: 'env(safe-area-inset-top, 0px)', height: 'calc(4rem + env(safe-area-inset-top, 0px))' }}>
          <div className="flex items-center gap-3">
            {/* Mobile hamburger */}
            <button className="lg:hidden p-2 rounded-full hover:bg-[#e1e6ee] dark:hover:bg-white/10 text-[#444746] dark:text-slate-400" onClick={() => setMobileMenuOpen(true)}>
              <Menu className="h-5 w-5" />
            </button>
            {/* Mobile logo */}
            <div className="lg:hidden flex items-center gap-2">
              {tenant?.logo_url
                ? <img src={tenant.logo_url} alt="" className="h-7 w-7 rounded object-cover" />
                : <img src={logoImg} alt="" className="h-7 w-7 rounded" />
              }
              <span className="text-sm font-medium text-[#1f1f1f] dark:text-white truncate max-w-[140px]">
                {tenant?.name || 'Dispatch Up'}
              </span>
            </div>
            {/* New Load button */}
            {hasPermission('loads') && (
              <Button
                size="sm"
                onClick={() => { setPresetDriverId(null); setLoadDialogOpen(true); }}
                className="gap-2 h-10 rounded-full px-4 text-sm font-medium bg-[#0b57d0] hover:bg-[#0842a0] text-white hover:text-white border-0 shadow-[0_1px_2px_rgba(60,64,67,.3),0_1px_3px_1px_rgba(60,64,67,.15)]"
                variant="outline"
              >
                <Plus className="h-5 w-5" />
                <span className="hidden sm:inline">New Load</span>
              </Button>
            )}
          </div>

          {/* Buscador global (Ctrl+K) */}
          <div className="flex-1 flex justify-center px-3 min-w-0">
            <GlobalSearch />
          </div>

          <div className="flex items-center gap-2">
            {tenant?.name && (
              <span className="hidden lg:inline text-sm font-medium text-[#1f1f1f] dark:text-white truncate max-w-[200px]">
                {tenant.name}
              </span>
            )}
            <ThemeToggle />
            <NotificationBell />
            <Badge className={`h-8 rounded-full px-3 text-[11px] font-medium tracking-wide border-0 shadow-none hidden sm:inline-flex ${roleBadgeStyles[role || 'admin']}`}>
              {roleLabels[role || 'admin']}
            </Badge>
          </div>
        </header>

        {/* Page content */}
        <main ref={mainRef} className="flex-1 overflow-y-auto p-4 lg:p-6 pb-[88px] lg:pb-6 bg-white dark:bg-background">
          {/* El menú se queda fijo mientras se descarga la página */}
          <Suspense fallback={<div className="flex justify-center py-24"><div className="animate-spin rounded-full h-8 w-8 border-2 border-muted border-t-foreground" /></div>}>
            {children}
          </Suspense>
        </main>
      </div>

      {/* ── Mobile overlay menu ── */}
      {mobileMenuOpen && (
        <>
          <div className="fixed inset-0 z-40 bg-black/30 lg:hidden" onClick={() => setMobileMenuOpen(false)} />
          <div className={`fixed inset-y-0 left-0 z-50 w-72 ${SIDEBAR_BG} rounded-r-[28px] shadow-xl lg:hidden flex flex-col animate-in slide-in-from-left duration-200`}>
            <div className="flex items-center justify-between h-16 px-5">
              <div className="flex items-center gap-2">
                <img src={logoImg} alt="" className="h-6 w-6 rounded" />
                <span className="text-sm font-medium text-[#1f1f1f] dark:text-white">{tenant?.name || 'Dispatch Up TMS'}</span>
              </div>
              <button onClick={() => setMobileMenuOpen(false)} className="p-2 rounded-full hover:bg-[#e1e6ee] dark:hover:bg-white/10 text-[#444746] dark:text-slate-400">
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto py-2 px-3 space-y-0.5">
              {mobileItems.map((item) => {
                const active = location.pathname === item.path;
                return (
                  <Link
                    key={item.path}
                    to={item.path}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`flex items-center gap-3 rounded-full px-4 h-10 text-sm font-medium transition-colors ${
                      active ? SIDEBAR_ACTIVE : SIDEBAR_LINK
                    }`}
                  >
                    <item.icon className="h-4 w-4 flex-shrink-0" />
                    <span>{item.label}</span>
                    {item.path === '/drivers' && pendingDrivers > 0 && (
                      <span className="ml-auto inline-flex items-center justify-center h-5 min-w-[20px] px-1.5 rounded-full bg-[#d93025] text-white text-[11px] font-medium leading-none">
                        {pendingDrivers}
                      </span>
                    )}
                    {item.path === '/payments' && pendingPaymentsCount > 0 && (
                      <span className="ml-auto inline-flex items-center justify-center h-5 min-w-[20px] px-1.5 rounded-full bg-[#d93025] text-white text-[11px] font-medium leading-none">
                        {pendingPaymentsCount}
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>
            <div className="border-t border-[#e3e3e3] dark:border-white/10 p-3">
              <div className="flex items-center gap-2">
                <Avatar className="h-8 w-8">
                  <AvatarFallback className="text-xs font-medium bg-[#0b57d0] text-white">
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium truncate text-[#1f1f1f] dark:text-white">{profile.full_name}</p>
                  <p className="text-[11px] text-[#444746] dark:text-slate-400 truncate">{profile.email}</p>
                </div>
                <button onClick={signOut} className="p-2 rounded-full hover:bg-[#e1e6ee] dark:hover:bg-white/10 text-[#444746] dark:text-slate-400">
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* ── Mobile bottom tab bar ── */}
      <nav
        className="fixed bottom-0 left-0 right-0 z-40 lg:hidden bg-[#f3f6fc] dark:bg-card border-t border-[#e3e3e3] dark:border-border flex items-end justify-around"
        style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom, 0.5rem))' }}
      >
        {[
          { label: 'Dashboard', icon: LayoutDashboard, path: '/dashboard', perm: 'dashboard' },
          { label: 'Loads', icon: Package, path: '/loads', perm: 'loads' },
          { label: 'Fleet', icon: Truck, path: '/fleet', perm: 'fleet' },
          { label: 'Payments', icon: DollarSign, path: '/payments', perm: 'payments.drivers' },
        ]
          .filter((t) => hasPermission(t.perm))
          .map((tab) => {
            const active = location.pathname === tab.path;
            return (
              <Link
                key={tab.path}
                to={tab.path}
                className={`flex flex-col items-center gap-1 pt-2 px-2 min-w-[64px] transition-colors ${
                  active ? 'text-[#001d35] dark:text-blue-100' : 'text-[#444746] dark:text-muted-foreground'
                }`}
              >
                {/* Indicador en píldora alrededor del ícono (Material 3) */}
                <span className={`flex h-8 w-14 items-center justify-center rounded-full transition-colors ${active ? 'bg-[#c2e7ff] dark:bg-blue-900/60' : ''}`}>
                  <tab.icon className="h-5 w-5" />
                </span>
                <span className={`text-[11px] leading-tight ${active ? 'font-semibold' : 'font-medium'}`}>{tab.label}</span>
              </Link>
            );
          })}
        <button
          onClick={() => setMobileMenuOpen(true)}
          className="flex flex-col items-center gap-1 pt-2 px-2 min-w-[64px] text-[#444746] dark:text-muted-foreground"
        >
          <span className="flex h-8 w-14 items-center justify-center rounded-full"><MoreHorizontal className="h-5 w-5" /></span>
          <span className="text-[11px] font-medium leading-tight">More</span>
        </button>
      </nav>

      <LoadFormDialog
        open={loadDialogOpen}
        onOpenChange={(o) => { setLoadDialogOpen(o); if (!o) setPresetDriverId(null); }}
        onSubmit={handleCreateLoad}
        presetDriverId={presetDriverId}
      />

      {(role === 'admin' || role === 'dispatcher' || role === 'accounting') && (
        <>
          <LiveNotificationToasts />
          <DriverSignalDialog />
          <MaintenanceReminder />
        </>
      )}
      <MeetingAlertModal />
    </div>
  );
};
