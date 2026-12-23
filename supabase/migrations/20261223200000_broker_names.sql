-- Un solo nombre por broker. broker_client = nombre unificado (reportes y filtros);
-- broker_name_rc = como venía escrito en el rate confirmation (para la factura y RTS).
alter table public.loads add column if not exists broker_name_rc text;
alter table public.loads add column if not exists broker_mc text;

create table if not exists public.broker_aliases (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  alias_key text not null,          -- broker_key(nombre escrito)
  broker_name text,                 -- nombre unificado; null = dudoso: se deja como venga escrito
  created_at timestamptz not null default now(),
  primary key (tenant_id, alias_key)
);
grant all on table public.broker_aliases to authenticated, service_role;
alter table public.broker_aliases enable row level security;
drop policy if exists tenant_read on public.broker_aliases;
create policy tenant_read on public.broker_aliases for select to authenticated
  using (tenant_id = (select get_user_tenant_id(auth.uid())) and (select is_tenant_staff(auth.uid())));

-- "Axle Logistics, L.L.C." → "axle logistics llc" (espacios fuera). MISMA regla en src/lib/brokerKey.ts
create or replace function public.broker_words(p text) returns text language sql immutable as $$
  select trim(regexp_replace(regexp_replace(replace(lower(coalesce(p,'')), '&', ' and '), '[.''’]', '', 'g'), '[^a-z0-9]+', ' ', 'g'));
$$;
create or replace function public.broker_suffix(p text) returns text language sql immutable as $$
  select case substring(broker_words(p) from ' (llc|inc|incorporated|co|company|corp|corporation|ltd|limited)$')
    when 'llc' then 'llc' when 'inc' then 'inc' when 'incorporated' then 'inc' when 'co' then 'co' when 'company' then 'co'
    when 'corp' then 'corp' when 'corporation' then 'corp' when 'ltd' then 'ltd' when 'limited' then 'ltd' else '' end;
$$;
create or replace function public.broker_base(p text) returns text language sql immutable as $$
  select replace(regexp_replace(broker_words(p), '( (llc|inc|incorporated|co|company|corp|corporation|ltd|limited))+$', ''), ' ', '');
$$;
create or replace function public.broker_key(p text) returns text language sql immutable as $$
  select broker_base(p) || case when broker_suffix(p) = '' then '' else ':' || broker_suffix(p) end;
$$;

create or replace function public.resolve_broker_name(p_tenant uuid, p_name text, p_mc text)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_name text := trim(regexp_replace(coalesce(p_name,''), '\s+', ' ', 'g'));
  v_key text := broker_key(p_name); v_base text := broker_base(p_name); v_suf text := broker_suffix(p_name);
  v_mc text := ltrim(regexp_replace(coalesce(p_mc,''), '\D', '', 'g'), '0'); v_found text; v_n int;
begin
  if v_base = '' then return nullif(v_name, ''); end if;
  -- 1. Nombre ya conocido
  select broker_name into v_found from broker_aliases where tenant_id = p_tenant and alias_key = v_key;
  if found and v_found is not null then return v_found; end if;
  -- 2. Mismo MC# en otra carga: es el mismo broker aunque el nombre sea otro
  if length(v_mc) >= 5 then
    select min(broker_client), count(distinct broker_client) into v_found, v_n from loads
      where tenant_id = p_tenant and broker_mc = v_mc and coalesce(broker_client,'') <> '';
    if v_n = 1 then return v_found; end if;
  end if;
  if exists (select 1 from broker_aliases where tenant_id = p_tenant and alias_key = v_key) then return v_name; end if;
  -- 3. Mismo nombre con o sin LLC/Inc (nunca LLC con Inc: pueden ser dos empresas)
  if not exists (select 1 from broker_aliases where tenant_id = p_tenant and split_part(alias_key, ':', 1) = v_base
      and (broker_name is null or (v_suf <> '' and split_part(alias_key, ':', 2) not in ('', v_suf)))) then
    select min(broker_name), count(distinct broker_name) into v_found, v_n from broker_aliases
      where tenant_id = p_tenant and split_part(alias_key, ':', 1) = v_base;
    if v_n = 1 then return v_found; end if;
  end if;
  return v_name;
end $$;
revoke execute on function public.resolve_broker_name(uuid,text,text) from public, anon, authenticated;

