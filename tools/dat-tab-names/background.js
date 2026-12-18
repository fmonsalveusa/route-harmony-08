// Llamadas con Google Voice: reutiliza la pestaña de Voice que ya esté abierta en vez de abrir una nueva
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== "voice-call" || !msg.url) return;
  (async () => {
    const tabs = await chrome.tabs.query({ url: "https://voice.google.com/*" });
    // Si la pestaña suena (llamada en curso), no se toca para no cortar la llamada
    const tab = tabs.find((t) => !t.audible);
    if (tab) {
      await chrome.tabs.update(tab.id, { url: msg.url, active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
    } else {
      await chrome.tabs.create({ url: msg.url });
    }
  })().catch((e) => console.error("voice-call:", e));
});

// ───────── Rating de RTS por broker ─────────
// Consulta el crédito del broker en RTS (la misma consulta que hace rtspro.com/credit) con la
// sesión de RTS abierta en este Chrome. Resultados guardados 24 h para no repetir consultas.
const RTS_API = "https://stc-debtor-service.rtspro.com/debtors/search";
const CACHE_MS = 24 * 3600 * 1000;
const CACHE_VER = 3;
let cache = null;
const loadCache = async () => cache ?? (cache = (await chrome.storage.local.get("rtsCache")).rtsCache || {});
const saveCache = () => chrome.storage.local.set({ rtsCache: cache });

const norm = (s) => String(s || "").toUpperCase()
  .replace(/\(.*?\)/g, " ")
  .replace(/&/g, " AND ")
  .replace(/[^A-Z0-9 ]/g, " ")
  .replace(/\b(LLC|L L C|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|LTD|LP|LLP|THE|DBA)\b/g, " ")
  .replace(/\s+/g, " ").trim();

// Registro principal de un MC: RTS repite el MC con variantes "(… ONLY)" para casos puntuales
const mainRecord = (list) =>
  list.find((d) => d.IsSuperDebtor === 1 && !/ONLY\)/i.test(d.name)) ||
  list.find((d) => !/ONLY\)/i.test(d.name)) || list[0];

const summarize = (d) => d && ({
  name: d.name, mc: d.mc_number || "", rating: (d.rating || d.calculatedRate || "").trim(),
  previous: (d.previousRating || "").trim(), days: d.averageDaysToPayPast60 || "",
  noBuy: !!(d.DebNoBuy && String(d.DebNoBuy).trim()), noBuyDesc: (d.DebNoBuyDesc || "").trim(),
  city: d.city, state: d.state,
});

async function token() {
  // La sesión la deja rts-session.js al abrir rtspro.com (dura ~24 h)
  const { rtsAuth } = await chrome.storage.local.get("rtsAuth");
  return rtsAuth && rtsAuth.exp > Date.now() + 30_000 ? rtsAuth.token : null;
}

// Una consulta a la vez, espaciadas, para no saturar a RTS
let queue = Promise.resolve();
const throttled = (fn) => (queue = queue.then(fn, fn).then((r) => new Promise((ok) => setTimeout(() => ok(r), 350))));

async function rtsSearch(params) {
  const tk = await token();
  if (!tk) return { error: "login" };
  const res = await fetch(`${RTS_API}?${new URLSearchParams(params)}`, {
    headers: { Accept: "application/json, text/plain, */*", Authorization: `Bearer ${tk}` },
  });
  if (res.status === 401 || res.status === 403) {
    await chrome.storage.local.remove("rtsAuth");
    return { error: "login" };
  }
  if (!res.ok) return { error: `HTTP ${res.status}` };
  const data = await res.json();
  return { list: Array.isArray(data) ? data : data?.data || data?.results || [] };
}

const digits10 = (p) => String(p || "").replace(/\D/g, "").slice(-10);

async function byName(target, phone) {
    const r = await rtsSearch({ name: target });
    if (r.error) return r;
    const byMc = new Map();
    for (const d of r.list) {
      if (!d.mc_number || !/^\d+$/.test(d.mc_number)) continue;
      (byMc.get(d.mc_number) || byMc.set(d.mc_number, []).get(d.mc_number)).push(d);
    }
    const groups = [...byMc.values()].map(mainRecord);
    if (groups.length === 1) return { match: summarize(groups[0]) };
    // 1) Teléfono del broker en DAT igual al de RTS
    const tel = digits10(phone);
    if (tel.length === 10) {
      const byPhone = [...byMc.values()].filter((list) => list.some((d) => digits10(d.phone) === tel)).map(mainRecord);
      if (byPhone.length === 1) return { match: summarize(byPhone[0]) };
    }
    // 2) Mismo nombre (sin LLC/INC/puntos). Si hay varios, se descartan los que RTS no califica
    //    (N = sin rating, I = inactivo/insuficiente) cuando hay uno con rating.
    const exact = groups.filter((d) => norm(d.name) === target);
    if (exact.length === 1) return { match: summarize(exact[0]) };
    const rated = exact.filter((d) => /^[A-F]$/.test(String(d.rating || "").trim()));
    if (rated.length === 1) return { match: summarize(rated[0]) };
    // 3) El nombre de RTS empieza igual que el de DAT y solo uno tiene rating
    if (exact.length === 0) {
      const prefix = groups.filter((d) => norm(d.name).startsWith(target) && /^[A-F]$/.test(String(d.rating || "").trim()));
      if (prefix.length === 1) return { match: summarize(prefix[0]) };
    }
    if (groups.length === 0) return { none: true };
    return { ambiguous: groups.slice(0, 6).map(summarize) };
}

