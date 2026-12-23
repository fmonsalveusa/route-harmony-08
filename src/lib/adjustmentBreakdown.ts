export interface AdjItem { date: string; load: string; concept: string; description: string; amount: number }
export interface AdjGroup { concept: string; count: number; total: number; items: AdjItem[] }

const LABEL: Record<string, string> = {
  weekly_insurance_fee: 'Seguro semanal', bank_fee: 'Bank fee', late_fee: 'Late fee', fuel_diesel: 'Diésel',
  detention: 'Detention', layover: 'Layover', bonus: 'Bono', inspection_bonus: 'Bono de inspección',
};
// "Other" se reconoce por lo que escribieron en la descripción (sin acentos). El orden importa: gana la primera
const BY_TEXT: [RegExp, string][] = [
  [/adelanto|anticipo|\badvance/, 'Adelantos'],
  [/prestamo/, 'Préstamos'],
  [/same-*\s*day/, 'Fee same-day'],
  [/lumper/, 'Lumper'],
  [/no reembolsable/, 'Depósito no reembolsable'],
  [/violacion/, 'Inspección con violaciones'],
  [/combustible|diesel/, 'Diésel'],
];

/** Concepto para el contador */
export function adjustmentConcept(reason: string | null, description: string | null): string {
  const text = (description ?? '').trim();
  if (reason && reason !== 'other') return LABEL[reason] ?? reason.replace(/_/g, ' ');
  if (!text) return 'Otros sin descripción';
  const plain = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return BY_TEXT.find(([re]) => re.test(plain))?.[1] ?? 'Otros';
}

/** Agrupa por concepto, del monto más grande al más pequeño */
export function groupAdjustments(items: AdjItem[]): AdjGroup[] {
  const map = new Map<string, AdjGroup>();
  for (const i of items) {
    const g = map.get(i.concept) ?? { concept: i.concept, count: 0, total: 0, items: [] };
    g.count += 1; g.total += i.amount; g.items.push(i);
    map.set(i.concept, g);
  }
  return [...map.values()].sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
}
