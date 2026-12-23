import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import { isSignalNotice, openSignalNotice } from '@/components/DriverSignalDialog';
import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { X, ChevronDown, ChevronUp, MapPin, Camera, Truck, Bell, UserPlus, Wrench, Package, Mail, MailWarning, FileSignature, MessageCircle, MapPinOff, BookX, Timer } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';

interface LiveToast {
  id: string;
  type: string;
  title: string;
  message: string;
  load_id: string | null;
  subject_driver_id: string | null;
  created_at: string;
  expiresAt: number | null; // null = se queda hasta que la cierren
}

// Las que piden acción se quedan hasta que las cierren; las demás se van solas
const STICKY_TYPES = new Set([
  'whatsapp_message', 'document_signed', 'pod_uploaded', 'new_driver_onboarded',
  'maintenance', 'broker_email_failed', 'broker_email_thread', 'gps_alert', 'eld_alert', 'detention_alert',
]);
const AUTO_CLOSE_MS = 20_000;

const typeIcons: Record<string, typeof Bell> = {
  driver_arrived: MapPin,
  pod_uploaded: Camera,
  status_changed: Truck,
  status_change: Truck,
  load_assigned: Package,
  new_driver_onboarded: UserPlus,
  maintenance: Wrench,
  broker_email_sent: Mail,
  broker_email_failed: MailWarning,
  broker_email_thread: MailWarning,
  document_signed: FileSignature,
  whatsapp_message: MessageCircle,
  gps_alert: MapPinOff,
  eld_alert: BookX,
  detention_alert: Timer,
};

const typeColors: Record<string, string> = {
  driver_arrived: 'text-[#266aad]',
  pod_uploaded: 'text-emerald-500',
  status_changed: 'text-amber-500',
  status_change: 'text-amber-500',
  load_assigned: 'text-violet-500',
  new_driver_onboarded: 'text-green-500',
  maintenance: 'text-orange-500',
  broker_email_sent: 'text-emerald-600',
  broker_email_failed: 'text-red-500',
  broker_email_thread: 'text-amber-500',
  document_signed: 'text-[#266aad]',
  whatsapp_message: 'text-[#188038]',
  gps_alert: 'text-amber-500',
  eld_alert: 'text-red-500',
  detention_alert: 'text-red-500',
};

// Request browser notification permission on mount
function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

function showBrowserNotification(title: string, body: string) {
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body, icon: '/pwa-icon.png' });
    } catch {
      // Silent fail for environments that don't support Notification constructor
    }
  }
}

