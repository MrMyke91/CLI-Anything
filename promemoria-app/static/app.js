/* Promemoria – app per il telefono.
 *
 * L'app puo' essere collegata a piu' "scadenzari", ognuno su un PC diverso
 * (es. Personale sul PC di casa, Lavoro sul PC dell'ufficio). Ogni nota
 * appartiene a uno scadenzario e viene salvata sul file di quel PC.
 * Funziona anche offline: le modifiche restano in coda, separatamente per
 * ogni PC, e partono appena quel PC e' raggiungibile.
 */
(() => {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const LS = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
  };
  const LOCAL = "local"; // lo scadenzario sul PC da cui e' stata installata l'app
  const DEFAULT_AREAS = ["Lavoro", "Personale", "Casa", "Salute", "Finanze", "Idee"];
  const ICONS = ["🏠", "💼", "📁", "⭐"];

  // ------------------------------------------------------------- stato
  const state = {
    sources: LS.get("sources", null),
    notes: LS.get("notes", []),
    areasBy: LS.get("areasBy", {}),
    queue: LS.get("queue", []),
    shown: LS.get("shown", {}),      // promemoria gia' mostrati: src:id -> remind_at
    status: {},                       // src -> ok | offline | auth
    view: "upcoming",
    filter: LS.get("filter", "all"),
    target: LS.get("target", LOCAL),  // scadenzario in cui salvare
    lastArea: LS.get("lastAreaBy", {}),
    dueChoice: "none",
  };

  // Migrazione dalla versione con un solo PC
  if (!state.sources) {
    state.sources = [{ id: LOCAL, name: "Personale", icon: "🏠", url: "", token: LS.get("token", "") }];
    state.areasBy[LOCAL] = LS.get("areas", DEFAULT_AREAS);
  }
  state.notes.forEach((n) => { n.src = n.src || LOCAL; });
  state.queue.forEach((o) => { o.src = o.src || LOCAL; });

  const params = new URLSearchParams(location.search);
  if (params.get("t")) srcById(LOCAL).token = params.get("t");
  if (!srcById(state.target)) state.target = LOCAL;
  if (state.filter !== "all" && !srcById(state.filter)) state.filter = "all";
  persist();

  // ------------------------------------------------------------- helpers
  function srcById(id) { return state.sources.find((s) => s.id === id); }
  const multi = () => state.sources.length > 1;
  const areasOf = (id) => state.areasBy[id] || DEFAULT_AREAS;
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const DAYS = ["dom", "lun", "mar", "mer", "gio", "ven", "sab"];
  const pad = (n) => String(n).padStart(2, "0");
  const opId = (o) => o.id || (o.note && o.note.id);
  const label = (s) => `${s.icon || "📁"} ${s.name}`;

  function fmt(iso) {
    const d = new Date(iso);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const that = new Date(d); that.setHours(0, 0, 0, 0);
    const diff = Math.round((that - today) / 86400000);
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (diff === 0) return `oggi ${time}`;
    if (diff === 1) return `domani ${time}`;
    if (diff === -1) return `ieri ${time}`;
    return `${DAYS[d.getDay()]} ${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${time}`;
  }
  const toLocalInput = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function persist() {
    LS.set("sources", state.sources);
    LS.set("notes", state.notes);
    LS.set("areasBy", state.areasBy);
    LS.set("queue", state.queue);
    LS.set("shown", state.shown);
    LS.set("filter", state.filter);
    LS.set("target", state.target);
    LS.set("lastAreaBy", state.lastArea);
    saveSourcesForSW();
  }

  // Il service worker (azioni "Fatto" / "+1 ora") deve sapere a quale PC rispondere.
  async function saveSourcesForSW() {
    if (!("caches" in window)) return;
    const c = await caches.open("promemoria-config");
    const list = state.sources.map(({ id, url, token }) => ({ id, url, token }));
    await c.put("/__sources", new Response(JSON.stringify(list)));
  }

  // ----------------------------------------------------------------- API
  const baseUrl = (src) => (src.url || "").replace(/\/+$/, "");

  async function api(src, method, path, body, timeoutMs = 10000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(baseUrl(src) + path, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${src.token}` },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctl.signal,
      });
      if (res.status === 401) throw Object.assign(new Error("Token errato"), { auth: true });
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      return res.status === 404 ? null : res.json();
    } finally {
      clearTimeout(t);
    }
  }

  function enqueue(op) {
    state.queue.push(op);
    persist();
    flushSource(srcById(op.src));
  }

  const flushing = {};
  async function flushSource(src) {
    if (!src || flushing[src.id]) return;
    flushing[src.id] = true;
    try {
      let op;
      while ((op = state.queue.find((o) => o.src === src.id))) {
        if (op.op === "upsert") await api(src, "POST", "/api/notes", op.note);
        else if (op.op === "patch") await api(src, "PATCH", `/api/notes/${op.id}`, op.fields);
        else if (op.op === "delete") await api(src, "DELETE", `/api/notes/${op.id}`);
        else if (op.op === "areas") await api(src, "PUT", "/api/areas", { areas: op.areas });
        const i = state.queue.indexOf(op);
        if (i >= 0) state.queue.splice(i, 1);
        persist();
      }
      await pull(src);
      state.status[src.id] = "ok";
    } catch (e) {
      state.status[src.id] = e.auth ? "auth" : "offline";
    } finally {
      flushing[src.id] = false;
      updateSyncDot();
      render();
    }
  }

  const flushAll = () => Promise.all(state.sources.map(flushSource));

  async function pull(src) {
    const data = await api(src, "GET", "/api/notes");
    if (!data || !srcById(src.id)) return;
    const pendingIds = new Set(state.queue.filter((o) => o.src === src.id).map(opId));
    const mine = state.notes.filter((n) => n.src === src.id);
    const others = state.notes.filter((n) => n.src !== src.id);
    const local = new Map(mine.map((n) => [n.id, n]));
    const fresh = data.notes.map((n) => (pendingIds.has(n.id) && local.has(n.id) ? local.get(n.id) : { ...n, src: src.id }));
    for (const n of mine) {
      if (pendingIds.has(n.id) && !fresh.find((x) => x.id === n.id)) fresh.push(n);
    }
    state.notes = others.concat(fresh);
    if (!state.queue.some((o) => o.src === src.id && o.op === "areas")) state.areasBy[src.id] = data.areas;
    if (data.name && !src.customName && src.name !== data.name) src.name = data.name;
    persist();
    renderTargets();
    renderAreaChips();
  }

  function updateSyncDot() {
    const el = $("#sync");
    const sts = state.sources.map((s) => state.status[s.id]);
    const bad = sts.some((s) => s !== "ok");
    el.className = "sync " + (bad ? "offline" : state.queue.length ? "pending" : "");
    el.title = state.sources.map((s) => `${s.name}: ${statusText(s)}`).join("\n");
    const wrong = state.sources.find((s) => state.status[s.id] === "auth");
    if (wrong) showBanner(`Token errato per "${wrong.name}": correggilo in ⚙︎`);
  }

  function statusText(s) {
    const q = state.queue.filter((o) => o.src === s.id).length;
    const st = state.status[s.id];
    if (st === "ok") return q ? `collegato, ${q} in invio` : "collegato";
    if (st === "auth") return "token errato";
    if (st === "offline") return q ? `PC non raggiungibile, ${q} modifiche in attesa` : "PC non raggiungibile";
    return "verifica in corso…";
  }

  // ------------------------------------------------------------- cattura
  const textEl = $("#text");

  function chipRow(box, items, current, onPick) {
    box.innerHTML = "";
    for (const [text, value] of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      if (current === value) b.className = "on";
      b.onclick = () => onPick(value);
      box.appendChild(b);
    }
  }

  function renderTargets() {
    const box = $("#target-chips");
    box.hidden = !multi();
    chipRow(box, state.sources.map((s) => [label(s), s.id]), state.target, (id) => {
      state.target = id; persist(); renderTargets(); renderAreaChips(); updatePreview();
    });
    renderFilters();
  }

  function renderAreaChips() {
    const items = [["Nessun ambito", null], ...areasOf(state.target).map((a) => [a, a])];
    chipRow($("#area-chips"), items, state.lastArea[state.target] ?? null, (a) => {
      state.lastArea[state.target] = a; persist(); renderAreaChips(); updatePreview();
    });
  }

  function renderFilters() {
    const box = $("#filter-chips");
    box.hidden = !multi();
    chipRow(box, [["Tutti", "all"], ...state.sources.map((s) => [label(s), s.id])], state.filter, (v) => {
      state.filter = v; persist(); renderFilters(); render();
    });
  }

  $("#due-chips").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.dueChoice = b.dataset.due;
    document.querySelectorAll("#due-chips button").forEach((x) => x.classList.toggle("on", x === b));
    $("#due-custom").hidden = state.dueChoice !== "custom";
    if (state.dueChoice === "custom") $("#due-custom").focus();
    updatePreview();
  });
  $("#due-custom").addEventListener("input", updatePreview);
  $("#remind").addEventListener("change", () => {
    $("#remind-custom").hidden = $("#remind").value !== "custom";
    updatePreview();
  });
  $("#remind-custom").addEventListener("input", updatePreview);
  textEl.addEventListener("input", updatePreview);

  function chosenDue() {
    const now = new Date();
    const d = new Date();
    switch (state.dueChoice) {
      case "today": d.setHours(18, 0, 0, 0); if (d <= now) d.setDate(d.getDate() + 1); return d;
      case "tomorrow": d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d;
      case "week": d.setDate(d.getDate() + 7); d.setHours(9, 0, 0, 0); return d;
      case "custom": return $("#due-custom").value ? new Date($("#due-custom").value) : null;
      default: return null;
    }
  }

  function draft() {
    const parsed = window.parseQuick(textEl.value);
    let area = state.lastArea[state.target] ?? null;
    if (parsed.area) {
      area = areasOf(state.target).find((a) => a.toLowerCase() === parsed.area.toLowerCase()) || parsed.area;
    }
    const due = parsed.due || chosenDue();
    let remind = null;
    const r = $("#remind").value;
    if (r === "custom") remind = $("#remind-custom").value ? new Date($("#remind-custom").value) : null;
    else if (r !== "none" && due) remind = new Date(due.getTime() - parseInt(r, 10) * 60000);
    return { text: parsed.text, area, due, remind };
  }

  function updatePreview() {
    const d = draft();
    const bits = [];
    if (multi()) bits.push(esc(label(srcById(state.target))));
    if (d.area) bits.push(`<b>#${esc(d.area)}</b>`);
    if (d.due) bits.push(`📅 <b>${fmt(d.due.toISOString())}</b>`);
    if (d.remind) bits.push(`🔔 ${fmt(d.remind.toISOString())}`);
    $("#preview").innerHTML = textEl.value.trim() ? bits.join(" · ") : "";
  }

  $("#capture").addEventListener("submit", (e) => {
    e.preventDefault();
    const d = draft();
    if (!d.text) { textEl.focus(); return; }
    const note = {
      id: uid(),
      text: d.text,
      area: d.area || null,
      due: d.due ? d.due.toISOString() : null,
      remind_at: d.remind ? d.remind.toISOString() : null,
      done: false,
      created: new Date().toISOString(),
    };
    state.notes.push({ ...note, src: state.target });
    const areas = areasOf(state.target);
    if (note.area && !areas.includes(note.area)) state.areasBy[state.target] = [...areas, note.area];
    enqueue({ op: "upsert", src: state.target, id: note.id, note });
    textEl.value = "";
    $("#due-custom").value = "";
    $("#remind").value = "60";
    $("#remind-custom").hidden = true;
    $("#due-chips button[data-due=none]").click();
    renderAreaChips();
    updatePreview();
    showBanner(`Salvato${multi() ? " in " + srcById(state.target).name : ""} ✓`, 1500);
    textEl.focus();
  });

  // --------------------------------------------------------------- lista
  document.querySelector(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.view = b.dataset.view;
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
    render();
  });

  function itemHTML(n) {
    const pending = state.queue.some((o) => o.src === n.src && opId(o) === n.id);
    const late = n.due && !n.done && new Date(n.due) < new Date();
    const meta = [];
    if (multi() && state.filter === "all") {
      const s = srcById(n.src);
      if (s) meta.push(`<span class="src-badge">${esc(label(s))}</span>`);
    }
    if (n.due) meta.push(`<span class="${late ? "late" : ""}">📅 ${fmt(n.due)}</span>`);
    if (n.remind_at && !n.done) meta.push(`<span>🔔 ${fmt(n.remind_at)}</span>`);
    if (n.area && state.view !== "areas") meta.push(`<span>#${esc(n.area)}</span>`);
    return `<div class="item ${n.done ? "done" : ""} ${pending ? "unsynced" : ""}" data-id="${esc(n.id)}" data-src="${esc(n.src)}">
      <button class="check" aria-label="Segna come fatto"></button>
      <div class="body"><div class="txt">${esc(n.text)}</div>
      ${meta.length ? `<div class="meta">${meta.join("")}</div>` : ""}</div></div>`;
  }

  function group(title, notes, cls = "") {
    if (!notes.length) return "";
    return `<div class="group-title ${cls}">${esc(title)}</div>` + notes.map(itemHTML).join("");
  }

  function render() {
    const visible = state.notes.filter((n) => srcById(n.src) && (state.filter === "all" || n.src === state.filter));
    const open = visible.filter((n) => !n.done);
    const byDue = (a, b) => new Date(a.due) - new Date(b.due);
    let html = "";
    if (state.view === "upcoming") {
      const withDue = open.filter((n) => n.due).sort(byDue);
      const now = new Date();
      const sod = new Date(); sod.setHours(0, 0, 0, 0);
      const day = (n) => Math.floor((new Date(n.due) - sod) / 86400000);
      html += group("Scadute", withDue.filter((n) => new Date(n.due) < now), "late");
      html += group("Oggi", withDue.filter((n) => new Date(n.due) >= now && day(n) === 0));
      html += group("Domani", withDue.filter((n) => day(n) === 1));
      html += group("Prossimi 7 giorni", withDue.filter((n) => day(n) > 1 && day(n) <= 7));
      html += group("Più avanti", withDue.filter((n) => day(n) > 7));
    } else if (state.view === "areas") {
      const srcs = state.filter === "all" ? state.sources : [srcById(state.filter)];
      srcs.forEach((s) => {
        const mine = open.filter((n) => n.src === s.id);
        const areas = [...areasOf(s.id)];
        mine.forEach((n) => { if (n.area && !areas.includes(n.area)) areas.push(n.area); });
        const prefix = multi() && state.filter === "all" ? `${label(s)} › ` : "";
        areas.forEach((a) => {
          const g = mine.filter((n) => n.area === a);
          html += group(prefix + a, [...g.filter((n) => n.due).sort(byDue), ...g.filter((n) => !n.due)]);
        });
        html += group(prefix + "Senza ambito", mine.filter((n) => !n.area));
      });
    } else if (state.view === "ideas") {
      html += group("Idee e note senza scadenza", open.filter((n) => !n.due).sort((a, b) => (b.created || "").localeCompare(a.created || "")));
    } else {
      html += group("Completate", visible.filter((n) => n.done).sort((a, b) => (b.done_at || b.updated || "").localeCompare(a.done_at || a.updated || "")).slice(0, 100));
    }
    $("#list").innerHTML = html || `<div class="empty">Niente qui. Scrivi qualcosa sopra ✍️</div>`;
  }

  const findNote = (src, id) => state.notes.find((x) => x.src === src && x.id === id);

  $("#list").addEventListener("click", (e) => {
    const item = e.target.closest(".item");
    if (!item) return;
    const n = findNote(item.dataset.src, item.dataset.id);
    if (!n) return;
    if (e.target.closest(".check")) {
      n.done = !n.done;
      n.done_at = n.done ? new Date().toISOString() : null;
      enqueue({ op: "patch", src: n.src, id: n.id, fields: { done: n.done } });
      render();
    } else {
      openEditor(n);
    }
  });

  // ------------------------------------------------------------- editor
  const editor = $("#editor");
  let editing = null;
  const fillAreaList = (srcId) => {
    $("#area-list").innerHTML = areasOf(srcId).map((a) => `<option value="${esc(a)}">`).join("");
  };
  function openEditor(n) {
    editing = n;
    $("#e-text").value = n.text;
    $("#e-src").innerHTML = state.sources.map((s) => `<option value="${esc(s.id)}">${esc(label(s))}</option>`).join("");
    $("#e-src").value = n.src;
    $("#e-src").closest("label").hidden = !multi();
    fillAreaList(n.src);
    $("#e-area").value = n.area || "";
    $("#e-due").value = toLocalInput(n.due);
    $("#e-remind").value = toLocalInput(n.remind_at);
    editor.showModal();
  }
  $("#e-src").addEventListener("change", () => fillAreaList($("#e-src").value));
  editor.addEventListener("close", () => {
    const n = editing;
    editing = null;
    if (!n) return;
    if (editor.returnValue === "delete") {
      if (!confirm("Eliminare questa nota?")) return;
      state.notes = state.notes.filter((x) => x !== n);
      enqueue({ op: "delete", src: n.src, id: n.id });
    } else if (editor.returnValue === "save") {
      const fields = {
        text: $("#e-text").value.trim() || n.text,
        area: $("#e-area").value.trim() || null,
        due: fromLocalInput($("#e-due").value),
        remind_at: fromLocalInput($("#e-remind").value),
      };
      const newSrc = $("#e-src").value;
      delete state.shown[`${n.src}:${n.id}`];
      if (newSrc !== n.src) {
        // Spostamento su un altro PC: la nota viene creata li' e tolta da qui.
        const oldSrc = n.src;
        Object.assign(n, fields, { src: newSrc });
        const { src, ...note } = n;
        enqueue({ op: "upsert", src: newSrc, id: n.id, note });
        enqueue({ op: "delete", src: oldSrc, id: n.id });
      } else {
        Object.assign(n, fields);
        enqueue({ op: "patch", src: n.src, id: n.id, fields });
      }
      const areas = areasOf(n.src);
      if (fields.area && !areas.includes(fields.area)) state.areasBy[n.src] = [...areas, fields.area];
      renderAreaChips();
    }
    render();
  });

  // ---------------------------------------------------------- settings
  const settings = $("#settings");
  function renderSources() {
    $("#sources").innerHTML = state.sources.map((s) => {
      const st = state.status[s.id] || "";
      const q = state.queue.some((o) => o.src === s.id);
      const host = s.url ? new URL(s.url).host : `${location.host} (da qui è installata l'app)`;
      return `<button type="button" class="source" data-id="${esc(s.id)}">
        <span class="ico">${esc(s.icon || "📁")}</span>
        <span class="info"><b>${esc(s.name)}</b><small>${esc(host)}</small><small>${esc(statusText(s))}</small></span>
        <span class="dot ${st === "ok" && q ? "pending" : st}">●</span></button>`;
    }).join("");
  }
  $("#btn-settings").onclick = () => {
    renderSources();
    $("#btn-notify").textContent = window.Notification?.permission === "granted" ? "🔔 Notifiche attive (ricollega)" : "🔔 Attiva notifiche";
    settings.showModal();
  };
  $("#sources").addEventListener("click", (e) => {
    const b = e.target.closest(".source");
    if (b) openSourceDialog(srcById(b.dataset.id));
  });
  $("#btn-add-src").onclick = () => openSourceDialog(null);

  // ----------------------------------------------- scadenzario: dialog
  const srcDlg = $("#src-dlg");
  let editingSrc = null;
  function openSourceDialog(s) {
    editingSrc = s;
    $("#src-title").textContent = s ? "Modifica scadenzario" : "Collega un altro PC";
    $("#src-link").value = s ? `${s.url ? baseUrl(s) : location.origin}/?t=${s.token}` : "";
    $("#src-name").value = s ? s.name : "";
    $("#src-icon").value = s ? s.icon || "" : ICONS[state.sources.length % ICONS.length];
    $("#src-areas").value = s ? areasOf(s.id).join("\n") : "";
    $("#src-areas-lbl").hidden = !s;
    $("#src-remove").hidden = !s || s.id === LOCAL;
    $("#src-status").textContent = s ? `Stato: ${statusText(s)}` : "";
    srcDlg.showModal();
  }

  function parseLink(raw) {
    let u;
    try { u = new URL(raw.trim()); } catch { throw new Error("Collegamento non valido"); }
    if (!/^https?:$/.test(u.protocol)) throw new Error("Collegamento non valido");
    return { url: u.origin === location.origin ? "" : u.origin, token: u.searchParams.get("t") || "" };
  }

  // Il collegamento va verificato in rete: il dialog resta aperto finche' non riesce.
  $("#src-save").addEventListener("click", async (e) => {
    e.preventDefault();
    const status = $("#src-status");
    const s = editingSrc;
    const name = $("#src-name").value.trim();
    const icon = $("#src-icon").value.trim();
    try {
      const probe = parseLink($("#src-link").value);
      if (!probe.token) throw new Error("Nel collegamento manca il token (?t=…)");
      if (s && s.id === LOCAL && probe.url) throw new Error("Questo scadenzario è il PC da cui è installata l'app: puoi cambiare solo il token");
      if (state.sources.some((x) => x !== s && x.url === probe.url)) throw new Error("Questo PC è già collegato");
      status.textContent = "Verifico il collegamento…";
      const info = await api(probe, "GET", "/api/ping", null, 8000);
      if (!info || !info.auth) throw new Error("Il PC risponde ma il token è sbagliato");
      let target = s;
      if (!target) {
        target = { id: uid(), name: info.name || "Scadenzario", icon: "📁" };
        state.sources.push(target);
      }
      Object.assign(target, probe);
      if (name && name !== target.name) { target.name = name; target.customName = true; }
      if (icon) target.icon = icon;
      if (s) {
        const areas = $("#src-areas").value.split("\n").map((x) => x.trim()).filter(Boolean);
        if (areas.length && areas.join("\n") !== areasOf(s.id).join("\n")) {
          state.areasBy[s.id] = areas;
          state.queue = state.queue.filter((o) => !(o.src === s.id && o.op === "areas"));
          state.queue.push({ op: "areas", src: s.id, areas });
        }
      }
      persist();
      srcDlg.close("done");
      afterSourcesChanged();
      await flushSource(target);
      renderSources();
      if (!s) {
        showBanner(`Collegato a "${target.name}" ✓`, 2500);
        enableNotifications(true);
      }
    } catch (err) {
      status.textContent = err.name === "AbortError" || err instanceof TypeError
        ? "PC non raggiungibile: controlla che il server sia avviato e che l'indirizzo sia quello HTTPS."
        : `Errore: ${err.message}`;
    }
  });

  srcDlg.addEventListener("close", () => {
    const s = editingSrc;
    editingSrc = null;
    if (srcDlg.returnValue !== "remove" || !s || s.id === LOCAL) return;
    const pending = state.queue.filter((o) => o.src === s.id).length;
    if (!confirm(`Scollegare "${s.name}"? Le note restano sul suo PC${pending ? `, ma ${pending} modifiche non ancora inviate andranno perse` : ""}.`)) return;
    state.sources = state.sources.filter((x) => x !== s);
    state.notes = state.notes.filter((n) => n.src !== s.id);
    state.queue = state.queue.filter((o) => o.src !== s.id);
    delete state.areasBy[s.id];
    afterSourcesChanged();
  });

  function afterSourcesChanged() {
    if (!srcById(state.target)) state.target = LOCAL;
    if (state.filter !== "all" && !srcById(state.filter)) state.filter = "all";
    persist();
    renderTargets();
    renderAreaChips();
    renderSources();
    updatePreview();
    render();
  }

  // -------------------------------------------------------- notifiche
  $("#btn-notify").onclick = () => enableNotifications(false);
  $("#btn-test").onclick = async () => {
    let sent = 0;
    await Promise.all(state.sources.map(async (s) => {
      try { const r = await api(s, "POST", "/api/push/test"); sent += (r && r.sent) || 0; } catch { /* PC spento */ }
    }));
    if (sent) return showBanner(`Notifiche di prova inviate dai PC: ${sent}`, 2500);
    const reg = await navigator.serviceWorker?.ready;
    if (reg && window.Notification?.permission === "granted") {
      reg.showNotification("Promemoria", { body: "Le notifiche dell'app funzionano ✅", icon: "/icons/icon-192.png" });
    } else {
      showBanner("Prima attiva le notifiche", 2500);
    }
  };

  const sameKey = (buf, b64) => {
    if (!buf || !b64) return false;
    const a = new Uint8Array(buf), b = b64ToBytes(b64);
    return a.length === b.length && a.every((x, i) => x === b[i]);
  };

  /* Il telefono ha una sola iscrizione push, legata a una chiave: perche'
   * arrivino le notifiche di tutti i PC, devono usare lo stesso file
   * vapid_private.pem. Qui si verifica e si segnala se non e' cosi'. */
  async function enableNotifications(silent) {
    const info = $("#notify-info");
    if (!("Notification" in window) || !("serviceWorker" in navigator)) {
      if (!silent) showBanner("Questo browser non supporta le notifiche (su iPhone: aggiungi prima l'app alla schermata Home)", 5000);
      return;
    }
    if (silent && Notification.permission !== "granted") return;
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { if (!silent) showBanner("Permesso notifiche negato", 3000); return; }

    const keys = {};
    await Promise.all(state.sources.map(async (s) => {
      try { keys[s.id] = await api(s, "GET", "/api/push/key"); } catch { keys[s.id] = undefined; }
    }));
    const withPush = state.sources.filter((s) => keys[s.id] && keys[s.id].enabled);
    const lines = [];
    if (!withPush.length) {
      lines.push("Notifiche attive solo con l'app aperta (PC spenti o senza pywebpush).");
    } else if (!("PushManager" in window)) {
      lines.push("Questo browser non supporta le notifiche push: arriveranno solo con l'app aperta.");
    } else {
      try {
        const reg = await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        const current = sub && withPush.map((s) => keys[s.id].key).find((k) => sameKey(sub.options.applicationServerKey, k));
        if (sub && !current) { await sub.unsubscribe(); sub = null; }
        const key = current || keys[(withPush.find((s) => s.id === LOCAL) || withPush[0]).id].key;
        if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
        const json = sub.toJSON();
        for (const s of state.sources) {
          const k = keys[s.id];
          if (k === undefined) lines.push(`${s.name}: PC non raggiungibile, riprova quando è acceso.`);
          else if (!k || !k.enabled) lines.push(`${s.name}: solo con app aperta (manca pywebpush sul PC).`);
          else if (k.key !== key) lines.push(`${s.name}: chiave push diversa, copia vapid_private.pem dall'altro PC (vedi README).`);
          else {
            await api(s, "POST", "/api/push/subscribe", { ...json, src: s.id });
            lines.push(`${s.name}: notifiche attive anche ad app chiusa ✓`);
          }
        }
      } catch (e) {
        lines.push("Iscrizione push non riuscita: " + e.message);
      }
    }
    info.textContent = lines.join(" ");
    if (!silent) showBanner(lines.join("\n"), 7000);
  }

  function b64ToBytes(b64) {
    const p = "=".repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + p).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  // Promemoria scaduti mostrati mentre l'app e' aperta (o alla riapertura).
  async function checkReminders() {
    const now = new Date();
    const due = state.notes.filter((n) => srcById(n.src) && !n.done && n.remind_at && new Date(n.remind_at) <= now && state.shown[`${n.src}:${n.id}`] !== n.remind_at);
    if (!due.length) return;
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : null;
    for (const n of due) {
      const s = srcById(n.src);
      state.shown[`${n.src}:${n.id}`] = n.remind_at;
      const body = n.text + (n.due ? `\nScadenza: ${fmt(n.due)}` : "");
      const title = `⏰ ${s.name} · ${n.area || "Promemoria"}`;
      if (reg && window.Notification && Notification.permission === "granted") {
        // Stesso "tag" del push inviato dal PC: niente doppioni.
        reg.showNotification(title, {
          body, tag: `${n.src}:${n.id}`, icon: "/icons/icon-192.png", badge: "/icons/badge-96.png",
          data: { id: n.id, src: n.src }, actions: [{ action: "done", title: "Fatto" }, { action: "snooze", title: "+1 ora" }],
        });
      }
      showBanner(`⏰ ${n.text}`, 6000);
    }
    persist();
  }

  let bannerTimer = null;
  function showBanner(msg, ms) {
    const b = $("#banner");
    b.textContent = msg;
    b.hidden = false;
    clearTimeout(bannerTimer);
    if (ms) bannerTimer = setTimeout(() => (b.hidden = true), ms);
  }
  $("#banner").onclick = () => ($("#banner").hidden = true);

  // ------------------------------------------------------------- avvio
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data === "refresh") flushAll();
    });
  }

  // Scorciatoie dalla schermata Home, condivisione, apertura da notifica
  const nuova = params.get("nuova");
  const shared = [params.get("titolo"), params.get("testo"), params.get("url")].filter(Boolean).join(" ");
  if (shared) textEl.value = shared;
  if (nuova === "scadenza") $("#due-chips button[data-due=tomorrow]").click();
  if (params.get("nota")) {
    const n = findNote(params.get("src") || LOCAL, params.get("nota"));
    if (n) setTimeout(() => openEditor(n), 300);
  }
  if ([...params.keys()].length) history.replaceState(null, "", "/");

  renderTargets();
  renderAreaChips();
  updatePreview();
  render();
  updateSyncDot();
  textEl.focus();
  flushAll().then(checkReminders);

  setInterval(flushAll, 60000);
  setInterval(checkReminders, 30000);
  window.addEventListener("online", flushAll);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") flushAll().then(checkReminders);
  });
})();
