/* ArenaOS Non-PII Realtime Broadcast Client (Supabase Phoenix WebSocket v1.0.0)
   Subscribes only to invalidation pings ("pcs","shifts","orders","kds","notifications","bookings","tv","promos").
   Zero PII travels over the WebSocket; authorized fetches still run through Edge Functions with JWT. */
"use strict";

(function () {
  if (window.ArenaRealtime) return;

  const DEFAULT_SUPA_HOST = "nnnsffafzfjgmzjimzul.supabase.co";
  const LEGACY_HOST = "dgmltfhweiisxadmvhpm.supabase.co";
  function resolveWsBase() {
    try {
      const saved = String(localStorage.getItem("warnet_server") || "").trim();
      if (saved.includes(LEGACY_HOST)) {
        const migrated = saved.replace(LEGACY_HOST, DEFAULT_SUPA_HOST);
        localStorage.setItem("warnet_server", migrated);
        return `wss://${DEFAULT_SUPA_HOST}/realtime/v1/websocket`;
      }
      const m = saved.match(/^https:\/\/([a-z0-9-]+\.supabase\.co)(?:\/|$)/i);
      if (m) return `wss://${m[1]}/realtime/v1/websocket`;
    } catch { /* ignore */ }
    return `wss://${DEFAULT_SUPA_HOST}/realtime/v1/websocket`;
  }
  const WS_BASE = resolveWsBase();
  const PUB_KEY = "sb_publishable_ueUViHYBOfJzjXu8YFhMkg_PqabLYn5";
  const TOPIC = "realtime:arena-pings";

  let ws = null;
  let hbTimer = null;
  let retryTimer = null;
  let retryMs = 2000;
  let ref = 1;
  let connected = false;
  const listeners = new Map();

  function emit(target, payload) {
    const set = listeners.get(target);
    if (set) set.forEach((fn) => { try { fn(payload); } catch { /* noop */ } });
    const all = listeners.get("*");
    if (all) all.forEach((fn) => { try { fn(target, payload); } catch { /* noop */ } });
  }

  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify(msg)); } catch { /* noop */ }
    }
  }

  function setConnBadge(ok) {
    const d = document.getElementById("conn-dot");
    const t = document.getElementById("conn-txt");
    if (d) d.className = "dot " + (ok ? "ok" : "warn");
    if (t) t.textContent = ok ? "live realtime" : "sync cadangan";
  }

  function connect() {
    if (window.ArenaQuotaGuard && !window.ArenaQuotaGuard.canPoll()) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    clearTimeout(retryTimer);
    try {
      ws = new WebSocket(`${WS_BASE}?apikey=${encodeURIComponent(PUB_KEY)}&vsn=1.0.0`);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      connected = true;
      retryMs = 2000;
      setConnBadge(true);
      send({ topic: TOPIC, event: "phx_join", payload: { config: { broadcast: { self: false } } }, ref: String(ref++) });
      clearInterval(hbTimer);
      hbTimer = setInterval(() => {
        send({ topic: "phoenix", event: "heartbeat", payload: {}, ref: String(ref++) });
      }, 25000);
      emit("__status", { connected: true });
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.event === "broadcast" && msg.payload && msg.payload.event === "invalidate") {
          const inner = msg.payload.payload || {};
          if (inner.target) emit(String(inner.target), inner);
        }
      } catch { /* ignore malformed frame */ }
    };

    ws.onerror = () => { /* handled by onclose */ };
    ws.onclose = () => {
      connected = false;
      setConnBadge(false);
      clearInterval(hbTimer);
      emit("__status", { connected: false });
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    clearTimeout(retryTimer);
    if (window.ArenaQuotaGuard && !window.ArenaQuotaGuard.canPoll()) {
      retryTimer = setTimeout(connect, Math.max(5000, window.ArenaQuotaGuard.remainingMs()));
      return;
    }
    retryMs = Math.min(60000, Math.round(retryMs * 1.6));
    retryTimer = setTimeout(connect, retryMs);
  }

  window.addEventListener("online", () => {
    retryMs = 2000;
    if (listeners.size > 0) connect();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && listeners.size > 0 && !connected) connect();
  });

  function on(target, fn) {
    if (!listeners.has(target)) listeners.set(target, new Set());
    listeners.get(target).add(fn);
    connect();
    return () => { const s = listeners.get(target); if (s) s.delete(fn); };
  }

  window.ArenaQuotaGuard = (function () {
    let blockedUntil = 0;
    let backoffMs = 0;
    let lastReason = "";
    function banner(show, msg) {
      let el = document.getElementById("arena-quota-banner");
      if (!show) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement("div");
        el.id = "arena-quota-banner";
        el.setAttribute("role", "alert");
        el.style.cssText = "position:fixed;left:12px;right:12px;bottom:14px;z-index:99998;background:#3b0f18;border:1px solid #ef4444;color:#fee2e2;padding:10px 14px;border-radius:10px;font:600 12.5px/1.4 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.5);text-align:center";
        document.body.appendChild(el);
      }
      el.textContent = msg;
    }
    return {
      canPoll: () => Date.now() >= blockedUntil,
      remainingMs: () => Math.max(0, blockedUntil - Date.now()),
      report(status, detail) {
        if (status !== 402 && status !== 429) return;
        backoffMs = backoffMs ? Math.min(600000, backoffMs * 2) : 60000;
        blockedUntil = Date.now() + backoffMs;
        lastReason = status === 402
          ? `Kuota server Supabase habis (HTTP 402). Sinkron otomatis dijeda ${Math.round(backoffMs / 60000)} mnt agar tidak spam.`
          : `Rate limit server (HTTP 429). Sinkron otomatis dijeda ${Math.round(backoffMs / 1000)} dtk.`;
        banner(true, lastReason);
      },
      reset() {
        if (!blockedUntil && !backoffMs) return;
        blockedUntil = 0;
        backoffMs = 0;
        lastReason = "";
        banner(false);
      },
    };
  })();

  window.ArenaRealtime = {
    on,
    connect,
    isConnected: () => connected,
  };

  // CSP-safe global guards: fallback/hide broken <img> & stop modal click bubbling (.back & .backdrop)
  document.addEventListener("error", (ev) => {
    const t = ev.target;
    if (!t || t.tagName !== "IMG" || !t.dataset || !t.dataset.fb) return;
    if (t.dataset.fb === "hide") { t.style.display = "none"; return; }
    if (t.src !== location.origin + t.dataset.fb) t.src = t.dataset.fb;
  }, true);
  document.addEventListener("click", (ev) => {
    const m = ev.target && ev.target.closest && ev.target.closest(".modal, #pg-tour-menu-box, .pg-tr-modal");
    if (m && m.parentElement && (m.parentElement.classList.contains("back") || m.parentElement.classList.contains("backdrop") || m.parentElement.classList.contains("pg-tr-back") || m.parentElement.id === "pg-tour-menu")) {
      ev.stopPropagation();
    }
  }, false);
})();
