-- Interruptor del agente de IA en el número de la operación por Kapso (apagado hasta probarlo)
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS wa_kapso_agent boolean NOT NULL DEFAULT false;
