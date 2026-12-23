import { supabase } from '@/integrations/supabase/client';

/** Clave inicial de los accesos. Vive en la base (solo la lee el equipo), nunca en el código de la web. */
export async function getInitialPassword(): Promise<string> {
  const { data, error } = await supabase.rpc('get_driver_initial_password' as any);
  if (error || !data) throw new Error('No se pudo leer la contraseña inicial');
  return data as unknown as string;
}
