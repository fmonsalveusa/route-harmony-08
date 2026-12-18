/**
 * mapConfig.ts — Configuración centralizada de Mapbox
 *
 * ⚠️  IMPORTANTE: No modificar este archivo ni el token.
 *     Todos los mapas, geocoding y cálculo de millas usan Mapbox.
 *     Token público (pk.*) — seguro para uso en cliente/browser.
 */

export const MAPBOX_TOKEN = 'pk.eyJ1IjoiZm1vbnNhbHZlIiwiYSI6ImNtbm5nMDg1ODFzenAycW9kYTRvcXZxdWEifQ.jLMyrT5fQG2yfx16RR_MXA';

/** URL base de tiles para Leaflet (Mapbox Streets v12) */
export const MAPBOX_TILE_URL = `https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/{z}/{x}/{y}?access_token=${MAPBOX_TOKEN}`;

export const MAPBOX_TILE_OPTIONS = {
  attribution: '© <a href="https://www.mapbox.com/">Mapbox</a> © <a href="https://www.openstreetmap.org/copyright">OSM</a>',
  tileSize: 512 as const,
  zoomOffset: -1 as const,
};

/**
 * Limpia direcciones como vienen en algunos RC (ej. Nolan):
 * "610 Airport South Parkway, Atlanta,GA 30349,USA" → "610 Airport South Parkway, Atlanta, GA 30349"
 */
export function normalizeUsAddress(place: string): string {
  return (place || '')
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ', ')                                   // "Atlanta,GA" → "Atlanta, GA"
    .replace(/,\s*(USA|U\.S\.A\.|US|United States( of America)?)\.?\s*$/i, '')
    .replace(/,\s*$/, '')
    .trim();
}

const US_STATE_RE = /\b([A-Z]{2})\s+\d{5}(-\d{4})?\b/;

