-- ═══ Historial de recorrido del driver (Tracking → "Historial") ═══
-- driver_locations guarda solo la última posición. Aquí queda cada punto mientras el camión se mueve
-- (mín. 25 s y 150 m desde el anterior; parado no guarda). Se borra a los 30 días.
create table if not exists public.driver_location_history (
  id bigint generated always as identity primary key,
  driver_id uuid not null references public.drivers(id) on delete cascade,
  tenant_id uuid not null,
  lat double precision not null,
  lng double precision not null,
  speed double precision,
  source text,
  recorded_at timestamptz not null
);
create index if not exists idx_dlh_driver_time on public.driver_location_history (driver_id, recorded_at desc);
create index if not exists idx_dlh_time on public.driver_location_history (recorded_at);

alter table public.driver_location_history enable row level security;
revoke all on table public.driver_location_history from anon, authenticated;
grant select on table public.driver_location_history to authenticated;
grant all on table public.driver_location_history to service_role;
drop policy if exists "Staff can read driver_location_history" on public.driver_location_history;
create policy "Staff can read driver_location_history" on public.driver_location_history for select using (
  (select is_master_admin(auth.uid())) or (tenant_id = (select get_user_tenant_id(auth.uid())) and (select is_tenant_staff(auth.uid()))));

create or replace function public.log_driver_location() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  last record;
  secs double precision;
  meters double precision;
begin
  if new.lat is null or new.lng is null or new.tenant_id is null or coalesce(new.accuracy, 0) > 200 then return new; end if;
  select lat, lng, recorded_at into last from driver_location_history
    where driver_id = new.driver_id order by recorded_at desc limit 1;
  if found then
    secs := extract(epoch from (new.updated_at - last.recorded_at));
    if secs < 25 then return new; end if;
    meters := 2 * 6371000 * asin(least(1, sqrt(
      power(sin(radians(new.lat - last.lat) / 2), 2)
      + cos(radians(last.lat)) * cos(radians(new.lat)) * power(sin(radians(new.lng - last.lng) / 2), 2))));
    if meters < 150 then return new; end if;
    -- Salto imposible (> 120 mph): lectura mala del GPS
    if meters / secs > 54 then return new; end if;
  end if;
  insert into driver_location_history (driver_id, tenant_id, lat, lng, speed, source, recorded_at)
  values (new.driver_id, new.tenant_id, new.lat, new.lng, new.speed, new.source, new.updated_at);
  return new;
exception when others then
  -- El historial nunca debe frenar el GPS en vivo
  raise warning 'log_driver_location: %', sqlerrm;
  return new;
end $$;
revoke all on function public.log_driver_location() from public, anon, authenticated;

drop trigger if exists driver_location_log_history on public.driver_locations;
create trigger driver_location_log_history after insert or update on public.driver_locations
  for each row execute function public.log_driver_location();

-- Recorrido en una sola respuesta: [[epoch, lat, lng, speed m/s], ...]. Respeta RLS (security invoker).
-- En rangos largos deja un punto cada 1–3 min, pero siempre conserva los bordes de las paradas.
create or replace function public.driver_location_trail(p_driver uuid, p_from timestamptz, p_to timestamptz)
returns jsonb language sql stable security invoker set search_path = public as $$
  with cfg as (
    select case when p_to - p_from > interval '8 days' then 180 when p_to - p_from > interval '2 days' then 60 else 1 end as step
  ), pts as (
    select recorded_at, lat, lng, speed,
      lag(recorded_at) over w as prev_at, lead(recorded_at) over w as next_at,
      floor(extract(epoch from recorded_at) / (select step from cfg)) as bucket
    from driver_location_history
    where driver_id = p_driver and recorded_at >= p_from and recorded_at < p_to
    window w as (order by recorded_at)
  ), ranked as (
    select *, row_number() over (partition by bucket order by recorded_at) as rn from pts
  )
  select coalesce(jsonb_agg(jsonb_build_array(
      round(extract(epoch from recorded_at)), round(lat::numeric, 5), round(lng::numeric, 5), round(speed::numeric, 1)
    ) order by recorded_at), '[]'::jsonb)
  from ranked
  where rn = 1 or prev_at is null or next_at is null
    or recorded_at - prev_at > interval '10 minutes' or next_at - recorded_at > interval '10 minutes';
$$;
revoke all on function public.driver_location_trail(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.driver_location_trail(uuid, timestamptz, timestamptz) to authenticated, service_role;

select cron.unschedule('driver-history-cleanup') where exists (select 1 from cron.job where jobname = 'driver-history-cleanup');
select cron.schedule('driver-history-cleanup', '40 7 * * *',
  $$ delete from public.driver_location_history where recorded_at < now() - interval '30 days' $$);
