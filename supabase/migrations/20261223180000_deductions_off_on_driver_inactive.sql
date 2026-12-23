-- Al pasar un driver a Inactive se apagan sus deducciones recurrentes (bank fee, seguro, etc.) y las de su investor
-- si ya no le queda ningún driver activo. Se apagan (is_active = false), no se borran; al reactivar al driver NO vuelven solas.
create or replace function public.deductions_off_on_driver_inactive() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
begin
  update recurring_deductions r set is_active = false, updated_at = now()
  where r.is_active and r.tenant_id = new.tenant_id and (
    (r.recipient_type in ('driver', 'investor') and r.recipient_id = new.id::text)
    or (r.recipient_type = 'investor'
        and exists (select 1 from driver_investors di where di.driver_id = new.id and di.investor_id::text = r.recipient_id)
        and not exists (select 1 from driver_investors di join drivers d on d.id = di.driver_id
                        where di.investor_id::text = r.recipient_id and di.is_active and d.status <> 'inactive'))
  );
  return new;
end $function$;
drop trigger if exists trg_deductions_off_on_driver_inactive on public.drivers;
create trigger trg_deductions_off_on_driver_inactive after update of status on public.drivers
  for each row when (new.status = 'inactive' and old.status is distinct from 'inactive')
  execute function public.deductions_off_on_driver_inactive();

-- Los que ya estaban así
update recurring_deductions r set is_active = false, updated_at = now()
where r.is_active and (
  exists (select 1 from drivers d where d.id::text = r.recipient_id and d.status = 'inactive')
  or (r.recipient_type = 'investor'
      and exists (select 1 from driver_investors di where di.investor_id::text = r.recipient_id)
      and not exists (select 1 from driver_investors di join drivers d on d.id = di.driver_id
                      where di.investor_id::text = r.recipient_id and di.is_active and d.status <> 'inactive')));
