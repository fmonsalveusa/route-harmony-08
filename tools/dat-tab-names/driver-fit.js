// Perfil del driver de la pestaña activa + DH-O real desde su GPS, en la lista de cargas de DAT.
//  • Cargas que no le sirven (más peso que su máximo, destino en un estado que no va, $/milla con DH
//    bajo su mínimo) se ven apagadas con ✕ (el tooltip dice por qué); las que cumplen todo, con ✓ verde.
//  • 📍 en la columna DH-O: millas por carretera desde la última ubicación GPS del driver (app de
//    Dispatch Up) hasta el pickup. Desde 1.21.0 son millas reales de Mapbox (background.js, "road-dh");
//    mientras llegan, o si fallan, se usa línea recta × 1.2 (con "≈"). Si la ubicación es reciente,
//    el $/milla usa ese DH.
// El perfil se edita en la etiqueta del driver de cada pestaña (content.js). Solo pinta: no toca DAT.
(() => {
  const ROAD = 1.2; // línea recta → carretera (aprox., solo mientras llega la distancia real)
  const road = new Map(); // clave (ubicación ~5 mi > pickup) → { mi, min } | null
  const roadAsked = new Set();
  let roadBusy = false;
  const roadKey = (o, d) => `${o[0].toFixed(1)},${o[1].toFixed(1)}>${d[0].toFixed(2)},${d[1].toFixed(2)}`;
  const hm = (min) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h} h ${m} min` : `${m} min`; };
  function askRoad(origin, dests) {
    if (roadBusy || !dests.length) return;
    roadBusy = true;
    dests.forEach((d) => roadAsked.add(roadKey(origin, d)));
    try {
      chrome.runtime.sendMessage({ type: "road-dh", origin, dests }, (res) => {
        roadBusy = false;
        if (chrome.runtime.lastError || !res) return;
        for (const [k, v] of Object.entries(res)) road.set(k, v);
        schedule();
      });
    } catch { roadBusy = false; }
  }
  const FRESH_H = 12; // ubicación más vieja que esto no se usa para el cálculo
  const postings = new Map();
  let profiles = {}, drivers = [];

  window.addEventListener("message", (e) => {
    if (e.source !== window || !Array.isArray(e.data?.__duDatPostings)) return;
    for (const p of e.data.__duDatPostings) if (p.postingId) postings.set(p.postingId, p);
    schedule();
  });
  window.postMessage({ __duDatRequest: true }, location.origin);

  const profKey = (name) => String(name || "").trim().toLowerCase();
  const activeDriver = () => {
    const tab = document.querySelector('[role="tab"][aria-selected="true"], [role="tab"].mat-tab-label-active');
    return (tab?.querySelector(".du-chip:not(.du-empty)")?.textContent || "").trim();
  };
  const digits = (x) => +((String(x || "").match(/[\d,]+/)?.[0] || "").replace(/,/g, "")) || 0;
  const miles = (a, b) => {
    const R = 3958.8, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const ago = (ms) => {
    const m = Math.round(ms / 60000);
    return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} días`;
  };
  const money = (n) => `$${n.toFixed(2)}`;

  function setText(el, text) { if (el.textContent !== text) el.textContent = text; }
  function setAttr(el, k, v) { if (el.getAttribute(k) !== v) el.setAttribute(k, v); }
  function setClass(el, cls, on) { if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on); }

  function paint() {
    const name = activeDriver();
    const prof = profiles[profKey(name)] || null;
    const drv = name ? drivers.find((d) => profKey(d.name) === profKey(name)) : null;
    const loc = drv?.loc;
    const ageMs = loc ? Date.now() - Date.parse(loc.at) : Infinity;
    const fresh = ageMs < FRESH_H * 3600_000;
    const origin = loc ? [Math.round(loc.lat * 10) / 10, Math.round(loc.lng * 10) / 10] : null;
    const toAsk = [];

    for (const row of document.querySelectorAll("dat-result-row")) {
      const pid = row.querySelector("[posting-id]")?.getAttribute("posting-id") || "";
      const info = postings.get(pid) || {};
      const cell = (t) => row.querySelector(`[data-test="${t}"]`);

      // 📍 DH-O real desde el GPS
      const dhoCell = cell("load-dho-cell");
      let gpsDh = null;
      let chip = dhoCell?.querySelector(":scope > .du-gpsdh");
      if (dhoCell && loc && info.originLat != null && info.originLng != null) {
        const dest = [+info.originLat, +info.originLng];
        const k = roadKey(origin, dest);
        const r = road.get(k);
        if (!road.has(k) && !roadAsked.has(k)) toAsk.push(dest);
        // Muy cerca (<5 mi): la ubicación redondeada no sirve; línea recta × 1.2
        const straight = miles({ lat: loc.lat, lng: loc.lng }, { lat: info.originLat, lng: info.originLng });
        const real = r && straight >= 5;
        gpsDh = Math.round(real ? r.mi : straight * ROAD);
        if (!chip) { chip = document.createElement("span"); chip.className = "du-gpsdh"; dhoCell.append(chip); }
        setText(chip, `📍${real ? "" : "≈"}${gpsDh}`);
        setClass(chip, "du-old", !fresh);
        setAttr(chip, "title", (real
          ? `DH-O real: ${gpsDh} mi por carretera (~${hm(r.min)} manejando) desde donde está ${drv.name}`
          : `DH-O ≈ ${gpsDh} mi (aprox., línea recta × 1.2) desde donde está ${drv.name}`) +
          `${drv.truck?.unit ? ` (unidad ${drv.truck.unit})` : ""}. Ubicación GPS de hace ${ago(ageMs)}` +
          `${fresh ? "." : " — vieja, no se usa para el $/milla."}`);
      } else if (chip) chip.remove();

      // Perfil: ✕ / ✓
      const originCell = cell("load-origin-cell");
      let badge = originCell?.querySelector(":scope > .du-fit");
      const why = [];
      let rpmTxt = "";
      if (prof) {
        const weight = +info.weight || digits(cell("load-weight-cell")?.textContent);
        if (prof.maxLbs && weight > prof.maxLbs) why.push(`Pesa ${weight.toLocaleString("en-US")} lbs (máx. ${prof.maxLbs.toLocaleString("en-US")})`);
        const destState = info.destState || (cell("load-destination-cell")?.textContent || "").match(/,\s*([A-Z]{2})\b/)?.[1] || "";
        if (prof.avoid?.length && destState && prof.avoid.includes(destState)) why.push(`Destino ${destState}: no va a ese estado`);
        const rate = +info.rate || digits((cell("load-rate-cell")?.textContent || "").match(/\$[\d,]+/)?.[0]);
        const trip = +info.miles || digits(cell("load-trip-cell")?.textContent);
        const dh = gpsDh != null && fresh ? gpsDh : info.dho != null ? +info.dho : digits(dhoCell?.textContent);
        if (prof.minRpm && rate && trip) {
          const rpm = rate / (trip + (dh || 0));
          rpmTxt = `${money(rpm)}/mi con ${dh || 0} mi de DH${gpsDh != null && fresh ? " (GPS)" : ""}`;
          if (rpm < prof.minRpm) why.push(`${rpmTxt} (mín. ${money(prof.minRpm)})`);
        }
      }
      const state = !prof ? "" : why.length ? "bad" : rpmTxt ? "good" : "";
      setClass(row, "du-fit-bad", state === "bad");
      setClass(row, "du-fit-good", state === "good");
      if (state && originCell) {
        if (!badge) { badge = document.createElement("span"); badge.className = "du-fit"; originCell.prepend(badge); }
        setText(badge, state === "bad" ? "✕" : "✓");
        setClass(badge, "du-fit-x", state === "bad");
        setAttr(badge, "title", state === "bad" ? `No le sirve a ${name}:\n• ${why.join("\n• ")}` : `Le sirve a ${name}: ${rpmTxt}`);
      } else if (badge) badge.remove();
    }
    if (origin && toAsk.length) askRoad(origin, toAsk.slice(0, 72));
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; try { paint(); } catch {} });
  }

  const refresh = () => { try { if (chrome.runtime?.id && !document.hidden) chrome.runtime.sendMessage({ type: "drivers-refresh" }); } catch {} };
  chrome.storage.sync.get("driverProfiles", (d) => { profiles = d.driverProfiles || {}; schedule(); });
  chrome.storage.local.get("duDrivers", (d) => { drivers = d.duDrivers?.list || []; schedule(); });
  chrome.storage.onChanged.addListener((ch) => {
    if (ch.driverProfiles) profiles = ch.driverProfiles.newValue || {};
    if (ch.duDrivers) drivers = ch.duDrivers.newValue?.list || [];
    if (ch.driverProfiles || ch.duDrivers || ch.labels) schedule();
  });
  refresh();
  setInterval(refresh, 5 * 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  new MutationObserver((muts) => {
    // Ignora los cambios que hace este mismo script
    if (muts.every((m) => [...m.addedNodes, ...m.removedNodes].every((n) => n.classList?.contains("du-gpsdh") || n.classList?.contains("du-fit") || n.nodeType === 3 && n.parentElement?.matches?.(".du-gpsdh,.du-fit")) && m.type === "childList" && (m.addedNodes.length || m.removedNodes.length))) return;
    schedule();
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-selected", "class"] });
})();
