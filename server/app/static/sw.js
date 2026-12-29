/* ArenaOS Service Worker v2 — Cache-first static assets, offline navigation fallback, Web Push handler */
const CACHE_NAME = "arenaos-static-v2";
const PRECACHE = ["/static/logo.webp", "/static/favicon.png", "/static/manifest.json"];
const OFFLINE_HTML = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline — Premium Gaming</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080a0f;color:#f1f4f9;font-family:system-ui,sans-serif;text-align:center;padding:24px}.box{max-width:360px;background:#111520;border:1px solid #232a3c;border-radius:14px;padding:24px}h1{font-size:18px;margin:0 0 8px}p{color:#9aa5ba;font-size:14px;line-height:1.5}</style></head><body><div class="box"><h1>Koneksi Terputus</h1><p>Halaman tidak bisa dimuat saat offline. Periksa jaringan lalu muat ulang.</p></div></body></html>`;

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
  if (req.mode === "navigate") {
    ev.respondWith(
      fetch(req).catch(() => new Response(OFFLINE_HTML, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }))
    );
    return;
  }
  if (u.pathname.startsWith("/static/") && /\.(js|css|webp|png|jpg|svg|woff2)$/i.test(u.pathname)) {
    ev.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.ok && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => undefined);
        }
        return res;
      }).catch(() => new Response("", { status: 504 })))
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
