/** Filtros de Loads recordados en este navegador, uno por usuario. La búsqueda y la página no se guardan. */
export interface LoadFilters {
  tab: 'all' | 'active' | 'delivered' | 'cancelled';
  driver: string; truck: string; dispatcher: string; broker: string; factoring: string;
  weeks: number[]; month: string; year: string;
  sortBy: 'delivery_date' | 'pickup_date';
}
const keyOf = (userId?: string) => `loads:filters:${userId ?? ''}`;

export function defaultLoadFilters(): LoadFilters {
  return {
    tab: 'active', driver: 'all', truck: 'all', dispatcher: 'all', broker: 'all', factoring: 'all',
    weeks: [], month: 'all', year: String(new Date().getFullYear()), sortBy: 'delivery_date',
  };
}

export function readLoadFilters(userId?: string): LoadFilters {
  const base = defaultLoadFilters();
  try {
    const { savedYear, ...saved } = JSON.parse(localStorage.getItem(keyOf(userId)) || '{}');
    // El "año actual" de cuando se guardó pasa a ser el año nuevo, sin arrastrar sus semanas ni su mes
    if (savedYear && savedYear !== base.year && saved.year === savedYear) { delete saved.year; delete saved.weeks; delete saved.month; }
    const merged = { ...base, ...saved };
    return Array.isArray(merged.weeks) ? merged : base;
  } catch { return base; }
}

export function saveLoadFilters(userId: string | undefined, filters: LoadFilters) {
  try { localStorage.setItem(keyOf(userId), JSON.stringify({ ...filters, savedYear: String(new Date().getFullYear()) })); } catch { /* sin storage */ }
}
