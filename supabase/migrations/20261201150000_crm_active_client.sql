-- CRM: etapa "Cliente activo". Un contacto pasa ahí solo cuando su driver (mismo teléfono) recibe su primera carga.
ALTER TABLE public.crm_contacts DROP CONSTRAINT IF EXISTS crm_contacts_stage_check;
ALTER TABLE public.crm_contacts ADD CONSTRAINT crm_contacts_stage_check
  CHECK (stage = ANY (ARRAY['new','meeting_scheduled','meeting_done','client','active_client','not_qualified']));

CREATE OR REPLACE FUNCTION public.crm_stage_label(s text)
RETURNS text LANGUAGE sql IMMUTABLE AS $function$
  SELECT CASE s WHEN 'new' THEN 'Nuevo' WHEN 'contacted' THEN 'Contactado' WHEN 'meeting_scheduled' THEN 'Reunión agendada'
    WHEN 'meeting_done' THEN 'Reunión hecha' WHEN 'onboarding' THEN 'En onboarding' WHEN 'client' THEN 'Cliente registrado'
    WHEN 'active_client' THEN 'Cliente activo'
    WHEN 'lost' THEN 'Perdido' WHEN 'not_qualified' THEN 'No calificado' ELSE s END
$function$;

CREATE OR REPLACE FUNCTION public.crm_stage_rank(s text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $function$
  SELECT CASE s WHEN 'new' THEN 1 WHEN 'contacted' THEN 2 WHEN 'meeting_scheduled' THEN 3
    WHEN 'meeting_done' THEN 4 WHEN 'onboarding' THEN 5 WHEN 'client' THEN 6 WHEN 'active_client' THEN 7 ELSE 0 END
$function$;

-- Al asignar un driver a una carga: su contacto del CRM pasa a "Cliente activo"
CREATE OR REPLACE FUNCTION public.crm_activate_on_load()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_key text;
BEGIN
  IF NEW.driver_id IS NULL OR NEW.driver_id = '' OR coalesce(NEW.status, '') = 'cancelled' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.driver_id IS NOT DISTINCT FROM OLD.driver_id AND coalesce(OLD.status, '') <> 'cancelled' THEN RETURN NEW; END IF;
  BEGIN
    SELECT right(regexp_replace(coalesce(d.phone, ''), '\D', '', 'g'), 10) INTO v_key
      FROM drivers d WHERE d.id::text = NEW.driver_id;
    IF length(coalesce(v_key, '')) = 10 THEN
      UPDATE crm_contacts SET stage = 'active_client', next_action = NULL, next_action_at = NULL, updated_at = now()
        WHERE phone_key = v_key AND stage NOT IN ('active_client', 'not_qualified');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'crm_activate_on_load: %', SQLERRM;
  END;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_crm_activate_on_load ON public.loads;
CREATE TRIGGER trg_crm_activate_on_load
  AFTER INSERT OR UPDATE OF driver_id, status ON public.loads
  FOR EACH ROW EXECUTE FUNCTION public.crm_activate_on_load();

-- Clientes registrados que ya tienen cargas
UPDATE crm_contacts c SET stage = 'active_client', next_action = NULL, next_action_at = NULL, updated_at = now()
WHERE c.stage = 'client' AND EXISTS (
  SELECT 1 FROM drivers d JOIN loads l ON l.driver_id = d.id::text AND coalesce(l.status, '') <> 'cancelled'
  WHERE right(regexp_replace(coalesce(d.phone, ''), '\D', '', 'g'), 10) = c.phone_key);
