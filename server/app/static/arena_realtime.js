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
    retryMs = Math.min(30000, Math.round(retryMs * 1.6));
    retryTimer = setTimeout(connect, retryMs);
  }

  function on(target, fn) {
    if (!listeners.has(target)) listeners.set(target, new Set());
    listeners.get(target).add(fn);
    connect();
    return () => { const s = listeners.get(target); if (s) s.delete(fn); };
  }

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