export function LiveNotificationToasts() {
  const [toasts, setToasts] = useState<LiveToast[]>([]);
  const [expanded, setExpanded] = useState(false);
  const hoveringRef = useRef(false);
  const { profile, role, isMasterAdmin } = useAuth();
  const isAdmin = role === 'admin' || isMasterAdmin;
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Debounce timer for invalidateQueries — coalesces bursts of notifications
  // (e.g. driver_arrived + pod_uploaded at the same time) into a single refetch.
  const invalidateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    requestNotificationPermission();
  }, []);

  useEffect(() => {
    if (!profile?.tenant_id) return;

    let channel: ReturnType<typeof supabase.channel> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const handleInsert = (payload: any) => {
      const n = payload.new as any;
      if (n.tenant_id !== profile.tenant_id) return;

      // Notificaciones de onboarding solo para administradores
      if (n.type === 'new_driver_onboarded' && !isAdmin) return;

      const toast: LiveToast = {
        id: n.id,
        type: n.type,
        title: n.title,
        message: n.message,
        load_id: n.load_id,
        subject_driver_id: n.subject_driver_id ?? null,
        created_at: n.created_at,
        expiresAt: STICKY_TYPES.has(n.type) ? null : Date.now() + AUTO_CLOSE_MS,
      };

      setToasts((prev) => [toast, ...prev.filter((t) => t.id !== toast.id)].slice(0, 20));

      // Refresh loads data when a status change or driver action notification arrives.
      // Debounced: if multiple notifications arrive in quick succession,
      // only one invalidateQueries call is made after the burst settles.
      if (['status_changed', 'driver_arrived', 'pod_uploaded'].includes(n.type)) {
        if (invalidateTimerRef.current) clearTimeout(invalidateTimerRef.current);
        invalidateTimerRef.current = setTimeout(() => {
          queryClient.invalidateQueries({ queryKey: ['loads'] });
          invalidateTimerRef.current = null;
        }, 1500);
      }

      // Notificación de Windows: siempre si el TMS no está a la vista; si está a la vista,
      // solo mantenimiento, documento firmado y nuevo onboarding (solo admin)
      if (document.visibilityState === 'hidden' || n.type === 'maintenance' || n.type === 'document_signed' || (n.type === 'new_driver_onboarded' && isAdmin)) {
        showBrowserNotification(n.title, n.message);
      }
    };

    // (Re)conecta el canal. Si se cae (error, timeout o cierre), reintenta cada 5s sin límite.
    const connect = () => {
      if (disposed) return;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      if (channel) supabase.removeChannel(channel);
      const ch = supabase
        .channel('live-toasts-' + Date.now())
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications' }, handleInsert)
        .subscribe((status) => {
          if (disposed || ch !== channel) return;
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            if (!retryTimer) retryTimer = setTimeout(connect, 5000);
          }
        });
      channel = ch;
    };

    connect();

    // Reconectar cuando el usuario vuelve a la pestaña o vuelve el internet
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') connect();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', connect);

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (channel) supabase.removeChannel(channel);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', connect);
      if (invalidateTimerRef.current) clearTimeout(invalidateTimerRef.current);
    };
  }, [profile?.tenant_id]);

  // Cierre automático (pausado mientras el mouse está encima)
  useEffect(() => {
    if (!toasts.some((t) => t.expiresAt)) return;
    const timer = setInterval(() => {
      if (hoveringRef.current) return;
      const now = Date.now();
      setToasts((prev) => (prev.some((t) => t.expiresAt && t.expiresAt <= now)
        ? prev.filter((t) => !t.expiresAt || t.expiresAt > now) : prev));
    }, 1000);
    return () => clearInterval(timer);
  }, [toasts]);

  useEffect(() => {
    if (toasts.length <= 1) setExpanded(false);
  }, [toasts.length]);

  const dismiss = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const onMouseEnter = () => { hoveringRef.current = true; };
  // Al salir el mouse, las que iban a cerrarse esperan al menos 5 s más
  const onMouseLeave = () => {
    hoveringRef.current = false;
    const min = Date.now() + 5000;
    setToasts((prev) => prev.map((t) => (t.expiresAt && t.expiresAt < min ? { ...t, expiresAt: min } : t)));
  };

 const handleClick = async (toast: LiveToast) => {
  await supabase
    .from('notifications')
    .update({ is_read: true } as any)
    .eq('id', toast.id);
  dismiss(toast.id);
  if (isSignalNotice(toast.type)) {
    openSignalNotice(toast);
  } else if (toast.type === 'new_driver_onboarded') {
    navigate('/drivers');
  } else if (toast.type === 'maintenance') {
    navigate('/maintenance');
  } else if (toast.type === 'whatsapp_message') {
    navigate('/crm');
  } else if (toast.load_id) {
    // Navegar a loads con el load_id para abrir el detalle automáticamente
    navigate(`/loads?openLoad=${toast.load_id}`);
  } else {
    navigate('/loads');
  }
};

  if (toasts.length === 0) return null;

  const visible = expanded ? toasts : toasts.slice(0, 1);
  const hidden = toasts.length - visible.length;

  return (
    // Arriba a la derecha, debajo del encabezado: abajo a la derecha ya salen los avisos cortos de las acciones.
    // Se ve solo la última; las demás quedan agrupadas en "+N más"
    <div
      className="fixed top-20 right-4 z-[60] flex flex-col gap-2 max-w-sm w-[calc(100%-2rem)] max-h-[calc(100vh-6rem)] overflow-y-auto pointer-events-none"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {toasts.length > 1 && (
        <div className="pointer-events-auto flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex-1 h-9 px-4 rounded-full bg-white dark:bg-card border border-[#e3e3e3] dark:border-border shadow-[0_1px_3px_rgba(60,64,67,.3)] text-xs font-medium text-[#0b57d0] dark:text-blue-300 hover:bg-[#f0f4f9] dark:hover:bg-muted flex items-center justify-center gap-1"
          >
            {expanded
              ? <>Agrupar <ChevronUp className="h-3.5 w-3.5" /></>
              : <>+{hidden} más <ChevronDown className="h-3.5 w-3.5" /></>}
          </button>
          <button
            type="button"
            onClick={() => setToasts([])}
            className="h-9 px-4 rounded-full bg-white dark:bg-card border border-[#e3e3e3] dark:border-border shadow-[0_1px_3px_rgba(60,64,67,.3)] text-xs font-medium text-[#444746] dark:text-muted-foreground hover:bg-[#f0f4f9] dark:hover:bg-muted"
          >
            Cerrar todas
          </button>
        </div>
      )}
      <AnimatePresence mode="popLayout">
        {visible.map((toast) => {
          const Icon = typeIcons[toast.type] || Bell;
          const color = typeColors[toast.type] || 'text-primary';

          return (
            <motion.div
              key={toast.id}
              layout
              initial={{ opacity: 0, x: 120, scale: 0.95 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 120, scale: 0.95 }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
              className="pointer-events-auto cursor-pointer rounded-2xl bg-white dark:bg-card border border-[#e3e3e3] dark:border-border shadow-[0_1px_3px_rgba(60,64,67,.3),0_4px_8px_3px_rgba(60,64,67,.15)] hover:shadow-[0_2px_6px_rgba(60,64,67,.3),0_8px_16px_6px_rgba(60,64,67,.15)] transition-shadow shrink-0"
              onClick={() => handleClick(toast)}
            >
              <div className="flex items-start gap-3 px-4 py-3">
                <div className={`mt-0.5 flex-shrink-0 ${color}`}>
                  <Icon className="h-5 w-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-[#1f1f1f] dark:text-foreground leading-tight">{toast.title}</p>
                  <p className="text-xs text-muted-foreground mt-0.5 line-clamp-3">{toast.message}</p>
                  <p className="text-[10px] text-muted-foreground/60 mt-1">
                    {formatDistanceToNow(new Date(toast.created_at), { addSuffix: true })}
                  </p>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    dismiss(toast.id);
                  }}
                  className="flex-shrink-0 h-7 w-7 flex items-center justify-center rounded-full text-[#444746] hover:bg-[#f0f4f9] dark:hover:bg-muted transition-colors"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
