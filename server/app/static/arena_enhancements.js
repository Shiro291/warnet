/* ArenaOS Phase 1-3 Modular Enhancements (v1.0.0)
   - Realtime sync (pcs/shifts/kds/bookings/tv/promos) via ArenaRealtime
   - Command Palette (Ctrl+K) + Keyboard Shortcuts (1-6, F2, F4, Esc)
   - Cashier Quick Actions on Unit Cards (+1J, +2J+30m, Tab F&B, Cetak) + Unified Unit Tab Modal
   - KDS Kitchen Order Board + Chime
   - F&B Quick HPP & Stock Bulk Wizard + Expense Quick-Entry Presets + Receipt Photo Compression
   - Attendance Badge on Serah Terima
   - Owner Command Center (Mobile Pulse, Heatmap, Trust Score v2, WA Digest, Export Center, Modul Opsional, Error Logs)
   - Promo Calendar + Happy Hour Dynamic Pricing + WA Promo Broadcast
   - TV Health Dashboard + Remote Command Queue + TV Ad Slides Manager
   - Online Bookings Queue
   - Member PWA Install + Tier Progression + Referral Code
   - Client Error Telemetry
   Strict XSS escaping + zero inline onclick handlers (CSP-safe). */
"use strict";

(function () {
  if (window.__arenaEnhLoaded) return;
  window.__arenaEnhLoaded = true;

  const DEFAULT_FN_BASE = "https://nnnsffafzfjgmzjimzul.supabase.co/functions/v1";
  function fnUrl(fnName) {
    try {
      const raw = (typeof window.apiBase === "function" ? window.apiBase() : (localStorage.getItem("warnet_server") || "")).replace(/\/+$/, "");
      const m = raw.match(/^(https?:\/\/[^/]+\/functions\/v1)\/[^/]+$/i);
      if (m) return `${m[1]}/${fnName}`;
    } catch { /* ignore */ }
    return `${DEFAULT_FN_BASE}/${fnName}`;
  }
  const ARENA_API = fnUrl("arena-api");
  const WA_API = fnUrl("wa-api");
  const BILLING_API = fnUrl("billing-api");
  const MODIFIERS = ["Pedas", "Sedang", "Tidak Pedas", "Es Sedikit", "Tanpa Es", "Telur +Rp 5k"];
  const EXP_PRESETS = [
    { label: "Es Batu", kategori: "Operasional", harga: 10000, satuan: "kantong" },
    { label: "Galon Air", kategori: "Operasional", harga: 20000, satuan: "galon" },
    { label: "Gas LPG 3kg", kategori: "Operasional", harga: 22000, satuan: "tabung" },
    { label: "Plastik / Cup", kategori: "F&B", harga: 15000, satuan: "pack" },
  ];

  const state = {
    tabs: {},
    kdsCount: 0,
    bkPending: 0,
    bkSoon: [],
    modules: { playbox: false, tournaments: false, suppliers: false, tax: false, assets: false },
    handoverAtt: null,
    deferredInstall: null,
    lastErrAt: 0,
    syncTimer: null,
    enhTimer: null,
  };

  function el(id) { return document.getElementById(id); }
  function escHtml(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function rp(n) { return "Rp " + Math.round(Number(n || 0)).toLocaleString("id-ID"); }
  function authToken() { try { return (window.S && window.S.token) || localStorage.getItem("warnet_token") || ""; } catch { return ""; } }
  function curRole() { try { return String((window.S && window.S.user && window.S.user.role) || "").toLowerCase(); } catch { return ""; } }
  function isOwner() { return ["developer", "owner", "admin"].includes(curRole()); }
  function isStaff() { return ["developer", "owner", "admin", "supervisor", "cashier", "teknisi"].includes(curRole()); }
  function isMember() { return curRole() === "member"; }

  function toastMsg(msg, kind) {
    if (window.UIModal && window.UIModal.toast) window.UIModal.toast(msg, kind || "info");
    else if (typeof window.toast === "function") window.toast(msg, kind || "info");
  }

  async function req(baseUrl, path, opts) {
    opts = opts || {};
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    const tok = authToken();
    if (tok) headers.Authorization = "Bearer " + tok;
    const r = await fetch(baseUrl + path, {
      method: opts.method || "GET",
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await r.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { detail: text }; }
    if (!r.ok) {
      if ((r.status === 402 || r.status === 429) && window.ArenaQuotaGuard) window.ArenaQuotaGuard.report(r.status, data.detail || data.message);
      const e = new Error(data.detail || data.message || `HTTP ${r.status}`);
      e.status = r.status;
      e.data = data;
      throw e;
    }
    if (window.ArenaQuotaGuard) window.ArenaQuotaGuard.reset();
    return data;
  }

  const arena = (p, o) => req(ARENA_API, p, o);
  const billing = (p, o) => req(BILLING_API, p, o);

  function injectStyles() {
    if (el("arena-enh-css")) return;
    const st = document.createElement("style");
    st.id = "arena-enh-css";
    st.textContent = `
      .ae-bar{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--line,#232a3c)}
      .ae-qbtn{appearance:none;background:var(--surface3,#1f2638);border:1px solid var(--line-strong,#333d57);color:var(--text,#f1f4f9);border-radius:7px;padding:5px 9px;font-size:11.5px;font-weight:600;cursor:pointer;min-height:30px;transition:background .15s,border-color .15s}
      .ae-qbtn:hover{background:#283148;border-color:var(--neon-blue,#0ea5e9)}
      .ae-qbtn.primary{background:rgba(14,165,233,.16);border-color:rgba(14,165,233,.5);color:#7dd3fc}
      .ae-qbtn.amber{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.45);color:#fcd34d}
      .ae-qbtn.green{background:rgba(34,197,94,.14);border-color:rgba(34,197,94,.45);color:#86efac}
      .ae-qbtn.red{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.45);color:#fca5a5}
      .ae-tab-badge{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:700;padding:2px 7px;border-radius:99px;background:rgba(245,158,11,.16);color:#fcd34d;border:1px solid rgba(245,158,11,.4);margin-left:6px}
      .ae-fab-bar{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 12px;align-items:center}
      .ae-backdrop{position:fixed;inset:0;background:rgba(4,6,12,.76);backdrop-filter:blur(4px);z-index:9200;display:flex;align-items:center;justify-content:center;padding:14px}
      .ae-modal{background:var(--surface,#111520);border:1px solid var(--line-strong,#333d57);border-radius:14px;width:100%;max-width:760px;max-height:90vh;overflow:auto;color:var(--text,#f1f4f9);box-shadow:0 24px 70px rgba(0,0,0,.6)}
      .ae-modal.narrow{max-width:520px}
      .ae-mhd{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid var(--line,#232a3c);position:sticky;top:0;background:var(--surface,#111520);z-index:2}
      .ae-mhd h3{margin:0;font-size:15.5px;font-weight:700}
      .ae-mbd{padding:16px 18px}
      .ae-close{background:transparent;border:1px solid var(--line-strong,#333d57);color:var(--muted,#9aa5ba);border-radius:8px;width:32px;height:32px;font-size:17px;cursor:pointer}
      .ae-close:hover{color:var(--text,#f1f4f9);border-color:var(--text,#f1f4f9)}
      .ae-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
      .ae-kpi{background:var(--surface2,#171c2a);border:1px solid var(--line,#232a3c);border-radius:10px;padding:12px}
      .ae-kpi small{display:block;color:var(--muted,#9aa5ba);font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.03em}
      .ae-kpi b{display:block;font-size:19px;margin-top:4px;font-family:"JetBrains Mono",monospace}
      .ae-chip{display:inline-flex;align-items:center;padding:5px 10px;border-radius:99px;font-size:11.5px;font-weight:600;background:var(--surface2,#171c2a);border:1px solid var(--line-strong,#333d57);color:var(--muted,#9aa5ba);cursor:pointer;margin:0 4px 4px 0}
      .ae-chip.active{background:rgba(14,165,233,.2);border-color:var(--neon-blue,#0ea5e9);color:#e0f2fe}
      .ae-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--line,#232a3c);background:var(--surface2,#171c2a);border-radius:10px;margin-bottom:8px;flex-wrap:wrap}
      .ae-heat{display:grid;grid-template-columns:repeat(12,1fr);gap:4px;margin-top:8px}
      .ae-hcell{border-radius:5px;padding:6px 2px;text-align:center;font-size:10px;font-family:"JetBrains Mono",monospace;border:1px solid var(--line,#232a3c)}
      .ae-inp{width:100%;background:var(--bg,#080a0f);border:1px solid var(--line-strong,#333d57);color:var(--text,#f1f4f9);border-radius:8px;padding:8px 10px;font:inherit;min-height:38px}
      .ae-inp:focus{outline:none;border-color:var(--neon-blue,#0ea5e9)}
      .ae-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}
      .ae-dot.on{background:#22c55e;box-shadow:0 0 8px rgba(34,197,94,.7)}
      .ae-dot.off{background:#ef4444}
      .ae-cmd-item{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-radius:8px;cursor:pointer;border:1px solid transparent}
      .ae-cmd-item:hover{background:var(--surface3,#1f2638);border-color:var(--line-strong,#333d57)}
      .ae-att-ok{color:#86efac;font-weight:700;font-size:11.5px}
      .ae-att-no{color:#fcd34d;font-weight:700;font-size:11.5px}
      @media(max-width:640px){.ae-heat{grid-template-columns:repeat(6,1fr)}.ae-modal{max-height:94vh}}
      @media(prefers-reduced-motion:reduce){.ae-qbtn{transition:none}}
    `;
    document.head.appendChild(st);
  }

  function closeModal() {
    document.querySelectorAll(".ae-backdrop").forEach((b) => b.remove());
  }

  function openModal(title, bodyHtml, opts) {
    opts = opts || {};
    closeModal();
    const bd = document.createElement("div");
    bd.className = "ae-backdrop";
    bd.innerHTML = `<div class="ae-modal ${opts.narrow ? "narrow" : ""}" role="dialog" aria-modal="true" aria-label="${escHtml(title)}">
      <div class="ae-mhd"><h3>${escHtml(title)}</h3><button type="button" class="ae-close" aria-label="Tutup">&times;</button></div>
      <div class="ae-mbd">${bodyHtml}</div>
    </div>`;
    bd.addEventListener("click", (e) => { if (e.target === bd) closeModal(); });
    bd.querySelector(".ae-close").addEventListener("click", closeModal);
    document.body.appendChild(bd);
    return bd;
  }

  function playChime() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = 880; g.gain.value = 0.08;
      o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + 0.18);
    } catch { /* noop */ }
  }

  async function compressImageToWebp(file, maxW) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => {
        const img = new Image();
        img.onload = () => {
          const w = Math.min(maxW || 900, img.width);
          const h = Math.round(img.height * (w / img.width));
          const cv = document.createElement("canvas");
          cv.width = w; cv.height = h;
          cv.getContext("2d").drawImage(img, 0, 0, w, h);
          const url = cv.toDataURL("image/webp", 0.72);
          resolve(url);
        };
        img.onerror = () => reject(new Error("Gambar gagal dibaca."));
        img.src = String(r.result);
      };
      r.onerror = () => reject(new Error("File gagal dibaca."));
      r.readAsDataURL(file);
    });
  }

  // ---- Telemetry ----
  function reportError(message, route, code) {
    if (Date.now() - state.lastErrAt < 8000) return;
    state.lastErrAt = Date.now();
    fetch(ARENA_API + "/api/telemetry/error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "web-dashboard", message: String(message || "error").slice(0, 300), route: route || location.pathname, code: code || "" }),
    }).catch(() => {});
  }
  window.addEventListener("error", (e) => { if (e && e.message) reportError(e.message, location.pathname, "js_error"); });
  window.addEventListener("unhandledrejection", (e) => { if (e && e.reason) reportError(e.reason.message || String(e.reason), location.pathname, "promise_rejection"); });

  // ---- Service Worker & PWA Install ----
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/static/sw.js", { scope: "/" }).catch(() => {});
  }
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); state.deferredInstall = e; });

  // ---- Fetch Tabs + KDS + Optional Modules (deduped & target-scoped to save quota) ----
  let lastModFetchAt = 0;
  let lastEnhPollAt = 0;
  let lastEnhRunAt = 0;
  let enhInFlight = null;
  function applyBookings(bks) {
    const nowMs = Date.now();
    state.bkPending = bks.filter((b) => b.status === "pending_dp").length;
    state.bkSoon = bks.filter((b) => ["pending_dp", "confirmed"].includes(b.status) && new Date(b.start_at).getTime() >= nowMs - 15 * 60_000 && new Date(b.start_at).getTime() <= nowMs + 30 * 60_000);
    const bb = el("ae-bk-cnt");
    if (bb) { bb.textContent = String(state.bkPending + state.bkSoon.length); bb.style.display = (state.bkPending + state.bkSoon.length) > 0 ? "inline-flex" : "none"; }
    renderBookingBanner();
  }
  async function refreshKdsAndTabs() {
    if (!authToken() || !isStaff()) return;
    if (window.ArenaQuotaGuard && !window.ArenaQuotaGuard.canPoll()) return;
    const [tabsRes, kdsRes] = await Promise.all([
      arena("/api/unit-tabs").catch(() => ({ tabs: state.tabs })),
      arena("/api/kds/orders").catch(() => ({ orders: [] })),
    ]);
    state.tabs = tabsRes.tabs || {};
    const newCnt = (kdsRes.orders || []).length;
    if (newCnt > state.kdsCount && state.kdsCount >= 0 && document.hasFocus()) playChime();
    state.kdsCount = newCnt;
    const kb = el("ae-kds-cnt");
    if (kb) kb.textContent = String(newCnt);
    enhanceUnitCards();
  }
  async function refreshBookingsOnly() {
    if (!authToken() || !isStaff()) return;
    if (window.ArenaQuotaGuard && !window.ArenaQuotaGuard.canPoll()) return;
    const bkRes = await arena("/api/bookings").catch(() => ({ bookings: [] }));
    applyBookings(bkRes.bookings || []);
  }
  async function refreshArenaState(force) {
    if (!authToken() || !isStaff()) return;
    if (window.ArenaQuotaGuard && !window.ArenaQuotaGuard.canPoll()) return;
    if (!force && enhInFlight) return enhInFlight;
    if (!force && Date.now() - lastEnhRunAt < 3000) return;
    lastEnhRunAt = Date.now();
    enhInFlight = (async () => {
      try {
        const needMods = !lastModFetchAt || (Date.now() - lastModFetchAt) > 3600000;
        const [tabsRes, kdsRes, modRes, bkRes] = await Promise.all([
          arena("/api/unit-tabs").catch(() => ({ tabs: state.tabs })),
          arena("/api/kds/orders").catch(() => ({ orders: [] })),
          needMods ? arena("/api/config/modules").then((d) => { lastModFetchAt = Date.now(); return d; }).catch(() => ({ optional_modules: state.modules })) : Promise.resolve({ optional_modules: state.modules }),
          arena("/api/bookings").catch(() => ({ bookings: [] })),
        ]);
        state.tabs = tabsRes.tabs || {};
        const newCnt = (kdsRes.orders || []).length;
        if (newCnt > state.kdsCount && state.kdsCount >= 0 && document.hasFocus()) playChime();
        state.kdsCount = newCnt;
        applyBookings(bkRes.bookings || []);
        if (modRes.optional_modules) { state.modules = modRes.optional_modules; applyOptionalModules(); }
        const kb = el("ae-kds-cnt");
        if (kb) kb.textContent = String(newCnt);
        enhanceUnitCards();
      } catch { /* noop */ }
      finally { enhInFlight = null; }
    })();
    return enhInFlight;
  }

  function applyOptionalModules() {
    const anyOpt = Object.values(state.modules || {}).some(Boolean);
    document.querySelectorAll('nav.sb-nav button[data-nav-key="ops"]').forEach((btn) => {
      if (!isOwner()) return;
      btn.style.display = anyOpt ? "" : "none";
    });
  }

  // ---- Unit Card Quick Actions & Tab Badges (synchronous, zero layout shift!) ----
  const PROMO_2J_END_MS = new Date("2027-01-05T16:59:59Z").getTime();
  const JAN6_START_MS = new Date("2027-01-05T17:00:00Z").getTime();
  function renderBookingBanner() {
    const gridBar = el("grid-bar");
    if (!gridBar) return;
    let bn = el("ae-bk-banner");
    if (!state.bkPending && !state.bkSoon.length) { if (bn) bn.remove(); return; }
    if (!bn) {
      bn = document.createElement("div");
      bn.id = "ae-bk-banner";
      bn.style.cssText = "background:rgba(245,158,11,.13);border:1px solid rgba(245,158,11,.45);color:#fde68a;border-radius:10px;padding:9px 12px;margin:0 0 10px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px";
      gridBar.parentNode.insertBefore(bn, gridBar);
    }
    const parts = [];
    if (state.bkPending) parts.push(`${state.bkPending} booking menunggu konfirmasi DP`);
    if (state.bkSoon.length) parts.push(`${state.bkSoon.length} booking mulai <= 30 menit`);
    bn.innerHTML = `<span><b>Booking Online:</b> ${escHtml(parts.join(" · "))}</span><button type="button" class="ae-qbtn amber" id="ae-bk-open">Lihat Booking</button>`;
    bn.querySelector("#ae-bk-open").addEventListener("click", openBookingsModal);
  }
  function promo2jLabelFor(p) {
    const now = Date.now();
    const cm = String((p && (p.console_model || p.name)) || "").toLowerCase();
    const isPs45 = cm.includes("ps4") || cm.includes("ps5");
    if (!isPs45) return { eligible: false, text: "+2 Jam", bonusMin: 0, discountRp: 0, note: "" };
    if (now <= PROMO_2J_END_MS) {
      return { eligible: true, text: "+2J (+30m+Minum)", bonusMin: 30, discountRp: 0, note: " + Es Teh/Kopi" };
    }
    if (now >= JAN6_START_MS) {
      return { eligible: true, text: "+2J (Hemat 5k+Teh)", bonusMin: 0, discountRp: 5000, note: " + Es Teh Manis" };
    }
    return { eligible: false, text: "+2 Jam", bonusMin: 0, discountRp: 0, note: "" };
  }
  function estPriceFor(p, mins) {
    const tiers = (window.S && window.S.tiers) || [];
    const t = tiers.find((x) => p.default_tier_id && x.id === p.default_tier_id)
      || tiers.find((x) => p.active_tier && String(x.tier_name).toUpperCase() === String(p.active_tier).toUpperCase())
      || tiers.find((x) => p.console_model && String(x.tier_name).toUpperCase().includes(String(p.console_model).toUpperCase()));
    const pph = t ? Number(t.price_per_hour || 0) : 0;
    return { price: pph ? Math.round(((pph * mins) / 60) / 100) * 100 : 0, tierName: t ? t.tier_name : String(p.console_model || "PS").toUpperCase() };
  }
  function openQuickPayModal(p, mins, isExtend) {
    const est = estPriceFor(p, mins);
    const pr = mins >= 120 ? promo2jLabelFor(p) : { eligible: false, bonusMin: 0, discountRp: 0, note: "" };
    const netPrice = Math.max(0, est.price - (pr.discountRp || 0));
    openModal(`${isExtend ? "Tambah Waktu" : "Mulai Sesi"} · ${p.name}`, `
      <div class="ae-kpi" style="margin-bottom:12px">
        <small>${escHtml(est.tierName)} · ${mins / 60} Jam${pr.bonusMin ? ` + ${pr.bonusMin}m GRATIS` : ""}${pr.note ? escHtml(pr.note) : ""}</small>
        <b>${est.price ? rp(netPrice) : "Sesuai tarif aktif"}</b>
        ${pr.discountRp && est.price ? `<div style="font-size:11.5px;color:#86efac">Hemat ${rp(pr.discountRp)} (normal ${rp(est.price)})</div>` : ""}
      </div>
      <div style="font-size:12.5px;color:var(--muted);margin-bottom:10px">Pilih metode pembayaran:</div>
      <div class="ae-grid2">
        <button type="button" class="ae-qbtn green" id="ae-qp-tunai" style="min-height:48px;font-size:14px">Tunai (Laci)</button>
        <button type="button" class="ae-qbtn primary" id="ae-qp-qris" style="min-height:48px;font-size:14px">QRIS</button>
      </div>`, { narrow: true });
    let quickBusy = false;
    const go = async (pay) => {
      if (quickBusy) return;
      quickBusy = true;
      const tBtn = el("ae-qp-tunai");
      const qBtn = el("ae-qp-qris");
      if (tBtn) tBtn.disabled = true;
      if (qBtn) qBtn.disabled = true;
      const run = async (setBusy) => {
        try {
          const reqId = (typeof window.uiGenReqId === "function") ? window.uiGenReqId() : `qp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          const res = isExtend
            ? await billing(`/api/sessions/${p.id}/extend`, { method: "POST", headers: { "X-Idempotency-Key": reqId }, body: { minutes: mins, pay_method: pay, apply_promo: true, client_req_id: reqId } })
            : await billing(`/api/pcs/${p.id}/sessions`, { method: "POST", headers: { "X-Idempotency-Key": reqId }, body: { minutes: mins, tier_id: p.default_tier_id || null, pay_method: pay, apply_promo: true, client_req_id: reqId } });
          if (setBusy) setBusy(`Menyinkronkan ke TV ${p.name}...`, "Menunggu konfirmasi waktu aktif.");
          if (typeof window.api === "function") {
            const d = await window.api("/api/pcs");
            window.ingestPcs(d);
            window.updateGrid(true);
            enhanceUnitCards();
          }
          toastMsg(`${p.name} ${isExtend ? "+" + mins + "m" : "dimulai"} (${pay.toUpperCase()})${res.bonus_minutes ? ` (+${res.bonus_minutes}m GRATIS!)` : ""}`, "ok");
          closeModal();
        } catch (e) {
          toastMsg(e.message || "Gagal memproses aksi cepat", "err");
          quickBusy = false;
          if (tBtn) tBtn.disabled = false;
          if (qBtn) qBtn.disabled = false;
        }
      };
      const label = `${isExtend ? "Menambah +" + mins + " mnt ke" : "Memulai sesi di"} ${p.name}...`;
      if (typeof window.uiWithBusyOverlay === "function") {
        await window.uiWithBusyOverlay(label, run, "Mohon tunggu, jangan klik dua kali.");
      } else {
        await run();
      }
    };
    el("ae-qp-tunai").addEventListener("click", () => go("tunai"));
    el("ae-qp-qris").addEventListener("click", () => go("qris"));
  }
  function enhanceUnitCards() {
    if (!isStaff()) return;
    document.querySelectorAll("#grid .card[data-pc]").forEach((card) => {
      const pcId = Number(card.dataset.pc);
      const tab = state.tabs[String(pcId)];
      const nameWrap = card.querySelector(".uc-name-wrap");
      if (nameWrap) {
        let tb = nameWrap.querySelector(".ae-tab-badge");
        if (tab && tab.total > 0) {
          if (!tb) { tb = document.createElement("span"); tb.className = "ae-tab-badge"; nameWrap.appendChild(tb); }
          const want = `Tab ${rp(tab.total)}`;
          if (tb.textContent !== want) tb.textContent = want;
        } else if (tb) tb.remove();
      }
      if (card.querySelector(".ae-bar")) return;
      const p = window.S && window.S.pcs ? window.S.pcs.get(pcId) : null;
      if (!p) return;
      const st = p.status || (p.online ? "available" : "offline");
      if (st !== "available" && st !== "in_use") return;
      if (st === "in_use" && p.session && !p.session.is_open_billing) {
        const rem = Number(p.session.remaining_seconds || 0);
        if (rem > 0 && rem <= 300) { card.style.borderColor = "rgba(245,158,11,.7)"; card.title = "Sisa <= 5 menit — tawarkan tambah waktu + promo!"; }
      }
      const bar = document.createElement("div");
      bar.className = "ae-bar";
      bar.addEventListener("click", (e) => e.stopPropagation());
      bar.addEventListener("keydown", (e) => e.stopPropagation());
      if (st === "available") {
        const p2 = promo2jLabelFor(p);
        bar.innerHTML = `
          <button type="button" class="ae-qbtn primary" data-act="start60">+1 Jam</button>
          <button type="button" class="ae-qbtn ${p2.eligible ? "green" : ""}" data-act="start120">${p2.text}</button>
          <button type="button" class="ae-qbtn amber" data-act="tab">Tab F&amp;B</button>`;
      } else {
        bar.innerHTML = `
          <button type="button" class="ae-qbtn primary" data-act="ext60">+1 Jam</button>
          <button type="button" class="ae-qbtn amber" data-act="tab">Tab F&amp;B</button>
          <button type="button" class="ae-qbtn" data-act="print">Cetak</button>`;
      }
      bar.querySelectorAll("button[data-act]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const act = btn.dataset.act;
          if (act === "start60") openQuickPayModal(p, 60, false);
          else if (act === "start120") openQuickPayModal(p, 120, false);
          else if (act === "ext60") openQuickPayModal(p, 60, true);
          else if (act === "tab") openUnitTabModal(pcId);
          else if (act === "print") printUnifiedReceipt(pcId);
        });
      });
      card.appendChild(bar);
    });
  }

  // ---- Action Bar Injected Above Grid ----
  function injectActionBar() {
    if (!isStaff()) return;
    const gridBar = el("grid-bar");
    if (!gridBar || el("ae-fab-bar")) return;
    const bar = document.createElement("div");
    bar.id = "ae-fab-bar";
    bar.className = "ae-fab-bar";
    bar.innerHTML = `
      <button type="button" class="ae-qbtn primary" id="ae-btn-cmd" title="Shortcut Ctrl+K">Cari Cepat (Ctrl+K)</button>
      <button type="button" class="ae-qbtn amber" id="ae-btn-kds">Dapur / KDS (<span id="ae-kds-cnt">${state.kdsCount}</span>)</button>
      <button type="button" class="ae-qbtn" id="ae-btn-bk">Booking Online <span id="ae-bk-cnt" class="ae-tab-badge" style="margin-left:4px;display:${(state.bkPending + state.bkSoon.length) > 0 ? "inline-flex" : "none"}">${state.bkPending + state.bkSoon.length}</span></button>
      <button type="button" class="ae-qbtn" id="ae-btn-tvh">Status TV</button>
      ${isOwner() ? `
        <button type="button" class="ae-qbtn green" id="ae-btn-pulse">Owner Pulse</button>
        <button type="button" class="ae-qbtn" id="ae-btn-hpp">Isi HPP &amp; Stok</button>
        <button type="button" class="ae-qbtn" id="ae-btn-hh">Happy Hour</button>
        <button type="button" class="ae-qbtn" id="ae-btn-export">Export Data</button>
      ` : ""}
    `;
    gridBar.parentNode.insertBefore(bar, gridBar);
    el("ae-btn-cmd").addEventListener("click", openCommandPalette);
    el("ae-btn-kds").addEventListener("click", openKdsModal);
    el("ae-btn-bk").addEventListener("click", openBookingsModal);
    el("ae-btn-tvh").addEventListener("click", openTvHealthModal);
    if (isOwner()) {
      el("ae-btn-pulse").addEventListener("click", openOwnerPulseModal);
      el("ae-btn-hpp").addEventListener("click", openBulkHppModal);
      el("ae-btn-hh").addEventListener("click", openHappyHourModal);
      el("ae-btn-export").addEventListener("click", openExportModal);
    }
  }

  // ---- Expense Presets Injected Inside Kasir Tab ----
  function injectExpensePresets() {
    if (!isStaff()) return;
    const xlist = el("xlist");
    if (!xlist || el("ae-exp-presets")) return;
    const box = document.createElement("div");
    box.id = "ae-exp-presets";
    box.style.margin = "8px 0 12px";
    box.innerHTML = `<div style="font-size:11.5px;color:var(--muted);margin-bottom:6px;font-weight:600">Catat Cepat Pengeluaran Harian (opsional foto nota):</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${EXP_PRESETS.map((p, i) => `<button type="button" class="ae-qbtn" data-ep="${i}">+ ${escHtml(p.label)} (${rp(p.harga)})</button>`).join("")}
      </div>`;
    xlist.parentNode.insertBefore(box, xlist);
    box.querySelectorAll("button[data-ep]").forEach((b) => {
      b.addEventListener("click", () => openQuickExpenseModal(EXP_PRESETS[Number(b.dataset.ep)]));
    });
  }

  function openQuickExpenseModal(preset) {
    const bd = openModal(`Catat Pengeluaran: ${preset.label}`, `
      <div style="display:grid;gap:10px">
        <div><label style="font-size:12px;color:var(--muted)">Item</label><input class="ae-inp" id="ae-ex-name" value="${escHtml(preset.label)}"></div>
        <div class="ae-grid2">
          <div><label style="font-size:12px;color:var(--muted)">Qty (${escHtml(preset.satuan)})</label><input class="ae-inp" id="ae-ex-qty" type="number" min="1" value="1"></div>
          <div><label style="font-size:12px;color:var(--muted)">Harga Satuan (Rp)</label><input class="ae-inp" id="ae-ex-price" type="number" min="100" value="${preset.harga}"></div>
        </div>
        <div><label style="font-size:12px;color:var(--muted)">Sumber Dana</label><select class="ae-inp" id="ae-ex-src"><option value="laci">Laci Kasir (butuh shift aktif)</option><option value="rekening">Rekening / Pribadi Owner</option></select></div>
        <div><label style="font-size:12px;color:var(--muted)">Foto Nota (opsional, otomatis dikompres WebP)</label><input class="ae-inp" id="ae-ex-photo" type="file" accept="image/*" capture="environment"></div>
        <button type="button" class="ae-qbtn green" id="ae-ex-save" style="min-height:42px;font-size:13.5px">Simpan Pengeluaran</button>
      </div>`, { narrow: true });
    el("ae-ex-save").addEventListener("click", async () => {
      const btn = el("ae-ex-save"); btn.disabled = true;
      try {
        let photoUrl = "";
        const fi = el("ae-ex-photo").files && el("ae-ex-photo").files[0];
        if (fi) photoUrl = await compressImageToWebp(fi, 900);
        await arena("/api/expenses/quick", {
          method: "POST",
          body: {
            nama_item: el("ae-ex-name").value.trim(),
            kategori: preset.kategori,
            qty: Number(el("ae-ex-qty").value || 1),
            satuan: preset.satuan,
            harga_satuan: Number(el("ae-ex-price").value || 0),
            sumber: el("ae-ex-src").value,
            receipt_photo_url: photoUrl || undefined,
          },
        });
        toastMsg("Pengeluaran tersimpan", "ok");
        closeModal();
        if (typeof window.loadKasir === "function") window.loadKasir();
      } catch (e) { toastMsg(e.message || "Gagal simpan", "err"); btn.disabled = false; }
    });
    return bd;
  }

  // ---- Unified Unit Tab Modal ("Bayar Nanti" Rental + F&B) ----
  async function openUnitTabModal(pcId) {
    const p = window.S && window.S.pcs ? window.S.pcs.get(pcId) : { id: pcId, name: `Unit #${pcId}` };
    const [tabData, prodData] = await Promise.all([
      arena(`/api/pcs/${pcId}/unified-receipt`).catch(() => ({ tab_items: [], tab_total: 0, rental_total: 0 })),
      window.api("/api/products").catch(() => ({ products: [] })),
    ]);
    const prods = (prodData.products || []).filter((x) => x.is_active);
    const items = tabData.tab_items || [];
    const selMods = new Set();
    openModal(`Tab F&B · ${p.name}`, `
      <div class="ae-grid2" style="margin-bottom:12px">
        <div class="ae-kpi"><small>Rental Berjalan</small><b>${rp(tabData.rental_total || 0)}</b></div>
        <div class="ae-kpi"><small>Tab F&amp;B Belum Bayar</small><b>${rp(tabData.tab_total || 0)}</b></div>
      </div>
      <div style="background:var(--surface2);padding:12px;border-radius:10px;border:1px solid var(--line);margin-bottom:12px">
        <div style="font-size:12px;font-weight:700;margin-bottom:8px">Tambah Pesanan ke Tab (Masuk KDS Otomatis)</div>
        <div class="ae-grid2">
          <select class="ae-inp" id="ae-tb-prod">${prods.map((pr) => `<option value="${pr.id}">${escHtml(pr.nama)} (${rp(pr.harga)})</option>`).join("")}</select>
          <input class="ae-inp" id="ae-tb-qty" type="number" min="1" max="50" value="1">
        </div>
        <div style="margin-top:8px" id="ae-tb-mods">${MODIFIERS.map((m) => `<span class="ae-chip" data-mod="${escHtml(m)}">${escHtml(m)}</span>`).join("")}</div>
        <input class="ae-inp" id="ae-tb-note" placeholder="Catatan dapur (opsional)" style="margin-top:6px">
        <button type="button" class="ae-qbtn primary" id="ae-tb-add" style="margin-top:8px;min-height:40px;width:100%">+ Tambah ke Tab &amp; Kirim Dapur</button>
      </div>
      <div style="font-size:12px;font-weight:700;margin-bottom:6px">Item di Tab (${items.length})</div>
      <div id="ae-tb-list">${items.length ? items.map((it) => `
        <div class="ae-row">
          <div><b>${it.qty}x ${escHtml(it.nama)}</b>${it.modifiers ? ` <small style="color:#7dd3fc">[${escHtml(it.modifiers)}]</small>` : ""}<div style="font-size:11.5px;color:var(--muted)">Status: ${escHtml(it.kds_status)} · ${rp(it.subtotal)}</div></div>
          <button type="button" class="ae-qbtn red" data-del="${it.id}">Batal</button>
        </div>`).join("") : `<div style="color:var(--muted);font-size:12.5px;padding:8px 0">Belum ada item tab terbuka.</div>`}
      </div>
      ${items.length ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;padding-top:12px;border-top:1px solid var(--line)">
        <select class="ae-inp" id="ae-tb-pay" style="flex:1;min-width:140px"><option value="tunai">Tunai</option><option value="qris">QRIS</option><option value="transfer">Transfer</option><option value="free">Gratis / Promo</option></select>
        <button type="button" class="ae-qbtn green" id="ae-tb-settle" style="min-height:40px">Bayar Tab (${rp(tabData.tab_total)})</button>
        <button type="button" class="ae-qbtn" id="ae-tb-print" style="min-height:40px">Cetak Struk Gabungan</button>
      </div>` : `<button type="button" class="ae-qbtn" id="ae-tb-print" style="margin-top:8px">Cetak Struk Sesi</button>`}
    `);
    document.querySelectorAll("#ae-tb-mods .ae-chip").forEach((c) => {
      c.addEventListener("click", () => {
        const m = c.dataset.mod;
        if (selMods.has(m)) selMods.delete(m); else selMods.add(m);
        c.classList.toggle("active", selMods.has(m));
      });
    });
    el("ae-tb-add").addEventListener("click", async () => {
      try {
        await arena(`/api/pcs/${pcId}/tab`, {
          method: "POST",
          body: { product_id: Number(el("ae-tb-prod").value), qty: Number(el("ae-tb-qty").value || 1), modifiers: Array.from(selMods).join(", "), note: el("ae-tb-note").value.trim() },
        });
        toastMsg("Masuk Tab & Antrean Dapur", "ok");
        await refreshArenaState();
        openUnitTabModal(pcId);
      } catch (e) { toastMsg(e.message, "err"); }
    });
    document.querySelectorAll("#ae-tb-list button[data-del]").forEach((b) => {
      b.addEventListener("click", async () => {
        try { await arena(`/api/tab-items/${b.dataset.del}`, { method: "DELETE" }); await refreshArenaState(); openUnitTabModal(pcId); }
        catch (e) { toastMsg(e.message, "err"); }
      });
    });
    const sb = el("ae-tb-settle");
    if (sb) sb.addEventListener("click", async () => {
      sb.disabled = true;
      try {
        const res = await arena(`/api/pcs/${pcId}/tab/settle`, { method: "POST", body: { pay_method: el("ae-tb-pay").value } });
        toastMsg(`Tab ${p.name} lunas (${rp(res.total)})`, "ok");
        await refreshArenaState();
        if (window.PGThermalReceipt && window.PGThermalReceipt.print) {
          window.PGThermalReceipt.print({
            invoice_no: `TAB-${res.sale_id}`,
            cashier: (window.S.user && window.S.user.username) || "kasir",
            pay_method: res.pay_method,
            seat: p.name,
            items: (res.items || []).map((i) => ({ nama: i.nama + (i.modifiers ? ` [${i.modifiers}]` : ""), qty: i.qty, harga: i.harga, subtotal: i.subtotal })),
            total: res.total,
          });
        }
        closeModal();
      } catch (e) { toastMsg(e.message, "err"); sb.disabled = false; }
    });
    el("ae-tb-print").addEventListener("click", () => printUnifiedReceipt(pcId));
  }

  async function printUnifiedReceipt(pcId) {
    try {
      const r = await arena(`/api/pcs/${pcId}/unified-receipt`);
      const items = [];
      if (r.rental_minutes > 0) items.push({ nama: `Sewa ${r.pc_name} (${r.tier})`, qty: `${r.rental_minutes}m`, harga: r.rental_total, subtotal: r.rental_total });
      (r.tab_items || []).forEach((it) => items.push({ nama: it.nama + (it.modifiers ? ` [${it.modifiers}]` : ""), qty: it.qty, harga: it.harga, subtotal: it.subtotal }));
      if (window.PGThermalReceipt && window.PGThermalReceipt.openPreview) {
        window.PGThermalReceipt.openPreview({ invoice_no: `UNIT-${pcId}`, cashier: r.cashier, seat: r.pc_name, pay_method: "GABUNGAN", items, total: r.grand_total });
      } else {
        openModal(`Ringkasan Struk ${r.pc_name}`, items.map((i) => `<div class="ae-row"><span>${escHtml(i.nama)} (${escHtml(i.qty)})</span><b>${rp(i.subtotal)}</b></div>`).join("") + `<div class="ae-kpi" style="margin-top:10px"><small>Total Gabungan</small><b>${rp(r.grand_total)}</b></div>`, { narrow: true });
      }
    } catch (e) { toastMsg(e.message, "err"); }
  }

  // ---- KDS Kitchen Order Board ----
  async function openKdsModal() {
    const res = await arena("/api/kds/orders").catch((e) => { toastMsg(e.message, "err"); return { orders: [] }; });
    const orders = res.orders || [];
    const nextMap = { pending: "preparing", preparing: "ready", ready: "served" };
    const lblMap = { pending: "Menunggu", preparing: "Dimasak", ready: "Siap Antar", served: "Selesai" };
    const actMap = { pending: "Mulai Masak", preparing: "Siap Antar", ready: "Tandai Diantar" };
    openModal(`Antrean Dapur / KDS (${orders.length})`, orders.length ? orders.map((o) => `
      <div class="ae-row">
        <div>
          <span class="ae-tab-badge" style="margin-left:0;margin-right:6px">${escHtml(o.seat)}</span>
          <b>${escHtml(o.label)}</b>
          ${o.note ? `<div style="font-size:11.5px;color:#fcd34d">Catatan: ${escHtml(o.note)}</div>` : ""}
          <div style="font-size:11px;color:var(--muted)">${escHtml(lblMap[o.status] || o.status)} · ${escHtml(o.cashier || "-")} · ${new Date(o.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</div>
        </div>
        <button type="button" class="ae-qbtn green" data-src="${escHtml(o.source)}" data-id="${o.id}" data-next="${nextMap[o.status] || "served"}">${escHtml(actMap[o.status] || "Selesai")}</button>
      </div>`).join("") : `<div style="color:var(--muted);padding:16px 0;text-align:center">Semua pesanan dapur sudah selesai diantar.</div>`);
    document.querySelectorAll(".ae-modal button[data-next]").forEach((b) => {
      b.addEventListener("click", async () => {
        try {
          await arena(`/api/kds/${b.dataset.src}/${b.dataset.id}`, { method: "PATCH", body: { status: b.dataset.next } });
          await refreshArenaState();
          openKdsModal();
        } catch (e) { toastMsg(e.message, "err"); }
      });
    });
  }

  // ---- Bulk HPP & Stock Wizard ----
  async function openBulkHppModal() {
    const prodRes = await window.api("/api/products").catch(() => ({ products: [] }));
    const active = (prodRes.products || []).filter((p) => p.is_active);
    openModal("Isi HPP & Stok Cepat (Margin Nyata)", `
      <p style="font-size:12.5px;color:var(--muted);margin-top:0">Isi modal (HPP) dan stok saat ini agar laporan laba bersih &amp; peringatan stok habis akurat. Kosongkan stok untuk item tanpa batas.</p>
      <div style="max-height:55vh;overflow:auto">
        ${active.map((p) => `
          <div class="ae-row" data-pid="${p.id}">
            <div style="min-width:160px"><b>${escHtml(p.nama)}</b><div style="font-size:11px;color:var(--muted)">Jual ${rp(p.harga)} · ${escHtml(p.kategori)}</div></div>
            <div style="display:flex;gap:6px;flex:1;max-width:360px">
              <input class="ae-inp ae-hpp" type="number" min="0" placeholder="HPP Rp" value="${p.hpp || 0}" aria-label="HPP ${escHtml(p.nama)}">
              <input class="ae-inp ae-stk" type="number" min="0" placeholder="Stok ∞" value="${p.stok == null ? "" : p.stok}" aria-label="Stok ${escHtml(p.nama)}">
              <input class="ae-inp ae-smin" type="number" min="0" placeholder="Min 5" value="${p.stok_min == null ? 5 : p.stok_min}" aria-label="Stok minimum ${escHtml(p.nama)}">
            </div>
          </div>`).join("")}
      </div>
      <button type="button" class="ae-qbtn green" id="ae-hpp-save" style="width:100%;min-height:42px;margin-top:12px">Simpan Semua HPP &amp; Stok</button>
    `);
    el("ae-hpp-save").addEventListener("click", async () => {
      const items = [];
      document.querySelectorAll(".ae-modal [data-pid]").forEach((row) => {
        items.push({
          id: Number(row.dataset.pid),
          hpp: row.querySelector(".ae-hpp").value,
          stok: row.querySelector(".ae-stk").value,
          stok_min: row.querySelector(".ae-smin") ? row.querySelector(".ae-smin").value : 5,
        });
      });
      try {
        const res = await arena("/api/products/bulk-hpp", { method: "PATCH", body: { items } });
        toastMsg(`${res.updated} menu diperbarui`, "ok");
        closeModal();
      } catch (e) { toastMsg(e.message, "err"); }
    });
  }

  // ---- Owner Command Center (Mobile Pulse) ----
  async function openOwnerPulseModal() {
    const p = await arena("/api/owner/pulse").catch((e) => { toastMsg(e.message, "err"); return null; });
    if (!p) return;
    const mods = await arena("/api/config/modules").catch(() => ({ optional_modules: state.modules, handover_require_attendance: false }));
    const shSum = p.active_shift && p.active_shift.summary;
    const deltaSign = p.delta_pct >= 0 ? "+" : "";
    openModal(`Owner Command Center (${p.date})`, `
      <div class="ae-grid2">
        <div class="ae-kpi"><small>Omzet Hari Ini</small><b>${rp(p.today_total)}</b><div style="font-size:11px;color:${p.delta_pct >= 0 ? "#86efac" : "#fca5a5"}">${deltaSign}${p.delta_pct}% vs rata2 7 hari (${rp(p.avg_7d)})</div></div>
        <div class="ae-kpi"><small>Tunai / QRIS / F&amp;B</small><b style="font-size:14px">${rp(p.split.tunai)} / ${rp(p.split.qris)}</b><div style="font-size:11px;color:var(--muted)">F&amp;B: ${rp(p.split.fnb)} · Keluar: ${rp(p.expenses_today)}</div></div>
        <div class="ae-kpi"><small>Shift Aktif</small><b style="font-size:15px">${p.active_shift ? `#${p.active_shift.id} (${escHtml(p.active_shift.cashier)})` : "Tidak ada"}</b><div style="font-size:11px;color:var(--muted)">Est. laci: ${shSum ? rp(shSum.kas_seharusnya) : "-"}</div></div>
        <div class="ae-kpi"><small>Kesehatan Data</small><b style="font-size:15px">${p.fnb_health.missing_hpp} HPP 0</b><div style="font-size:11px;color:var(--muted)">Error 24j: ${p.error_logs_24h} · Stok ∞: ${p.fnb_health.missing_stok}</div></div>
      </div>
      <div style="margin:12px 0;display:flex;flex-wrap:wrap;gap:6px">
        <span class="ae-chip">Selisih 7h: ${p.anomalies.selisih_7d}</span>
        <span class="ae-chip">Void Hari Ini: ${p.anomalies.void_today}</span>
        <span class="ae-chip">Free Manual: ${p.anomalies.manual_free_today}</span>
        <span class="ae-chip">Absen &gt;50m: ${p.anomalies.outside_geofence_7d}</span>
      </div>
      <div style="font-size:12px;font-weight:700;margin-top:12px">Jam Ramai (Heatmap 7 Hari WIB)</div>
      <div class="ae-heat">${(p.heatmap_hours || []).map((h) => {
        const bg = h.intensity === 0 ? "var(--surface2)" : `rgba(14,165,233,${(0.14 + (h.intensity / 100) * 0.65).toFixed(2)})`;
        return `<div class="ae-hcell" style="background:${bg}" title="${h.count} jam-unit">${String(h.hour).padStart(2, "0")}<br><small>${h.count}</small></div>`;
      }).join("")}</div>
      <div style="font-size:12px;font-weight:700;margin-top:14px">Trust Score Kasir (30 Hari — v2)</div>
      ${(p.trust_scores || []).map((t) => `
        <div class="ae-row">
          <div><b>${escHtml(t.full_name || t.username)}</b> <small style="color:var(--muted)">(@${escHtml(t.username)})</small>
          <div style="font-size:11px;color:var(--muted)">Void ${t.signals.void_cnt} · Selisih ${t.signals.selisih_cnt} · Short ${t.signals.short_cnt} · Kas 0 ${t.signals.zero_float_cnt} · Free ${t.signals.manual_free_cnt}</div></div>
          <span class="ae-tab-badge" style="color:${t.level === "healthy" ? "#86efac" : t.level === "watch" ? "#fcd34d" : "#fca5a5"};border-color:currentColor">${t.trust_score}/100</span>
        </div>`).join("")}
      <div style="font-size:12px;font-weight:700;margin-top:14px">Modul Opsional &amp; Otomasi</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px">
        ${Object.keys(mods.optional_modules || {}).map((k) => `<label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;background:var(--surface2);padding:6px 10px;border-radius:8px"><input type="checkbox" class="ae-mod-chk" data-mod="${k}" ${mods.optional_modules[k] ? "checked" : ""}> ${k}</label>`).join("")}
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;background:var(--surface2);padding:6px 10px;border-radius:8px"><input type="checkbox" id="ae-req-att" ${mods.handover_require_attendance ? "checked" : ""}> Wajib absen untuk terima shift</label>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px">
        <button type="button" class="ae-qbtn primary" id="ae-mod-save">Simpan Konfigurasi</button>
        <button type="button" class="ae-qbtn green" id="ae-digest-btn">Kirim Digest WA Owner</button>
        <button type="button" class="ae-qbtn" id="ae-err-btn">Lihat Error Logs</button>
      </div>
    `);
    el("ae-mod-save").addEventListener("click", async () => {
      const om = {};
      document.querySelectorAll(".ae-mod-chk").forEach((c) => { om[c.dataset.mod] = c.checked; });
      await arena("/api/config/modules", { method: "PATCH", body: { optional_modules: om, handover_require_attendance: el("ae-req-att").checked } });
      state.modules = om; applyOptionalModules();
      toastMsg("Konfigurasi disimpan", "ok");
    });
    el("ae-digest-btn").addEventListener("click", async () => {
      try {
        const r = await arena("/api/owner/daily-digest/send", { method: "POST" });
        toastMsg(r.sent ? `Digest WA terkirim ke ${r.to}` : `Belum terkirim (${r.detail})`, r.sent ? "ok" : "warn");
      } catch (e) { toastMsg(e.message, "err"); }
    });
    el("ae-err-btn").addEventListener("click", async () => {
      const er = await arena("/api/owner/error-logs");
      openModal("Error Logs (Terbaru)", (er.logs || []).length ? er.logs.map((l) => `<div class="ae-row"><div><b>${escHtml(l.source)} · ${escHtml(l.code || l.level)}</b><div style="font-size:11.5px;color:var(--muted)">${escHtml(l.message)}</div></div><small>${new Date(l.created_at).toLocaleString("id-ID")}</small></div>`).join("") : `<div style="color:var(--muted)">Belum ada error tercatat.</div>`);
    });
  }

  // ---- Export Center ----
  function openExportModal() {
    openModal("Export Data & Backup (Owner)", `
      <div class="ae-grid2">
        <div><label style="font-size:12px;color:var(--muted)">Data</label><select class="ae-inp" id="ae-ex-type"><option value="transactions">Transaksi Sewa</option><option value="pos_sales">Penjualan F&amp;B</option><option value="shifts">Shifts &amp; Kas</option><option value="expenses">Pengeluaran</option><option value="members">Member (PII masked)</option></select></div>
        <div><label style="font-size:12px;color:var(--muted)">Rentang Hari</label><select class="ae-inp" id="ae-ex-days"><option value="30">30 Hari</option><option value="90">90 Hari</option><option value="365">1 Tahun</option></select></div>
      </div>
      <div style="display:flex;gap:8px;margin-top:14px">
        <button type="button" class="ae-qbtn green" id="ae-dl-csv" style="flex:1;min-height:42px">Download CSV (Excel)</button>
        <button type="button" class="ae-qbtn primary" id="ae-dl-json" style="flex:1;min-height:42px">Download JSON</button>
      </div>`, { narrow: true });
    const dl = async (fmt) => {
      try {
        const type = el("ae-ex-type").value, days = el("ae-ex-days").value;
        const r = await fetch(`${ARENA_API}/api/owner/export?type=${type}&days=${days}&format=${fmt}`, { headers: { Authorization: "Bearer " + authToken() } });
        if (!r.ok) throw new Error("Gagal mengunduh export.");
        const blob = await r.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `arenaos-${type}-${days}d.${fmt}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        toastMsg(`Export ${type}.${fmt} diunduh`, "ok");
      } catch (e) { toastMsg(e.message, "err"); }
    };
    el("ae-dl-csv").addEventListener("click", () => dl("csv"));
    el("ae-dl-json").addEventListener("click", () => dl("json"));
  }

  // ---- Happy Hour & Promo Transition ----
  async function openHappyHourModal() {
    const [hhRes, tiersRes] = await Promise.all([arena("/api/happy-hours"), window.api("/api/pricing").catch(() => ({ tiers: [] }))]);
    const rules = hhRes.rules || [];
    const tiers = (tiersRes.tiers || []).filter((t) => t.is_active);
    const jan6 = new Date("2027-01-06T00:00:00+07:00").getTime() - Date.now();
    const daysLeft = Math.max(0, Math.ceil(jan6 / 86400_000));
    openModal("Kalender Promo & Happy Hour", `
      <div class="ae-kpi" style="margin-bottom:12px"><small>Transisi Promo -> Paket Baru &amp; Poin 10%</small><b style="font-size:15px">${daysLeft > 0 ? `${daysLeft} hari menuju 6 Jan 2027` : "Harga Baru, Paket Hemat & Poin 10% AKTIF!"}</b><div style="font-size:11.5px;color:var(--muted)">${daysLeft > 0 ? "Promo lama berakhir 5 Jan 2027 23:59 WIB · Harga baru (7k/15k/25k), paket hemat, member bulanan & poin 10% mulai 6 Jan 2027 00:00 WIB" : "Tarif reguler PS3 7k · PS4 15k · PS5 25k/jam · Paket 2/4/6 jam + F&B · Poin 10% aktif!"}</div></div>
      <div style="background:var(--surface2);padding:12px;border-radius:10px;border:1px solid var(--line);margin-bottom:12px">
        <div class="ae-grid2">
          <input class="ae-inp" id="ae-hh-name" placeholder="Nama (mis. Happy Hour Pagi)">
          <select class="ae-inp" id="ae-hh-tier">${tiers.map((t) => `<option value="${t.id}">${escHtml(t.tier_name)}</option>`).join("")}</select>
          <input class="ae-inp" id="ae-hh-start" type="number" min="0" max="23" value="8" placeholder="Mulai jam">
          <input class="ae-inp" id="ae-hh-end" type="number" min="1" max="24" value="12" placeholder="Selesai jam">
          <input class="ae-inp" id="ae-hh-price" type="number" min="1000" value="7000" placeholder="Harga/jam Rp">
        </div>
        <button type="button" class="ae-qbtn primary" id="ae-hh-add" style="margin-top:8px;width:100%">+ Tambah Aturan Happy Hour</button>
      </div>
      ${rules.length ? rules.map((r) => `
        <div class="ae-row">
          <div><b>${escHtml(r.nama)}</b><div style="font-size:11.5px;color:var(--muted)">Jam ${String(r.start_hour).padStart(2, "0")}:00–${String(r.end_hour).padStart(2, "0")}:00 · ${rp(r.price_per_hour)}/jam</div></div>
          <button type="button" class="ae-qbtn red" data-hh-del="${r.id}">Hapus</button>
        </div>`).join("") : `<div style="color:var(--muted);font-size:12.5px">Belum ada aturan Happy Hour aktif.</div>`}
      <div style="margin-top:12px"><button type="button" class="ae-qbtn green" id="ae-wa-bcast">Broadcast Info Promo ke WA Member</button></div>
    `);
    el("ae-hh-add").addEventListener("click", async () => {
      try {
        await arena("/api/happy-hours", { method: "POST", body: { nama: el("ae-hh-name").value.trim(), tier_id: Number(el("ae-hh-tier").value), start_hour: Number(el("ae-hh-start").value), end_hour: Number(el("ae-hh-end").value), price_per_hour: Number(el("ae-hh-price").value), days_of_week: [1, 2, 3, 4, 5] } });
        toastMsg("Happy Hour ditambahkan", "ok");
        openHappyHourModal();
      } catch (e) { toastMsg(e.message, "err"); }
    });
    document.querySelectorAll("button[data-hh-del]").forEach((b) => {
      b.addEventListener("click", async () => { await arena(`/api/happy-hours/${b.dataset.hhDel}`, { method: "DELETE" }); openHappyHourModal(); });
    });
    el("ae-wa-bcast").addEventListener("click", async () => {
      try {
        const isJan6 = Date.now() >= JAN6_START_MS;
        const payload = isJan6
          ? { promo_judul: "Paket Hemat PS4/PS5 & Poin Member 10%!", promo_detail: "PS4 2j Rp25k (+Es Teh), 4j Rp50k (+Es Teh+Kopi), 6j Rp70k (+Es Teh+Indomie). PS5 2j Rp45k, 4j Rp90k, 6j Rp130k. Bonus poin member 10% tiap pembelian waktu!", berlaku_sampai: "Promo Berjalan" }
          : { promo_judul: "Main 2 Jam Gratis 30 Menit!", promo_detail: "Berlaku untuk PS4 & PS5 s/d 5 Januari 2027. Mulai 6 Jan 2027 harga normal, paket hemat baru & poin member 10% otomatis aktif!", berlaku_sampai: "5 Januari 2027" };
        const res = await req(WA_API, "/api/wa/send-promo", { method: "POST", body: payload });
        toastMsg(`Broadcast selesai: ${res.sent} terkirim, ${res.failed} gagal`, "ok");
      } catch (e) { toastMsg(e.message, "err"); }
    });
  }

  // ---- TV Health Dashboard & Remote Commands + Ad Slides ----
  async function openTvHealthModal() {
    const [tvRes, slRes] = await Promise.all([arena("/api/tv-health"), arena("/api/tv-slides")]);
    const units = tvRes.units || [];
    const slides = slRes.slides || [];
    openModal("Kesehatan TV & Kontrol Jarak Jauh", `
      <div style="font-size:12px;color:var(--muted);margin-bottom:10px">TV idle otomatis sleep setelah 1 menit tidak ada pemain. Kontrol suara &amp; layar langsung terkirim realtime (&lt;1 dtk) untuk kasir, owner, &amp; dev.</div>
      ${units.map((u) => {
        const volTxt = u.is_muted ? "MUTE" : (u.volume_pct != null ? `${u.volume_pct}%` : "-");
        const scrTxt = u.screen_awake === false ? "Sleep" : (u.screen_awake === true ? "Nyala" : "-");
        const remTxt = u.tv_remaining_seconds != null ? `${Math.floor(u.tv_remaining_seconds / 60)}m${String(u.tv_remaining_seconds % 60).padStart(2, "0")}s` : "-";
        const wsTxt = u.ws_connected === true ? "WS ok" : (u.ws_connected === false ? "WS off" : "");
        return `
        <div class="ae-row" style="flex-direction:column;align-items:stretch;gap:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <div>
              <span class="ae-dot ${u.online ? "on" : "off"}"></span><b>${escHtml(u.name)}</b>
              <small style="color:var(--muted)"> ${u.online ? "Online" : "Offline"} · ${escHtml(u.agent_version || "-")} · Layar: <b>${scrTxt}</b> · Timer TV: <b>${remTxt}</b>${wsTxt ? ` · ${wsTxt}` : ""} · Suara: <b>${volTxt}</b> · Antre: ${u.pending_commands}</small>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:4px">
              ${["ping", "wake_screen", "sleep_screen", "hdmi_switch", "restart_app", "force_lock"].map((cmd) => {
                const lbl = cmd === "wake_screen" ? "Bangunkan" : cmd === "sleep_screen" ? "Tidurkan" : cmd.replace("_", " ");
                return `<button type="button" class="ae-qbtn" data-pc="${u.id}" data-cmd="${cmd}">${lbl}</button>`;
              }).join("")}
              ${isOwner() ? `<button type="button" class="ae-qbtn amber" data-pc="${u.id}" data-cmd="update_apk" title="Update APK TV jarak jauh (OTA, timer main otomatis pause & resume)">Update OTA</button>` : ""}
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center">
            <small style="color:var(--muted);margin-right:4px">Suara:</small>
            <button type="button" class="ae-qbtn" data-pc="${u.id}" data-cmd="volume_down">Vol −</button>
            <button type="button" class="ae-qbtn" data-pc="${u.id}" data-cmd="volume_up">Vol +</button>
            <button type="button" class="ae-qbtn ${u.is_muted ? "red" : "amber"}" data-pc="${u.id}" data-cmd="volume_mute">${u.is_muted ? "Unmute" : "Mute"}</button>
            ${[25, 50, 75, 100].map((lvl) => `<button type="button" class="ae-qbtn" data-pc="${u.id}" data-cmd="volume_set" data-level="${lvl}">${lvl}%</button>`).join("")}
          </div>
        </div>`;
      }).join("")}
      <div style="font-size:12px;font-weight:700;margin:14px 0 6px">Slide Promo Layar TV Idle (${slides.length})</div>
      ${slides.map((s) => `<div class="ae-row"><span><b>${escHtml(s.title)}</b> (${s.duration_seconds}s)</span>${isOwner() ? `<button type="button" class="ae-qbtn red" data-sl-del="${s.id}">Hapus</button>` : ""}</div>`).join("")}
      ${isOwner() ? `<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
        <input class="ae-inp" id="ae-sl-title" placeholder="Judul slide" style="flex:1;min-width:140px">
        <input class="ae-inp" id="ae-sl-url" placeholder="https://... gambar" style="flex:1;min-width:160px">
        <button type="button" class="ae-qbtn primary" id="ae-sl-add">+ Tambah Slide</button>
      </div>` : ""}
    `);
    document.querySelectorAll(".ae-modal button[data-cmd]").forEach((b) => {
      b.addEventListener("click", async () => {
        const cmd = b.dataset.cmd;
        if (cmd === "update_apk") {
          const ok = typeof window.uiConfirm === "function"
            ? await window.uiConfirm("Kirim update APK OTA ke unit TV ini sekarang? Timer sesi aktif otomatis dipause saat update dan dilanjut lagi setelah selesai.", { title: "Update APK TV (OTA)", okText: "Kirim Update" })
            : true;
          if (!ok) return;
        }
        b.disabled = true;
        try {
          const payload = b.dataset.level !== undefined ? { level: Number(b.dataset.level) } : {};
          await arena(`/api/tv-health/${b.dataset.pc}/command`, { method: "POST", body: { command: cmd, payload } });
          toastMsg(`Perintah ${cmd}${payload.level != null ? " " + payload.level + "%" : ""} dikirim`, "ok");
          setTimeout(() => { if (document.querySelector(".ae-modal")) openTvHealthModal(); }, 900);
        } catch (e) { toastMsg(e.message, "err"); b.disabled = false; }
      });
    });
    document.querySelectorAll("button[data-sl-del]").forEach((b) => {
      b.addEventListener("click", async () => { await arena(`/api/tv-slides/${b.dataset.slDel}`, { method: "DELETE" }); openTvHealthModal(); });
    });
    const sa = el("ae-sl-add");
    if (sa) sa.addEventListener("click", async () => {
      try { await arena("/api/tv-slides", { method: "POST", body: { title: el("ae-sl-title").value.trim(), image_url: el("ae-sl-url").value.trim() } }); openTvHealthModal(); }
      catch (e) { toastMsg(e.message, "err"); }
    });
  }

  // ---- Online Bookings Queue ----
  async function openBookingsModal() {
    const res = await arena("/api/bookings").catch(() => ({ bookings: [] }));
    const rows = res.bookings || [];
    openModal(`Booking Online (${rows.length})`, rows.length ? rows.map((b) => `
      <div class="ae-row">
        <div><b>${escHtml(b.kode)} · ${escHtml(b.pc_name)}</b> — ${escHtml(b.customer_name)} ${b.customer_hp ? `(${escHtml(b.customer_hp)})` : ""}
        <div style="font-size:11.5px;color:var(--muted)">${new Date(b.start_at).toLocaleString("id-ID")} · ${b.duration_minutes}m · DP ${rp(b.dp_amount)} · <b>${escHtml(b.status)}</b></div></div>
        <div style="display:flex;gap:4px">
          ${b.status === "pending_dp" ? `<button type="button" class="ae-qbtn green" data-bk="${b.id}" data-st="confirmed">Konfirmasi DP</button>` : ""}
          ${b.status === "confirmed" ? `<button type="button" class="ae-qbtn primary" data-bk="${b.id}" data-st="seated">Check-in</button>` : ""}
          ${["pending_dp", "confirmed"].includes(b.status) ? `<button type="button" class="ae-qbtn red" data-bk="${b.id}" data-st="cancelled">Batal</button>` : ""}
        </div>
      </div>`).join("") : `<div style="color:var(--muted);padding:12px 0;text-align:center">Belum ada booking online masuk. Bagikan link <b>/booking</b> ke pelanggan!</div>`);
    document.querySelectorAll("button[data-bk]").forEach((b) => {
      b.addEventListener("click", async () => {
        try { await arena(`/api/bookings/${b.dataset.bk}`, { method: "PATCH", body: { status: b.dataset.st } }); toastMsg("Status booking diperbarui", "ok"); openBookingsModal(); }
        catch (e) { toastMsg(e.message, "err"); }
      });
    });
  }

  // ---- Command Palette (Ctrl+K) ----
  function openCommandPalette() {
    const items = [
      { label: "Tab: Unit TV & PS", run: () => window.switchTab && window.switchTab("grid") },
      { label: "Tab: Kasir F&B", run: () => window.switchTab && window.switchTab("kasir") },
      { label: "Tab: Order Masuk", run: () => window.switchTab && window.switchTab("ops", { navKey: "orders", opsSub: "orders" }) },
      { label: "Tab: Promo & Paket", run: () => window.switchTab && window.switchTab("promos") },
      { label: "Tab: Member", run: () => window.switchTab && window.switchTab("members") },
      { label: "Buka: Antrean Dapur / KDS", run: openKdsModal },
      { label: "Buka: Booking Online", run: openBookingsModal },
      { label: "Buka: Status TV & Kontrol Jarak Jauh", run: openTvHealthModal },
    ];
    if (isOwner()) {
      items.push(
        { label: "Owner: Command Center (Pulse)", run: openOwnerPulseModal },
        { label: "Owner: Isi HPP & Stok Cepat", run: openBulkHppModal },
        { label: "Owner: Happy Hour & Kalender Promo", run: openHappyHourModal },
        { label: "Owner: Export Data / Backup CSV", run: openExportModal }
      );
    }
    if (window.S && window.S.pcs) {
      window.S.pcs.forEach((p) => items.push({ label: `Unit: ${p.name} (${p.status})`, run: () => window.openPc && window.openPc(p.id) }));
    }
    openModal("Cari Cepat & Aksi (Ctrl+K)", `
      <input class="ae-inp" id="ae-cmd-q" placeholder="Ketik unit, tab, atau aksi..." autofocus aria-label="Cari perintah atau unit">
      <div id="ae-cmd-list" style="margin-top:10px;max-height:50vh;overflow:auto" role="listbox"></div>
    `, { narrow: true });
    let selIdx = 0;
    let curList = items;
    const paint = () => {
      const box = el("ae-cmd-list");
      box.innerHTML = curList.length
        ? curList.map((i, idx) => `<div class="ae-cmd-item" data-idx="${idx}" role="option" aria-selected="${idx === selIdx}" style="${idx === selIdx ? "background:var(--surface3,#1f2638);border-color:var(--neon-blue,#0ea5e9)" : ""}"><span>${escHtml(i.label)}</span><small style="color:var(--muted)">${idx === selIdx ? "Enter ↵" : ""}</small></div>`).join("")
        : `<div style="color:var(--muted);padding:12px;text-align:center">Tidak ada hasil.</div>`;
      box.querySelectorAll(".ae-cmd-item").forEach((row) => {
        row.addEventListener("click", () => { closeModal(); curList[Number(row.dataset.idx)].run(); });
      });
    };
    const render = (q) => {
      curList = items.filter((i) => !q || i.label.toLowerCase().includes(q));
      selIdx = 0;
      paint();
    };
    render("");
    const qInp = el("ae-cmd-q");
    qInp.addEventListener("input", (e) => render(e.target.value.trim().toLowerCase()));
    qInp.addEventListener("keydown", (e) => {
      if (!curList.length) return;
      if (e.key === "ArrowDown") { e.preventDefault(); selIdx = (selIdx + 1) % curList.length; paint(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); selIdx = (selIdx - 1 + curList.length) % curList.length; paint(); }
      else if (e.key === "Enter") { e.preventDefault(); const pick = curList[selIdx]; closeModal(); if (pick) pick.run(); }
    });
  }

  // ---- Attendance Badge inside Serah Terima Modal ----
  async function annotateHandoverSelect() {
    const sel = document.querySelector('#st-next, select[name="kasir_berikut_id"]');
    if (!sel || sel.dataset.attAnnotated) return;
    sel.dataset.attAnnotated = "1";
    try {
      const res = await arena("/api/handover/candidates-status");
      const map = new Map((res.candidates || []).map((c) => [String(c.id), c]));
      Array.from(sel.options).forEach((o) => {
        const c = map.get(String(o.value));
        if (!c) return;
        o.textContent = `${c.full_name || c.username} — ${c.clocked_in ? "Sudah Absen GPS" : "BELUM ABSEN"}`;
      });
      if (res.require_attendance) {
        const note = document.createElement("div");
        note.className = "ae-att-no";
        note.style.marginTop = "4px";
        note.textContent = "Owner mewajibkan kasir pengganti sudah absen GPS sebelum serah terima.";
        sel.parentNode.appendChild(note);
      }
    } catch { /* noop */ }
  }

  // ---- Member Tier Progression + Referral + PWA Install Card ----
  async function enhanceMemberView() {
    if (!isMember()) return;
    const mbrMain = el("mbr-main");
    const root = mbrMain ? mbrMain.parentNode : (el("member-root") || el("app"));
    if (!root || el("ae-mem-card")) return;
    try {
      const prog = await arena("/api/member/progression");
      const card = document.createElement("div");
      card.id = "ae-mem-card";
      card.style.cssText = "background:var(--surface,#111520);border:1px solid var(--line-strong,#333d57);border-radius:12px;padding:14px;margin:0 0 14px";
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <div><small style="color:var(--muted);font-weight:600">LEVEL MEMBER</small><div style="font-size:18px;font-weight:700">${escHtml(prog.tier)} <small style="font-size:12px;color:#7dd3fc">${prog.total_hours_played} jam main</small></div></div>
          ${state.deferredInstall ? `<button type="button" class="ae-qbtn primary" id="ae-pwa-inst">Pasang Aplikasi</button>` : ""}
        </div>
        ${prog.next ? `<div style="height:6px;background:var(--bg);border-radius:99px;margin:8px 0;overflow:hidden"><div style="height:100%;width:${prog.progress_pct}%;background:linear-gradient(90deg,#0ea5e9,#ec4899)"></div></div><small style="color:var(--muted)">Kurang ${prog.next.remaining_hours} jam lagi ke ${escHtml(prog.next.name)}</small>` : ""}
        <div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--line);font-size:12.5px">
          ${prog.discount_hint ? `<div style="color:#fcd34d;margin-bottom:6px">Benefit level ${escHtml(prog.tier)}: <b>${escHtml(prog.discount_hint)}</b></div>` : ""}
          Kode Ajak Teman: <b style="color:#7dd3fc;font-family:'JetBrains Mono',monospace">${escHtml(prog.referral_code || "-")}</b> (${prog.referral_count} teman${prog.referral_bonus_points > 0 ? ` · bonus ${Number(prog.referral_bonus_points).toLocaleString("id-ID")} poin/teman` : ""})
          ${(prog.referrals && prog.referrals.length) ? `<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${prog.referrals.map((r) => `<span class="ae-chip" style="cursor:default">${escHtml(r.label)}: ${r.rewarded ? "Bonus cair" : (r.completed_1h ? "Siap cair" : `${r.minutes_played}/60m`)}</span>`).join("")}</div>` : ""}
          ${prog.saved_credit_rp > 0 ? `<div style="color:#86efac;margin-top:4px">Kredit waktu tersimpan: ${rp(prog.saved_credit_rp)}</div>` : ""}
          ${!prog.has_referrer ? `<div style="display:flex;gap:6px;margin-top:6px"><input class="ae-inp" id="ae-ref-in" placeholder="Punya kode teman?" style="max-width:190px"><button type="button" class="ae-qbtn green" id="ae-ref-go">Pakai</button></div>` : ""}
          <label style="display:inline-flex;align-items:center;gap:6px;margin-top:8px;cursor:pointer;font-size:12px;color:var(--muted)"><input type="checkbox" id="ae-wa-rem10" ${prog.wa_remind_10m ? "checked" : ""}> Kirim pengingat WA 10 menit sebelum waktu habis</label>
        </div>`;
      if (mbrMain) root.insertBefore(card, mbrMain);
      else root.insertBefore(card, root.firstChild);
      const pi = el("ae-pwa-inst");
      if (pi) pi.addEventListener("click", async () => { state.deferredInstall.prompt(); await state.deferredInstall.userChoice; state.deferredInstall = null; pi.remove(); });
      const rg = el("ae-ref-go");
      if (rg) rg.addEventListener("click", async () => {
        try { const r = await arena("/api/member/apply-referral", { method: "POST", body: { code: el("ae-ref-in").value.trim() } }); toastMsg(r.note, "ok"); card.remove(); enhanceMemberView(); }
        catch (e) { toastMsg(e.message, "err"); }
      });
      const wr = el("ae-wa-rem10");
      if (wr) wr.addEventListener("change", async () => {
        try { await arena("/api/member/preferences", { method: "PATCH", body: { wa_remind_10m: wr.checked } }); toastMsg(wr.checked ? "Pengingat WA 10 menit aktif" : "Pengingat WA 10 menit dimatikan", "ok"); }
        catch (e) { toastMsg(e.message, "err"); wr.checked = !wr.checked; }
      });
    } catch { /* noop */ }
  }

  // ---- Keyboard Shortcuts ----
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      if (isStaff()) { e.preventDefault(); openCommandPalette(); }
      return;
    }
    if (e.key === "Escape") { closeModal(); return; }
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
    if (!isStaff()) return;
    if (e.key === "F2") { e.preventDefault(); window.switchTab && window.switchTab("kasir"); setTimeout(() => { const s = document.querySelector("#kasir-search, #pos-search"); if (s) s.focus(); }, 150); }
    else if (e.key === "F4") { e.preventDefault(); window.switchTab && window.switchTab("members"); }
    else if (/^[1-6]$/.test(e.key) && window.S && window.S.pcs) {
      const pcs = Array.from(window.S.pcs.values()).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || a.id - b.id);
      const p = pcs[Number(e.key) - 1];
      if (p && typeof window.openPc === "function") window.openPc(p.id);
    }
  });

  // ---- Realtime Subscriptions (per-target debounce so simultaneous pings never cancel each other!) ----
  function wireRealtime() {
    if (!window.ArenaRealtime) return;
    const rtTimers = Object.create(null);
    const schedule = (key, fn) => { clearTimeout(rtTimers[key]); rtTimers[key] = setTimeout(fn, 250); };
    window.ArenaRealtime.on("pcs", () => schedule("pcs", () => {
      if (isStaff() && typeof window.api === "function") {
        window.api("/api/pcs").then((d) => { window.ingestPcs && window.ingestPcs(d); window.updateGrid && window.updateGrid(); enhanceUnitCards(); }).catch(() => {});
      }
    }));
    window.ArenaRealtime.on("shifts", () => schedule("shifts", () => { if (isStaff() && typeof window.loadShift === "function") window.loadShift(); }));
    window.ArenaRealtime.on("kds", () => schedule("kds", () => refreshKdsAndTabs()));
    window.ArenaRealtime.on("bookings", () => schedule("bookings", () => refreshBookingsOnly()));
    window.ArenaRealtime.on("orders", () => schedule("orders", () => { if (typeof window.pollPendingOrders === "function") window.pollPendingOrders(); }));
    window.ArenaRealtime.on("notifications", () => schedule("notifications", () => { if (typeof window.refreshBell === "function") window.refreshBell(); }));
  }

  // ---- Boot & DOM Observer ----
  let loadedForUser = null;
  function tick() {
    injectStyles();
    if (isStaff()) {
      const uid = window.S && window.S.user ? window.S.user.id : "staff";
      if (loadedForUser !== uid) { loadedForUser = uid; refreshArenaState(); }
      injectActionBar();
      injectExpensePresets();
      enhanceUnitCards();
      annotateHandoverSelect();
    } else if (isMember()) {
      enhanceMemberView();
    } else {
      loadedForUser = null;
    }
  }

  // Ignore text-only timer ticks so MutationObserver doesn't fire every second!
  const mo = new MutationObserver((mutations) => {
    let needs = false;
    for (const m of mutations) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.id === "grid-bar" || n.id === "xlist" || n.id === "st-next" || n.id === "mbr-main" || n.classList.contains("backdrop") || n.classList.contains("back") || n.classList.contains("shell") || (n.querySelector && n.querySelector("#grid-bar, #xlist, #st-next, #mbr-main"))) {
          needs = true; break;
        }
      }
      if (needs) break;
    }
    if (!needs) return;
    clearTimeout(state.enhTimer);
    state.enhTimer = setTimeout(tick, 60);
  });
  mo.observe(document.body, { childList: true, subtree: true });

  wireRealtime();
  setTimeout(() => { tick(); refreshArenaState(); }, 600);
  // Quota-safe fallback: 10 min when Realtime is connected, 3 min when disconnected; halted during 402/429 backoff.
  setInterval(() => {
    if (document.hidden || !authToken()) return;
    if (window.ArenaQuotaGuard && !window.ArenaQuotaGuard.canPoll()) return;
    const rtOk = Boolean(window.ArenaRealtime && window.ArenaRealtime.isConnected());
    const minGap = rtOk ? 600000 : 180000;
    if (Date.now() - lastEnhPollAt < minGap) return;
    lastEnhPollAt = Date.now();
    refreshArenaState();
    if (!rtOk && isStaff() && typeof window.loadShift === "function") {
      window.loadShift();
    }
  }, 30000);

  window.ArenaEnh = {
    decorateGrid: enhanceUnitCards,
    openCommandPalette, openKdsModal, openUnitTabModal, openOwnerPulseModal,
    openBulkHppModal, openHappyHourModal, openTvHealthModal, openBookingsModal,
    openExportModal, refreshArenaState,
  };
})();
