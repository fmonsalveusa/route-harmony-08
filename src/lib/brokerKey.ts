/** Misma regla que broker_words / broker_base / broker_key en la base de datos: si se cambia una, cambiar la otra. */
const SUFFIX: Record<string, string> = {
  llc: 'llc', inc: 'inc', incorporated: 'inc', co: 'co', company: 'co', corp: 'corp', corporation: 'corp', ltd: 'ltd', limited: 'ltd',
};
const parts = (name: string) => {
  const w = name.toLowerCase().replace(/&/g, ' and ').replace(/[.'’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ');
  const suffix = w.length > 1 ? SUFFIX[w[w.length - 1]] ?? '' : '';
  while (w.length > 1 && SUFFIX[w[w.length - 1]]) w.pop();
  return { base: w.join(''), suffix };
};
export const brokerBase = (name: string) => parts(name).base;
export const brokerKey = (name: string) => {
  const { base, suffix } = parts(name);
  return suffix ? `${base}:${suffix}` : base;
};
