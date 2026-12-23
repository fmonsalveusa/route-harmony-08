import { lazy, type ComponentType } from 'react';

const RELOAD_KEY = 'lazy-page-reload-at';

/**
 * Carga el código de una página solo cuando se abre.
 * Si falla (se publicó una versión nueva y el archivo viejo ya no existe, o se cortó la señal),
 * reintenta una vez y, si hay internet, recarga la app una sola vez para tomar la versión nueva.
 */
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  const loadSafe = async (): Promise<{ default: T }> => {
    try {
      return await load();
    } catch {
      await new Promise(r => setTimeout(r, 1000));
      try {
        return await load();
      } catch (error) {
        let last = Date.now();
        try {
          last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
          sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
        } catch { /* sin sessionStorage no se recarga sola: evita un ciclo */ }
        if (navigator.onLine && Date.now() - last > 60_000) {
          window.location.reload();
          return new Promise(() => {});
        }
        throw error;
      }
    }
  };
  return Object.assign(lazy(loadSafe), { preload: () => { void load().catch(() => {}); } });
}
