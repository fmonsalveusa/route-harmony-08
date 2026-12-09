-- Link público de tracking por carga (para el broker): /track/<tracking_token>
ALTER TABLE public.loads ADD COLUMN IF NOT EXISTS tracking_token text;
CREATE UNIQUE INDEX IF NOT EXISTS loads_tracking_token_key ON public.loads (tracking_token) WHERE tracking_token IS NOT NULL;
