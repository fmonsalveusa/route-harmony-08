// Nombre del driver en cada pestaña de búsqueda de DAT One.
// Solo agrega una etiqueta en la pantalla: no toca la cuenta ni las búsquedas de DAT.
// La etiqueta se guarda por búsqueda (origen + destino) en el almacenamiento de la extensión;
// si se cambia el origen de una pestaña, la etiqueta la sigue por su posición.
(() => {
  const COLORS = ["#2563eb", "#16a34a", "#dc2626", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#4b5563"];
  let labels = {}; // key -> { name, color, index }

  const textOf = (tab) => {
    // Texto de la búsqueda sin nuestra etiqueta
    const lines = [...tab.querySelectorAll(".load-details > div:not(.du-row)")].map((d) =>
      [...d.childNodes].filter((n) => !n.classList?.contains("du-chip")).map((n) => n.textContent || "").join("").replace(/\s+/g, " ").trim());
    return lines.length ? lines.join(" → ") : null;
  };
  const tabs = () => [...document.querySelectorAll('[role="tab"].mat-tab-label')];
  // Clave de cada pestaña. Si dos pestañas tienen la misma búsqueda (mismo origen y destino), la
  // segunda lleva "#2", la tercera "#3"…: así cada una tiene su propio driver. Antes compartían la
  // etiqueta y su posición saltaba de una a otra sin parar (la pestaña quedaba parpadeando).
  const keyOf = (tab) => {
    const text = textOf(tab);
    if (!text) return null;
    let n = 0;
    for (const t of tabs()) {
      if (textOf(t) === text) n++;
      if (t === tab) break;
    }
    return n > 1 ? `${text} #${n}` : text;
  };
  const save = () => { try { chrome.storage.local.set({ labels }); } catch {} };

  // Pestaña sin etiqueta en la misma posición que una etiqueta cuya búsqueda ya no existe: se movió el origen
  function migrate() {
    const list = tabs();
    const present = new Set(list.map(keyOf).filter(Boolean));
    let changed = false;
    list.forEach((tab, index) => {
      const key = keyOf(tab);
      if (!key || labels[key]) return;
      const orphan = Object.keys(labels).find((k) => !present.has(k) && labels[k].index === index);
      if (orphan) { labels[key] = { ...labels[orphan] }; delete labels[orphan]; changed = true; }
    });
    list.forEach((tab, index) => {
      const key = keyOf(tab);
      if (key && labels[key] && labels[key].index !== index) { labels[key].index = index; changed = true; }
    });
    if (changed) save();
  }

  // Búsquedas que llenó next-plan.js: al darle a SEARCH cambia la ciudad de la pestaña y la etiqueta
  // del driver se queda en ELLA. Las demás conservan la suya aunque ahora compartan ciudad (#2, #3…).
  const pendingTabs = new Map(); // tab → { name, color, from: clave al llenar, owners: [[tab, label]] }
  function applyPending() {
    for (const [tab, p] of pendingTabs) {
      if (!tab.isConnected) { pendingTabs.delete(tab); continue; }
      const key = keyOf(tab);
      if (!key || key === p.from) continue;
      pendingTabs.delete(tab);
      const owners = p.owners.filter(([t]) => t !== tab && t.isConnected);
      for (const [, , old] of p.owners) delete labels[old];
      const list = tabs();
      for (const [t, label] of owners) { const k = keyOf(t); if (k) labels[k] = { ...label, index: list.indexOf(t) }; }
      labels[key] = { name: p.name, color: p.color, index: list.indexOf(tab) };
      save();
    }
  }
  globalThis.duTabs = {
    tabs, textOf,
    labelOf: (tab) => labels[keyOf(tab)],
    show: (tab) => { const k = keyOf(tab); if (labels[k]?.hidden) setHidden(k, false); },
    isPending: (tab) => pendingTabs.has(tab),
    setPending: (tab, name) => {
      const from = keyOf(tab);
      const color = labels[from]?.color || COLORS.find((c) => !Object.values(labels).some((l) => l.color === c)) || COLORS[Object.keys(labels).length % COLORS.length];
      const owners = tabs().map((t) => [t, labels[keyOf(t)], keyOf(t)]).filter(([, l]) => l);
      pendingTabs.set(tab, { name, color, from, owners });
    },
  };

  function render() {
    applyPending();
    migrate();
    tabs().forEach((tab) => {
      const key = keyOf(tab);
      // Fila propia arriba de la ciudad de origen
      const details = tab.querySelector(".load-details");
      if (!key || !details) return;
      let row = details.querySelector(":scope > .du-row");
      if (!row) {
        row = document.createElement("div");
        row.className = "du-row";
        details.prepend(row);
      }
      let chip = row.querySelector(".du-chip");
      if (!chip) {
        tab.querySelectorAll(".du-chip").forEach((c) => c.remove());
        chip = document.createElement("span");
        chip.className = "du-chip";
        chip.addEventListener("click", (e) => { e.stopPropagation(); e.preventDefault(); openEditor(tab, chip); }, true);
        row.appendChild(chip);
      }
      const label = labels[key];
      const text = label ? label.name : "+ driver";
      if (chip.textContent !== text) chip.textContent = text;
      chip.classList.toggle("du-empty", !label);
      chip.style.background = label ? label.color : "";
      chip.title = label ? `Driver: ${label.name} (clic para cambiar)` : "Ponle el nombre del driver a esta búsqueda";
      // Ojo tachado: ocultar la pestaña (el driver ya tiene carga). Se recupera en "Ocultas (N)".
      let hide = row.querySelector(".du-hide");
      if (label && !hide) {
        hide = document.createElement("span");
        hide.className = "du-hide";
        hide.textContent = "OCULTAR";
        hide.addEventListener("click", (e) => { e.stopPropagation(); e.preventDefault(); setHidden(keyOf(tab), true); }, true);
        row.appendChild(hide);
      } else if (!label && hide) hide.remove();
      if (hide && label) hide.title = `${label.name} ya tiene carga: ocultar esta pestaña (vuelve con "Ocultas")`;
      const hidden = !!label?.hidden;
      if (tab.classList.contains("du-tab-hidden") !== hidden) tab.classList.toggle("du-tab-hidden", hidden);
    });
    // Si la pestaña que se ve quedó oculta, se pasa a la primera visible
    const sel = tabs().find((t) => t.getAttribute("aria-selected") === "true");
    if (sel?.classList.contains("du-tab-hidden")) tabs().find((t) => !t.classList.contains("du-tab-hidden"))?.click();
    renderHiddenPill();
  }


  function setHidden(key, hidden) {
    if (!key || !labels[key]) return;
    if (hidden) labels[key].hidden = true; else delete labels[key].hidden;
    save(); render();
  }

  // Botón "Ocultas (N)" al lado del indicador de mercado: lista las pestañas ocultas para volver a mostrarlas
  function renderHiddenPill() {
    const hiddenTabs = tabs().filter((t) => t.classList.contains("du-tab-hidden"));
    for (const bar of document.querySelectorAll(".search-filters")) {
      const cfg = bar.querySelector(":scope > .du-cfg");
      let pill = bar.querySelector(":scope > .du-hidden-tabs");
      if (!hiddenTabs.length || !cfg) { pill?.remove(); continue; }
      if (!pill) {
        pill = document.createElement("button");
        pill.type = "button";
        pill.className = "du-hidden-tabs";
        pill.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); openHiddenList(pill); });
        (bar.querySelector(":scope > .du-mkt-status") || cfg).before(pill);
      }
      const text = `Ocultas (${hiddenTabs.length})`;
      if (pill.textContent !== text) pill.textContent = text;
      pill.title = "Pestañas de drivers que ya tienen carga. Clic para volver a mostrarlas";
    }
  }

  function openHiddenList(anchor) {
    document.querySelector(".du-pop")?.remove();
    const items = tabs().filter((t) => t.classList.contains("du-tab-hidden")).map((t) => ({ tab: t, key: keyOf(t) })).filter((x) => x.key && labels[x.key]);
    const pop = document.createElement("div");
    pop.className = "du-pop du-hidden-pop";
    pop.innerHTML = `<div style="font-weight:600;margin-bottom:6px">Pestañas ocultas</div>` +
      items.map((x, i) => `<div class="du-hid-item"><span class="du-hid-dot" style="background:${escA(labels[x.key].color)}"></span>` +
        `<span class="du-hid-txt"><b>${escA(labels[x.key].name)}</b><br><small>${escA(x.key)}</small></span>` +
        `<button data-i="${i}">Mostrar</button></div>`).join("") +
      `<div class="du-actions"><button class="du-all">Mostrar todas</button><button class="du-cancel">Cerrar</button></div>`;
    const close = () => { pop.remove(); document.removeEventListener("mousedown", outside, true); };
    const outside = (e) => { if (!pop.contains(e.target)) close(); };
    pop.querySelectorAll("button[data-i]").forEach((b) => b.addEventListener("click", () => {
      const x = items[+b.dataset.i];
      setHidden(x.key, false);
      close();
      x.tab.click(); // se abre la pestaña que se volvió a mostrar
    }));
    pop.querySelector(".du-all").addEventListener("click", () => { for (const x of items) delete labels[x.key].hidden; save(); render(); close(); });
    pop.querySelector(".du-cancel").addEventListener("click", close);
    const rc = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(rc.left, window.innerWidth - 300))}px`;
    pop.style.top = `${rc.bottom + 6}px`;
    document.body.appendChild(pop);
    setTimeout(() => document.addEventListener("mousedown", outside, true), 0);
  }

  // Perfil de cada driver (compartido entre pestañas y computadoras con el mismo usuario de Chrome):
  // { [nombre en minúsculas]: { maxLbs, minRpm, avoid: ["NY", …] } }. Lo usa driver-fit.js.
  const profKey = (name) => String(name || "").trim().toLowerCase();
  const escA = (x) => String(x).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

  async function openEditor(tab, chip) {
    document.querySelector(".du-pop")?.remove();
    const key = keyOf(tab);
    if (!key) return;
    const current = labels[key];
    let profiles = {}, tms = [];
    try {
      profiles = (await chrome.storage.sync.get("driverProfiles")).driverProfiles || {};
      tms = (await chrome.storage.local.get("duDrivers")).duDrivers?.list || [];
      chrome.runtime.sendMessage({ type: "drivers-refresh" });
    } catch {}
    const names = [...new Set([...tms.map((d) => d.name), ...Object.values(labels).map((l) => l.name)].filter(Boolean))].sort();
    let color = current?.color || COLORS[Object.keys(labels).length % COLORS.length];

    const pop = document.createElement("div");
    pop.className = "du-pop";
    pop.innerHTML = `
      <div style="font-weight:600;margin-bottom:6px">Driver de esta búsqueda</div>
      <input class="du-name" list="du-names" placeholder="Nombre del driver">
      <datalist id="du-names">${names.map((n) => `<option value="${escA(n)}">`).join("")}</datalist>
      <div class="du-colors">${COLORS.map((c) => `<span class="du-color" data-c="${c}" style="background:${c}"></span>`).join("")}</div>
      <div class="du-prof">
        <div class="du-prof-t">Perfil del driver <span>(marca con ✕ las cargas que no le sirven)</span></div>
        <label>Peso máx. (lbs)<input class="du-w" inputmode="numeric"></label>
        <label>Mín. $/milla con DH<input class="du-r" inputmode="decimal" placeholder="ej. 1.80"></label>
        <label>No va a (estados)<input class="du-s" placeholder="ej. NY, NJ, FL"></label>
        <div class="du-gps"></div>
      </div>
      <div class="du-actions">
        ${current ? '<button class="du-clear">Quitar</button>' : ""}
        <button class="du-cancel">Cancelar</button>
        <button class="du-save">Guardar</button>
      </div>`;
    const input = pop.querySelector(".du-name");
    const w = pop.querySelector(".du-w"), r = pop.querySelector(".du-r"), st = pop.querySelector(".du-s"), gps = pop.querySelector(".du-gps");
    input.value = current?.name || "";
    // Al escribir/elegir el nombre se carga el perfil guardado de ese driver y su camión del TMS
    const fill = () => {
      const name = input.value.trim();
      const p = profiles[profKey(name)] || {};
      const d = tms.find((x) => profKey(x.name) === profKey(name));
      const truckLbs = d?.truck?.maxLbs > 500 ? d.truck.maxLbs : "";
      w.value = p.maxLbs || "";
      w.placeholder = truckLbs ? `${truckLbs} (camión)` : "ej. 10000";
      r.value = p.minRpm || "";
      st.value = (p.avoid || []).join(", ");
      gps.textContent = !name ? "" : !d ? "⚠ No está en el TMS con ese nombre: sin GPS." :
        d.loc ? `📍 GPS del TMS: ${d.truck?.unit ? `unidad ${d.truck.unit}, ` : ""}ubicación de ${new Date(d.loc.at).toLocaleString("en-US", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}` :
        "Sin ubicación GPS en el TMS (la app del driver no la ha enviado).";
    };
    input.addEventListener("input", fill);
    fill();
    const paint = () => pop.querySelectorAll(".du-color").forEach((s) => s.classList.toggle("du-on", s.dataset.c === color));
    pop.querySelectorAll(".du-color").forEach((s) => s.addEventListener("click", () => { color = s.dataset.c; paint(); }));
    paint();

    const close = () => { pop.remove(); document.removeEventListener("mousedown", outside, true); };
    const outside = (e) => { if (!pop.contains(e.target)) close(); };
    const commit = async () => {
      // Si coincide con un driver del TMS, se guarda con su nombre exacto (para el GPS)
      const typed = input.value.trim();
      const name = tms.find((x) => profKey(x.name) === profKey(typed))?.name || typed;
      if (name) {
        labels[key] = { name, color, index: tabs().indexOf(tab) };
        const prof = {
          maxLbs: +String(w.value).replace(/[^\d]/g, "") || undefined,
          minRpm: +String(r.value).replace(/[^\d.]/g, "") || undefined,
          avoid: [...new Set(String(st.value).toUpperCase().match(/\b[A-Z]{2}\b/g) || [])],
        };
        if (prof.maxLbs || prof.minRpm || prof.avoid.length) profiles[profKey(name)] = prof;
        else delete profiles[profKey(name)];
        try { await chrome.storage.sync.set({ driverProfiles: profiles }); } catch {}
      } else delete labels[key];
      save(); render(); close();
    };
    pop.querySelector(".du-save").addEventListener("click", commit);
    pop.querySelector(".du-cancel").addEventListener("click", close);
    pop.querySelector(".du-clear")?.addEventListener("click", () => { delete labels[key]; save(); render(); close(); });
    pop.addEventListener("keydown", (e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") close(); e.stopPropagation(); });

    const rc = chip.getBoundingClientRect();
    pop.style.left = `${Math.min(rc.left, window.innerWidth - 280)}px`;
    pop.style.top = `${rc.bottom + 6}px`;
    document.body.appendChild(pop);
    setTimeout(() => document.addEventListener("mousedown", outside, true), 0);
    input.focus();
    input.select();
  }

  chrome.storage.local.get("labels", (data) => {
    labels = data.labels || {};
    render();
    // DAT redibuja las pestañas al buscar o cambiar de pestaña: se vuelve a poner la etiqueta
    let pending = false;
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; render(); });
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.labels) { labels = changes.labels.newValue || {}; render(); }
  });
})();

// Llamar con Google Voice: los teléfonos de DAT (links tel:) se abren en Google Voice
// con el número listo para marcar, siempre en la misma pestaña de Voice.
(() => {
  document.addEventListener("click", (e) => {
    const link = e.composedPath().find((el) => el.tagName === "A" && (el.getAttribute("href") || "").startsWith("tel:"));
    if (!link) return;
    let digits = link.getAttribute("href").slice(4).split(/[;,?]/)[0].replace(/\D/g, "");
    if (digits.length === 10) digits = "1" + digits;
    if (digits.length < 11) return;
    e.preventDefault();
    e.stopPropagation();
    try { chrome.runtime.sendMessage({ type: "voice-call", url: `https://voice.google.com/u/0/calls?a=nc,%2B${digits}` }); }
    catch { alert("La extensión se actualizó: recarga DAT (F5) para llamar."); }
  }, true);
})();
