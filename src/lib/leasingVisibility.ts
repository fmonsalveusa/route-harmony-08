// Leasing agreements de compañías inactivas: no se muestran (el archivo sigue guardado).
// La columna drivers.leasing_agreement_url es el leasing de AG-AR; leasing_agreement_58_url el de 58 Logistics.
export const AGAR_COMPANY_ID = '789196fd-825a-45ea-b9e2-6da6bc189b10';
export const LOGISTICS58_COMPANY_ID = '21f1d144-908f-4b6b-85e6-1e15e33ac0a3';

type Co = { id: string; name: string; status?: string | null };

const norm = (s: string | null | undefined) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** ¿La compañía (por id o por nombre) está inactiva? */
export function isInactiveCompany(companies: Co[], companyId?: string | null, companyName?: string | null): boolean {
  const byId = companyId ? companies.find(c => c.id === companyId) : undefined;
  if (byId) return byId.status === 'inactive';
  const n = norm(companyName);
  if (!n) return false;
  const byName = companies.find(c => norm(c.name) === n || norm(c.name).startsWith(n) || n.startsWith(norm(c.name)));
  return byName?.status === 'inactive';
}
