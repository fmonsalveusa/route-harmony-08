const PAGE = 1000;

type Page = PromiseLike<{ data: unknown; error: unknown; count: number | null }>;

/**
 * Trae TODAS las filas de una consulta. La API corta las respuestas largas sin avisar,
 * así que se pide la primera página con el total y el resto en paralelo.
 * La consulta debe llevar un orden único (terminar en `.order('id')`) para no repetir ni saltar filas.
 */
export async function fetchAllRows<T extends { id: string }>(
  page: (from: number, to: number, count?: { count: 'exact' }) => Page,
): Promise<T[]> {
  const first = await page(0, PAGE - 1, { count: 'exact' });
  if (first.error) throw first.error;
  const rows = (first.data as T[]) ?? [];
  const total = first.count ?? rows.length;

  const starts: number[] = [];
  for (let from = PAGE; from < total; from += PAGE) starts.push(from);
  const rest = await Promise.all(starts.map(from => page(from, from + PAGE - 1)));
  for (const r of rest) {
    if (r.error) throw r.error;
    rows.push(...((r.data as T[]) ?? []));
  }

  // Si entró una fila nueva entre páginas, una puede venir repetida
  return [...new Map(rows.map(r => [r.id, r])).values()];
}
