// Botón "Next Plan" en DAT: lista de drivers con la ciudad y fecha en que se liberan (Tracking → Next
// Plan del TMS) y un botón que LLENA el formulario de búsqueda de ese driver. Nunca le da a SEARCH:
// eso lo hace el despachador después de revisar. Con varios marcados (checkbox) se llenan en fila:
// al darle a SEARCH en uno, pasa solo al siguiente. Los datos vienen en duDrivers (plan) de background.js.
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
  const picked = new Set(); // ids marcados en la lista
  let queue = null; // fila en curso: { ids, i, next }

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
    const city = await pick("origin-input", p.city, (o) => sameCity(p.city, o.innerText.trim()));
    if (city && low(city) !== low(p.city)) { cityMap[low(p.city)] = city; chrome.storage.local.set({ duCityMap: cityMap }); }
    api.setPending(tab, d.name);
    const lack = missing.join(", ");
    return city
      ? { tab, bad: missing.length > 0, text: `${d.name}: ${city}, ${date.slice(0, 5)}. ${lack ? `Falta ${lack}. Complétalo` : "Revisa"} y dale a SEARCH.` }
      : { tab, bad: true, text: `${d.name}: escoge "${p.city}" en la lista de Origin${lack ? ` y completa ${lack}` : ""}, y dale a SEARCH.` };
  }
  async function fillOne(row) {
    busy = true;
    try { const r = await fill(row); toast(r.text, r.bad); } catch (err) { toast(err.message, true); } finally { busy = false; }
  }

  // ── Varios drivers en fila ──
  const rowOf = (id) => rowsFor().find((r) => String(r.d.id) === id);
  function bar(q, text, bad) {
    let el = document.querySelector(".du-np-bar");
    if (!el) {
      el = document.createElement("div");
      el.className = "du-np-bar";
      el.setAttribute("role", "status");
      el.innerHTML = `<b></b><span></span><button data-do="next">Siguiente</button><button data-do="stop">Terminar</button>`;
      el.addEventListener("click", (e) => {
        const what = e.target.closest("button")?.dataset.do;
        if (what === "stop") stopQueue(); else if (what === "next" && queue) queue.next = true;
      });
      document.body.append(el);
    }
    el.classList.toggle("du-np-bad", !!bad);
    el.querySelector("b").textContent = `${q.i + 1} de ${q.ids.length}`;
    el.querySelector("span").textContent = text;
    el.querySelector('[data-do="next"]').hidden = q.i + 1 >= q.ids.length;
  }
  function stopQueue() { queue = null; document.querySelector(".du-np-bar")?.remove(); }

  // Espera a que el despachador le dé a SEARCH en esa pestaña (o a "Siguiente"). true = la buscó
  async function searched(q, tab, before) {
    let clickAt = 0;
    const onClick = (e) => {
      if (!e.target.closest?.('[data-test="search-button"]') || !isSelected(tab)) return;
      // Misma ciudad (solo cambió la fecha): el texto de la pestaña no cambia, vale el clic
      if (before && norm(before.split(" → ")[0]) === norm(field("origin-input")?.value)) clickAt = Date.now();
    };
    document.addEventListener("click", onClick, true);
    try {
      while (queue === q && !q.next && tab.isConnected) {
        const now = api.textOf(tab);
        if ((now && now !== before) || clickAt) { await sleep(1500); return true; } // deja que DAT cargue
        await sleep(200);
      }
      return false;
    } finally { document.removeEventListener("click", onClick, true); }
  }
  async function runQueue(ids) {
    const q = queue = { ids, i: 0, next: false };
    let done = 0;
    for (; q.i < ids.length; q.i++) {
      q.next = false;
      const row = rowOf(ids[q.i]);
      if (!row?.p.city) continue;
      const before = row.tab ? api.textOf(row.tab) : null;
      bar(q, `Llenando ${row.d.name}…`);
      let r;
      busy = true;
      try { r = await fill(row); } catch (err) { r = { bad: true, text: err.message }; } finally { busy = false; }
      if (queue !== q) return;
      bar(q, r.text, r.bad);
      if (r.tab) { if (await searched(q, r.tab, before)) done++; }
      else while (queue === q && !q.next && q.i + 1 < ids.length) await sleep(200); // falló: "Siguiente" o "Terminar"
      if (queue !== q) return;
      if (!r.tab && q.i + 1 >= ids.length) { stopQueue(); toast(r.text, true); return; }
    }
    stopQueue();
    toast(`Next Plan: ${done} de ${ids.length} búsqueda(s) actualizadas.`, done < ids.length);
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
      const id = esc(d.id);
      return `${head}<div class="du-hid-item"><input type="checkbox" id="du-np-${id}" data-pick="${id}" aria-label="Marcar a ${esc(d.name)}"${p.city ? "" : " disabled"}${p.city && picked.has(String(d.id)) ? " checked" : ""}><label class="du-hid-txt" for="du-np-${id}"><b>${esc(d.name)}</b> <small>${esc(d.truck?.type || "")}</small><br>${sub}</label>${btn}</div>`;
    }).join("");
  }
  const movedIds = () => rowsFor().filter((r) => r.moved && !r.ready && !api.labelOf(r.tab)?.hidden).map((r) => String(r.d.id));
  const pickedIds = () => rowsFor().filter((r) => r.p.city && picked.has(String(r.d.id))).map((r) => String(r.d.id));
  function paintPicks(pop) {
    const moved = movedIds(), n = pickedIds().length;
    const all = pop.querySelector('[data-do="moved"]'), go = pop.querySelector('[data-do="go"]');
    all.hidden = !moved.length;
    all.textContent = moved.length && moved.every((id) => picked.has(id)) ? "Quitar marcas" : `Marcar los que cambiaron (${moved.length})`;
    go.disabled = !n;
    go.textContent = n ? `Actualizar marcados (${n})` : "Marca los drivers a actualizar";
  }
  function open(anchor) {
    picked.clear();
    document.querySelector(".du-pop")?.remove();
    try { chrome.runtime.sendMessage({ type: "drivers-refresh" }); } catch {}
    const pop = document.createElement("div");
    pop.className = "du-pop du-np-pop";
    pop.innerHTML = `<div style="font-weight:600">Next Plan</div><div class="du-np-hint">Llena la búsqueda del driver; tú revisas y le das a SEARCH. Con varios marcados, al darle a SEARCH pasa solo al siguiente.</div><button data-do="moved"></button><div class="du-np-list">${listHtml()}</div><button data-do="go" class="du-np-go"></button>`;
    paintPicks(pop);
    pop.addEventListener("change", (e) => {
      const id = e.target.dataset?.pick;
      if (!id) return;
      if (e.target.checked) picked.add(id); else picked.delete(id);
      paintPicks(pop);
    });
    const close = () => { pop.remove(); document.removeEventListener("mousedown", outside, true); };
    const outside = (e) => { if (!pop.contains(e.target) && !e.target.closest?.(".du-np")) close(); };
    pop.addEventListener("click", async (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.do === "moved") {
        const ids = movedIds(), off = ids.every((id) => picked.has(id));
        if (off) picked.clear(); else ids.forEach((id) => picked.add(id));
        pop.querySelector(".du-np-list").innerHTML = listHtml();
        return paintPicks(pop);
      }
      if (busy) return toast("Espera a que termine de llenar la búsqueda actual.", true);
      const ids = b.dataset.do === "go" ? pickedIds() : [b.dataset.id];
      const row = rowOf(ids[0]);
      if (!row) return;
      close();
      stopQueue();
      if (ids.length > 1) await runQueue(ids); else await fillOne(row);
    });
    const rc = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(rc.left, window.innerWidth - 360))}px`;
    pop.style.top = `${rc.bottom + 6}px`;
    document.body.append(pop);
    document.addEventListener("mousedown", outside, true);
  }

  function paint() {
    // Cuántas búsquedas abiertas quedaron en otra ciudad que la del plan (sin contar listos ni ocultas)
    const n = movedIds().length;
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
    if (list) { list.innerHTML = listHtml(); paintPicks(list.closest(".du-np-pop")); }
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