async function lookup({ mc, name, phone }) {
  await loadCache();
  const nameKey = `name:${norm(name)}`;
  const key = mc ? `mc:${mc}` : nameKey;
  // Broker ya identificado antes (por su MC en el detalle de la carga)
  const learned = !mc && phone ? cache[`${nameKey}|${digits10(phone)}`] : null;
  if (learned && Date.now() - learned.at < CACHE_MS) return learned.value;
  const hit = cache[key];
  if (hit && hit.v === CACHE_VER && Date.now() - hit.at < CACHE_MS && !(hit.value?.ambiguous && phone)) return hit.value;

  const value = await throttled(async () => {
    if (mc) {
      const r = await rtsSearch({ mcNumber: mc });
      if (r.error) return r;
      return r.list.length ? { match: summarize(mainRecord(r.list)) } : { none: true };
    }
    // Por nombre. DAT a veces junta dos nombres ("Dallas & Mavis/Greatwide"): se prueba el
    // nombre completo y luego cada parte.
    const parts = [name, ...String(name).split(/\s*\/\s*/)].map(norm).filter((p, i, a) => p.length >= 3 && a.indexOf(p) === i);
    let best = { none: true };
    for (const target of parts) {
      const res = await byName(target, phone);
      if (res.error || res.match) return res;
      if (res.ambiguous && best.none) best = res;
    }
    return best;
  });

  if (!value.error) {
    cache[key] = { at: Date.now(), v: CACHE_VER, value };
    if (value.match?.mc) cache[`mc:${value.match.mc}`] = { at: Date.now(), v: CACHE_VER, value: { match: value.match } };
    saveCache();
  }
  return value;
}

// El detalle de la carga identificó al broker por MC: se recuerda para su nombre (+ teléfono) en la lista
async function remember({ name, phone, mc }) {
  await loadCache();
  const hit = cache[`mc:${mc}`];
  if (!hit?.value?.match) return;
  const nameKey = `name:${norm(name)}`;
  cache[`${nameKey}|${digits10(phone)}`] = { at: Date.now(), value: hit.value };
  // Lo encontrado por MC en el detalle es exacto: reemplaza lo que se haya adivinado por nombre
  cache[nameKey] = { at: Date.now(), v: CACHE_VER, value: hit.value };
  saveCache();
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === "rts-remember") { remember(msg).then(() => reply({ ok: true })); return true; }
  if (msg?.type !== "rts-lookup") return;
  lookup(msg).then(reply, (e) => reply({ error: String(e?.message || e) }));
  return true; // respuesta asíncrona
});

// Botón ⚙ del email en DAT: abre la configuración de la extensión
// Clic en el ícono de la extensión (barra de Chrome) → configuración
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "open-options") chrome.runtime.openOptionsPage();
});

// Email directo al broker: lo envía la función dat-broker-email de Dispatch Up con la clave del tenant
const DU_EMAIL_API = "https://tejzatzzwivvaznxyqej.supabase.co/functions/v1/dat-broker-email";
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== "broker-email-send") return;
  (async () => {
    // La clave se sincroniza con la cuenta de Chrome (otras computadoras con el mismo perfil la reciben);
    // se mira también la local por si se guardó con una versión anterior.
    const duKey = (await chrome.storage.sync.get("duKey")).duKey || (await chrome.storage.local.get("duKey")).duKey;
    if (!duKey) return { error: "Falta la clave de Dispatch Up: ponla en ⚙ (la misma del asistente de RTS)." };
    const res = await fetch(DU_EMAIL_API, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-assistant-key": duKey },
      body: JSON.stringify(msg.payload || {}),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok ? data : { error: data.error || `HTTP ${res.status}` };
  })().then(reply, (e) => reply({ error: String(e?.message || e) }));
  return true;
});

