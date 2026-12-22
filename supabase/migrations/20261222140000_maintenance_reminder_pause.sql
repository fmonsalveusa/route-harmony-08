-- Pausar los recordatorios automáticos de WhatsApp de un mantenimiento hasta una fecha
-- (ej. el driver estacionó el camión y está de vacaciones). Incluida la fecha; NULL = sin pausa.
ALTER TABLE public.truck_maintenance ADD COLUMN IF NOT EXISTS reminders_paused_until date;
