/* ArenaOS Service Worker v1 — Cache-first static assets, network-first HTML/API, Web Push handler */
const CACHE_NAME = "arenaos-static-v1";
const PRECACHE = ["/static/logo.webp", "/static/favicon.png", "/static/manifest.json"];

self.addEventListener("install", (ev) => {
  ev.waitUntil(
    caches.open(CACHE_NAME).then((c) => c.addAll(PRECACHE)).catch(() => undefined).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin) return;
  if (u.pathname.startsWith("/static/") && /\.(js|css|webp|png|jpg|svg|woff2)$/i.test(u.pathname)) {
    ev.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => undefined);
        }
        return res;
      }))
    );
  }
});

self.addEventListener("push", (ev) => {
  let data = { title: "Premium Gaming", body: "Ada info baru tentang sesi atau promo kamu.", url: "/member" };
  try {
    if (ev.data) data = Object.assign(data, ev.data.json());
  } catch {
    if (ev.data) data.body = ev.data.text();
  }
  ev.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "/static/logo.webp",
      badge: "/static/favicon.png",
      data: { url: data.url || "/member" },
    })
  );
});

self.addEventListener("notificationclick", (ev) => {
  ev.notification.close();
  const target = (ev.notification.data && ev.notification.data.url) || "/member";
  ev.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) { c.navigate(target); return c.focus(); }
      }
      return self.clients.openWindow(target);
    })
  );
});
