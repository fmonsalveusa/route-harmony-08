interface Stop { id?: string; stop_type: string; address: string }
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Al volver a leer el RC de una carga que ya existe, cada parada leída toma el id de la que ya estaba:
 * primero por misma dirección, después por orden dentro de su tipo. Así no se pierden sus fotos.
 */
export function keepStopIds<T extends Stop>(incoming: T[], current: Stop[]): T[] {
  const free = current.filter(s => s.id);
  const take = (test: (s: Stop) => boolean) => {
    const i = free.findIndex(test);
    return i < 0 ? undefined : free.splice(i, 1)[0].id;
  };
  const result = incoming.map(s => ({ ...s, id: take(c => c.stop_type === s.stop_type && norm(c.address) === norm(s.address)) }));
  return result.map(s => s.id ? s : { ...s, id: take(c => c.stop_type === s.stop_type) });
}