-- Para el formulario: con qué nombre se va a guardar
create or replace function public.preview_broker_name(p_name text, p_mc text default null)
returns text language sql stable security definer set search_path = public as $$
  select case when is_tenant_staff(auth.uid()) then resolve_broker_name(get_user_tenant_id(auth.uid()), p_name, p_mc) end;
$$;

create or replace function public.loads_unify_broker() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_raw text;
begin
  new.broker_mc := nullif(ltrim(regexp_replace(coalesce(new.broker_mc,''), '\D', '', 'g'), '0'), '');
  if current_setting('app.broker_merge', true) = '1' then return new; end if;
  v_raw := nullif(trim(regexp_replace(coalesce(new.broker_client,''), '\s+', ' ', 'g')), '');
  if tg_op = 'UPDATE' and new.broker_client is not distinct from old.broker_client then return new; end if;
  if v_raw is null then new.broker_name_rc := null; return new; end if;
  new.broker_name_rc := v_raw;
  new.broker_client := resolve_broker_name(new.tenant_id, v_raw, new.broker_mc);
  -- Un nombre nuevo queda aprendido (si no era de los dudosos)
  insert into broker_aliases(tenant_id, alias_key, broker_name) values (new.tenant_id, broker_key(v_raw), new.broker_client)
    on conflict do nothing;
  return new;
end $$;
drop trigger if exists loads_unify_broker on public.loads;
create trigger loads_unify_broker before insert or update of broker_client, broker_mc on public.loads
  for each row execute function loads_unify_broker();

create or replace function public.broker_admin_tenant() returns uuid language plpgsql stable security definer set search_path = public as $$
begin
  if not (has_role(auth.uid(),'admin') or has_role(auth.uid(),'accounting')) then raise exception 'Sin permiso'; end if;
  return get_user_tenant_id(auth.uid());
end $$;

-- Une varios nombres en uno. Las cargas viejas también cambian; lo que decía el RC queda en broker_name_rc
create or replace function public.merge_brokers(p_names text[], p_main text)
returns integer language plpgsql security definer set search_path = public as $$
declare t uuid := broker_admin_tenant(); m text := trim(regexp_replace(p_main, '\s+', ' ', 'g')); n int;
begin
  if broker_base(m) = '' then raise exception 'Falta el nombre'; end if;
  perform set_config('app.broker_merge', '1', true);
  insert into broker_aliases(tenant_id, alias_key, broker_name)
    select distinct t, broker_key(x), m from unnest(p_names || m) x where broker_base(x) <> ''
    on conflict (tenant_id, alias_key) do update set broker_name = excluded.broker_name;
  update broker_aliases set broker_name = m where tenant_id = t and broker_name = any(p_names);
  update loads set broker_name_rc = coalesce(broker_name_rc, broker_client), broker_client = m
    where tenant_id = t and broker_client = any(p_names) and broker_client <> m;
  get diagnostics n = row_count;
  perform set_config('app.broker_merge', '0', true);
  return n;
end $$;

-- Saca un nombre de su broker y lo deja aparte (también para "No, es otro broker" en el formulario)
create or replace function public.split_broker(p_name text)
returns integer language plpgsql security definer set search_path = public as $$
declare t uuid := get_user_tenant_id(auth.uid()); nm text := trim(regexp_replace(p_name, '\s+', ' ', 'g')); k text := broker_key(p_name); old text; n int;
begin
  if not is_tenant_staff(auth.uid()) then raise exception 'Sin permiso'; end if;
  if broker_base(nm) = '' then raise exception 'Falta el nombre'; end if;
  select broker_name into old from broker_aliases where tenant_id = t and alias_key = k;
  if old is not null and broker_key(old) = k then raise exception 'Ese es el nombre principal del broker'; end if;
  perform set_config('app.broker_merge', '1', true);
  insert into broker_aliases(tenant_id, alias_key, broker_name) values (t, k, nm)
    on conflict (tenant_id, alias_key) do update set broker_name = excluded.broker_name;
  update loads set broker_client = nm where tenant_id = t and broker_client = old and broker_key(broker_name_rc) = k;
  get diagnostics n = row_count;
  perform set_config('app.broker_merge', '0', true);
  return n;
end $$;
revoke execute on function public.merge_brokers(text[],text), public.split_broker(text), public.preview_broker_name(text,text), public.broker_admin_tenant() from public, anon;
grant execute on function public.merge_brokers(text[],text), public.split_broker(text), public.preview_broker_name(text,text) to authenticated;