// Drivers del TMS (nombre, camión y última ubicación GPS) para el perfil de cada pestaña y el
// DH-O real. Se guardan en chrome.storage.local (duDrivers); DAT pide refrescar cada pocos minutos.
const DU_DRIVERS_API = "https://tejzatzzwivvaznxyqej.supabase.co/functions/v1/dat-driver-info";
let driversBusy = false;
async function refreshDrivers() {
  if (driversBusy) return;
  driversBusy = true;
  try {
    const duKey = (await chrome.storage.sync.get("duKey")).duKey || (await chrome.storage.local.get("duKey")).duKey;
    if (!duKey) return;
    const res = await fetch(DU_DRIVERS_API, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-assistant-key": duKey },
      body: JSON.stringify({ action: "drivers" }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data.drivers)) await chrome.storage.local.set({ duDrivers: { at: Date.now(), list: data.drivers } });
  } catch {} finally { driversBusy = false; }
}
chrome.runtime.onMessage.addListener((msg) => { if (msg?.type === "drivers-refresh") refreshDrivers(); });

// DH-O por carretera (1.21.0): millas y tiempo reales desde la ubicación del driver hasta cada pickup
// con la Matrix API de Mapbox (token público del TMS, mismo que usan sus mapas). Perfil normal (sin
// tráfico: el pickup es más tarde). La ubicación se redondea a ~5 mi para reusar la consulta mientras
// el camión se mueve; el pickup a ~0.5 mi. Caché en chrome.storage.session (se borra al cerrar Chrome).
const MAPBOX_TOKEN = "pk.eyJ1IjoiZm1vbnNhbHZlIiwiYSI6ImNtbm5nMDg1ODFzenAycW9kYTRvcXZxdWEifQ.jLMyrT5fQG2yfx16RR_MXA";
const ROAD_TTL = 6 * 3600_000;
const roadKey = (o, d) => `${o[0].toFixed(1)},${o[1].toFixed(1)}>${d[0].toFixed(2)},${d[1].toFixed(2)}`;
let roadCache = null;
async function roadDh({ origin, dests }) {
  if (!roadCache) roadCache = (await chrome.storage.session.get("duRoad")).duRoad || {};
  const now = Date.now();
  const o = [Math.round(origin[0] * 10) / 10, Math.round(origin[1] * 10) / 10];
  const out = {}, need = [];
  for (const d of dests) {
    const k = roadKey(o, d);
    const c = roadCache[k];
    if (c && now - c.at < ROAD_TTL) out[k] = c.v;
    else if (!need.some((n) => roadKey(o, n) === k)) need.push(d);
  }
  for (let s = 0; s < need.length; s += 24) {
    const part = need.slice(s, s + 24);
    const coords = [o, ...part].map(([la, ln]) => `${ln},${la}`).join(";");
    try {
      const res = await fetch(`https://api.mapbox.com/directions-matrix/v1/mapbox/driving/${coords}?sources=0&annotations=duration,distance&access_token=${MAPBOX_TOKEN}`);
      const data = await res.json();
      if (data.code !== "Ok") continue;
      part.forEach((d, i) => {
        const dist = data.distances?.[0]?.[i + 1], dur = data.durations?.[0]?.[i + 1];
        const v = dist != null && dur != null ? { mi: dist * 0.000621371, min: (dur / 60) * 1.12 } : null;
        const k = roadKey(o, d);
        roadCache[k] = { at: now, v };
        out[k] = v;
      });
    } catch {}
  }
  for (const [k, c] of Object.entries(roadCache)) if (now - c.at > ROAD_TTL) delete roadCache[k];
  chrome.storage.session.set({ duRoad: roadCache }).catch(() => {});
  return out;
}
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== "road-dh") return;
  roadDh(msg).then(reply, () => reply({}));
  return true;
});

// Aviso de versión nueva: compara con la que publica el TMS (dispatch-up.com/downloads/extensions.json)
const DU_UPDATE_URL = "https://www.dispatch-up.com/downloads/extensions.json";
const newer = (a, b) => {
  const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
};
// Instalada desde la Chrome Web Store: Chrome la actualiza solo (no hay zip ni carpeta que revisar)
const FROM_STORE = !!chrome.runtime.getManifest().update_url;
async function checkUpdate() {
  if (FROM_STORE) return;
  try {
    const res = await fetch(`${DU_UPDATE_URL}?t=${Date.now()}`, { cache: "no-store" });
    const info = (await res.json())?.dat;
    const current = chrome.runtime.getManifest().version;
    await chrome.storage.local.set({
      duUpdate: info?.version && newer(info.version, current)
        ? { version: info.version, url: new URL(info.url, DU_UPDATE_URL).href, current }
        : null,
    });
  } catch {}
}
chrome.runtime.onStartup.addListener(checkUpdate);
chrome.runtime.onInstalled.addListener(checkUpdate);
chrome.runtime.onMessage.addListener((msg) => { if (msg?.type === "check-update") checkUpdate(); });

