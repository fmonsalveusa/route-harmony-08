// Botón "Next Plan" en DAT: lista de drivers con la ciudad y fecha en que se liberan (Tracking → Next
// Plan del TMS) y un botón que LLENA el formulario de búsqueda de ese driver. Nunca le da a SEARCH:
// eso lo hace el despachador después de revisar. Los datos vienen en duDrivers (plan) de background.js.
(() => {
  const api = globalThis.duTabs; // content.js: pestañas y etiquetas
  if (!api) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (x) => String(x ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const low = (x) => String(x || "").trim().toLowerCase();
  const visible = (e) => e.offsetParent !== null;
  const field = (t) => [...document.querySelectorAll(`[data-test="${t}"]`)].find(visible);
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  let drivers = [], cityMap = {}, hasKey = true, busy = false;

  // DAT abrevia las ciudades (West Kingston → W Kingston, Rocky Mount → Rocky Mt)
  const SHORT = { north: "n", south: "s", east: "e", west: "w", mount: "mt", saint: "st", fort: "ft", springs: "spgs", spring: "spg", junction: "jct", heights: "hts", park: "pk", beach: "bch", lake: "lk", city: "cty" };
  const norm = (c) => low(c).replace(/\(.*?\)/g, "").replace(/[.']/g, "").replace(/[a-z]+/g, (w) => SHORT[w] || w).replace(/\s+/g, " ").replace(/ ,/g, ",").trim();
  const sameCity = (a, b) => norm(a) === norm(b) || (!!cityMap[low(a)] && norm(cityMap[low(a)]) === norm(b));
  const planDate = (p) => (p.date > today() ? p.date : today());
  const mdy = (d) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;

  const tabOf = (d) => api.tabs().find((t) => low(api.labelOf(t)?.name) === low(d.name));
  const originOf = (tab) => (api.textOf(tab) || "").split(" → ")[0];
  const rowsFor = () => drivers.filter((d) => d.plan && !d.plan.paused).map((d) => {
    const tab = tabOf(d), p = d.plan;
    const moved = !!tab && !!p.city && !sameCity(p.city, originOf(tab));
    return { d, p, tab, moved, ready: p.search === "ready" };
  }).sort((a, b) => a.ready - b.ready || planDate(a.p).localeCompare(planDate(b.p)) || a.d.name.localeCompare(b.d.name));

  function toast(text, bad) {
    document.querySelector(".du-np-toast")?.remove();
    const t = document.createElement("div");
    t.className = "du-np-toast" + (bad ? " du-np-bad" : "");
    t.setAttribute("role", "status");
    t.textContent = text;
    document.body.append(t);
    setTimeout(() => t.remove(), bad ? 9000 : 6000);
  }

  // ── Llenar el formulario ──
  function type(el, value) {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function put(name, value) {
    const el = field(name);
    if (!el) return false;
    type(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.blur();
    return true;
  }
  async function until(fn, ms) {
    for (let t = 0; t < ms; t += 100) { const r = fn(); if (r) return r; await sleep(100); }
    return null;
  }
  const options = () => [...document.querySelectorAll("mat-option")].filter(visible);
  // Escribe y elige de la lista de DAT la opción que cumple; si no está, devuelve null
  async function pick(name, text, match) {
    const el = field(name);
    if (!el) return null;
    type(el, text);
    await sleep(600); // DAT filtra con retraso: un clic antes cae en la lista vieja y no cuenta
    const opt = await until(() => options().find(match), 4000);
    if (!opt) return null;
    const label = opt.innerText.trim();
    opt.click();
    await sleep(250);
    return label;
  }
  // El campo Equipment está escondido (solo se ve el resumen) hasta que se le hace clic
  const equipBox = () => [...document.querySelectorAll('[data-test="equipment-type-dropdown"]')].map((e) => e.closest("mat-form-field")).find((b) => b && visible(b));
  async function openEquip() {
    if (!field("equipment-type-dropdown")) equipBox()?.querySelector(".summary-element")?.click();
    return until(() => field("equipment-type-dropdown"), 1500);
  }
  const isSelected = (t) => t.getAttribute("aria-selected") === "true";
  const isNew = (t) => !t.querySelector(".load-details") && /new search/i.test(t.textContent);

  async function fill(row) {
    const { d, p } = row;
    let tab = tabOf(d);
    const fresh = !tab;
    if (tab) {
      api.show(tab);
      tab.click();
      const origin = originOf(tab);
      // Que el formulario que se ve sea el de ESTA pestaña
      const ok = await until(() => isSelected(tab) && norm(field("origin-input")?.value) === norm(origin), 6000);
      if (!ok) throw new Error(`No pude abrir la búsqueda de ${d.name}. Inténtalo otra vez.`);
    } else {
      tab = api.tabs().find((t) => isNew(t) && isSelected(t) && !api.isPending(t) && !field("origin-input")?.value);
      if (!tab) {
        const before = new Set(api.tabs());
        const add = field("new-tab-button");
        if (!add) throw new Error("No encontré el botón + de DAT para abrir una búsqueda nueva.");
        add.click();
        tab = await until(() => api.tabs().find((t) => !before.has(t) && isSelected(t) && isNew(t)), 5000);
        if (!tab) throw new Error("DAT no abrió una búsqueda nueva (¿llegaste al máximo de pestañas?).");
      }
      const ok = await until(() => field("origin-input") && equipBox() && !field("origin-input").value, 5000);
      if (!ok) throw new Error("El formulario nuevo de DAT no cargó. Inténtalo otra vez.");
    }
    await sleep(200);
    const missing = [];
    const date = mdy(planDate(p));
    if (!put("date-picker-start", date) || !put("date-picker-end", date)) missing.push("la fecha");

    // Búsqueda nueva: también camión. En una que ya existe se respeta lo que tiene (equipo, DH, largo, peso)
    if (fresh) {
      const t = d.truck || {};
      const equip = /hot\s*shot/i.test(t.type) ? "Flatbed Hotshot" : /box/i.test(t.type) ? "Straight Box Truck" : "";
      const got = equip && await openEquip() && await pick("equipment-type-dropdown", equip, (o) => new RegExp(`^${equip}(\\s+[A-Z]{1,2})?$`, "i").test(o.innerText.trim().replace(/\s+/g, " ")));
      // Se comprueba que el equipo quedó puesto de verdad
      if (!got || !(await until(() => (equipBox()?.textContent || "").includes(equip), 1500))) missing.push("el equipo");
      if (+t.lengthFt > 0) put("length-input", String(+t.lengthFt)); else missing.push("el largo");
      const prof = (await chrome.storage.sync.get("driverProfiles")).driverProfiles?.[low(d.name)];
      // Más de 15,000 lbs en estos camiones es el GVWR, no la carga útil: mejor vacío que equivocado
      const lbs = +prof?.maxLbs || (+t.maxLbs > 500 && +t.maxLbs <= 15000 ? +t.maxLbs : 0);
      if (lbs) put("weight-input", String(lbs)); else missing.push("el peso");
    }

    // La ciudad va de última: si DAT no la reconoce, queda la lista abierta para escogerla
    const picked = await pick("origin-input", p.city, (o) => sameCity(p.city, o.innerText.trim()));
    if (picked && low(picked) !== low(p.city)) { cityMap[low(p.city)] = picked; chrome.storage.local.set({ duCityMap: cityMap }); }
    api.setPending(tab, d.name);
    if (!picked) toast(`${d.name}: escoge "${p.city}" en la lista de Origin${missing.length ? ` y completa ${missing.join(", ")}` : ""}, y dale a SEARCH.`, true);
    else toast(`${d.name}: ${picked}, ${date.slice(0, 5)}. ${missing.length ? `Falta ${missing.join(", ")}. Complétalo` : "Revisa"} y dale a SEARCH.`, missing.length > 0);
  }

  // ── Lista ──
  const FROM = { load: "entrega", manual: "vacío · ubicación manual", last: "vacío · última carga" };
  function listHtml() {
    if (!hasKey) return `<p class="du-np-empty">Falta la clave de Dispatch Up: ponla en "Configurar email".</p>`;
    const rows = rowsFor();
    if (!rows.length) return `<p class="du-np-empty">Todavía no llega el Next Plan del TMS. Espera unos segundos.</p>`;
    let sep = false;
    return rows.map(({ d, p, tab, moved, ready }) => {
      const head = ready && !sep ? (sep = true, `<div class="du-np-sep">Listos (ya tienen carga)</div>`) : "";
      const when = p.loaded ? `${FROM.load} ${planDate(p).slice(5).replace("-", "/")}` : FROM[p.from] || "vacío";
      const sub = !p.city ? "Sin ciudad: ponle la ubicación manual en Tracking"
        : `${esc(p.city)} · ${when}${moved ? `<br><span class="du-np-old">En DAT: ${esc(originOf(tab))}</span>` : ""}`;
      const btn = !p.city ? "" : `<button data-id="${esc(d.id)}" class="${tab && !moved ? "" : "du-np-go"}">${!tab ? "Nueva" : moved ? "Actualizar" : "✓ Llenar"}</button>`;
      return `${head}<div class="du-hid-item"><span class="du-hid-txt"><b>${esc(d.name)}</b> <small>${esc(d.truck?.type || "")}</small><br>${sub}</span>${btn}</div>`;
    }).join("");
  }
  function open(anchor) {
    document.querySelector(".du-pop")?.remove();
    try { chrome.runtime.sendMessage({ type: "drivers-refresh" }); } catch {}
    const pop = document.createElement("div");
    pop.className = "du-pop du-np-pop";
    pop.innerHTML = `<div style="font-weight:600">Next Plan</div><div class="du-np-hint">Llena la búsqueda del driver; tú revisas y le das a SEARCH.</div><div class="du-np-list">${listHtml()}</div>`;
    const close = () => { pop.remove(); document.removeEventListener("mousedown", outside, true); };
    const outside = (e) => { if (!pop.contains(e.target) && !e.target.closest?.(".du-np")) close(); };
    pop.addEventListener("click", async (e) => {
      const id = e.target.closest("button[data-id]")?.dataset.id;
      const row = id && rowsFor().find((r) => String(r.d.id) === id);
      if (!row || busy) return;
      busy = true;
      close();
      try { await fill(row); } catch (err) { toast(err.message, true); } finally { busy = false; }
    });
    const rc = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(rc.left, window.innerWidth - 360))}px`;
    pop.style.top = `${rc.bottom + 6}px`;
    document.body.append(pop);
    document.addEventListener("mousedown", outside, true);
  }

  function paint() {
    // Cuántas búsquedas abiertas quedaron en otra ciudad que la del plan (sin contar listos ni ocultas)
    const n = rowsFor().filter((r) => r.moved && !r.ready && !api.labelOf(r.tab)?.hidden).length;
    for (const bar of document.querySelectorAll(".search-filters")) {
      const cfg = bar.querySelector(":scope > .du-cfg");
      if (!cfg) continue;
      let b = bar.querySelector(":scope > .du-np");
      if (!b) {
        b = document.createElement("button");
        b.type = "button";
        b.className = "du-np";
        b.addEventListener("click", (e) => {
          e.preventDefault(); e.stopPropagation();
          const was = document.querySelector(".du-np-pop");
          if (was) was.remove(); else open(b);
        });
        (bar.querySelector(":scope > .du-hidden-tabs") || bar.querySelector(":scope > .du-mkt-status") || cfg).before(b);
      }
      const text = n ? `Next Plan (${n})` : "Next Plan";
      if (b.textContent !== text) b.textContent = text;
      const title = n ? `${n} búsqueda(s) están en otra ciudad que la del Next Plan` : "Dónde y cuándo se libera cada driver";
      if (b.title !== title) b.title = title;
    }
  }

  async function load() {
    const l = await chrome.storage.local.get(["duDrivers", "duCityMap", "duKey"]);
    drivers = l.duDrivers?.list || [];
    cityMap = l.duCityMap || {};
    hasKey = !!((await chrome.storage.sync.get("duKey")).duKey || l.duKey);
    paint();
    const list = document.querySelector(".du-np-pop .du-np-list");
    if (list) list.innerHTML = listHtml();
  }
  chrome.storage.onChanged.addListener((c) => { if (c.duDrivers || c.duKey || c.labels) load(); });
  load();
  let pending = false;
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; try { paint(); } catch {} }, 300);
  }).observe(document.body, { childList: true, subtree: true });
})();