/** Geocoding: convierte una dirección en coordenadas [lat, lng] */
export async function mapboxGeocode(place: string): Promise<[number, number] | null> {
  const clean = normalizeUsAddress(place);
  const attempts = [clean];

  // Intento sin suite/unidad/edificio/puerta
  const noSuite = clean
    .replace(/,?\s*\b(Suite|Ste|Unit|Apt|Bldg|Building|Door|Dock|Tower|Gate|Hangar)\b\.?\s*#?\s*[\w-]*/gi, '')
    .replace(/,?\s*#\s*[\w-]+/g, '')
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/(,\s*)+/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (noSuite !== clean) attempts.push(noSuite);

  // Intento con solo ciudad + estado + zip
  const parts = clean.split(',').map(p => p.trim());
  if (parts.length >= 2) attempts.push(parts.slice(-2).join(', '));
  if (parts.length === 1) {
    const m = clean.match(/([A-Za-z\s]+)\s+([A-Z]{2})\s+(\d{5})/);
    if (m) attempts.push(`${m[1].trim()}, ${m[2]} ${m[3]}`);
  }

  // Si la dirección trae estado, el resultado tiene que caer en ese estado
  const expectedState = clean.match(US_STATE_RE)?.[1]?.toUpperCase();

  for (const query of attempts) {
    try {
      const res = await fetch(
        `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json?access_token=${MAPBOX_TOKEN}&country=us&limit=1&types=address,place,postcode,locality`
      );
      const data = await res.json();
      const f = data.features?.[0];
      if (f) {
        if (expectedState) {
          const region = [f, ...(f.context || [])].find((c: any) => String(c.id || '').startsWith('region'));
          const got = String(region?.properties?.short_code || '').replace(/^US-/i, '').toUpperCase();
          if (got && got !== expectedState) continue;
        }
        const [lng, lat] = f.center;
        return [lat, lng];
      }
    } catch {}
  }
  return null;
}

interface RouteWithLegs {
  geometry: [number, number][];
  legDistancesMiles: number[];
  totalDistanceMiles: number;
}

/** Ruta con geometría completa + distancia por tramo (Mapbox Directions) */
export async function mapboxRouteWithLegs(coords: [number, number][]): Promise<RouteWithLegs | null> {
  if (coords.length < 2) return null;
  try {
    const waypoints = coords.map(c => `${c[1]},${c[0]}`).join(';');
    const res = await fetch(
      `https://api.mapbox.com/directions/v5/mapbox/driving/${waypoints}?access_token=${MAPBOX_TOKEN}&geometries=geojson&overview=full`
    );
    const data = await res.json();
    if (data.code === 'Ok' && data.routes?.[0]) {
      const route = data.routes[0];
      const geometry = route.geometry?.coordinates?.map((c: number[]) => [c[1], c[0]] as [number, number]) || [];
      const legDistancesMiles = (route.legs || []).map((leg: any) => (leg.distance || 0) * 0.000621371);
      const totalDistanceMiles = route.distance * 0.000621371;
      return { geometry, legDistancesMiles, totalDistanceMiles };
    }
  } catch {}
  return null;
}

/** Solo distancia en millas entre dos puntos (sin geometría) */
export async function mapboxDrivingDistance(
  lat1: number, lon1: number,
  lat2: number, lon2: number
): Promise<number | null> {
  try {
    const res = await fetch(
      `https://api.mapbox.com/directions/v5/mapbox/driving/${lon1},${lat1};${lon2},${lat2}?access_token=${MAPBOX_TOKEN}&overview=false`
    );
    const data = await res.json();
    if (data.code === 'Ok' && data.routes?.[0]) {
      return data.routes[0].distance * 0.000621371;
    }
  } catch {}
  return null;
}

/** Solo geometría de ruta (array de [lat, lng]) */
export async function mapboxRoute(coords: [number, number][]): Promise<[number, number][] | null> {
  const result = await mapboxRouteWithLegs(coords);
  return result ? result.geometry : null;
}

/** Millas y minutos por carretera entre dos puntos (Mapbox), con TRÁFICO EN VIVO
 *  (perfil driving-traffic; si falla, perfil normal). El tiempo se ajusta para camión. */
export async function mapboxDrivingEta(
  lat1: number, lon1: number,
  lat2: number, lon2: number
): Promise<{ miles: number; minutes: number; traffic: boolean } | null> {
  for (const profile of ['driving-traffic', 'driving'] as const) {
    try {
      const res = await fetch(
        `https://api.mapbox.com/directions/v5/mapbox/${profile}/${lon1},${lat1};${lon2},${lat2}?access_token=${MAPBOX_TOKEN}&overview=false`
      );
      const data = await res.json();
      if (data.code === 'Ok' && data.routes?.[0]) {
        // Mapbox calcula para carro; un camión va ~12% más lento
        return {
          miles: data.routes[0].distance * 0.000621371,
          minutes: (data.routes[0].duration / 60) * 1.12,
          traffic: profile === 'driving-traffic',
        };
      }
    } catch {}
  }
  return null;
}

/**
 * Tiempo y millas por carretera desde VARIOS orígenes hasta UN destino (Mapbox Matrix API).
 * traffic=true usa tráfico en vivo (driving-traffic: máx. 10 puntos por consulta → lotes de 9);
 * si falla, cae al perfil normal (25 puntos → lotes de 24). Devuelve un valor por origen (null si no hay ruta).
 * Los minutos se ajustan para camión (+12%).
 */
export async function mapboxMatrixToPoint(
  origins: [number, number][],
  dest: [number, number],
  traffic = true,
): Promise<({ miles: number; minutes: number } | null)[]> {
  const out: ({ miles: number; minutes: number } | null)[] = origins.map(() => null);
  const run = async (profile: 'driving-traffic' | 'driving', idx: number[]) => {
    const coords = [...idx.map(i => origins[i]), dest].map(([la, ln]) => `${ln},${la}`).join(';');
    const res = await fetch(
      `https://api.mapbox.com/directions-matrix/v1/mapbox/${profile}/${coords}?sources=${idx.map((_, k) => k).join(';')}&destinations=${idx.length}&annotations=duration,distance&access_token=${MAPBOX_TOKEN}`
    );
    const data = await res.json();
    if (data.code !== 'Ok') throw new Error(data.code || 'matrix');
    idx.forEach((i, k) => {
      const dur = data.durations?.[k]?.[0], dist = data.distances?.[k]?.[0];
      out[i] = dur != null && dist != null ? { miles: dist * 0.000621371, minutes: (dur / 60) * 1.12 } : null;
    });
  };
  const batch = async (profile: 'driving-traffic' | 'driving', size: number, idx: number[]) => {
    const jobs: Promise<void>[] = [];
    for (let s = 0; s < idx.length; s += size) jobs.push(run(profile, idx.slice(s, s + size)));
    await Promise.all(jobs);
  };
  const all = origins.map((_, i) => i);
  try {
    if (!traffic) throw new Error('skip');
    await batch('driving-traffic', 9, all);
  } catch {
    try { await batch('driving', 24, all.filter(i => out[i] == null)); } catch {}
  }
  return out;
}
