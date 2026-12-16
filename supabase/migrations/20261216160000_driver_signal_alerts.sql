-- ═══ Avisos al equipo: driver sin GPS / libro electrónico que no registra ═══
-- Los crea la Edge Function eld-location (cada 2 min). El driver NO los ve: por eso va en
-- subject_driver_id y no en driver_id (la app del driver lee las notificaciones con su driver_id).
alter table public.notifications add column if not exists subject_driver_id uuid references public.drivers(id) on delete cascade;

-- Máximo un aviso de cada tipo por driver al día (hora del Este)
create table if not exists public.driver_signal_alerts (
  driver_id uuid not null references public.drivers(id) on delete cascade,
  kind text not null,
  day date not null,
  created_at timestamptz not null default now(),
  primary key (driver_id, kind, day)
);
alter table public.driver_signal_alerts enable row level security;
revoke all on table public.driver_signal_alerts from anon, authenticated;
grant all on table public.driver_signal_alerts to service_role;
