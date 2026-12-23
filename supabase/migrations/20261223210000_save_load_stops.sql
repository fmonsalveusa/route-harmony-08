-- Guarda las paradas de una carga sin borrarlas: actualiza las que ya existen (mismo id, así las fotos, POD,
-- llegada/salida y detention no se mueven), agrega las nuevas y quita solo las que se quitaron en el formulario.
-- Todo o nada: si algo falla, la carga queda como estaba.
-- p_stops: arreglo en el orden de la ruta [{id?, stop_type, address, date, time, shipper, consignee}]
-- p_known: ids que el formulario tenía cargados. Si en la base hay otra parada, alguien la agregó mientras tanto.
create or replace function public.save_load_stops(p_load uuid, p_stops jsonb, p_known uuid[])
returns jsonb language plpgsql security invoker set search_path = public as $$
declare v_tenant uuid; v_before text; v_after text; v_changed boolean; r record; v_to uuid;
begin
  if not is_tenant_staff(auth.uid()) then raise exception 'Sin permiso'; end if;
  select tenant_id into v_tenant from loads where id = p_load for update;
  if not found then raise exception 'No se encontró la carga'; end if;
  if jsonb_typeof(p_stops) is distinct from 'array' or jsonb_array_length(p_stops) = 0 then raise exception 'La carga necesita al menos una parada'; end if;
  if exists (select 1 from load_stops where load_id = p_load and id <> all(coalesce(p_known, '{}'))) then
    raise exception 'Las paradas cambiaron mientras editabas. Abre la carga de nuevo';
  end if;

  create temp table if not exists _stops (id uuid, is_new boolean, ord int, stop_type text, address text, date date, time text, shipper text, consignee text) on commit drop;
  truncate _stops;
  insert into _stops
    select coalesce(nullif(x->>'id','')::uuid, gen_random_uuid()), nullif(x->>'id','') is null, n::int - 1, x->>'stop_type', trim(x->>'address'),
      nullif(x->>'date','')::date, nullif(x->>'time',''), nullif(x->>'shipper',''), nullif(x->>'consignee','')
    from jsonb_array_elements(p_stops) with ordinality e(x, n);
  if exists (select 1 from _stops group by id having count(*) > 1)
     or exists (select 1 from _stops t where not is_new and not exists (select 1 from load_stops s where s.id = t.id and s.load_id = p_load)) then
    raise exception 'Las paradas cambiaron mientras editabas. Abre la carga de nuevo';
  end if;

  select string_agg(stop_type || '|' || lower(regexp_replace(trim(address), '\s+', ' ', 'g')), '>' order by stop_order) into v_before from load_stops where load_id = p_load;
  select string_agg(stop_type || '|' || lower(regexp_replace(address, '\s+', ' ', 'g')), '>' order by ord) into v_after from _stops;
  v_changed := v_before is not null and v_before <> v_after;

  insert into load_stops (id, load_id, tenant_id, stop_type, address, stop_order, date, time, shipper, consignee)
    select id, p_load, v_tenant, stop_type, address, ord, date, time, shipper, consignee from _stops where is_new;

  -- Paradas quitadas: sus fotos pasan a otra parada del mismo tipo (o quedan sin parada: se ven en la primera), nunca se pierden
  for r in select * from load_stops s where s.load_id = p_load and not exists (select 1 from _stops t where t.id = s.id) loop
    select id into v_to from _stops where stop_type = r.stop_type and not is_new order by abs(ord - r.stop_order), ord limit 1;
    if v_to is null then select id into v_to from _stops where stop_type = r.stop_type order by ord limit 1; end if;
    update pod_documents set stop_id = v_to where stop_id = r.id;
    if v_to is not null and coalesce(array_length(r.photos, 1), 0) > 0 then
      update load_stops set photos = coalesce(photos, '{}') || r.photos where id = v_to;
    end if;
    delete from load_stops where id = r.id;
  end loop;

  update load_stops s set
      stop_type = t.stop_type, address = t.address, stop_order = t.ord, date = t.date, time = t.time, shipper = t.shipper, consignee = t.consignee,
      -- Otra dirección = otro sitio: la ubicación y la llegada/salida ya no valen
      lat = case when t.same then s.lat end, lng = case when t.same then s.lng end,
      arrived_at = case when t.same then s.arrived_at end, departed_at = case when t.same then s.departed_at end,
      distance_from_prev = case when v_changed then null else s.distance_from_prev end
    from (select n.*, lower(regexp_replace(n.address, '\s+', ' ', 'g')) = lower(regexp_replace(trim(o.address), '\s+', ' ', 'g')) as same
          from _stops n join load_stops o on o.id = n.id where not n.is_new) t
    where s.id = t.id;

  -- Las millas y la ruta solo se recalculan si cambió el recorrido
  if v_changed then
    update loads set miles = 0 where id = p_load;
    delete from load_routes where load_id = p_load;
  end if;
  return jsonb_build_object('route_changed', v_changed);
end $$;
revoke execute on function public.save_load_stops(uuid, jsonb, uuid[]) from public, anon;
grant execute on function public.save_load_stops(uuid, jsonb, uuid[]) to authenticated;
