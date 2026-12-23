-- Los drivers e investors ya no pueden modificar datos de la empresa por la API.
-- 1) Tablas que solo escribe el equipo: políticas RESTRICTIVE encima de las que ya hay.
do $$
declare t text;
begin
  foreach t in array array[
    'payments','drivers','trucks','load_adjustments','rate_adjustments','recurring_deductions','dispatcher_payment_items',
    'driver_investors','dispatch_service_invoices','dispatch_service_clients','invoices','expense_receipts','expense_categories',
    'truck_maintenance','maintenance_service_log','truck_fixed_costs','truck_variable_costs','eld_accounts','eld_vehicle_map',
    'onboarding_tokens','brokers','broker_credit_scores','driver_leasing_agreements','companies','daily_search_status',
    'load_routes','crm_contacts','crm_notes','whatsapp_templates','whatsapp_knowledge'
  ] loop
    execute format('drop policy if exists staff_only_insert on public.%I', t);
    execute format('drop policy if exists staff_only_update on public.%I', t);
    execute format('drop policy if exists staff_only_delete on public.%I', t);
    execute format('create policy staff_only_insert on public.%I as restrictive for insert to authenticated with check ((select public.is_tenant_staff(auth.uid())))', t);
    execute format('create policy staff_only_update on public.%I as restrictive for update to authenticated using ((select public.is_tenant_staff(auth.uid())))', t);
    execute format('create policy staff_only_delete on public.%I as restrictive for delete to authenticated using ((select public.is_tenant_staff(auth.uid())))', t);
  end loop;
end $$;

-- 2) loads: crear y borrar solo el equipo; el driver solo actualiza SUS cargas.
drop policy if exists staff_only_insert on public.loads;
drop policy if exists staff_only_delete on public.loads;
drop policy if exists staff_or_own_driver_update on public.loads;
create policy staff_only_insert on public.loads as restrictive for insert to authenticated
  with check ((select public.is_tenant_staff(auth.uid())));
create policy staff_only_delete on public.loads as restrictive for delete to authenticated
  using ((select public.is_tenant_staff(auth.uid())));
create policy staff_or_own_driver_update on public.loads as restrictive for update to authenticated
  using ((select public.is_tenant_staff(auth.uid())) or driver_id = (select public.get_user_driver_id(auth.uid())));

-- ...y solo el status (y factoring "pending" al entregar). Va primero (aaa_) para ver solo lo que mandó el usuario.
-- current_user = 'authenticated' solo en cambios directos por la API: las funciones del servidor y los triggers siguen igual.
create or replace function public.guard_driver_load_update() returns trigger
language plpgsql set search_path to 'public' as $function$
begin
  if current_user <> 'authenticated' or is_tenant_staff(auth.uid()) then return new; end if;
  if (to_jsonb(new) - 'status' - 'factoring') is distinct from (to_jsonb(old) - 'status' - 'factoring') then
    raise exception 'Drivers can only update the load status';
  end if;
  if new.status is distinct from old.status
     and new.status not in ('in_transit', 'on_site_pickup', 'picked_up', 'on_site_delivery', 'delivered') then
    raise exception 'Status not allowed';
  end if;
  if new.factoring is distinct from old.factoring and (old.factoring is not null or new.factoring is distinct from 'pending') then
    new.factoring := old.factoring;
  end if;
  return new;
end $function$;
drop trigger if exists aaa_guard_driver_load_update on public.loads;
create trigger aaa_guard_driver_load_update before update on public.loads
  for each row execute function public.guard_driver_load_update();

-- 3) El email del perfil decide qué driver/dispatcher es cada usuario: nadie se lo cambia a sí mismo.
create or replace function public.guard_profile_email() returns trigger
language plpgsql set search_path to 'public' as $function$
begin
  if current_user = 'authenticated' and new.email is distinct from old.email
     and not (has_role(auth.uid(), 'admin') or is_master_admin(auth.uid())) then
    raise exception 'Solo un admin puede cambiar el email';
  end if;
  return new;
end $function$;
drop trigger if exists trg_guard_profile_email on public.profiles;
create trigger trg_guard_profile_email before update on public.profiles
  for each row execute function public.guard_profile_email();

-- 4) Clave inicial de los accesos: fuera del código de la web. Sin políticas = nadie la lee directo;
--    solo el equipo, por la función. El valor NO va en la migración (se carga aparte).
create table if not exists public.tenant_private_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  driver_initial_password text
);
alter table public.tenant_private_settings enable row level security;
revoke all on table public.tenant_private_settings from anon, authenticated;
grant all on table public.tenant_private_settings to service_role;

create or replace function public.get_driver_initial_password() returns text
language sql stable security definer set search_path to 'public' as $function$
  select s.driver_initial_password from tenant_private_settings s
  where s.tenant_id = get_user_tenant_id(auth.uid()) and is_tenant_staff(auth.uid())
$function$;
revoke all on function public.get_driver_initial_password() from public, anon;
grant execute on function public.get_driver_initial_password() to authenticated;
