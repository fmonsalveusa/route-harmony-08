-- Deducciones 'ask_weekly' (seguro semanal): nunca se aplican solas; se deciden al pagar, en la ventana "Pagar todo".
create or replace function public.apply_recurring_deductions_to_payment()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
DECLARE
  d record;
  hoy date := (now() AT TIME ZONE 'America/New_York')::date;
  desde timestamptz;
BEGIN
  FOR d IN
    SELECT * FROM recurring_deductions
    WHERE is_active
      AND frequency <> 'ask_weekly'
      AND recipient_type = NEW.recipient_type
      AND recipient_id = NEW.recipient_id::text
      AND (effective_from IS NULL OR effective_from <= hoy)
  LOOP
    IF d.frequency IN ('weekly', 'monthly') THEN
      desde := (date_trunc(CASE WHEN d.frequency = 'weekly' THEN 'week' ELSE 'month' END, hoy::timestamp))
               AT TIME ZONE 'America/New_York';
      -- Ya se descontó en este período
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM payment_adjustments
        WHERE recurring_deduction_id = d.id AND created_at >= desde
      );
    END IF;

    INSERT INTO payment_adjustments
      (payment_id, adjustment_type, reason, description, amount, recurring_deduction_id, tenant_id)
    VALUES
      (NEW.id, 'deduction', d.reason, d.description, d.amount, d.id, NEW.tenant_id);
  END LOOP;

  RETURN NEW;
END;
$function$;
