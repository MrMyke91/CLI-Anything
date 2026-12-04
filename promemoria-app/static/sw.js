/* Service worker: app disponibile offline + notifiche push. */
const CACHE = "promemoria-v1";
const SHELL = ["/", "/index.html", "/style.css", "/app.js", "/parse.js", "/manifest.webmanifest",
  "/icons/icon-192.png", "/icons/icon-512.png", "/icons/badge-96.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("promemoria-v") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Rete prima (per avere sempre l'ultima versione), cache se offline.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(url.pathname === "/" ? "/" : e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("/")))
  );
});

self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data && e.data.text() }; }
  const opts = {
    body: data.body || "",
    tag: data.id || "promemoria",
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    data: { id: data.id },
    renotify: true,
  };
  if (data.id && data.id !== "test") {
    opts.actions = [{ action: "done", title: "Fatto" }, { action: "snooze", title: "+1 ora" }];
  }
  e.waitUntil(
    self.registration.showNotification(data.title || "Promemoria", opts)
      .then(() => self.clients.matchAll({ type: "window" }))
      .then((cs) => cs.forEach((c) => c.postMessage("refresh")))
  );
});

async function token() {
  const c = await caches.open("promemoria-config");
  const r = await c.match("/__token");
  return r ? r.text() : "";
}

async function patch(id, fields) {
  await fetch(`/api/notes/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` },
    body: JSON.stringify(fields),
  });
}

self.addEventListener("notificationclick", (e) => {
  const id = e.notification.data && e.notification.data.id;
  e.notification.close();
  if (id && id !== "test" && e.action === "done") {
    e.waitUntil(patch(id, { done: true }));
    return;
  }
  if (id && id !== "test" && e.action === "snooze") {
    e.waitUntil(patch(id, { remind_at: new Date(Date.now() + 3600e3).toISOString() }));
    return;
  }
  const target = id && id !== "test" ? `/?nota=${encodeURIComponent(id)}` : "/";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
      for (const c of cs) {
        if ("focus" in c) { c.navigate(target).catch(() => {}); return c.focus(); }
      }
      return self.clients.openWindow(target);
    })
  );
});