// Auto-actualización desde la carpeta (OneDrive / Google Drive): la extensión se carga "descomprimida"
// desde una carpeta en la nube; cuando llegan archivos nuevos (otra versión en manifest.json) se
// recarga sola. Se espera a ver el cambio en dos revisiones seguidas (≥1 min) para no recargar a
// mitad de la sincronización de la carpeta.
let folderSeen = null; // { version, at }
async function checkLocalFolder() {
  if (FROM_STORE) return;
  try {
    const res = await fetch(`${chrome.runtime.getURL("manifest.json")}?t=${Date.now()}`, { cache: "no-store" });
    const disk = (await res.json())?.version;
    const running = chrome.runtime.getManifest().version;
    if (!disk || disk === running) { folderSeen = null; return; }
    if (folderSeen?.version === disk && Date.now() - folderSeen.at >= 55_000) chrome.runtime.reload();
    else if (folderSeen?.version !== disk) folderSeen = { version: disk, at: Date.now() };
  } catch {}
}
chrome.alarms.create("du-folder-update", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "du-folder-update") checkLocalFolder(); });
chrome.runtime.onStartup.addListener(checkLocalFolder);

// ── Mercado al día sin abrir Market Conditions a mano ──
// Cuando DAT está abierto y el dato del mercado tiene más de 4 h, se abre Market Conditions en una
// pestaña de fondo (Flatbed y Van, salida). La propia página carga sus datos, iq-capture/iq-session
// los guardan, y la pestaña se cierra sola. Si DAT iQ pide iniciar sesión, se cierra a los 2 min y
// se avisa en el tooltip de la mano.
const IQ_AUTO_URL = "https://iq.prod.dat.com/market-conditions/conditions/FLATBED~KMA~CURRENT~OUT~~~0/VAN~KMA~CURRENT~OUT~~~0";
const MARKET_MAX_AGE = 4 * 3600 * 1000;
const MARKET_RETRY = 3600 * 1000; // no más de un intento por hora

const marketFresh = (m, since) => ["FLATBED", "VAN"].every((eq) => (m?.[eq]?.OUT?.kma?.at || 0) > since && (m?.[eq]?.OUT?.lt?.at || 0) > since);

let marketBusy = false; // varias pestañas de DAT pueden pedirlo a la vez
async function refreshMarket() {
  if (marketBusy) return;
  marketBusy = true;
  try { await openMarketTab(); } finally { marketBusy = false; }
}
async function openMarketTab() {
  const { duMarket, duMarketAuto = {} } = await chrome.storage.local.get(["duMarket", "duMarketAuto"]);
  if (duMarketAuto.tabId) return; // ya hay una en curso
  if (marketFresh(duMarket, Date.now() - MARKET_MAX_AGE)) return;
  if (duMarketAuto.at && Date.now() - duMarketAuto.at < MARKET_RETRY) return;
  const tab = await chrome.tabs.create({ url: IQ_AUTO_URL, active: false });
  await chrome.storage.local.set({ duMarketAuto: { at: Date.now(), tabId: tab.id, status: "running" } });
  chrome.alarms.create("du-market-timeout", { delayInMinutes: 2 });
}

async function finishMarket(status) {
  const { duMarketAuto = {} } = await chrome.storage.local.get("duMarketAuto");
  if (!duMarketAuto.tabId) return;
  try { await chrome.tabs.remove(duMarketAuto.tabId); } catch {}
  chrome.alarms.clear("du-market-timeout");
  await chrome.storage.local.set({ duMarketAuto: { at: duMarketAuto.at, status } });
}

chrome.runtime.onMessage.addListener((msg) => { if (msg?.type === "market-refresh") refreshMarket(); });
chrome.storage.onChanged.addListener(async (ch, area) => {
  if (area !== "local" || !(ch.duMarket || ch.duKmaShapes)) return;
  const { duMarketAuto = {}, duMarket, duKmaShapes } = await chrome.storage.local.get(["duMarketAuto", "duMarket", "duKmaShapes"]);
  if (!duMarketAuto.tabId) return;
  // Listo cuando llegaron Flatbed y Van (índice + volumen) y las figuras de las zonas
  if (marketFresh(duMarket, duMarketAuto.at - 1) && (duKmaShapes?.at || 0) > duMarketAuto.at - 1) {
    setTimeout(() => finishMarket("ok"), 2000);
  }
});
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "du-market-timeout") finishMarket("timeout"); });
// Si el usuario cierra esa pestaña a mano
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { duMarketAuto = {} } = await chrome.storage.local.get("duMarketAuto");
  if (duMarketAuto.tabId === tabId) await chrome.storage.local.set({ duMarketAuto: { at: duMarketAuto.at, status: "closed" } });
});
