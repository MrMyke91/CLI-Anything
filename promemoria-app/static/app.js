/* Promemoria – app per il telefono.
 * Funziona anche offline: le modifiche finiscono in una coda locale e
 * vengono inviate al PC appena e' raggiungibile.
 */
(() => {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const LS = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
  };

  const state = {
    token: LS.get("token", ""),
    notes: LS.get("notes", []),
    areas: LS.get("areas", ["Lavoro", "Personale", "Casa", "Salute", "Finanze", "Idee"]),
    queue: LS.get("queue", []),
    shown: LS.get("shown", {}),     // promemoria gia' mostrati: id -> remind_at
    view: "upcoming",
    area: LS.get("lastArea", null),
    dueChoice: "none",
    online: false,
  };

  // ---------------------------------------------------------------- token
  const params = new URLSearchParams(location.search);
  if (params.get("t")) {
    state.token = params.get("t");
    LS.set("token", state.token);
  }
  saveTokenForSW();

  // ------------------------------------------------------------- helpers
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const DAYS = ["dom", "lun", "mar", "mer", "gio", "ven", "sab"];
  const pad = (n) => String(n).padStart(2, "0");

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
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function persist() {
    LS.set("notes", state.notes);
    LS.set("areas", state.areas);
    LS.set("queue", state.queue);
    LS.set("shown", state.shown);
  }

  async function saveTokenForSW() {
    if (!("caches" in window)) return;
    const c = await caches.open("promemoria-config");
    await c.put("/__token", new Response(state.token || ""));
  }

  // ----------------------------------------------------------------- API
  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) throw Object.assign(new Error("auth"), { auth: true });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    return res.status === 404 ? null : res.json();
  }

  function enqueue(op) {
    state.queue.push(op);
    persist();
    flush();
  }

  let flushing = false;
  async function flush() {
    if (flushing) return;
    flushing = true;
    try {
      while (state.queue.length) {
        const op = state.queue[0];
        if (op.op === "upsert") await api("POST", "/api/notes", op.note);
        else if (op.op === "patch") await api("PATCH", `/api/notes/${op.id}`, op.fields);
        else if (op.op === "delete") await api("DELETE", `/api/notes/${op.id}`);
        state.queue.shift();
        persist();
      }
      await pull();
      setSync("ok");
    } catch (e) {
      setSync(e.auth ? "auth" : "offline");
    } finally {
      flushing = false;
      render();
    }
  }

  async function pull() {
    const data = await api("GET", "/api/notes");
    if (!data) return;
    // Le note ancora in coda restano nella versione locale.
    const pendingIds = new Set(state.queue.map((o) => o.id || (o.note && o.note.id)));
    const local = new Map(state.notes.map((n) => [n.id, n]));
    state.notes = data.notes.map((n) => (pendingIds.has(n.id) && local.has(n.id) ? local.get(n.id) : n));
    for (const n of local.values()) {
      if (pendingIds.has(n.id) && !state.notes.find((x) => x.id === n.id)) state.notes.push(n);
    }
    state.areas = data.areas;
    persist();
  }

  function setSync(s) {
    const el = $("#sync");
    state.online = s === "ok";
    el.className = "sync " + (s === "ok" ? (state.queue.length ? "pending" : "") : "offline");
    el.title = {
      ok: "Sincronizzato con il PC",
      offline: `PC non raggiungibile – ${state.queue.length} modifiche in attesa`,
      auth: "Token errato: aprilo dalle impostazioni",
    }[s];
    if (s === "auth") showBanner("Token di accesso mancante o errato: impostalo in ⚙︎");
  }

  // ------------------------------------------------------------- cattura
  const textEl = $("#text");

  function renderAreaChips() {
    const box = $("#area-chips");
    box.innerHTML = "";
    const mk = (label, value) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      if ((state.area || null) === value) b.className = "on";
      b.onclick = () => { state.area = value; LS.set("lastArea", value); renderAreaChips(); updatePreview(); };
      box.appendChild(b);
    };
    mk("Nessun ambito", null);
    state.areas.forEach((a) => mk(a, a));
    $("#area-list").innerHTML = state.areas.map((a) => `<option value="${esc(a)}">`).join("");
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
    let area = state.area;
    if (parsed.area) {
      area = state.areas.find((a) => a.toLowerCase() === parsed.area.toLowerCase()) || parsed.area;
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
    if (d.area) bits.push(`<b>#${esc(d.area)}</b>`);
    if (d.due) bits.push(`📅 <b>${fmt(d.due.toISOString())}</b>`);
    if (d.remind) bits.push(`🔔 ${fmt(d.remind.toISOString())}`);
    else if (d.due && $("#remind").value !== "none") bits.push("🔔 —");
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
    state.notes.push(note);
    if (note.area && !state.areas.includes(note.area)) state.areas.push(note.area);
    enqueue({ op: "upsert", id: note.id, note });
    textEl.value = "";
    $("#due-custom").value = "";
    $("#remind").value = "60";
    $("#remind-custom").hidden = true;
    $("#due-chips button[data-due=none]").click();
    renderAreaChips();
    updatePreview();
    showBanner("Salvato ✓", 1500);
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
    const pending = state.queue.some((o) => (o.id || (o.note && o.note.id)) === n.id);
    const late = n.due && !n.done && new Date(n.due) < new Date();
    const meta = [];
    if (n.due) meta.push(`<span class="${late ? "late" : ""}">📅 ${fmt(n.due)}</span>`);
    if (n.remind_at && !n.done) meta.push(`<span>🔔 ${fmt(n.remind_at)}</span>`);
    if (n.area && state.view !== "areas") meta.push(`<span>#${esc(n.area)}</span>`);
    return `<div class="item ${n.done ? "done" : ""} ${pending ? "unsynced" : ""}" data-id="${n.id}">
      <button class="check" aria-label="Segna come fatto"></button>
      <div class="body"><div class="txt">${esc(n.text)}</div>
      ${meta.length ? `<div class="meta">${meta.join("")}</div>` : ""}</div></div>`;
  }

  function group(title, notes, cls = "") {
    if (!notes.length) return "";
    return `<div class="group-title ${cls}">${esc(title)}</div>` + notes.map(itemHTML).join("");
  }

  function render() {
    const open = state.notes.filter((n) => !n.done);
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
      const areas = [...state.areas];
      open.forEach((n) => { if (n.area && !areas.includes(n.area)) areas.push(n.area); });
      areas.forEach((a) => {
        const g = open.filter((n) => n.area === a);
        html += group(a, [...g.filter((n) => n.due).sort(byDue), ...g.filter((n) => !n.due)]);
      });
      html += group("Senza ambito", open.filter((n) => !n.area));
    } else if (state.view === "ideas") {
      html += group("Idee e note senza scadenza", open.filter((n) => !n.due).sort((a, b) => (b.created || "").localeCompare(a.created || "")));
    } else {
      html += group("Completate", state.notes.filter((n) => n.done).sort((a, b) => (b.done_at || b.updated || "").localeCompare(a.done_at || a.updated || "")).slice(0, 100));
    }
    $("#list").innerHTML = html || `<div class="empty">Niente qui. Scrivi qualcosa sopra ✍️</div>`;
  }

  $("#list").addEventListener("click", (e) => {
    const item = e.target.closest(".item");
    if (!item) return;
    const n = state.notes.find((x) => x.id === item.dataset.id);
    if (!n) return;
    if (e.target.closest(".check")) {
      n.done = !n.done;
      n.done_at = n.done ? new Date().toISOString() : null;
      enqueue({ op: "patch", id: n.id, fields: { done: n.done } });
      render();
    } else {
      openEditor(n);
    }
  });

  // ------------------------------------------------------------- editor
  const editor = $("#editor");
  let editing = null;
  function openEditor(n) {
    editing = n;
    $("#e-text").value = n.text;
    $("#e-area").value = n.area || "";
    $("#e-due").value = toLocalInput(n.due);
    $("#e-remind").value = toLocalInput(n.remind_at);
    editor.showModal();
  }
  editor.addEventListener("close", () => {
    const n = editing;
    editing = null;
    if (!n) return;
    if (editor.returnValue === "delete") {
      if (!confirm("Eliminare questa nota?")) return;
      state.notes = state.notes.filter((x) => x.id !== n.id);
      enqueue({ op: "delete", id: n.id });
    } else if (editor.returnValue === "save") {
      const fields = {
        text: $("#e-text").value.trim() || n.text,
        area: $("#e-area").value.trim() || null,
        due: fromLocalInput($("#e-due").value),
        remind_at: fromLocalInput($("#e-remind").value),
      };
      Object.assign(n, fields);
      if (fields.area && !state.areas.includes(fields.area)) state.areas.push(fields.area);
      delete state.shown[n.id];
      enqueue({ op: "patch", id: n.id, fields });
      renderAreaChips();
    }
    render();
  });

  // ---------------------------------------------------------- settings
  const settings = $("#settings");
  $("#btn-settings").onclick = () => {
    $("#s-areas").value = state.areas.join("\n");
    $("#s-token").value = state.token;
    $("#server-info").textContent = state.online
      ? `Collegato a ${location.host}. ${state.queue.length} modifiche in attesa.`
      : `PC non raggiungibile (${location.host}). Le note restano sul telefono finché non torna disponibile.`;
    $("#btn-notify").textContent = window.Notification?.permission === "granted" ? "🔔 Notifiche attive (riattiva)" : "🔔 Attiva notifiche";
    settings.showModal();
  };
  settings.addEventListener("close", async () => {
    if (settings.returnValue !== "save") return;
    state.token = $("#s-token").value.trim();
    LS.set("token", state.token);
    saveTokenForSW();
    const areas = $("#s-areas").value.split("\n").map((s) => s.trim()).filter(Boolean);
    state.areas = areas;
    persist();
    renderAreaChips();
    try { await api("PUT", "/api/areas", { areas }); } catch { /* riprova al prossimo avvio */ }
    flush();
  });

  $("#btn-notify").onclick = enableNotifications;
  $("#btn-test").onclick = async () => {
    try {
      const r = await api("POST", "/api/push/test");
      if (r && r.sent) return showBanner("Notifica di prova inviata dal PC", 2500);
    } catch { /* ignora */ }
    const reg = await navigator.serviceWorker?.ready;
    if (reg && Notification.permission === "granted") {
      reg.showNotification("Promemoria", { body: "Le notifiche dell'app funzionano ✅", icon: "/icons/icon-192.png" });
    } else {
      showBanner("Prima attiva le notifiche", 2500);
    }
  };

  // -------------------------------------------------------- notifiche
  async function enableNotifications() {
    if (!("Notification" in window) || !("serviceWorker" in navigator)) {
      return showBanner("Questo browser non supporta le notifiche (su iPhone: aggiungi prima l'app alla schermata Home)", 5000);
    }
    const perm = await Notification.requestPermission();
    if (perm !== "granted") return showBanner("Permesso notifiche negato", 3000);
    try {
      const info = await api("GET", "/api/push/key");
      if (info && info.enabled && "PushManager" in window) {
        const reg = await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
          sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(info.key) });
        }
        await api("POST", "/api/push/subscribe", sub.toJSON());
        showBanner("Notifiche attive anche ad app chiusa ✓", 2500);
      } else {
        showBanner("Notifiche attive quando l'app è aperta (sul PC: pip install pywebpush per riceverle sempre)", 5000);
      }
    } catch (e) {
      showBanner("Notifiche locali attive; iscrizione push non riuscita: " + e.message, 5000);
    }
  }

  function b64ToBytes(b64) {
    const pad = "=".repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  // Controllo promemoria scaduti mentre l'app e' aperta (o alla riapertura).
  async function checkReminders() {
    const now = new Date();
    const due = state.notes.filter((n) => !n.done && n.remind_at && new Date(n.remind_at) <= now && state.shown[n.id] !== n.remind_at);
    if (!due.length) return;
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : null;
    for (const n of due) {
      state.shown[n.id] = n.remind_at;
      const body = n.text + (n.due ? `\nScadenza: ${fmt(n.due)}` : "");
      if (reg && window.Notification && Notification.permission === "granted") {
        // Stesso "tag" del push inviato dal PC: niente doppioni.
        reg.showNotification(`⏰ ${n.area || "Promemoria"}`, {
          body, tag: n.id, icon: "/icons/icon-192.png", badge: "/icons/badge-96.png",
          data: { id: n.id }, actions: [{ action: "done", title: "Fatto" }, { action: "snooze", title: "+1 ora" }],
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
      if (e.data === "refresh") flush();
    });
  }

  // Scorciatoie dalla schermata Home e condivisione da altre app
  const nuova = params.get("nuova");
  const shared = [params.get("titolo"), params.get("testo"), params.get("url")].filter(Boolean).join(" ");
  if (shared) textEl.value = shared;
  if (nuova === "scadenza") $("#due-chips button[data-due=tomorrow]").click();
  if (params.get("nota")) {
    const n = state.notes.find((x) => x.id === params.get("nota"));
    if (n) setTimeout(() => openEditor(n), 300);
  }
  if ([...params.keys()].length) history.replaceState(null, "", "/");

  renderAreaChips();
  updatePreview();
  render();
  textEl.focus();
  flush().then(checkReminders);

  setInterval(() => { flush(); }, 60000);
  setInterval(checkReminders, 30000);
  window.addEventListener("online", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") flush().then(checkReminders);
  });
})();
