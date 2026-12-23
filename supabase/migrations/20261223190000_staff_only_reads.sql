-- Un driver o investor solo puede leer lo suyo. Las políticas de siempre dejaban leer a cualquier
-- usuario del tenant (contactos del CRM, facturas, brokers, costos, etc.) aunque la app no lo mostrara.
do $$
declare t text;
begin
  foreach t in array array[
    'broker_credit_scores','brokers','crm_contacts','crm_notes','daily_search_status','dat_broker_emails',
    'dispatch_service_clients','dispatch_service_invoices','dispatcher_payment_items','driver_leasing_agreements',
    'eld_accounts','eld_driver_data','eld_vehicle_map','expense_categories','expense_receipts','invoices',
    'load_adjustments','load_email_threads','maintenance_service_log','onboarding_tokens','profit_config_history',
    'rate_adjustments','recurring_deductions','truck_fixed_costs','truck_maintenance','truck_variable_costs',
    'whatsapp_knowledge','whatsapp_message_history','whatsapp_templates','booking_settings',
    'subscriptions','subscription_payments'
  ] loop
    execute format('drop policy if exists staff_only_select on public.%I', t);
    execute format('create policy staff_only_select on public.%I as restrictive for select to authenticated using ((select is_tenant_staff(auth.uid())))', t);
  end loop;
end $$;

drop policy if exists staff_or_own_select on public.push_tokens;
create policy staff_or_own_select on public.push_tokens as restrictive for select to authenticated
  using ((select is_tenant_staff(auth.uid())) or driver_id::text = (select get_user_driver_id(auth.uid())));

drop policy if exists staff_or_own_select on public.driver_investors;
create policy staff_or_own_select on public.driver_investors as restrictive for select to authenticated
  using ((select is_tenant_staff(auth.uid()))
    or driver_id::text = (select get_user_driver_id(auth.uid()))
    or investor_id = (select get_user_investor_id(auth.uid())));

-- load_id in (loads): la consulta a loads ya respeta lo que cada quien puede ver
drop policy if exists staff_or_own_select on public.load_routes;
create policy staff_or_own_select on public.load_routes as restrictive for select to authenticated
  using ((select is_tenant_staff(auth.uid())) or load_id in (select id from public.loads));

-- Archivos: driver/investor solo abre los de sus cargas (fotos, POD, rate confirmation) y los que subió.
-- Sus documentos firmados le llegan por la función driver-docs-send, que no pasa por aquí.
create or replace function public.can_read_own_file(p_name text, p_owner text)
returns boolean language sql stable set search_path = public as $$
  select p_owner = auth.uid()::text
    or (split_part(p_name, '/', 1) = 'pods' and exists (select 1 from loads l where l.id::text = split_part(p_name, '/', 2)))
    or exists (select 1 from loads l where l.pdf_url = p_name or (l.pdf_url like 'http%' and position(p_name in l.pdf_url) > 0))
    or exists (select 1 from pod_documents d where d.file_url = p_name);
$$;

drop policy if exists driver_files_staff_or_own on storage.objects;
create policy driver_files_staff_or_own on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'driver-documents' or (select is_tenant_staff(auth.uid())) or can_read_own_file(name, owner_id));
