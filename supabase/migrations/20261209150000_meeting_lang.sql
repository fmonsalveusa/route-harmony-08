-- Idioma en que se agendó la reunión (para el recordatorio por WhatsApp en ese idioma)
ALTER TABLE public.meeting_requests ADD COLUMN IF NOT EXISTS lang text;
