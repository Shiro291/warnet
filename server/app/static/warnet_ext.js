/* Extended WARNET modules: Bell, Mobile HP QR/LAN, Enhanced Session Controls, Member & Promo, Ops, Analytics & Tax, Tes Stik */
"use strict";

async function refreshBell() {
  try {
    const r = await api("/api/notifications");
    const el = $("#bell-count");
    if (el) el.textContent = r.unread || 0;
  } catch (e) {}
}

async function openBellModal() {
  const r = await api("/api/notifications");
  const d = document.createElement("div");
  d.className = "back";
  d.innerHTML = `<div class="modal">
    <h2>Notifikasi (${r.unread} belum dibaca)<button class="close" id="bclose">✕</button></h2>
    <div class="actions"><button id="breadall" class="primary">Tandai semua dibaca</button></div>
    <div style="max-height:55vh;overflow:auto">${r.notifications.length ? r.notifications.map(n => `
      <div style="padding:8px 0;border-bottom:1px solid var(--line);${n.is_read ? "opacity:.6" : ""}">
        <b>${esc(n.title)}</b> <span class="badge">${esc(n.category)}</span>
        <div class="small muted">${esc(n.body || "")} · ${localStamp(n.created_at)}</div>
      </div>`).join("") : '<p class="muted">Belum ada notifikasi.</p>'}
    </div></div>`;
  d.onclick = e => { if (e.target === d) d.remove(); };
  document.body.appendChild(d);
  $("#bclose").onclick = () => d.remove();
  $("#breadall").onclick = async () => { await api("/api/notifications/read-all", { method: "POST" }); refreshBell(); d.remove(); };
}

async function openHpModal() {
  const [info, stRes] = await Promise.all([api("/api/network/info"), api("/api/settings")]);
  const pubBase = ((stRes.settings && stRes.settings.public_url) || "").replace(/\/+$/, "");
  const custBillboard = pubBase ? `${pubBase}/billboard` : info.billboard_url;
  const custBooking = pubBase ? `${pubBase}/booking` : info.booking_url;
  const d = document.createElement("div");
  d.className = "back";
  const qr = url => `${apiBase()}/api/public/qr?text=${encodeURIComponent(url)}`;
  const row = (label, url, desc) => `<div style="margin:10px 0;padding:10px;background:var(--panel2);border:1px solid var(--line);border-radius:10px;display:flex;gap:12px;align-items:center">
    <img src="${qr(url)}" alt="QR" style="width:86px;height:86px;background:#fff;border-radius:8px;padding:4px;flex-shrink:0">
    <div style="flex:1;min-width:0"><b>${esc(label)}</b><div class="small muted">${esc(desc)}</div>
    <div style="display:flex;gap:6px;margin-top:6px"><input readonly value="${esc(url)}"><button type="button" class="hp-copy-btn" data-copy-url="${esc(url)}">Salin</button></div></div>
  </div>`;
  d.innerHTML = `<div class="modal" style="max-width:640px">
    <h2>Scan QR dari HP<button class="close" id="hpclose">✕</button></h2>
    <p class="small muted">${pubBase ? "QR Pelanggan memakai URL Publik Vercel/Tunnel (bisa pakai kuota data tanpa Wi-Fi rental)." : "Arahkan kamera HP ke QR Code di bawah (pastikan HP di Wi-Fi yang sama, atau isi URL Publik Vercel di Setup):"}</p>
    ${row("Portal Member (Daftar & Cek TV)", pubBase ? `${pubBase}/member` : `${location.origin}/member`, "Pelanggan daftar gratis via WA, lihat QR member, TV kosong & pesan F&B")}
    ${row("Dashboard Kasir / Owner", pubBase || info.dashboard_url, "Untuk pemilik/kasir pantau & mulai sesi dari HP")}
    ${row("Billboard Status Unit", custBillboard, "Tempel di dinding/meja agar pelanggan lihat TV kosong")}
    ${row("Booking & Antrean HP", custBooking, "Pelanggan scan untuk booking atau masuk antrean")}
    ${row("Layar Kiosk TV", info.tv_kiosk_url, "Buka alamat ini di browser Android TV (Wi-Fi/LAN lokal)")}
  </div>`;
  d.onclick = e => { if (e.target === d) d.remove(); };
  document.body.appendChild(d);
  d.querySelectorAll(".hp-copy-btn").forEach(btn => btn.onclick = () => {
    const u = btn.dataset.copyUrl || "";
    if (navigator.clipboard) navigator.clipboard.writeText(u).catch(() => {});
    toast("Disalin!", "ok");
  });
  $("#hpclose").onclick = () => d.remove();
}

async function openQrisModal(amount, label) {
  const amt = Math.max(0, Math.round(Number(amount) || 0));
  const b = (typeof S !== "undefined" && S.brand) || {};
  const merchant = b.qris_merchant_name || "PREMIUM GAMING - GAME";
  const nmid = b.qris_nmid || "ID1026670759228";
  const logoSrc = typeof brandLogoSrc === "function" ? brandLogoSrc(b.logo_url) : "/static/logo.webp";
  // Hybrid QRIS (010211 + Tag 54 + CRC-16) via member-api v2: auto-fills exact amount on ShopeePay without expired-order error.
  const qrisHybridSvg = apiUrl(`/api/public/qris-svg?amount=${amt}`);
  const staticImg = "/static/qris.webp";
  const d = document.createElement("div");
  d.className = "back";
  d.innerHTML = `<div class="modal" style="max-width:420px;text-align:center">
    <h2><span>Pembayaran QRIS</span><button class="close" id="qclose">x</button></h2>
    <p class="small muted" style="margin:2px 0 8px">${esc(label || merchant)}</p>
    <div id="qris-themed-wrap" class="qris-theme-card">
      <div class="qris-theme-head">
        <img src="${esc(logoSrc)}" alt="Logo" data-fb="/static/logo.webp">
        <div>
          <div class="nm">${esc(merchant)}</div>
          <div class="nmid">NMID: ${esc(nmid)}</div>
        </div>
      </div>
      ${amt > 0 ? `<div class="qris-theme-amt" id="qamt-copy" title="Klik untuk salin nominal" style="cursor:pointer">${fmtMoney(amt)}</div>` : `<div class="small" style="color:#7dd3fc;margin-bottom:8px">Scan &amp; masukkan nominal</div>`}
      <div class="qris-quiet-zone">
        <img id="qris-view-img" src="${qrisHybridSvg}" alt="QRIS ${esc(merchant)}" crossorigin="anonymous">
      </div>
      <div class="qris-theme-foot">GoPay · DANA · OVO · ShopeePay · BCA · BRI · Mandiri · BNI</div>
    </div>
    <div class="actions" style="justify-content:center;margin-top:12px;flex-wrap:wrap">
      ${amt > 0 ? `<button type="button" class="primary" id="qcopy">Salin Nominal (${amt})</button>` : ""}
      <button type="button" class="${amt > 0 ? "" : "primary"}" id="qsave">Simpan QR (PNG)</button>
      <button type="button" id="qtoggle">Standee Resmi</button>
    </div>
    <p class="small muted" style="margin-bottom:0">${amt > 0 ? "Nominal otomatis terisi (QRIS Hybrid 010211+Tag54). Jika app meminta input manual, klik Salin Nominal." : "QRIS resmi siap di-scan dari semua aplikasi e-wallet &amp; m-banking."}</p>
  </div>`;
  d.onclick = e => { if (e.target === d) d.remove(); };
  document.body.appendChild(d);
  $("#qclose").onclick = () => d.remove();
  const copyAmt = async () => {
    try {
      await navigator.clipboard.writeText(String(amt));
      toast(`Nominal ${amt} disalin!`, "ok");
    } catch {
      const inp = document.createElement("textarea"); inp.value = String(amt);
      document.body.appendChild(inp); inp.select(); document.execCommand("copy"); inp.remove();
      toast(`Nominal ${amt} disalin!`, "ok");
    }
  };
  if ($("#qcopy")) $("#qcopy").onclick = copyAmt;
  if ($("#qamt-copy")) $("#qamt-copy").onclick = copyAmt;
  let showingThemed = true;
  $("#qtoggle").onclick = () => {
    showingThemed = !showingThemed;
    $("#qris-view-img").src = showingThemed ? qrisHybridSvg : staticImg;
    $("#qtoggle").textContent = showingThemed ? "Standee Resmi" : "QRIS Tema Brand";
  };
  $("#qsave").onclick = async () => {
    try {
      const qrImg = $("#qris-view-img");
      const cw = 640, ch = 820, cv = document.createElement("canvas");
      cv.width = cw; cv.height = ch;
      const ctx = cv.getContext("2d");
      const grad = ctx.createLinearGradient(0, 0, cw, ch);
      grad.addColorStop(0, "#0d1324"); grad.addColorStop(0.55, "#140f24"); grad.addColorStop(1, "#09090d");
      ctx.fillStyle = grad; ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#0ea5e9"; ctx.lineWidth = 4; ctx.strokeRect(18, 18, cw - 36, ch - 36);
      ctx.fillStyle = "#ffffff"; ctx.font = "bold 28px Arial"; ctx.textAlign = "center";
      ctx.fillText(merchant, cw / 2, 82);
      ctx.fillStyle = "#93c5fd"; ctx.font = "18px monospace";
      ctx.fillText("NMID: " + nmid, cw / 2, 114);
      if (amt > 0) {
        ctx.fillStyle = "#38bdf8"; ctx.font = "bold 40px monospace";
        ctx.fillText(fmtMoney(amt), cw / 2, 174);
      }
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(90, 205, 460, 460);
      ctx.drawImage(qrImg, 116, 231, 408, 408);
      ctx.fillStyle = "#a5b4fc"; ctx.font = "18px Arial";
      ctx.fillText("GoPay / DANA / OVO / ShopeePay / BCA / BRI / Mandiri", cw / 2, 718);
      ctx.fillStyle = "#6e6e82"; ctx.font = "15px Arial";
      ctx.fillText("Powered by ArenaOS", cw / 2, 760);
      const a = document.createElement("a");
      a.href = cv.toDataURL("image/png");
      a.download = `QRIS-${amt || "statis"}.png`;
      a.click();
      toast("Gambar QRIS berhasil disimpan!", "ok");
    } catch (e) {
      window.open(qrisHybridSvg, "_blank");
    }
  };
}
window.openQrisModal = openQrisModal;

function openQuickWizard() {
  const d = document.createElement("div");
  d.className = "back";
  d.innerHTML = `<div class="modal">
    <h2>Setup Cepat Rental (1 Klik)<button class="close" id="wz-close">x</button></h2>
    <p class="small muted">Isi nama rental dan jumlah unit PS/TV Anda. Tarif promo otomatis disesuaikan per jenis konsol (PS3 / PS4 / PS5).</p>
    <label>Nama Rental</label><input id="wz-cafe" value="${esc((S.meta && S.meta.cafe_name) || "Premium Gaming")}">
    <div class="filters">
      <div><label>Awalan Nama</label><input id="wz-prefix" value="PS5"></div>
      <div><label>Jumlah Unit</label><input id="wz-count" type="number" min="1" max="50" value="4"></div>
      <div><label>Tipe</label><select id="wz-type"><option value="ps">PlayStation</option><option value="tv">Smart TV</option></select></div>
      <div><label>Model Konsol</label><select id="wz-model"><option value="">Auto Detect</option><option value="ps3">PS3 (Rp 5.000/jam)</option><option value="ps4">PS4 (Rp 10.000/jam)</option><option value="ps5">PS5 (Rp 20.000/jam)</option><option value="tv">TV Lain</option></select></div>
    </div>
    <div class="actions"><button class="primary" id="wz-go">Buat Unit & Simpan</button></div>
  </div>`;
  d.onclick = e => { if (e.target === d) d.remove(); };
  document.body.appendChild(d);
  $("#wz-close").onclick = () => d.remove();
  $("#wz-go").onclick = async () => {
    const cafe = $("#wz-cafe").value.trim();
    if (cafe) await api("/api/platform/branding", { method: "PUT", body: JSON.stringify({ cafe_name: cafe }) }).catch(() => api("/api/settings", { method: "PUT", body: JSON.stringify({ cafe_name: cafe }) }));
    const count = Math.max(1, Math.min(50, +$("#wz-count").value || 1));
    const body = { name: $("#wz-prefix").value || "PS", count, device_type: $("#wz-type").value };
    if ($("#wz-model").value) body.console_model = $("#wz-model").value;
    await api("/api/pcs/bulk", { method: "POST", body: JSON.stringify(body) });
    toast(`${count} unit berhasil dibuat!`, "ok");
    d.remove();
    ingestPcs(await api("/api/pcs"));
    updateGrid();
  };
}

setTimeout(() => {
  if (typeof S !== "undefined" && S.user && typeof isOwnerRole === "function" && isOwnerRole() && S.pcs && S.pcs.size === 0 && !sessionStorage.getItem("wz_shown")) {
    sessionStorage.setItem("wz_shown", "1");
    openQuickWizard();
  }
}, 1200);

/* ---------- Enhanced Session Modal Controls ---------- */
const _origOpenPc = window.openPc;
window.openPc = async function (id) {
  _origOpenPc(id);
  const p = S.pcs.get(id);
  if (!p) return;
  const dlg = $("#pcdlg");
  if (!dlg) return;
  const actions = dlg.querySelector(".actions");
  if (p.device_type !== "pc") {
    const cBox = document.createElement("div");
    cBox.style.cssText = "margin:8px 0 10px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--surface2);display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between";
    const curMode = p.console_detect_mode === "manual" ? "manual" : "auto";
    const curModel = (p.console_model || "ps4").toLowerCase();
    cBox.innerHTML = `<div style="font-size:12.5px"><b>Konsol Terdeteksi:</b> <span class="role-tag">${esc(curModel.toUpperCase())}</span> <span class="small muted">(${curMode === "auto" ? "otomatis dari nama" : "manual"})</span></div>
      <div style="display:flex;gap:6px;align-items:center">
        <select id="x-console-sel" style="width:auto;min-height:34px;padding:4px 8px;font-size:12.5px">
          <option value="auto" ${curMode === "auto" ? "selected" : ""}>Auto Detect</option>
          <option value="ps3" ${curMode === "manual" && curModel === "ps3" ? "selected" : ""}>PS3 (Rp 5.000/jam)</option>
          <option value="ps4" ${curMode === "manual" && curModel === "ps4" ? "selected" : ""}>PS4 (Rp 10.000/jam)</option>
          <option value="ps5" ${curMode === "manual" && curModel === "ps5" ? "selected" : ""}>PS5 (Rp 20.000/jam)</option>
          <option value="tv" ${curMode === "manual" && curModel === "tv" ? "selected" : ""}>TV Lain</option>
        </select>
        <button type="button" class="small" id="x-console-save">Simpan</button>
      </div>`;
    const hd = dlg.querySelector("h2");
    if (hd && hd.nextSibling) hd.parentNode.insertBefore(cBox, hd.nextSibling);
    else dlg.appendChild(cBox);
    $("#x-console-save").onclick = async () => {
      const v = $("#x-console-sel").value;
      try {
        const body = v === "auto" ? { console_detect_mode: "auto" } : { console_detect_mode: "manual", console_model: v };
        const res = await api(`/api/pcs/${p.id}`, { method: "PATCH", body: JSON.stringify(body) });
        S.pcs.set(res.pc.id, Object.assign({}, res.pc, { receivedAt: Date.now() }));
        if (typeof updateGrid === "function") updateGrid();
        toast(`Unit ${p.name} diset ke ${res.pc.console_model.toUpperCase()} (${res.pc.console_detect_mode})`, "ok");
        closeDialog();
      } catch (e) { toast(e.message, "err"); }
    };
  }
  if (actions) {
    if (p.mac_address) {
      const wol = document.createElement("button");
      wol.textContent = "Nyalakan (WoL)";
      wol.onclick = async () => {
        try { await api(`/api/pcs/${p.id}/wake`, { method: "POST" }); toast("Magic packet WoL dikirim", "ok"); }
        catch (e) { toast(e.message, "err"); }
      };
      actions.appendChild(wol);
    }
    if (p.is_cleaning) {
      const cln = document.createElement("button");
      cln.className = "primary"; cln.textContent = "Selesai Dibersihkan";
      cln.onclick = async () => { await api(`/api/pcs/${p.id}/clear-cleaning`, { method: "POST" }); toast("Unit siap dipakai", "ok"); closeDialog(); };
      actions.appendChild(cln);
    }
    if (p.device_type !== "pc" && p.tv_token) {
      const tvBtn = document.createElement("button");
      tvBtn.className = "primary";
      tvBtn.textContent = "Layar TV (QR Login)";
      tvBtn.onclick = () => window.open(`/tv/${encodeURIComponent(p.tv_token)}`, "_blank", "noopener");
      actions.appendChild(tvBtn);
      const em = document.createElement("button");
      em.textContent = "Kode Darurat TV";
      em.onclick = async () => {
        const r = await api(`/api/tv/${p.id}/emergency-code`);
        toast(`Kode Darurat ${p.name}: ${r.code} (berlaku 5 mnt)`, "ok", 10000);
      };
      actions.appendChild(em);
      const sendTvCmd = async (btn, cmd, payload, okMsg) => {
        await uiWithLock(btn, async () => {
          try {
            const arBase = apiBase().replace(/\/functions\/v1\/[^/]+$/i, "/functions/v1/arena-api");
            const r = await fetch(`${arBase}/api/tv-health/${p.id}/command`, {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: "Bearer " + S.token },
              body: JSON.stringify({ command: cmd, payload: payload || {} }),
            });
            if (!r.ok) {
              const d = await r.json().catch(() => ({}));
              throw new Error(d.detail || `HTTP ${r.status}`);
            }
            toast(okMsg, "ok", 2500);
          } catch (e) { toast(e.message, "err"); }
        });
      };
      const tvCtrlWrap = document.createElement("div");
      tvCtrlWrap.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px;padding:8px 10px;border:1px solid var(--line);border-radius:10px;background:var(--surface2);width:100%";
      tvCtrlWrap.innerHTML = `<span class="small muted" style="font-weight:700;margin-right:4px">Suara &amp; Layar TV:</span>
        <button type="button" class="small" data-tvcmd="volume_down">Vol −</button>
        <button type="button" class="small" data-tvcmd="volume_up">Vol +</button>
        <button type="button" class="small" data-tvcmd="volume_mute">Mute</button>
        <button type="button" class="small" data-tvcmd="volume_set" data-lvl="50">50%</button>
        <button type="button" class="small" data-tvcmd="wake_screen">Bangunkan</button>
        <button type="button" class="small" data-tvcmd="sleep_screen">Tidurkan</button>`;
      tvCtrlWrap.querySelectorAll("button[data-tvcmd]").forEach((b) => {
        b.onclick = () => {
          const cmd = b.dataset.tvcmd;
          const pl = b.dataset.lvl !== undefined ? { level: +b.dataset.lvl } : {};
          sendTvCmd(b, cmd, pl, `TV ${p.name}: ${b.textContent} dikirim`);
        };
      });
      actions.parentNode.insertBefore(tvCtrlWrap, actions.nextSibling);
    }
  }
  const dsession = $("#dsession");
  if (!dsession) return;
  if (p.session) {
    const s = p.session;
    const ext = document.createElement("div");
    ext.innerHTML = `<hr><div class="actions">
      <button id="x-pause">${s.is_paused ? "▶ Lanjutkan (Resume)" : "⏸ Jeda (Pause)"}</button>
      <button id="x-bonus">+ Bonus Menit</button>
      ${!s.is_open_billing ? `<button id="x-reduce">− Kurangi Menit</button><button id="x-save">Simpan Sisa Waktu</button>` : ""}
      <button id="x-move">⇄ Pindah Unit</button>
      ${!s.member_id ? `<button id="x-attach-mbr">Tautkan Member</button>` : ""}
      <button id="x-print">Cetak Struk</button>
      <button id="x-qris" class="qris-btn">QRIS Tambah Waktu</button>
    </div>`;
    dsession.appendChild(ext);
    // Live unpaid F&B tab warning banner + End Session guard (K1)
    if (window.ArenaEnh && typeof window.ArenaEnh.openUnitTabModal === "function") {
      const arBase = apiBase().replace(/\/functions\/v1\/[^/]+$/i, "/functions/v1/arena-api");
      fetch(`${arBase}/api/unit-tabs`, { headers: { Authorization: "Bearer " + S.token } }).then(r => r.json()).then(td => {
        const tb = (td.tabs || {})[String(p.id)];
        if (tb && tb.total > 0) {
          const warn = document.createElement("div");
          warn.className = "warnbox";
          warn.style.cssText = "border-color:rgba(245,158,11,.6);background:rgba(245,158,11,.14);color:#fde68a;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin:10px 0";
          warn.innerHTML = `<span><b>Tab F&amp;B Belum Lunas:</b> ${tb.count} item · <b>${fmtMoney(tb.total)}</b></span><button type="button" class="small primary" id="x-open-tab">Bayar Tab Sekarang</button>`;
          dsession.insertBefore(warn, dsession.firstChild);
          warn.querySelector("#x-open-tab").onclick = () => { closeDialog(); window.ArenaEnh.openUnitTabModal(p.id); };
          const dendBtn = $("#dend");
          if (dendBtn && !dendBtn.dataset.tabGuarded) {
            dendBtn.dataset.tabGuarded = "1";
            dendBtn.addEventListener("click", async (ev) => {
              ev.preventDefault(); ev.stopImmediatePropagation();
              const goTab = await uiConfirm(`Unit ${p.name} masih punya tagihan F&B belum dibayar sebesar ${fmtMoney(tb.total)} (${tb.count} item).\n\nKlik OK untuk buka & bayar Tab sekarang sebelum tutup sesi.`, { title: "Peringatan Tab Belum Lunas", tone: "warn", okText: "Buka & Bayar Tab", cancelText: "Nanti Saja" });
              if (goTab) { closeDialog(); window.ArenaEnh.openUnitTabModal(p.id); }
            }, true);
          }
        }
      }).catch(() => {});
    }
    const attBtn = $("#x-attach-mbr");
    if (attBtn) attBtn.onclick = async () => {
      const mems = (await api("/api/members").catch(() => ({ members: [] }))).members || [];
      if (!mems.length) return toast("Belum ada member terdaftar.", "err");
      const form = await uiFormModal({
        title: `Tautkan Member ke ${p.name}`,
        message: "Pilih member agar sisa waktu bisa disimpan & poin tercatat saat promo aktif (nomor WA member tidak ditampilkan ke kasir).",
        okText: "Tautkan",
        fields: [{ name: "member_id", label: "Member", type: "select", value: String(mems[0].id), options: mems.map(m => ({ value: String(m.id), label: `${m.nama} (${m.kode})` })) }],
      });
      if (!form) return;
      try {
        const res = await api(`/api/sessions/${p.id}/attach-member`, { method: "POST", body: JSON.stringify({ member_id: +form.member_id }) });
        toast(`Member ${res.member.nama} ditautkan ke ${p.name}`, "ok");
        closeDialog();
      } catch (e) { toast(e.message, "err"); }
    };
    $("#x-qris").onclick = async () => {
      const m = +($("#addmin") && $("#addmin").value) || 30;
      let amt = 0;
      try { const q = new URLSearchParams({ minutes: m }); if (s.tier_id) q.set("tier_id", s.tier_id); amt = (await api("/api/pricing/quote?" + q)).amount || 0; } catch (e) {}
      openQrisModal(amt, `Tambah ${m} mnt - ${p.name}`);
    };
    const pauseBtn = $("#x-pause");
    pauseBtn.onclick = async () => {
      await uiWithLock(pauseBtn, async () => {
        await uiWithBusyOverlay(`${s.is_paused ? "Melanjutkan" : "Menjeda"} sesi ${p.name}...`, async (setBusy) => {
          try {
            await api(`/api/sessions/${s.id}/${s.is_paused ? "resume" : "pause"}`, { method: "POST" });
            setBusy(`Menyinkronkan ke TV ${p.name}...`, "Menunggu konfirmasi unit.");
            try { ingestPcs(await api("/api/pcs")); if (typeof updateGrid === "function") updateGrid(true); } catch (e) {}
            toast(s.is_paused ? "Sesi dilanjutkan" : "Sesi dijeda", "ok");
            closeDialog();
          } catch (e) { toast(e.message, "err"); }
        }, "Mohon tunggu sebentar.");
      }, "Memproses...");
    };
    const bonusBtn = $("#x-bonus");
    bonusBtn.onclick = async () => {
      const form = await uiFormModal({
        title: `Tambah Bonus Menit - ${p.name}`,
        message: "Bonus dicatat otomatis sebagai metode FREE (Rp 0) dan masuk laporan shift.",
        okText: "Tambah Bonus",
        fields: [
          { name: "minutes", label: "Jumlah Bonus (menit)", type: "number", value: "10", min: 1, max: 240, step: 1, inputmode: "numeric" },
          { name: "reason", label: "Alasan Bonus", type: "text", value: "Kompensasi", placeholder: "mis. kendala stik / promo" },
        ],
        validateFn: (v) => {
          const m = Math.floor(Number(v.minutes));
          if (!Number.isFinite(m) || m < 1 || m > 240) return "Bonus menit harus 1 sampai 240 menit.";
          return "";
        },
      });
      if (!form) return;
      const m = Math.floor(Number(form.minutes));
      const rsn = String(form.reason || "Kompensasi").trim();
      await uiWithLock(bonusBtn, async () => {
        await uiWithBusyOverlay(`Menambah bonus +${m} mnt ke ${p.name}...`, async (setBusy) => {
          try {
            const reqId = uiGenReqId();
            await api(`/api/sessions/${s.id}/bonus`, { method: "POST", idempotencyKey: reqId, body: JSON.stringify({ minutes: m, reason: rsn, client_req_id: reqId }) });
            setBusy(`Menyinkronkan ke TV ${p.name}...`, "Menunggu konfirmasi waktu bertambah.");
            try { ingestPcs(await api("/api/pcs")); if (typeof updateGrid === "function") updateGrid(true); } catch (e) {}
            toast(`+${m} menit bonus ditambahkan`, "ok");
            refreshToday(); loadShift(); closeDialog();
          } catch (e) { toast(e.message, "err"); }
        }, "Mohon tunggu, jangan klik dua kali.");
      }, "Memproses...");
    };
    const redBtn = $("#x-reduce");
    if (redBtn) redBtn.onclick = async () => {
      const remSec = s.expires_at ? Math.max(0, Math.floor((new Date(s.expires_at).getTime() - Date.now()) / 1000)) : Math.max(0, Number(s.remaining_seconds || 0));
      const remMin = Math.max(0, Math.floor(remSec / 60));
      if (remMin < 1) return toast("Sisa waktu sudah habis, tidak bisa dikurangi.", "err");
      const actTier = (S.tiers || []).find(t => s.tier && String(t.tier_name).toUpperCase() === String(s.tier).toUpperCase())
        || (S.tiers || []).find(t => (s.tier_id && t.id === s.tier_id) || (p.default_tier_id && t.id === p.default_tier_id));
      const ratePerHour = actTier ? Number(actTier.price_per_hour || 0) : 0;
      const sessPaid = Math.max(0, Number(s.total_paid || 0));
      const defMin = Math.min(30, remMin);
      const calcEst = (m) => (sessPaid <= 0 || ratePerHour <= 0 ? 0 : Math.min(sessPaid, Math.round(((ratePerHour * m) / 60) / 100) * 100));
      const form = await uiFormModal({
        title: `Kurangi Menit - ${p.name}`,
        message: `Sisa waktu aktif saat ini: ${remMin} menit (paket ${s.tier || "PS"}, dibayar ${fmtMoney(sessPaid)}).`,
        tone: "warn",
        okText: "Kurangi Waktu",
        fields: [
          { name: "minutes", label: `Kurangi berapa menit (maks ${remMin})`, type: "number", value: String(defMin), min: 1, max: remMin, step: 1, inputmode: "numeric" },
          { name: "pay_method", label: "Metode Refund", type: "select", value: sessPaid > 0 ? "tunai" : "free", options: sessPaid > 0 ? [{ value: "tunai", label: "Refund Tunai (potong laci)" }, { value: "qris", label: "Refund QRIS / Transfer" }, { value: "free", label: "Tanpa Refund (koreksi waktu saja)" }] : [{ value: "free", label: "Tanpa Refund (sesi gratis)" }] },
          { name: "reason", label: "Alasan", type: "text", value: "Pulang awal", placeholder: "mis. pulang awal / salah input" },
        ],
        previewFn: (v) => {
          const m = Math.floor(Number(v.minutes) || 0);
          if (m < 1 || m > remMin) return { error: true, text: `Masukkan angka 1 sampai ${remMin} menit.` };
          const rf = v.pay_method === "free" ? 0 : calcEst(m);
          const left = remMin - m;
          return left <= 0
            ? `Sesi akan diakhiri & unit dikunci. Refund: ${fmtMoney(rf)} (${v.pay_method.toUpperCase()}).`
            : `Sisa waktu menjadi ~${left} menit. Estimasi refund: ${fmtMoney(rf)} (${v.pay_method.toUpperCase()}).`;
        },
        validateFn: (v) => {
          const m = Math.floor(Number(v.minutes));
          if (!Number.isFinite(m) || m < 1) return "Minimal kurangi 1 menit.";
          if (m > remMin) return `Maksimal kurangi ${remMin} menit (sesuai sisa waktu).`;
          return "";
        },
      });
      if (!form) return;
      const m = Math.floor(Number(form.minutes));
      await uiWithLock(redBtn, async () => {
        await uiWithBusyOverlay(`Mengurangi ${m} mnt dari ${p.name}...`, async (setBusy) => {
          try {
            const reqId = uiGenReqId();
            const r = await api(`/api/sessions/${s.id}/reduce`, { method: "POST", idempotencyKey: reqId, body: JSON.stringify({ minutes: m, reason: String(form.reason || "Pulang awal").trim(), pay_method: form.pay_method || "tunai", client_req_id: reqId }) });
            setBusy(`Menyinkronkan ke TV ${p.name}...`, "Menunggu konfirmasi server.");
            try { ingestPcs(await api("/api/pcs")); if (typeof updateGrid === "function") updateGrid(true); } catch (e) {}
            toast(r.ended ? `Sesi diakhiri (-${m} mnt, refund ${fmtMoney(r.refund_amount || 0)})` : `Dikurangi ${m} mnt (refund ${fmtMoney(r.refund_amount || 0)})`, "ok", 6000);
            refreshToday(); loadShift(); closeDialog();
          } catch (e) { toast(e.message, "err"); }
        }, "Mohon tunggu, jangan klik dua kali.");
      }, "Memproses...");
    };
    const saveBtn = $("#x-save");
    if (saveBtn) saveBtn.onclick = async () => {
      try {
        const mems = (await api("/api/members")).members || [];
        if (!mems.length) return toast("Belum ada member terdaftar. Fitur Simpan Sisa Waktu wajib punya akun member (daftarkan dulu di tab Member).", "err", 7000);
        const form = await uiFormModal({
          title: `Simpan Sisa Waktu - ${p.name}`,
          message: "Khusus akun member: sisa menit akan dipindahkan ke akun member yang dipilih, lalu unit langsung dikunci.\nJika pelanggan belum jadi member, daftarkan dulu di tab Member.",
          okText: "Simpan Waktu",
          fields: [{
            name: "member_id",
            label: "Pilih Member",
            type: "select",
            value: String(s.member_id || mems[0].id),
            options: mems.map(m => ({ value: String(m.id), label: `${m.nama} (${m.kode}) - sisa ${m.saved_minutes || 0} mnt` })),
          }],
        });
        if (!form) return;
        const mid = +form.member_id; if (!mid) return;
        await uiWithLock(saveBtn, async () => {
          await uiWithBusyOverlay(`Menyimpan sisa waktu ${p.name}...`, async (setBusy) => {
            const r = await api(`/api/sessions/${s.id}/save-time`, { method: "POST", body: JSON.stringify({ member_id: mid }) });
            setBusy(`Menyinkronkan ke TV ${p.name}...`, "Menunggu konfirmasi unit.");
            try { ingestPcs(await api("/api/pcs")); if (typeof updateGrid === "function") updateGrid(true); } catch (e) {}
            toast(`Tersimpan ${r.saved_minutes} menit ke member ${r.member_name || ""}`.trim(), "ok");
            refreshToday(); loadShift(); closeDialog();
          }, "Mohon tunggu, jangan klik dua kali.");
        }, "Menyimpan...");
      } catch (e) { toast(e.message, "err"); }
    };
    $("#x-move").onclick = async () => {
      openMoveUnitModal(p);
    };
    const prtBtn = $("#x-print");
    if (prtBtn) prtBtn.onclick = () => {
      if (window.ThermalReceipt) window.ThermalReceipt.openBySession(p.id);
      else toast("Modul cetak struk belum dimuat.", "err");
    };
  } else {
    const ext = document.createElement("div");
    ext.innerHTML = `<div class="filters" style="margin-top:8px">
      <label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="newopen" style="width:auto"> Open Billing (hitung saat selesai)</label>
      <div><label>Voucher (opsional)</label><input id="newvoucher" placeholder="KODE" style="width:120px"></div>
      <div><label>Diskon Rp</label><input id="newdisc" type="number" min="0" value="0" style="width:100px"></div>
      <button type="button" id="new-qris-btn" class="qris-btn">Tampilkan QRIS</button>
      <button type="button" id="new-mbr-scan">Scan QR Member</button>
    </div>`;
    dsession.appendChild(ext);
    const nmbs = $("#new-mbr-scan");
    if (nmbs) nmbs.onclick = () => { closeDialog(); openMemberQrScanModal(p.id); };
    $("#new-qris-btn").onclick = async () => {
      const tierId = $("#newtier").value, minutes = +$("#newmin").value || 60;
      const disc = +($("#newdisc") || {}).value || 0;
      let amt = 0;
      try { const q = new URLSearchParams({ minutes }); if (tierId) q.set("tier_id", tierId); amt = Math.max(0, ((await api("/api/pricing/quote?" + q)).amount || 0) - disc); } catch (e) {}
      openQrisModal(amt, `Sewa ${minutes} mnt - ${p.name}`);
    };
    const dstart = $("#dstart");
    if (dstart) {
      dstart.onclick = async function () {
        if (dstart.dataset.pgBusy === "1") return;
        const tierId = $("#newtier").value, minutes = +$("#newmin").value || 60;
        const isOpen = !!($("#newopen") && $("#newopen").checked);
        let note = $("#newnote").value.trim();
        const checks = document.querySelectorAll("#pclist .pcchk");
        if (checks.length) {
          const done = document.querySelectorAll("#pclist .pcchk:checked").length;
          if (done < checks.length && !(await uiConfirm(`Checklist parental control (${done}/${checks.length}). Tetap mulai sesi di ${p.name}?`, { title: "Konfirmasi Mulai Sesi", okText: "Tetap Mulai" }))) return;
          note = note + ` [parental ${done}/${checks.length}]`;
        }
        await uiWithLock(dstart, async () => {
          try {
            const applyPromo = $("#new-apply-promo") ? $("#new-apply-promo").checked : true;
            const reqId = uiGenReqId();
            const r = await api(`/api/pcs/${p.id}/sessions`, { method: "POST", idempotencyKey: reqId, body: JSON.stringify({
              tier_id: tierId ? +tierId : null, minutes, note: note || null,
              pay_method: ($("#newpay") || {}).value || "tunai",
              is_open_billing: isOpen,
              apply_promo: applyPromo,
              voucher_code: ($("#newvoucher") || {}).value || null,
              discount_amount: +($("#newdisc") || {}).value || 0,
              client_req_id: reqId,
            }) });
            const bonusParts = [];
            if (r && r.bonus_minutes > 0) bonusParts.push(`+${r.bonus_minutes} mnt GRATIS`);
            if (r && Array.isArray(r.bonus_items) && r.bonus_items.length) bonusParts.push(`Bonus F&B: ${r.bonus_items.map(i => `${i.qty}x ${i.product_nama}`).join(", ")} GRATIS`);
            const msgTxt = (isOpen ? `Open Billing dimulai di ${p.name}` : `Sesi dimulai di ${p.name}: ${fmtMoney(r.transaction.amount_paid)}`) + (bonusParts.length ? ` | ${bonusParts.join(" + ")}` : "");
            if (r && r.invoice_url) showInvoiceToast(msgTxt, r.invoice_url);
            else toast(msgTxt, "ok", bonusParts.length ? 8000 : 4000);
            refreshToday(); loadShift(); closeDialog();
          } catch (e) { toast(e.message, "err"); }
        }, "Memproses...");
      };
    }
  }
};

/* ---------- Promo & Paket Bonus Tab (Kasir & Owner) ---------- */
window.loadPromosTab = async function () {
  const el = $("#tab-promos"); if (!el) return;
  el.innerHTML = `<div class="empty">Memuat daftar promo...</div>`;
  try {
    const [vRes, pRes] = await Promise.all([api("/api/vouchers"), api("/api/products")]);
    const vouchers = vRes.vouchers || [];
    const products = (pRes.products || []).filter(p => p.is_active !== false);
    const fmtExp = (iso) => iso ? new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" }).format(new Date(iso)) + " WIB" : "Tanpa batas";
    const statusBadge = (st) => {
      if (st === "active") return `<span class="badge available">AKTIF</span>`;
      if (st === "expired") return `<span class="badge offline">BERAKHIR</span>`;
      if (st === "upcoming") return `<span class="badge warn">TERJADWAL</span>`;
      if (st === "exhausted") return `<span class="badge offline">HABIS</span>`;
      return `<span class="badge offline">NONAKTIF</span>`;
    };
    const fmtDeviceFilter = (df) => {
      const s = String(df || "all").toLowerCase().trim();
      if (!s || s === "all") return "Semua PS (PS3, PS4, PS5)";
      return s.split(",").map(x => x.trim().toUpperCase()).filter(Boolean).join(", ");
    };
    const ruleText = (v) => {
      const minLbl = v.min_minutes ? `Min. main ${v.min_minutes >= 60 ? (Math.round(v.min_minutes / 6) / 10) + " jam" : v.min_minutes + " mnt"}` : "Tanpa minimum";
      const parts = [];
      if (v.jenis === "persen" && Number(v.nilai || 0) > 0) parts.push(`Diskon ${v.nilai}%`);
      else if (v.jenis === "nominal" && Number(v.nilai || 0) > 0) parts.push(`Diskon ${fmtMoney(v.nilai)}`);
      if (v.bonus_minutes > 0) parts.push(`Gratis ${v.bonus_minutes} mnt`);
      if (Array.isArray(v.bonus_items_json) && v.bonus_items_json.length) {
        v.bonus_items_json.forEach(it => { if (it && (it.label || it.nama)) parts.push(`Gratis ${it.qty || 1}x ${it.label || it.nama}`); });
      } else if (v.bonus_product_id) {
        parts.push(`Gratis ${v.bonus_product_qty || 1}x ${v.bonus_product_nama || "Item F&B"}`);
      }
      const bonus = parts.join(" + ") || "Bonus spesial";
      const extra = [v.kelipatan ? "kelipatan" : "sekali", v.auto_apply ? "otomatis" : "kode manual"].join(" · ");
      return `${minLbl} -> ${bonus} (${extra})`;
    };
    const defExp = "2027-01-01T00:00";
    el.innerHTML = `
      <div class="panel-head">
        <div>
          <h3>Promo &amp; Paket Bonus</h3>
          <p>Pilih unit PS mana saja yang dapat promo (mis. hanya PS4 &amp; PS5, tidak termasuk PS3). Promo lewat batas waktu otomatis hilang.</p>
        </div>
      </div>
      <div class="chip-row" style="margin-bottom:14px">
        <span class="small muted" style="margin-right:4px">Template cepat:</span>
        <button type="button" class="chip-btn" data-pr="2j30m">2 Jam Gratis 30 mnt (PS4 &amp; PS5)</button>
        <button type="button" class="chip-btn" data-pr="3j60m">3 Jam Gratis 1 Jam</button>
        <button type="button" class="chip-btn" data-pr="2jfries">2 Jam Gratis French Fries</button>
        <button type="button" class="chip-btn" data-pr="2jteh">2 Jam Gratis Es Teh M</button>
      </div>
      <form id="pr-form" class="filters" style="align-items:flex-end">
        <div style="flex:1 1 200px"><label>Nama Promo</label><input id="pr-nama" placeholder="mis. Main 2 Jam Gratis 30 Menit" required></div>
        <div style="flex:0 1 130px"><label>Kode (opsional)</label><input id="pr-kode" placeholder="AUTO"></div>
        <div style="flex:0 1 130px"><label>Minimal Main (mnt)</label><input id="pr-min" type="number" min="0" max="1440" value="120"></div>
        <div style="flex:0 1 150px"><label>Jenis Bonus</label><select id="pr-jenis">
          <option value="bonus_menit">Gratis Menit</option>
          <option value="bonus_item">Gratis Item F&amp;B</option>
          <option value="nominal">Potongan Nominal (Rp)</option>
          <option value="persen">Diskon Persen (%)</option>
        </select></div>
        <div id="pr-val-wrap" style="flex:0 1 120px"><label id="pr-val-lbl">Bonus Menit</label><input id="pr-val" type="number" min="1" value="30"></div>
        <div id="pr-item-wrap" style="flex:1 1 190px;display:none"><label>Pilih Menu Gratis</label><select id="pr-prod">${products.map(p => `<option value="${p.id}" data-nm="${esc(p.nama)}">${esc(p.nama)} (${fmtMoney(p.harga)})</option>`).join("")}</select></div>
        <div id="pr-qty-wrap" style="flex:0 1 70px;display:none"><label>Qty</label><input id="pr-qty" type="number" min="1" max="20" value="1"></div>
        <div style="flex:0 1 210px">
          <label>Berlaku untuk Unit</label>
          <div style="display:flex;gap:12px;align-items:center;min-height:38px;padding:0 10px;background:var(--bg);border:1px solid var(--line-strong);border-radius:var(--radius-sm)">
            <label style="display:flex;gap:5px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" class="pr-dev-chk" value="ps3"> PS3</label>
            <label style="display:flex;gap:5px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" class="pr-dev-chk" value="ps4" checked> PS4</label>
            <label style="display:flex;gap:5px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" class="pr-dev-chk" value="ps5" checked> PS5</label>
          </div>
        </div>
        <div style="flex:0 1 190px"><label>Berakhir (WIB, kosong = selamanya)</label><input id="pr-exp" type="datetime-local" value="${defExp}"></div>
        <div style="width:100%;display:flex;flex-wrap:wrap;gap:14px;align-items:center;justify-content:space-between;padding-top:4px">
          <div style="display:flex;flex-wrap:wrap;gap:16px;align-items:center">
            <label style="display:flex;gap:7px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" id="pr-auto" checked> <span>Otomatis aktif di kasir</span></label>
            <label style="display:flex;gap:7px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" id="pr-kel" checked> <span>Berlaku kelipatan</span></label>
            <span class="small muted">Quick min: <a href="#" data-qm="60">1j</a> · <a href="#" data-qm="120">2j</a> · <a href="#" data-qm="180">3j</a> · <a href="#" data-qm="300">5j</a></span>
          </div>
          <button type="submit" class="primary" style="min-height:40px">Simpan Promo</button>
        </div>
      </form>
      <div class="table-wrap"><table>
        <thead><tr><th>Promo</th><th>Berlaku Unit</th><th>Aturan</th><th>Berakhir</th><th>Status</th><th class="num">Terpakai</th><th>Aksi</th></tr></thead>
        <tbody>${vouchers.length ? vouchers.map(v => `<tr>
          <td><b>${esc(v.nama)}</b><div class="small muted">${esc(v.kode)}${v.created_by ? " · oleh " + esc(v.created_by) : ""}</div></td>
          <td><span class="badge available">${esc(fmtDeviceFilter(v.device_filter))}</span></td>
          <td>${esc(ruleText(v))}</td>
          <td class="small">${esc(fmtExp(v.expires_at))}</td>
          <td>${statusBadge(v.status || (v.is_active ? "active" : "inactive"))}</td>
          <td class="num">${Number(v.terpakai || 0)}${v.kuota ? "/" + v.kuota : ""}</td>
          <td style="white-space:nowrap">
            <button type="button" class="small" data-pedit="${v.id}" data-pdev="${esc(v.device_filter || "all")}" data-pname="${esc(v.nama)}">Unit</button>
            <button type="button" class="small" data-ptog="${v.id}" data-pact="${v.is_active ? 0 : 1}">${v.is_active ? "Matikan" : "Aktifkan"}</button>
            <button type="button" class="danger small" data-pdel="${v.id}">Hapus</button>
          </td>
        </tr>`).join("") : `<tr><td colspan="7" class="muted">Belum ada promo. Klik template cepat di atas untuk mulai.</td></tr>`}</tbody>
      </table></div>`;

    const syncJenis = () => {
      const j = $("#pr-jenis").value;
      const isItem = j === "bonus_item";
      $("#pr-item-wrap").style.display = isItem ? "flex" : "none";
      $("#pr-qty-wrap").style.display = isItem ? "flex" : "none";
      $("#pr-val-wrap").style.display = isItem ? "none" : "flex";
      $("#pr-val-lbl").textContent = j === "bonus_menit" ? "Bonus Menit" : j === "persen" ? "Diskon (%)" : "Potongan (Rp)";
    };
    $("#pr-jenis").onchange = syncJenis;
    syncJenis();
    el.querySelectorAll("[data-qm]").forEach(a => a.onclick = ev => { ev.preventDefault(); $("#pr-min").value = a.dataset.qm; });
    const setDevChecks = (vals) => {
      el.querySelectorAll(".pr-dev-chk").forEach(c => { c.checked = vals.includes(c.value); });
    };
    const getDevChecks = () => {
      const picked = Array.from(el.querySelectorAll(".pr-dev-chk:checked")).map(c => c.value);
      return picked.length ? picked.join(",") : "all";
    };
    el.querySelectorAll("[data-pr]").forEach(btn => btn.onclick = () => {
      const k = btn.dataset.pr;
      const pickProd = (kw) => products.find(p => String(p.nama || "").toLowerCase().includes(kw));
      if (k === "2j30m") { $("#pr-nama").value = "Main 2 Jam Gratis 30 Menit"; $("#pr-min").value = 120; $("#pr-jenis").value = "bonus_menit"; $("#pr-val").value = 30; setDevChecks(["ps4", "ps5"]); }
      if (k === "3j60m") { $("#pr-nama").value = "Main 3 Jam Gratis 1 Jam"; $("#pr-min").value = 180; $("#pr-jenis").value = "bonus_menit"; $("#pr-val").value = 60; setDevChecks(["ps4", "ps5"]); }
      if (k === "2jfries") { const pr = pickProd("fries"); $("#pr-nama").value = "Main 2 Jam Gratis French Fries"; $("#pr-min").value = 120; $("#pr-jenis").value = "bonus_item"; if (pr) $("#pr-prod").value = pr.id; $("#pr-qty").value = 1; setDevChecks(["ps4", "ps5"]); }
      if (k === "2jteh") { const pr = pickProd("es teh manis m") || pickProd("es teh"); $("#pr-nama").value = "Main 2 Jam Gratis Es Teh Manis"; $("#pr-min").value = 120; $("#pr-jenis").value = "bonus_item"; if (pr) $("#pr-prod").value = pr.id; $("#pr-qty").value = 1; setDevChecks(["ps4", "ps5"]); }
      syncJenis();
    });
    $("#pr-form").onsubmit = async (ev) => {
      ev.preventDefault();
      const j = $("#pr-jenis").value;
      const picked = Array.from(el.querySelectorAll(".pr-dev-chk:checked")).map(c => c.value);
      if (!picked.length) return toast("Pilih minimal 1 jenis unit (PS3 / PS4 / PS5).", "err");
      const expRaw = $("#pr-exp").value;
      const payload = {
        nama: $("#pr-nama").value.trim(),
        kode: $("#pr-kode").value.trim() || undefined,
        jenis: j,
        min_minutes: +$("#pr-min").value || 0,
        bonus_minutes: j === "bonus_menit" ? (+$("#pr-val").value || 30) : 0,
        nilai: j === "bonus_item" ? (+$("#pr-qty").value || 1) : (+$("#pr-val").value || 10),
        bonus_product_id: j === "bonus_item" ? +$("#pr-prod").value : null,
        bonus_product_qty: +$("#pr-qty").value || 1,
        device_filter: getDevChecks(),
        auto_apply: $("#pr-auto").checked,
        kelipatan: $("#pr-kel").checked,
        expires_at: expRaw ? `${expRaw}:00+07:00` : null,
      };
      try {
        await api("/api/vouchers", { method: "POST", body: JSON.stringify(payload) });
        toast("Promo berhasil disimpan!", "ok");
        window.loadPromosTab();
      } catch (e) { toast(e.message, "err"); }
    };
    el.querySelectorAll("[data-pedit]").forEach(b => b.onclick = () => {
      const curRaw = String(b.dataset.pdev || "all").toLowerCase();
      const curList = curRaw === "all" ? ["ps3", "ps4", "ps5"] : curRaw.split(",").map(s => s.trim());
      const m = document.createElement("div"); m.className = "back";
      m.innerHTML = `<div class="modal" style="max-width:380px">
        <h2>Atur Unit Promo<button class="close" id="pe-x">x</button></h2>
        <p class="small muted">${esc(b.dataset.pname || "")}</p>
        <div style="display:flex;gap:14px;padding:12px;background:var(--surface2);border:1px solid var(--line);border-radius:10px;margin:10px 0">
          <label style="display:flex;gap:6px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" class="pe-chk" value="ps3" ${curList.includes("ps3") ? "checked" : ""}> PS3</label>
          <label style="display:flex;gap:6px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" class="pe-chk" value="ps4" ${curList.includes("ps4") ? "checked" : ""}> PS4</label>
          <label style="display:flex;gap:6px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" class="pe-chk" value="ps5" ${curList.includes("ps5") ? "checked" : ""}> PS5</label>
        </div>
        <div class="actions"><button type="button" class="primary" id="pe-save">Simpan Unit</button><button type="button" class="ghost" id="pe-cancel">Batal</button></div>
      </div>`;
      m.onclick = ev => { if (ev.target === m) m.remove(); };
      document.body.appendChild(m);
      m.querySelector("#pe-x").onclick = m.querySelector("#pe-cancel").onclick = () => m.remove();
      m.querySelector("#pe-save").onclick = async () => {
        const picked = Array.from(m.querySelectorAll(".pe-chk:checked")).map(c => c.value);
        if (!picked.length) return toast("Pilih minimal 1 unit PS.", "err");
        const val = picked.length === 3 ? "all" : picked.join(",");
        try {
          await api(`/api/vouchers/${b.dataset.pedit}`, { method: "PATCH", body: JSON.stringify({ device_filter: val }) });
          toast("Unit promo diperbarui: " + fmtDeviceFilter(val), "ok");
          m.remove();
          window.loadPromosTab();
        } catch (e) { toast(e.message, "err"); }
      };
    });
    el.querySelectorAll("[data-ptog]").forEach(b => b.onclick = async () => {
      try {
        await api(`/api/vouchers/${b.dataset.ptog}`, { method: "PATCH", body: JSON.stringify({ is_active: b.dataset.pact === "1" }) });
        toast("Status promo diperbarui", "ok");
        window.loadPromosTab();
      } catch (e) { toast(e.message, "err"); }
    });
    el.querySelectorAll("[data-pdel]").forEach(b => b.onclick = async () => {
      if (!(await uiConfirm("Hapus promo ini secara permanen?", { title: "Hapus Promo", danger: true, okText: "Hapus" }))) return;
      try { await api(`/api/vouchers/${b.dataset.pdel}`, { method: "DELETE" }); window.loadPromosTab(); }
      catch (e) { toast(e.message, "err"); }
    });
  } catch (e) { el.innerHTML = `<div class="err">${esc(e.message || e)}</div>`; }
};

/* ---------- Member & Promo Tab ---------- */
async function loadMembersTab() {
  const el = $("#tab-members");
  const [mRes, vRes, aRes] = await Promise.all([api("/api/members"), api("/api/vouchers"), api("/api/accessories")]);
  el.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px">
      <div>
        <h3>Member (${mRes.members.length})</h3>
        <div class="filters">
          <div><label>Nama</label><input id="mb-nama" placeholder="Nama member"></div>
          <div><label>HP</label><input id="mb-hp" placeholder="08xxx"></div>
          <div><label>Tier</label><select id="mb-tier"><option>Reguler</option><option>Silver</option><option>Gold</option><option>VIP</option></select></div>
          <div><label>Diskon %</label><input id="mb-disc" type="number" value="0" min="0" max="90" style="width:70px"></div>
          <button class="primary" id="mb-add">Tambah Member</button>
        </div>
        <table><thead><tr><th>Kode / Nama</th><th class="num">Saldo</th><th class="num">Simpan Waktu</th><th>Aksi</th></tr></thead><tbody>
          ${mRes.members.map(m => `<tr>
            <td><b>${esc(m.nama)}</b> <span class="badge">${esc(m.tier)} ${m.discount_pct ? m.discount_pct+"%" : ""}</span><div class="small muted">${esc(m.kode)} · ${isOwnerRole() ? esc(m.hp || "-") : (m.has_wa ? "WA terenkripsi" : "-")} · Poin ${Number(m.poin || 0).toLocaleString("id-ID")} pt${Date.now() < Date.parse("2027-01-05T17:00:00Z") ? " (aktif 6 Jan 2027)" : ""}</div></td>
            <td class="num">${fmtMoney(m.saldo)}</td>
            <td class="num">${m.saved_minutes} mnt</td>
            <td style="white-space:nowrap"><button class="small" data-topup="${m.id}">+ Saldo</button> <button class="small primary" data-buypkg="${m.id}" data-mpname="${esc(m.nama)}">Paket</button></td>
          </tr>`).join("")}
        </tbody></table>
      </div>
      <div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
          <h3 style="margin:0">Voucher &amp; Promo (${vRes.vouchers.length})</h3>
          <button type="button" class="primary small" id="vc-open-promos">Kelola Promo Paket</button>
        </div>
        <table><tbody>${vRes.vouchers.map(v => `<tr>
          <td><b>${esc(v.kode)}</b> - ${esc(v.nama)}<div class="small muted">${esc(v.jenis)} · Terpakai ${v.terpakai}${v.kuota ? "/"+v.kuota : ""} · ${esc(v.status || (v.is_active ? "active" : "inactive"))}</div></td>
          <td><button class="danger small" data-vdel="${v.id}">Hapus</button></td>
        </tr>`).join("")}</tbody></table>
        <hr><h3>Aksesori Sesi (Stik / Headset)</h3>
        <div class="filters">
          <div><label>Nama</label><input id="ac-nama" placeholder="Stik Extra"></div>
          <div><label>Harga</label><input id="ac-harga" type="number" value="5000" style="width:90px"></div>
          <button class="primary" id="ac-add">Tambah</button>
        </div>
        <table><tbody>${aRes.accessories.map(a => `<tr><td><b>${esc(a.nama)}</b></td><td class="num">${fmtMoney(a.harga)}</td></tr>`).join("")}</tbody></table>
      </div>
    </div>`;
  $("#mb-add").onclick = async () => {
    await api("/api/members", { method: "POST", body: JSON.stringify({ nama: $("#mb-nama").value, hp: $("#mb-hp").value || null, tier: $("#mb-tier").value, discount_pct: +$("#mb-disc").value || 0 }) });
    toast("Member ditambahkan", "ok"); loadMembersTab();
  };
  el.querySelectorAll("[data-buypkg]").forEach(b => b.onclick = async () => {
    try {
      const pRes = await api("/api/member-packages");
      const pkgs = pRes.packages || [];
      if (!pkgs.length) return toast("Belum ada paket member bulanan.", "err");
      const mId = Number(b.dataset.buypkg), mName = b.dataset.mpname || "Member";
      const form = await uiFormModal({
        title: `Paket Member Bulanan · ${mName}`,
        okText: "Proses Pembayaran",
        fields: [
          {
            name: "package_id",
            label: "Pilih Paket (Masa Aktif 30 Hari)",
            type: "select",
            value: String(pkgs[0].id),
            options: pkgs.map(pk => ({
              value: String(pk.id),
              label: `${pk.tier_label} ${String(pk.console_model || "").toUpperCase()} (${pk.hours}j) — ${fmtMoney(pk.price)}${pk.fnb_voucher_rp ? " + Voucher F&B " + fmtMoney(pk.fnb_voucher_rp) : ""}${pk.active_now ? "" : " [Aktif 6 Jan]"}`,
            })),
          },
          { name: "pay_method", label: "Metode Pembayaran", type: "select", value: "tunai", options: [{ value: "tunai", label: "Tunai (Laci)" }, { value: "qris", label: "QRIS" }, { value: "transfer", label: "Transfer" }] },
          { name: "note", label: "Catatan (opsional)", type: "text", placeholder: "mis. lunas di kasir" },
        ],
      });
      if (!form) return;
      const res = await api(`/api/members/${mId}/buy-package`, {
        method: "POST",
        body: JSON.stringify({ package_id: Number(form.package_id), pay_method: form.pay_method, note: form.note || null }),
      });
      const vMsg = res.fnb_voucher_code ? ` · Kode Voucher F&B: ${res.fnb_voucher_code} (${fmtMoney(res.fnb_voucher_rp)})` : "";
      toast(`Paket ${res.tier_label} ${String(res.console_model || "").toUpperCase()} aktif (+${res.hours}j, 30 hari)${vMsg}`, "ok", 9000);
      loadMembersTab();
    } catch (e) { toast(e.message, "err"); }
  });
  el.querySelectorAll("[data-topup]").forEach(b => b.onclick = async () => {
    const form = await uiFormModal({
      title: "Top-up Saldo Member",
      okText: "Lanjut Top-up",
      fields: [
        { name: "amount", label: "Nominal Top-up (Rp)", type: "number", value: "50000", min: 1000, step: 1000, inputmode: "numeric" },
        { name: "method", label: "Metode Pembayaran", type: "select", value: "tunai", options: [{ value: "tunai", label: "Tunai (langsung masuk saldo)" }, { value: "qris", label: "QRIS (tampilkan QRIS dulu)" }] },
      ],
      validateFn: (v) => (Math.floor(Number(v.amount)) >= 1000 ? "" : "Nominal minimal Rp 1.000."),
    });
    if (!form) return;
    const amt = Math.floor(Number(form.amount));
    if (form.method === "qris") await openQrisModal(amt, "Top-up Saldo Member");
    try {
      await api(`/api/members/${b.dataset.topup}/topup`, { method: "POST", body: JSON.stringify({ amount: amt, pay_method: form.method || "tunai" }) });
      toast(`Saldo ditambahkan (${String(form.method || "tunai").toUpperCase()})`, "ok");
      if (typeof loadShift === "function") loadShift();
      loadMembersTab();
    } catch (e) { toast(e.message, "err"); }
  });
  const op = $("#vc-open-promos"); if (op) op.onclick = () => switchTab("promos");
  el.querySelectorAll("[data-vdel]").forEach(b => b.onclick = async () => {
    await api(`/api/vouchers/${b.dataset.vdel}`, { method: "DELETE" }); loadMembersTab();
  });
  $("#ac-add").onclick = async () => {
    await api("/api/accessories", { method: "POST", body: JSON.stringify({ nama: $("#ac-nama").value, harga: +$("#ac-harga").value || 0 }) });
    toast("Aksesori ditambahkan", "ok"); loadMembersTab();
  };
}

/* ---------- Operasional Tab ---------- */
let OPS_SUB = "orders";
async function loadOpsTab() {
  const el = $("#tab-ops");
  el.innerHTML = `<div class="subtabs">
    <button class="${OPS_SUB==='orders'?'active':''}" data-sub="orders">Order Mandiri & QRIS</button>
    <button class="${OPS_SUB==='playbox'?'active':''}" data-sub="playbox">Sewa Playbox</button>
    <button class="${OPS_SUB==='booking'?'active':''}" data-sub="booking">Booking & Antrean</button>
    <button class="${OPS_SUB==='turnamen'?'active':''}" data-sub="turnamen">Turnamen</button>
    <button class="${OPS_SUB==='hr'?'active':''}" data-sub="hr">Karyawan & Gaji</button>
    <button class="${OPS_SUB==='supplier'?'active':''}" data-sub="supplier">Supplier & Stok</button>
    <button class="${OPS_SUB==='aset'?'active':''}" data-sub="aset">Aset, Mitra & Iklan TV</button>
  </div><div id="ops-body">Memuat...</div>`;
  el.querySelectorAll("[data-sub]").forEach(b => b.onclick = () => { OPS_SUB = b.dataset.sub; loadOpsTab(); });
  const body = $("#ops-body");
  const curSub = OPS_SUB;
  try {
  if (OPS_SUB === "orders") {
    const [oRes, stRes] = await Promise.all([api("/api/self-orders"), api("/api/settings")]);
    if (OPS_SUB !== curSub || !body.isConnected) return;
    const st = stRes.settings;
    body.innerHTML = `<h3>Order Mandiri Pelanggan & Verifikasi Notif QRIS</h3>
      <div class="warnbox" style="margin:0 0 12px;border-color:rgba(14,165,233,.35);background:rgba(14,165,233,.08);color:#bae6fd">
        <b>Alur Kasir:</b> Order masuk (muncul badge pending) &rarr; Kasir cek uang masuk / mutasi QRIS / tunai &rarr; Klik <b>ACC</b> (waktu PS langsung jalan / stok F&amp;B terpotong &amp; struk WA siap dikirim) atau <b>Tolak</b>. Jika Mode Otomatis aktif + App Owner v1.5 menyala, pembayaran QRIS kode unik akan di-ACC otomatis.
      </div>
      <div class="filters" style="background:var(--panel2);padding:12px;border-radius:10px;border:1px solid var(--line);align-items:center">
        <div style="display:flex;flex-direction:column;gap:8px;min-width:240px">
          <label style="display:flex;gap:10px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" id="or-uniq" style="width:18px;min-width:18px;height:18px;min-height:18px;flex:0 0 18px;accent-color:var(--neon-blue);margin:0" ${st.qris_unique_code_enabled ? "checked" : ""}> <span><b>Aktifkan Kode Unik Kecil (+1..99, anti-bentrok)</b></span></label>
          <label style="display:flex;gap:10px;align-items:center;margin:0;cursor:pointer;color:var(--text)"><input type="checkbox" id="or-auto" style="width:18px;min-width:18px;height:18px;min-height:18px;flex:0 0 18px;accent-color:var(--neon-blue);margin:0" ${st.qris_auto_verify_enabled ? "checked" : ""}> <span><b>Mode Otomatis Baca Notif QRIS</b> (default mati: sistem tidak akan menyalakan TV tanpa izin kasir)</span></label>
        </div>
        <div style="flex:1;min-width:200px"><label style="margin-top:0">Webhook Secret (untuk App Android)</label><input id="or-sec" value="${esc(st.qris_webhook_secret || "")}"></div>
        <button class="primary" id="or-save">Simpan Mode</button>
      </div>
      <table><thead><tr><th>Kode / Unit</th><th>Detail &amp; Request</th><th class="num">Total</th><th>Status</th><th>Dilayani Oleh</th><th>Aksi</th></tr></thead><tbody>
        ${oRes.orders.length ? oRes.orders.map(o => {
          const itemLines = Array.isArray(o.items) && o.items.length
            ? `<div class="small" style="margin-top:3px">${o.items.map(it => `${esc(it.nama)} x${it.qty}${it.note ? ` <span style="color:#fde68a">(${esc(it.note)})</span>` : ""}`).join(", ")}</div>`
            : "";
          const rawBy = String(o.approved_by || "").trim();
          const actorName = rawBy.startsWith("manual:") ? rawBy.slice(7) : (rawBy.startsWith("qris_auto:") ? "qris-auto" : rawBy);
          let servedHtml = '<span class="small muted">Menunggu kasir</span>';
          if (o.status === "approved" && actorName) {
            const isAuto = rawBy.startsWith("qris_auto:");
            const bg = isAuto ? "rgba(34,211,238,.16)" : "rgba(34,197,94,.16)";
            const bd = isAuto ? "rgba(34,211,238,.45)" : "rgba(34,197,94,.45)";
            const fg = isAuto ? "#67e8f9" : "#86efac";
            const lbl = isAuto ? "AUTO" : "ACC";
            servedHtml = `<span style="display:inline-block;padding:2px 8px;border-radius:999px;background:${bg};border:1px solid ${bd};color:${fg};font-size:11px;font-weight:700">${lbl}: ${esc(actorName)}</span>${o.resolved_at ? `<div class="small muted" style="margin-top:2px">${localStamp(o.resolved_at)}</div>` : ""}`;
          } else if (o.status === "rejected" && actorName) {
            servedHtml = `<span style="display:inline-block;padding:2px 8px;border-radius:999px;background:rgba(239,68,68,.16);border:1px solid rgba(239,68,68,.45);color:#fca5a5;font-size:11px;font-weight:700">TOLAK: ${esc(actorName)}</span>${o.resolved_at ? `<div class="small muted" style="margin-top:2px">${localStamp(o.resolved_at)}</div>` : ""}`;
          } else if (actorName) {
            servedHtml = `<span class="badge">${esc(actorName)}</span>`;
          }
          return `<tr>
          <td><b>${esc(o.order_code)}</b><div class="small muted">${esc(o.pc_name)} · ${localStamp(o.created_at)}</div></td>
          <td>${esc(o.order_type)} ${o.minutes ? o.minutes+"m" : ""} (${esc(o.pay_method)})${itemLines}${o.notif_raw ? `<div class="small muted">Notif: ${esc(o.notif_raw)}</div>` : ""}</td>
          <td class="num"><b>${fmtMoney(o.total_amount)}</b>${o.unique_code ? `<div class="small muted">unik +${o.unique_code}</div>` : ""}</td>
          <td><span class="badge">${esc(o.status)}</span></td>
          <td>${servedHtml}</td>
          <td>${o.status === "pending" ? `<button class="qris-btn small" data-oqris="${o.total_amount}" data-ocode="${esc(o.order_code)}">QRIS</button> <button class="primary small" data-oacc="${o.id}">ACC</button> <button class="danger small" data-orej="${o.id}">Tolak</button>` : "-"}</td>
        </tr>`;
        }).join("") : '<tr><td colspan="6" class="muted">Belum ada order mandiri.</td></tr>'}
      </tbody></table>`;
    body.querySelectorAll("[data-oqris]").forEach(b => b.onclick = () => openQrisModal(+b.dataset.oqris, `Order ${b.dataset.ocode}`));
    $("#or-save").onclick = async () => {
      await api("/api/settings", { method: "PUT", body: JSON.stringify({
        qris_unique_code_enabled: $("#or-uniq").checked,
        qris_auto_verify_enabled: $("#or-auto").checked,
        qris_webhook_secret: $("#or-sec").value.trim(),
      }) });
      toast("Mode verifikasi & kode unik disimpan", "ok");
    };
    body.querySelectorAll("[data-oacc]").forEach(b => b.onclick = async () => {
      try {
        const res = await api(`/api/self-orders/${b.dataset.oacc}/approve`, { method: "POST" });
        if (res && res.invoice_url && typeof showInvoiceToast === "function") showInvoiceToast("Order di-ACC!", res.invoice_url);
        else toast("Order di-ACC!", "ok");
        refreshToday(); loadOpsTab();
      } catch (e) { toast(e.message, "err"); }
    });
    body.querySelectorAll("[data-orej]").forEach(b => b.onclick = async () => {
      await api(`/api/self-orders/${b.dataset.orej}/reject`, { method: "POST" }); toast("Order ditolak", "ok"); loadOpsTab();
    });
  } else if (OPS_SUB === "playbox") {
    const r = await api("/api/playbox");
    body.innerHTML = `<h3>Unit Playbox (${r.units.length})</h3>
      <div class="filters">
        <div><label>Kode</label><input id="pb-kode" placeholder="PB-01" style="width:90px"></div>
        <div><label>Nama</label><input id="pb-nama" placeholder="Playbox PS5 + Monitor"></div>
        <div><label>Tarif/Hari</label><input id="pb-hari" type="number" value="120000" style="width:110px"></div>
        <button class="primary" id="pb-uadd">Tambah Unit</button>
      </div>
      <div class="filters">
        <div><label>Sewa Unit</label><select id="pb-uid">${r.units.filter(u=>u.status==="tersedia").map(u=>`<option value="${u.id}">${esc(u.kode)} - ${esc(u.nama)}</option>`).join("")}</select></div>
        <div><label>Penyewa</label><input id="pb-p" placeholder="Nama penyewa"></div>
        <div><label>HP</label><input id="pb-hp" placeholder="08xxx"></div>
        <div><label>Durasi (Jam)</label><input id="pb-jam" type="number" value="24" style="width:80px"></div>
        <div><label>Biaya Rp</label><input id="pb-biaya" type="number" value="120000" style="width:100px"></div>
        <button class="primary" id="pb-rent">Buat Sewa</button>
      </div>
      <table><thead><tr><th>Penyewa</th><th>Jatuh Tempo</th><th class="num">Biaya</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
        ${r.rentals.length ? r.rentals.map(x => `<tr><td><b>${esc(x.penyewa_nama)}</b> (${isOwnerRole() ? esc(x.penyewa_hp || "-") : (x.has_wa ? "WA terenkripsi" : "-")})</td><td>${localStamp(x.due_at)}</td><td class="num">${fmtMoney(x.total_biaya)}</td><td>${esc(x.status)}</td>
          <td>${x.status==="berjalan" ? `<button class="primary small" data-pbret="${x.id}">Kembalikan</button>` : "-"}</td></tr>`).join("") : '<tr><td colspan="5" class="muted">Belum ada sewa playbox.</td></tr>'}
      </tbody></table>`;
    $("#pb-uadd").onclick = async () => { await api("/api/playbox/units", { method: "POST", body: JSON.stringify({ kode: $("#pb-kode").value, nama: $("#pb-nama").value, tarif_hari: +$("#pb-hari").value || 120000 }) }); loadOpsTab(); };
    $("#pb-rent").onclick = async () => { await api("/api/playbox/rentals", { method: "POST", body: JSON.stringify({ playbox_id: +$("#pb-uid").value, penyewa_nama: $("#pb-p").value, penyewa_hp: $("#pb-hp").value, durasi_jam: +$("#pb-jam").value || 24, total_biaya: +$("#pb-biaya").value || 0 }) }); loadOpsTab(); };
    body.querySelectorAll("[data-pbret]").forEach(b => b.onclick = async () => {
      const raw = await uiPrompt("Denda keterlambatan (Rp, isi 0 jika tepat waktu):", "0", { title: "Pengembalian Playbox", inputType: "number", min: 0, inputmode: "numeric", okText: "Proses Kembali" });
      if (raw === null) return;
      const denda = Math.max(0, Math.floor(+raw || 0));
      try { await api(`/api/playbox/rentals/${b.dataset.pbret}/return?denda=${denda}`, { method: "POST" }); loadOpsTab(); }
      catch (e) { toast(e.message, "err"); }
    });
  } else if (OPS_SUB === "booking") {
    const [bRes, qRes] = await Promise.all([api("/api/bookings"), api("/api/queue")]);
    body.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px">
      <div><h3>Booking (${bRes.bookings.length})</h3>
        <table><tbody>${bRes.bookings.map(b => `<tr><td><b>${esc(b.kode)}</b> · ${esc(b.customer_name)}<div class="small muted">${esc(b.device_type.toUpperCase())} ${b.duration_minutes}m · ${isOwnerRole() ? esc(b.customer_hp || "-") : (b.has_wa ? "WA terenkripsi" : "-")}</div></td><td><span class="badge">${esc(b.status)}</span></td></tr>`).join("")}</tbody></table>
      </div>
      <div><h3>Antrean Lounge (${qRes.queue.length})</h3>
        <div class="filters">
          <div><label>Nama</label><input id="q-nm" placeholder="Nama"></div>
          <div><label>Tipe</label><select id="q-tp"><option value="ps">PS</option><option value="pc">PC</option></select></div>
          <button class="primary" id="q-add">Tambah</button>
        </div>
        <table><tbody>${qRes.queue.map(q => `<tr><td><b>${esc(q.customer_name)}</b> (${esc(q.device_type.toUpperCase())})</td><td>${esc(q.status)}</td><td><button class="small" data-qdone="${q.id}">Masuk</button></td></tr>`).join("")}</tbody></table>
      </div></div>`;
    $("#q-add").onclick = async () => { await api("/api/queue", { method: "POST", body: JSON.stringify({ customer_name: $("#q-nm").value, device_type: $("#q-tp").value }) }); loadOpsTab(); };
    body.querySelectorAll("[data-qdone]").forEach(b => b.onclick = async () => { await api(`/api/queue/${b.dataset.qdone}/done`, { method: "POST" }); loadOpsTab(); });
  } else if (OPS_SUB === "turnamen") {
    const r = await api("/api/tournaments");
    body.innerHTML = `<h3>Turnamen</h3>
      <div class="filters">
        <div><label>Nama</label><input id="tr-nm" placeholder="Piala eFootball"></div>
        <div><label>Game</label><input id="tr-gm" placeholder="eFootball / Tekken 8"></div>
        <div><label>Hadiah</label><input id="tr-hd" placeholder="Rp 1.000.000"></div>
        <button class="primary" id="tr-add">Buat Turnamen</button>
      </div>
      <table><tbody>${r.tournaments.map(t => `<tr>
        <td><b>${esc(t.nama)}</b> (${esc(t.game)})<div class="small muted">Hadiah: ${esc(t.hadiah||"-")} · <a href="/turnamen/${esc(t.slug)}" target="_blank" rel="noopener noreferrer">Bagan Publik ↗</a></div></td>
        <td><button class="small" data-trpart="${t.id}">+ Peserta</button> <button class="primary small" data-trgen="${t.id}">Buat Bagan</button></td>
      </tr>`).join("")}</tbody></table>`;
    $("#tr-add").onclick = async () => { await api("/api/tournaments", { method: "POST", body: JSON.stringify({ nama: $("#tr-nm").value, game: $("#tr-gm").value, hadiah: $("#tr-hd").value }) }); loadOpsTab(); };
    body.querySelectorAll("[data-trpart]").forEach(b => b.onclick = async () => {
      const nm = await uiPrompt("Nama peserta turnamen:", "", { title: "Tambah Peserta", placeholder: "mis. Tim Garuda", okText: "Tambahkan", required: true }); if (!nm) return;
      try { await api(`/api/tournaments/${b.dataset.trpart}/participants`, { method: "POST", body: JSON.stringify({ nama: nm.trim() }) }); toast("Peserta ditambahkan", "ok"); }
      catch (e) { toast(e.message, "err"); }
    });
    body.querySelectorAll("[data-trgen]").forEach(b => b.onclick = async () => {
      try { await api(`/api/tournaments/${b.dataset.trgen}/generate-bracket`, { method: "POST" }); toast("Bagan turnamen dibuat!", "ok"); loadOpsTab(); }
      catch (e) { toast(e.message, "err"); }
    });
  } else if (OPS_SUB === "hr") {
    const filterKey = window._ACT_FILTER || "";
    const actView = window._ACT_VIEW || "orders";
    const owner = typeof isOwnerRole === "function" && isOwnerRole();
    const [r, meAtt, actRes] = await Promise.all([
      api("/api/employees"),
      api("/api/attendance/me"),
      owner ? api(`/api/staff-activity${filterKey ? `?cashier=${encodeURIComponent(filterKey)}` : ""}`) : Promise.resolve(null),
    ]);
    if (OPS_SUB !== curSub || !body.isConnected) return;
    const gf = meAtt.geofence || r.geofence || { lat: -6.165182, lng: 106.864307, radius_m: 50 };
    const isOpen = !!meAtt.open_attendance;
    const badgeHtml = (b) => {
      const s = String(b || "");
      let bg = "rgba(148,163,184,.15)", bd = "rgba(148,163,184,.35)", fg = "#cbd5e1";
      if (s === "ACC" || s === "ABSEN MASUK") { bg = "rgba(34,197,94,.16)"; bd = "rgba(34,197,94,.45)"; fg = "#86efac"; }
      else if (s === "TOLAK" || s === "GPS DITOLAK" || s === "VOID") { bg = "rgba(239,68,68,.16)"; bd = "rgba(239,68,68,.45)"; fg = "#fca5a5"; }
      else if (s === "LAYANI PS" || s === "LAYANI F&B") { bg = "rgba(14,165,233,.16)"; bd = "rgba(14,165,233,.45)"; fg = "#7dd3fc"; }
      else if (s === "ABSEN PULANG") { bg = "rgba(234,179,8,.16)"; bd = "rgba(234,179,8,.45)"; fg = "#fde047"; }
      return `<span style="display:inline-block;padding:2px 7px;border-radius:999px;background:${bg};border:1px solid ${bd};color:${fg};font-size:10px;font-weight:700">${esc(s)}</span>`;
    };
    const allAttRows = r.attendances || [];
    const shownAttRows = owner ? allAttRows.slice(0, 30) : (meAtt.recent || []).slice(0, 15);
    const sumEntries = owner && actRes ? Object.entries(actRes.summary || {}).filter(([k]) => k && k !== "system" && k !== "member") : [];
    const viewLists = owner && actRes ? {
      orders: actRes.orders || (actRes.items || []).filter(i => i.kind === "order"),
      rentals: actRes.rentals || (actRes.items || []).filter(i => i.kind === "rental"),
      fnb: actRes.fnb || (actRes.items || []).filter(i => i.kind === "fnb"),
      absen: actRes.attendances || (actRes.items || []).filter(i => i.kind === "absen"),
      audit: actRes.audits || (actRes.items || []).filter(i => i.kind === "audit"),
    } : null;
    const activeRows = viewLists ? (viewLists[actView] || viewLists.orders) : [];
    body.innerHTML = `
      <div style="background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:16px">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px">
          <div>
            <h3 style="margin:0 0 4px">Absen Kasir (Geofence GPS Rental)</h3>
            <div class="small muted">Titik rental: <b>${Number(gf.lat).toFixed(6)}, ${Number(gf.lng).toFixed(6)}</b> · Radius izin: <b>${Math.round(Number(gf.radius_m))} m</b></div>
            <div class="small" style="margin-top:6px">Akun login: <b>${esc(meAtt.user.full_name)}</b> (${esc(meAtt.user.username)}) · Status: ${isOpen ? `<span style="color:#86efac;font-weight:700">Sedang Bertugas</span> <span class="muted">(masuk ${localStamp(meAtt.open_attendance.clock_in)})</span>` : `<span class="muted">Belum Absen Masuk</span>`}</div>
            ${isOpen && S.shift && typeof isShiftOwner === "function" && isShiftOwner(S.shift) ? `<div class="shift-note" style="margin:8px 0 0">Ada shift kas aktif (#${S.shift.id}) - saat absen pulang, shiftmu akan ditutup otomatis. Kalau sempat, tutup kas atau <b>Serah Terima</b> dulu dari halaman Kasir supaya uang laci sempat dihitung.</div>` : ""}
            ${window.isGenericKasirName && window.isGenericKasirName(meAtt.user.username) ? `<div class="warnbox" style="margin:8px 0 0">Username masih <b>${esc(meAtt.user.username)}</b>. Sebelum <b>Absen Pulang (Clock Out)</b> kamu wajib mengganti ke nama asli (kartu ganti username muncul otomatis).</div>` : ""}
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <button class="${isOpen ? "danger" : "primary"}" id="att-gps-btn">${isOpen ? "Absen Pulang (GPS)" : "Absen Masuk (GPS)"}</button>
          </div>
        </div>
        <div id="att-gps-msg" class="small" style="margin-top:8px"></div>
        ${owner ? `<div class="filters" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line)">
          <div><label>Latitude Rental</label><input id="gf-lat" type="number" step="0.000001" value="${esc(gf.lat)}" style="width:130px"></div>
          <div><label>Longitude Rental</label><input id="gf-lng" type="number" step="0.000001" value="${esc(gf.lng)}" style="width:130px"></div>
          <div><label>Radius (meter)</label><input id="gf-rad" type="number" min="10" max="5000" value="${Math.round(Number(gf.radius_m))}" style="width:100px"></div>
          <button id="gf-save">Simpan Titik Rental</button>
        </div>` : ""}
      </div>

      <h3>${owner ? "Riwayat Absensi GPS (Semua Staf)" : "Riwayat Absensi Saya"}</h3>
      <table style="margin-bottom:20px"><thead><tr><th>Kasir / Karyawan</th><th>Masuk</th><th>Pulang</th><th class="num">Jarak GPS</th></tr></thead><tbody>
        ${shownAttRows.length ? shownAttRows.map(a => {
          const who = a.full_name || a.username || ("EMP #" + (a.employee_id || "-"));
          const dIn = a.clock_in_distance_m != null ? `${Math.round(Number(a.clock_in_distance_m))} m` : "-";
          const dOut = a.clock_out_distance_m != null ? ` / ${Math.round(Number(a.clock_out_distance_m))} m` : "";
          return `<tr><td><b>${esc(who)}</b>${a.username ? `<div class="small muted">${esc(a.username)}</div>` : ""}</td><td>${localStamp(a.clock_in)}</td><td>${a.clock_out ? localStamp(a.clock_out) : '<span class="badge">aktif</span>'}</td><td class="num">${dIn}${dOut}</td></tr>`;
        }).join("") : '<tr><td colspan="4" class="muted">Belum ada riwayat absensi.</td></tr>'}
      </tbody></table>

      ${owner ? `
      <hr>
      <h3>Detail Transparansi Kasir (Khusus Owner / Dev)</h3>
      <p class="small muted" style="margin-top:0">Dipisah dari halaman Absen agar jelas: pilih kategori di bawah untuk cek siapa yang ACC, menolak, melayani PS, F&amp;B, atau audit.</p>
      ${sumEntries.length ? `<div class="stats" style="margin-bottom:12px">${sumEntries.map(([name, st]) => `<div class="stat">
        <div class="k">${esc(name)}</div>
        <div class="v" style="font-size:16px">${fmtMoney(st.total_rp)}</div>
        <div class="small muted">ACC ${st.acc} · Tolak ${st.reject} · PS ${st.tx} · F&amp;B ${st.pos} · Absen ${st.absen}</div>
      </div>`).join("")}</div>` : ""}
      <div class="filters" style="margin-bottom:10px;align-items:flex-end">
        <div><label>Filter Akun Kasir</label><select id="act-filter">
          <option value="">Semua Akun</option>
          ${(actRes.actors || []).map(a => `<option value="${esc(a)}" ${filterKey === a ? "selected" : ""}>${esc(a)}</option>`).join("")}
        </select></div>
        <button id="act-refresh">Segarkan</button>
      </div>
      <div class="subtabs" style="margin-bottom:10px">
        <button class="${actView === "orders" ? "active" : ""}" data-actview="orders">Order Mandiri (${viewLists.orders.length})</button>
        <button class="${actView === "rentals" ? "active" : ""}" data-actview="rentals">Transaksi PS (${viewLists.rentals.length})</button>
        <button class="${actView === "fnb" ? "active" : ""}" data-actview="fnb">Penjualan F&amp;B (${viewLists.fnb.length})</button>
        <button class="${actView === "absen" ? "active" : ""}" data-actview="absen">Log Absen GPS (${viewLists.absen.length})</button>
        <button class="${actView === "audit" ? "active" : ""}" data-actview="audit">Audit / Peringatan (${viewLists.audit.length})</button>
      </div>
      <table style="margin-bottom:20px"><thead><tr><th>Waktu</th><th>Dilakukan Oleh</th><th>Status</th><th>Detail</th><th class="num">Nominal</th></tr></thead><tbody>
        ${activeRows.length ? activeRows.map(it => `<tr>
          <td class="small muted">${localStamp(it.at)}</td>
          <td><b>${esc(it.actor)}</b></td>
          <td>${badgeHtml(it.badge)}</td>
          <td>${esc(it.detail)}</td>
          <td class="num">${it.amount !== null && it.amount !== undefined ? fmtMoney(it.amount) : "-"}</td>
        </tr>`).join("") : '<tr><td colspan="5" class="muted">Belum ada catatan pada kategori ini.</td></tr>'}
      </tbody></table>

      <hr>
      <h3 style="margin-top:16px">Data Karyawan, Kasbon &amp; Penggajian</h3>
      <p class="small muted" style="margin-top:0">Aturan absen otomatis: jatah libur <b>4 hari / bulan</b> tanpa potongan. Hari tidak masuk di atas jatah otomatis dipotong <b>Rp 60.000 / hari</b> (diambil dari log absensi akun yang terhubung).</p>
      <div class="filters" style="align-items:flex-end">
        <div><label>Nama</label><input id="em-nm" placeholder="Nama" style="width:130px"></div>
        <div><label>Jabatan</label><input id="em-jb" value="Kasir" style="width:95px"></div>
        <div><label>Akun Login Absen</label><select id="em-uid" style="min-width:135px"><option value="">- Tidak ditautkan -</option>${(r.users || []).map(x => `<option value="${x.id}">${esc(x.username)}${x.full_name ? " (" + esc(x.full_name) + ")" : ""}</option>`).join("")}</select></div>
        <div><label>Gaji Pokok</label><input id="em-gj" type="number" value="1800000" style="width:120px"></div>
        <div><label>Jatah Libur</label><input id="em-lib" type="number" min="0" max="31" value="4" style="width:72px"></div>
        <div><label>Pot./Hari</label><input id="em-pot" type="number" min="0" step="5000" value="60000" style="width:95px"></div>
        <div><label>PIN</label><input id="em-pin" value="1234" style="width:74px"></div>
        <button class="primary" id="em-add">Tambah</button>
      </div>
      <div class="table-wrap" style="margin-bottom:18px"><table><thead><tr><th>Nama / Akun Absen</th><th class="num">Gaji Pokok</th><th class="num">Hadir (${esc(r.periode || "-")})</th><th class="num">Pot. Absen</th><th class="num">Kasbon Aktif</th><th>Aksi</th></tr></thead><tbody>
        ${r.employees.length ? r.employees.map(e => {
          const att = e.attendance_summary || {};
          const accTxt = e.linked_username ? `@${esc(e.linked_username)}` : '<span class="muted">belum ditautkan</span>';
          return `<tr>
            <td><b>${esc(e.nama)}</b> (${esc(e.jabatan)})<div class="small muted">Absen: ${accTxt} · Libur ${Number(e.jatah_libur ?? 4)}h (${fmtMoney(e.potongan_absen_per_hari ?? 60000)}/h)</div></td>
            <td class="num">${fmtMoney(e.gaji_pokok)}</td>
            <td class="num">${att.hari_hadir ?? 0}/${att.hari_periode ?? 0} hr<div class="small muted">Absen ${att.hari_absen ?? 0}h${(att.hari_absen_kena_potongan || 0) > 0 ? ` (<span style="color:#fca5a5">-${att.hari_absen_kena_potongan}h</span>)` : ""}</div></td>
            <td class="num" style="color:${(att.potongan_absen || 0) > 0 ? "#fca5a5" : "var(--muted)"}">${fmtMoney(att.potongan_absen || 0)}</td>
            <td class="num" style="color:${(e.kasbon_aktif || 0) > 0 ? "#fde047" : "var(--muted)"}">${fmtMoney(e.kasbon_aktif || 0)}</td>
            <td style="white-space:nowrap">
              <button class="primary small" data-gaji="${e.id}">Proses Gaji</button>
              <button class="small" data-kasbon="${e.id}">+ Kasbon</button>
              <button class="small" data-emedit="${e.id}">Edit</button>
              <button class="small" data-absen="${e.id}">Absen PIN</button>
              <button class="danger small" data-emdel="${e.id}" data-emnm="${esc(e.nama)}">Hapus</button>
            </td>
          </tr>`;
        }).join("") : '<tr><td colspan="6" class="muted">Belum ada data karyawan.</td></tr>'}
      </tbody></table></div>

      ${(r.kasbons || []).length ? `<h4 style="margin:0 0 8px">Kasbon Belum Lunas (${r.kasbons.length})</h4>
      <div class="table-wrap" style="margin-bottom:18px"><table><thead><tr><th>Tanggal</th><th>Karyawan</th><th>Keterangan</th><th class="num">Nominal</th><th>Aksi</th></tr></thead><tbody>
        ${r.kasbons.map(k => `<tr>
          <td class="small muted">${localStamp(k.created_at)}</td>
          <td><b>${esc(k.employee_nama || ("EMP #" + k.employee_id))}</b></td>
          <td class="small">${esc(k.keterangan || "-")}</td>
          <td class="num">${fmtMoney(k.jumlah)}</td>
          <td><button class="small" data-kblunas="${k.id}">Tandai Lunas</button></td>
        </tr>`).join("")}
      </tbody></table></div>` : ""}

      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 8px">
        <h4 style="margin:0">Riwayat Slip Gaji (${(r.payrolls || []).length})</h4>
        ${(r.payrolls || []).length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <button class="small" id="py-print-sel">Print Gabung (2 / A4)</button>
        </div>` : ""}
      </div>
      <div class="table-wrap"><table><thead><tr><th style="width:28px"><input type="checkbox" id="py-chk-all" title="Pilih semua"></th><th>Periode</th><th>Karyawan</th><th class="num">Pokok</th><th class="num">Bonus/Tunj/Lbr</th><th class="num">Pot. Absen</th><th class="num">Kasbon</th><th class="num">Pot. Lain</th><th class="num">Total Diterima</th><th>Aksi</th></tr></thead><tbody>
        ${(r.payrolls || []).length ? r.payrolls.map(p => {
          const addSum = Number(p.bonus || 0) + Number(p.tunjangan || 0) + Number(p.lembur || 0);
          return `<tr>
            <td><input type="checkbox" class="py-chk" value="${p.id}" aria-label="Pilih slip ${esc(p.employee_nama || "")}"></td>
            <td><b>${esc(p.periode)}</b><div class="small muted">${localStamp(p.paid_at)}</div></td>
            <td><b>${esc(p.employee_nama || ("EMP #" + p.employee_id))}</b><div class="small muted">Hadir ${p.hari_hadir ?? 0}/${p.hari_periode ?? 0}h · Absen ${p.hari_absen ?? 0}h</div></td>
            <td class="num">${fmtMoney(p.gaji_pokok)}</td>
            <td class="num" style="color:#86efac">${addSum ? "+" + fmtMoney(addSum) : "-"}<div class="small muted">B:${Number(p.bonus||0)/1000}k T:${Number(p.tunjangan||0)/1000}k L:${Number(p.lembur||0)/1000}k</div></td>
            <td class="num" style="color:${Number(p.potongan_absen||0) > 0 ? "#fca5a5" : "var(--muted)"}">${Number(p.potongan_absen||0) > 0 ? "-" + fmtMoney(p.potongan_absen) : "-"}<div class="small muted">${Number(p.hari_absen_kena_potongan||0) > 0 ? p.hari_absen_kena_potongan + " hr" : "ok"}</div></td>
            <td class="num">${Number(p.potongan_kasbon||0) > 0 ? "-" + fmtMoney(p.potongan_kasbon) : "-"}</td>
            <td class="num">${Number(p.potongan_lain||0) > 0 ? "-" + fmtMoney(p.potongan_lain) : "-"}${p.catatan_potongan ? `<div class="small muted">${esc(p.catatan_potongan)}</div>` : ""}</td>
            <td class="num"><b style="color:#7dd3fc">${fmtMoney(p.total_diterima)}</b></td>
            <td style="white-space:nowrap">
              <button class="primary small" data-pyprint="${p.id}" title="Cetak 1 slip (setengah A4)">Print</button>
              <button class="small" data-pyprint2="${p.id}" title="Cetak rangkap 2 di 1 kertas A4 dengan garis potong">x2</button>
              <button class="small" data-pyslip="${p.id}">WA</button>
            </td>
          </tr>`;
        }).join("") : '<tr><td colspan="10" class="muted">Belum ada slip gaji yang diproses.</td></tr>'}
      </tbody></table></div>` : ""}`;
    const readGps = () => new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error("Browser tidak mendukung GPS."));
      navigator.geolocation.getCurrentPosition(
        pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy || 0) }),
        err => reject(new Error(err.code === 1 ? "Izin lokasi GPS ditolak. Aktifkan izin lokasi di browser." : "Gagal mengambil koordinat GPS. Pastikan GPS aktif.")),
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
      );
    });
    const runAttendanceGps = async () => {
      const msg = $("#att-gps-msg");
      const btn = $("#att-gps-btn");
      if (!msg || !btn) return;
      btn.disabled = true;
      msg.innerHTML = `<span class="muted">Mengambil lokasi GPS perangkat...</span>`;
      try {
        const g = await readGps();
        const res = await api("/api/attendance/check", { method: "POST", body: JSON.stringify({ lat: g.lat, lng: g.lng }) });
        const lbl = res.action === "clock_in"
          ? "Absen Masuk berhasil"
          : (res.shift_auto_closed && res.shift_report ? `Absen Pulang berhasil & Shift #${res.shift_report.id} ditutup otomatis - mohon kirim laporan WA & kabari Owner soal kas laci` : "Absen Pulang berhasil");
        toast(`${lbl} (${res.distance_m} m dari rental)`, "ok", 7000);
        if (res.shift_warning) toast(res.shift_warning, "err", 6500);
        if (res.shift_auto_closed) {
          if (typeof loadShift === "function") loadShift();
          if (typeof refreshToday === "function") refreshToday();
        }
        if (res.action === "clock_out" && res.shift_report && window.showShiftWaReminderCard) {
          window.showShiftWaReminderCard(res.shift_report, res.shift_auto_closed ? "Clock Out & Tutup Shift Otomatis" : "Clock Out (Absen Pulang)");
        }
        loadOpsTab();
      } catch (e) {
        if (e.code === "rename_required" && window.ensureRealKasirName) {
          btn.disabled = false;
          window.ensureRealKasirName(runAttendanceGps, e.message);
          return;
        }
        msg.innerHTML = `<span style="color:#fca5a5">${esc(e.message || e)}</span>`;
        toast(e.message || String(e), "err", 6000);
      } finally { btn.disabled = false; }
    };
    $("#att-gps-btn").onclick = () => {
      if (isOpen && window.ensureRealKasirName) {
        window.ensureRealKasirName(runAttendanceGps, "Sebelum absen pulang (clock out) & mengunduh PDF laporan shift, wajib ganti username dari kasir1/kasir2 ke nama aslimu.");
        return;
      }
      runAttendanceGps();
    };
    const gfSave = $("#gf-save");
    if (gfSave) gfSave.onclick = async () => {
      const lat = parseFloat($("#gf-lat").value);
      const lng = parseFloat($("#gf-lng").value);
      const rad = Math.max(10, Math.min(5000, parseInt($("#gf-rad").value, 10) || 50));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return toast("Koordinat tidak valid", "err");
      await api("/api/settings", { method: "PUT", body: JSON.stringify({ attendance_lat: lat, attendance_lng: lng, attendance_radius_m: rad }) });
      toast("Titik & radius geofence rental disimpan", "ok");
      loadOpsTab();
    };
    if ($("#act-filter")) $("#act-filter").onchange = () => { window._ACT_FILTER = $("#act-filter").value; loadOpsTab(); };
    if ($("#act-refresh")) $("#act-refresh").onclick = () => loadOpsTab();
    body.querySelectorAll("[data-actview]").forEach(b => b.onclick = () => { window._ACT_VIEW = b.dataset.actview; loadOpsTab(); });
    if ($("#em-add")) $("#em-add").onclick = async () => {
      try {
        await api("/api/employees", { method: "POST", body: JSON.stringify({
          nama: $("#em-nm").value.trim(),
          jabatan: $("#em-jb").value.trim() || "Kasir",
          user_id: $("#em-uid").value ? +$("#em-uid").value : null,
          gaji_pokok: +$("#em-gj").value || 0,
          jatah_libur: $("#em-lib").value !== "" ? +$("#em-lib").value : 4,
          potongan_absen_per_hari: $("#em-pot").value !== "" ? +$("#em-pot").value : 60000,
          pin_code: $("#em-pin").value || "1234",
        }) });
        toast("Karyawan ditambahkan", "ok");
        loadOpsTab();
      } catch (e) { toast(e.message, "err"); }
    };
    body.querySelectorAll("[data-emedit]").forEach(b => b.onclick = async () => {
      const emp = (r.employees || []).find(x => Number(x.id) === +b.dataset.emedit);
      if (!emp) return;
      const form = await uiFormModal({
        title: `Edit Karyawan · ${emp.nama}`,
        okText: "Simpan",
        fields: [
          { name: "nama", label: "Nama", type: "text", value: emp.nama || "", required: true },
          { name: "jabatan", label: "Jabatan", type: "text", value: emp.jabatan || "Kasir" },
          { name: "user_id", label: "Akun Login Absen", type: "select", value: emp.user_id ? String(emp.user_id) : "", options: [{ value: "", label: "- Tidak ditautkan -" }, ...(r.users || []).map(x => ({ value: String(x.id), label: `${x.username}${x.full_name ? " (" + x.full_name + ")" : ""}` }))] },
          { name: "gaji_pokok", label: "Gaji Pokok (Rp)", type: "number", value: String(emp.gaji_pokok || 0), min: 0, step: 50000 },
          { name: "jatah_libur", label: "Jatah Libur / Bulan (hari)", type: "number", value: String(emp.jatah_libur ?? 4), min: 0, max: 31 },
          { name: "potongan_absen_per_hari", label: "Potongan Tidak Masuk / Hari (Rp)", type: "number", value: String(emp.potongan_absen_per_hari ?? 60000), min: 0, step: 5000 },
          { name: "pin_code", label: "PIN Baru (kosong = tidak diubah)", type: "password", placeholder: "4-12 angka" },
        ],
      });
      if (!form) return;
      try {
        await api(`/api/employees/${emp.id}`, { method: "PATCH", body: JSON.stringify({
          nama: form.nama, jabatan: form.jabatan, user_id: form.user_id ? +form.user_id : null,
          gaji_pokok: +form.gaji_pokok || 0, jatah_libur: +form.jatah_libur || 0,
          potongan_absen_per_hari: +form.potongan_absen_per_hari || 0,
          ...(form.pin_code && form.pin_code.trim() ? { pin_code: form.pin_code.trim() } : {}),
        }) });
        toast("Data karyawan diperbarui", "ok");
        loadOpsTab();
      } catch (e) { toast(e.message, "err"); }
    });
    body.querySelectorAll("[data-emdel]").forEach(b => b.onclick = async () => {
      const ok = await uiConfirm(`Hapus "${b.dataset.emnm}" dari daftar gaji aktif? Riwayat absensi & slip lama tetap aman.`, { title: "Hapus Karyawan", okText: "Hapus", danger: true });
      if (!ok) return;
      try { await api(`/api/employees/${b.dataset.emdel}`, { method: "DELETE" }); toast("Karyawan dihapus dari daftar aktif", "ok"); loadOpsTab(); }
      catch (e) { toast(e.message, "err"); }
    });
    body.querySelectorAll("[data-kblunas]").forEach(b => b.onclick = async () => {
      try { await api(`/api/employees/kasbon/${b.dataset.kblunas}/lunas`, { method: "POST" }); toast("Kasbon ditandai lunas", "ok"); loadOpsTab(); }
      catch (e) { toast(e.message, "err"); }
    });
    const openPrintablePayrollSlips = (slips) => {
      if (!slips || !slips.length) return toast("Tidak ada slip gaji untuk dicetak", "err");
      const brand = (typeof S !== "undefined" && S.brand) || {};
      const cafeName = String(brand.cafe_name || "Premium Gaming").toUpperCase();
      const tagline = String(brand.tagline || "PlayStation Rental & Lounge");
      const rawLogo = typeof brandLogoSrc === "function" ? brandLogoSrc(brand.logo_url) : "/static/logo.webp";
      const logoAbs = /^https?:/i.test(rawLogo) ? rawLogo : (location.origin + (rawLogo.startsWith("/") ? rawLogo : "/" + rawLogo));
      const ownerName = "Arief Khairul Huda";
      const bulanId = ["Januari","Februari","Maret","April","Mei","Juni","Juli","Agustus","September","Oktober","November","Desember"];
      const nowWib = new Date(Date.now() + 7 * 3600_000);
      const printDate = `${nowWib.getUTCDate()} ${bulanId[nowWib.getUTCMonth()]} ${nowWib.getUTCFullYear()}`;
      const fmtPeriode = (ym) => {
        const m = String(ym || "").match(/^(\d{4})-(\d{2})$/);
        if (!m) return String(ym || "-");
        const idx = Number(m[2]) - 1;
        return idx >= 0 && idx < 12 ? `${bulanId[idx]} ${m[1]}` : String(ym);
      };
      const empById = new Map((r.employees || []).map(e => [Number(e.id), e]));
      const renderSlipCard = (p) => {
        const emp = empById.get(Number(p.employee_id)) || {};
        const empNama = String(p.employee_nama || emp.nama || ("EMP #" + p.employee_id));
        const empJab = String(emp.jabatan || "Kasir");
        const pokok = Number(p.gaji_pokok || 0);
        const tunj = Number(p.tunjangan || 0);
        const lbr = Number(p.lembur || 0);
        const bonus = Number(p.bonus || 0);
        const totEarn = pokok + tunj + lbr + bonus;
        const pAbs = Number(p.potongan_absen || 0);
        const pKb = Number(p.potongan_kasbon || 0);
        const pLain = Number(p.potongan_lain || 0);
        const totDed = pAbs + pKb + pLain;
        const totNet = Number(p.total_diterima || 0);
        const absHr = Number(p.hari_absen_kena_potongan || 0);
        const potKet = p.catatan_potongan ? ` <span class="note">(${esc(p.catatan_potongan)})</span>` : "";
        return `<section class="slip">
          <div class="kop">
            <img class="logo" src="${esc(logoAbs)}" alt="Logo">
            <div class="kop-txt">
              <div class="brand">${esc(cafeName)}</div>
              <div class="sub">${esc(tagline)}</div>
            </div>
            <div class="kop-right">
              <div class="badge">SLIP GAJI KARYAWAN</div>
              <div class="per">Periode: <b>${esc(fmtPeriode(p.periode))}</b></div>
              <div class="dt">Dicetak: ${esc(printDate)}</div>
            </div>
          </div>
          <div class="meta">
            <div><span class="lbl">Nama</span>: <b>${esc(empNama)}</b></div>
            <div><span class="lbl">Hadir</span>: <b>${p.hari_hadir ?? 0}/${p.hari_periode ?? 0} hr</b></div>
            <div><span class="lbl">Jabatan</span>: ${esc(empJab)}</div>
            <div><span class="lbl">Absen</span>: ${p.hari_absen ?? 0} hr <span class="note">(jatah libur ${p.hari_libur_jatah ?? 4} hr)</span></div>
          </div>
          <div class="grid">
            <table class="tbl">
              <thead><tr><th colspan="2">PENDAPATAN</th></tr></thead>
              <tbody>
                <tr><td>Gaji Pokok</td><td class="num">${fmtMoney(pokok)}</td></tr>
                <tr><td>Tunjangan</td><td class="num">${tunj > 0 ? fmtMoney(tunj) : "-"}</td></tr>
                <tr><td>Lembur</td><td class="num">${lbr > 0 ? fmtMoney(lbr) : "-"}</td></tr>
                <tr><td>Bonus</td><td class="num">${bonus > 0 ? fmtMoney(bonus) : "-"}</td></tr>
                <tr class="subtot"><td>Total Pendapatan</td><td class="num">${fmtMoney(totEarn)}</td></tr>
              </tbody>
            </table>
            <table class="tbl">
              <thead><tr><th colspan="2">POTONGAN</th></tr></thead>
              <tbody>
                <tr><td>Pot. Absen${absHr > 0 ? ` (${absHr}h)` : ""}</td><td class="num">${pAbs > 0 ? fmtMoney(pAbs) : "-"}</td></tr>
                <tr><td>Pot. Kasbon</td><td class="num">${pKb > 0 ? fmtMoney(pKb) : "-"}</td></tr>
                <tr><td>Pot. Lain${potKet}</td><td class="num">${pLain > 0 ? fmtMoney(pLain) : "-"}</td></tr>
                <tr><td>&nbsp;</td><td class="num">&nbsp;</td></tr>
                <tr class="subtot"><td>Total Potongan</td><td class="num">${totDed > 0 ? fmtMoney(totDed) : "-"}</td></tr>
              </tbody>
            </table>
          </div>
          <div class="net">
            <span>TOTAL DITERIMA</span>
            <b>${fmtMoney(totNet)}</b>
          </div>
          ${p.catatan ? `<div class="catatan">Catatan: ${esc(p.catatan)}</div>` : ""}
          <div class="ttd-date">Tanggal: ${esc(printDate)}</div>
          <div class="ttd">
            <div class="ttd-col">
              <div>Mengetahui / Owner,</div>
              <div class="ttd-space"></div>
              <div class="ttd-name">( ${esc(ownerName)} )</div>
              <div class="ttd-role">Owner</div>
            </div>
            <div class="ttd-col">
              <div>Diterima oleh / ${esc(empJab)},</div>
              <div class="ttd-space"></div>
              <div class="ttd-name">( ${esc(empNama)} )</div>
              <div class="ttd-role">${esc(empJab)}</div>
            </div>
          </div>
        </section>`;
      };

      const pagesHtml = [];
      for (let i = 0; i < slips.length; i += 2) {
        const top = slips[i];
        const bot = slips[i + 1] || null;
        pagesHtml.push(`<div class="page">
          <div class="slot slot-top">${renderSlipCard(top)}</div>
          <div class="cut-line"><span>&#9986; &nbsp;POTONG DI SINI&nbsp; &#9986;</span></div>
          <div class="slot slot-bot">${bot ? renderSlipCard(bot) : ""}</div>
        </div>`);
      }

      const html = `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Slip Gaji - ${esc(cafeName)}</title>
<style>
@page { size: A4 portrait; margin: 0; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { margin: 0; padding: 0; background: #e2e8f0; color: #0f172a; font-family: "Segoe UI", Arial, Helvetica, sans-serif; font-size: 11px; line-height: 1.3; }
.page { width: 210mm; height: 297mm; margin: 0 auto; background: #fff; display: flex; flex-direction: column; page-break-after: always; break-after: page; overflow: hidden; }
.page:last-child { page-break-after: auto; break-after: auto; }
.slot { width: 210mm; height: 148.5mm; padding: 6mm 10mm; display: flex; align-items: stretch; }
.slot-bot { padding-top: 5mm; padding-bottom: 6mm; }
.slot-top { padding-top: 6mm; padding-bottom: 5mm; }
.cut-line { height: 0; border-top: 1.2px dashed #64748b; position: relative; margin: 0 5mm; }
.cut-line span { position: absolute; left: 50%; top: -8px; transform: translateX(-50%); background: #fff; padding: 0 8px; font-size: 8.5px; letter-spacing: 0.8px; color: #475569; font-weight: 600; white-space: nowrap; }
.slip { width: 100%; border: 1.2px solid #0f172a; border-radius: 5px; padding: 5mm 7mm 4.5mm; display: flex; flex-direction: column; justify-content: space-between; background: #fff; }
.kop { display: flex; align-items: center; gap: 10px; border-bottom: 3px double #0f172a; padding-bottom: 3.5mm; margin-bottom: 3mm; }
.logo { width: 42px; height: 42px; border-radius: 6px; object-fit: cover; border: 1px solid #cbd5e1; flex: 0 0 auto; }
.kop-txt { flex: 1; min-width: 0; }
.brand { font-size: 16px; font-weight: 800; letter-spacing: 0.6px; color: #0f172a; line-height: 1.1; }
.sub { font-size: 9.5px; color: #475569; margin-top: 2px; }
.kop-right { text-align: right; flex: 0 0 auto; }
.badge { display: inline-block; background: #0f172a; color: #fff; font-weight: 700; font-size: 9.5px; letter-spacing: 0.5px; padding: 2px 7px; border-radius: 3px; }
.per { font-size: 10px; margin-top: 3px; color: #0f172a; }
.dt { font-size: 9px; color: #475569; margin-top: 1px; }
.meta { display: grid; grid-template-columns: 1.1fr 1fr; gap: 2px 14px; font-size: 10.5px; margin-bottom: 3mm; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 4px; padding: 2.2mm 3.5mm; }
.meta .lbl { display: inline-block; width: 46px; color: #475569; }
.note { font-size: 9px; color: #64748b; font-weight: 400; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 2.5mm; }
.tbl { width: 100%; border-collapse: collapse; font-size: 10.2px; }
.tbl th { background: #e2e8f0; color: #0f172a; text-align: left; font-size: 9.2px; letter-spacing: 0.4px; padding: 3px 6px; border: 1px solid #94a3b8; }
.tbl td { padding: 2.8px 6px; border: 1px solid #cbd5e1; }
.tbl td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.tbl tr.subtot td { background: #f8fafc; font-weight: 700; border-top: 1.2px solid #64748b; }
.net { display: flex; justify-content: space-between; align-items: center; background: #f1f5f9; border: 1.5px solid #0f172a; border-radius: 4px; padding: 2.4mm 4mm; margin-bottom: 1.5mm; font-size: 11.5px; font-weight: 800; }
.net b { font-size: 13.5px; font-variant-numeric: tabular-nums; }
.catatan { font-size: 9.3px; color: #334155; font-style: italic; margin-bottom: 1mm; }
.ttd-date { text-align: right; font-size: 9.8px; color: #334155; margin-top: 1mm; }
.ttd { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; text-align: center; font-size: 10.2px; margin-top: 1mm; }
.ttd-col { display: flex; flex-direction: column; align-items: center; }
.ttd-space { height: 3.4em; min-height: 15mm; width: 100%; }
.ttd-name { font-weight: 700; border-top: 1px solid #0f172a; padding-top: 2px; min-width: 145px; }
.ttd-role { font-size: 8.8px; color: #475569; }
@media screen {
  body { padding: 12px 0; }
  .page { box-shadow: 0 8px 30px rgba(15,23,42,.25); margin-bottom: 16px; }
}
@media print {
  body { background: #fff; padding: 0; }
  .page { box-shadow: none; margin: 0; }
}
</style></head><body>${pagesHtml.join("")}</body></html>`;

      const win = window.open("", "_blank", "width=850,height=920");
      if (!win) {
        toast("Izinkan popup browser untuk mencetak slip gaji.", "err", 6000);
        return;
      }
      win.document.open();
      win.document.write(html);
      win.document.close();
      const triggerPrint = () => {
        try { win.focus(); win.print(); } catch (e) {}
      };
      const imgs = Array.from(win.document.images || []);
      let pending = imgs.filter(im => !im.complete).length;
      if (!pending) {
        setTimeout(triggerPrint, 250);
      } else {
        const done = () => { if (--pending <= 0) setTimeout(triggerPrint, 180); };
        imgs.forEach(im => { if (!im.complete) { im.addEventListener("load", done, { once: true }); im.addEventListener("error", done, { once: true }); } });
        setTimeout(triggerPrint, 1800);
      }
    };

    const chkAll = $("#py-chk-all");
    if (chkAll) chkAll.onchange = () => {
      body.querySelectorAll(".py-chk").forEach(c => { c.checked = chkAll.checked; });
    };
    const btnPrintSel = $("#py-print-sel");
    if (btnPrintSel) btnPrintSel.onclick = () => {
      const checkedIds = Array.from(body.querySelectorAll(".py-chk:checked")).map(c => +c.value);
      const allP = r.payrolls || [];
      let picks = checkedIds.length
        ? checkedIds.map(id => allP.find(x => Number(x.id) === id)).filter(Boolean)
        : allP.slice(0, 2);
      if (!picks.length) return toast("Belum ada slip gaji yang dipilih", "err");
      openPrintablePayrollSlips(picks);
    };
    body.querySelectorAll("[data-pyprint]").forEach(b => b.onclick = () => {
      const p = (r.payrolls || []).find(x => Number(x.id) === +b.dataset.pyprint);
      if (p) openPrintablePayrollSlips([p]);
    });
    body.querySelectorAll("[data-pyprint2]").forEach(b => b.onclick = () => {
      const p = (r.payrolls || []).find(x => Number(x.id) === +b.dataset.pyprint2);
      if (p) openPrintablePayrollSlips([p, p]);
    });
    body.querySelectorAll("[data-pyslip]").forEach(b => b.onclick = () => {
      const p = (r.payrolls || []).find(x => Number(x.id) === +b.dataset.pyslip);
      if (!p) return;
      const lines = [
        `*SLIP GAJI ${String((S.brand && S.brand.cafe_name) || "PREMIUM GAMING").toUpperCase()}*`,
        `Periode: ${p.periode}`,
        `Karyawan: ${p.employee_nama || ("EMP #" + p.employee_id)}`,
        `Hadir: ${p.hari_hadir ?? 0}/${p.hari_periode ?? 0} hari (Absen ${p.hari_absen ?? 0} hr, jatah libur ${p.hari_libur_jatah ?? 4} hr)`,
        `--------------------------`,
        `Gaji Pokok      : ${fmtMoney(p.gaji_pokok)}`,
        ...(Number(p.tunjangan || 0) > 0 ? [`Tunjangan       : +${fmtMoney(p.tunjangan)}`] : []),
        ...(Number(p.lembur || 0) > 0 ? [`Lembur          : +${fmtMoney(p.lembur)}`] : []),
        ...(Number(p.bonus || 0) > 0 ? [`Bonus           : +${fmtMoney(p.bonus)}`] : []),
        ...(Number(p.potongan_absen || 0) > 0 ? [`Pot. Absen (${p.hari_absen_kena_potongan || 0}h): -${fmtMoney(p.potongan_absen)}`] : []),
        ...(Number(p.potongan_kasbon || 0) > 0 ? [`Pot. Kasbon     : -${fmtMoney(p.potongan_kasbon)}`] : []),
        ...(Number(p.potongan_lain || 0) > 0 ? [`Pot. Lain       : -${fmtMoney(p.potongan_lain)}${p.catatan_potongan ? " (" + p.catatan_potongan + ")" : ""}`] : []),
        `--------------------------`,
        `*TOTAL DITERIMA : ${fmtMoney(p.total_diterima)}*`,
        ...(p.catatan ? [`Catatan: ${p.catatan}`] : []),
      ].join("\n");
      navigator.clipboard && navigator.clipboard.writeText(lines);
      toast("Slip gaji disalin ke clipboard (siap tempel ke WA)", "ok", 5000);
    });
    body.querySelectorAll("[data-absen]").forEach(b => b.onclick = async () => {
      const pin = await uiPrompt("Masukkan PIN karyawan:", "", { title: "Absensi Karyawan", inputType: "password", inputmode: "numeric", placeholder: "PIN 4-12 angka", okText: "Verifikasi", required: true }); if (!pin) return;
      try {
        const g = await readGps();
        const res = await api("/api/employees/absen", { method: "POST", body: JSON.stringify({ employee_id: +b.dataset.absen, pin_code: pin, lat: g.lat, lng: g.lng }) });
        toast(`Absen ${res.action} berhasil (${res.distance_m} m)`, "ok");
        loadOpsTab();
      } catch (e) { toast(e.message, "err", 6000); }
    });
    body.querySelectorAll("[data-kasbon]").forEach(b => b.onclick = async () => {
      const form = await uiFormModal({
        title: "Catat Kasbon Karyawan",
        okText: "Simpan Kasbon",
        fields: [
          { name: "jumlah", label: "Nominal Kasbon (Rp)", type: "number", value: "200000", min: 1000, step: 1000, inputmode: "numeric", required: true },
          { name: "keterangan", label: "Keterangan (opsional)", type: "text", placeholder: "mis. kebutuhan mendadak" },
        ],
        validateFn: v => Math.floor(+v.jumlah || 0) >= 1000 ? "" : "Nominal minimal Rp 1.000.",
      });
      if (!form) return;
      try { await api("/api/employees/kasbon", { method: "POST", body: JSON.stringify({ employee_id: +b.dataset.kasbon, jumlah: Math.floor(+form.jumlah), keterangan: form.keterangan || null }) }); toast("Kasbon dicatat", "ok"); loadOpsTab(); }
      catch (e) { toast(e.message, "err"); }
    });
    body.querySelectorAll("[data-gaji]").forEach(b => b.onclick = async () => {
      const empId = +b.dataset.gaji;
      const curPer = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
      const m = document.createElement("div");
      m.className = "back";
      m.innerHTML = `<div class="modal" style="max-width:520px">
        <h2>Proses Penggajian<button class="close" id="py-x">x</button></h2>
        <div id="py-body"><div class="small muted">Menghitung absensi &amp; kasbon...</div></div>
      </div>`;
      m.onclick = ev => { if (ev.target === m) m.remove(); };
      document.body.appendChild(m);
      m.querySelector("#py-x").onclick = () => m.remove();

      let pv = null;
      const renderPayForm = (per, fullM) => {
        const emp = pv.employee, att = pv.attendance;
        const bodyEl = m.querySelector("#py-body");
        bodyEl.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">
            <div><b style="font-size:16px">${esc(emp.nama)}</b> <span class="small muted">(${esc(emp.jabatan)})</span></div>
            <div><input id="py-per" type="month" value="${esc(per)}" style="min-height:36px"></div>
          </div>
          <div style="background:var(--surface2);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:10px;font-size:12.5px">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <span>Hadir: <b>${att.hari_hadir} / ${att.hari_periode} hari</b>${att.is_current_month && !fullM ? " (s/d hari ini)" : ""}</span>
              <span>Tidak Masuk: <b>${att.hari_absen} hari</b> (jatah libur ${att.hari_libur_jatah} hr)</span>
            </div>
            <div style="margin-top:4px;color:${att.potongan_absen > 0 ? "#fca5a5" : "#86efac"};font-weight:700">
              ${att.hari_absen_kena_potongan > 0 ? `Potongan Tidak Masuk: ${att.hari_absen_kena_potongan} hr × ${fmtMoney(att.tarif_potongan_absen)} = −${fmtMoney(att.potongan_absen)}` : `Tidak ada potongan absen (sisa jatah libur ${Math.max(0, att.hari_libur_jatah - att.hari_absen)} hr)`}
            </div>
            <div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:6px">
              ${att.is_current_month ? `<label style="display:flex;gap:6px;align-items:center;margin:0;cursor:pointer;font-size:12px"><input type="checkbox" id="py-full" ${fullM ? "checked" : ""}> Hitung penuh 1 bulan (${att.days_in_month} hr)</label>` : ""}
              <label style="display:flex;gap:6px;align-items:center;margin:0;cursor:pointer;font-size:12px"><input type="checkbox" id="py-skipabs"> Kecualikan potongan absen</label>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <div><label>Gaji Pokok (Rp)</label><input id="py-pokok" type="number" min="0" value="${emp.gaji_pokok || 0}"></div>
            <div><label>Bonus (Rp)</label><input id="py-bonus" type="number" min="0" value="0"></div>
            <div><label>Tunjangan (Rp)</label><input id="py-tunj" type="number" min="0" value="0"></div>
            <div><label>Lembur (Rp)</label><input id="py-lbr" type="number" min="0" value="0"></div>
            <div><label>Potongan Lain (Rp)</label><input id="py-potl" type="number" min="0" value="0"></div>
            <div><label>Ket. Potongan Lain</label><input id="py-potket" placeholder="mis. telat / rusak"></div>
          </div>
          <label style="display:flex;gap:8px;align-items:center;margin:10px 0 6px;cursor:pointer">
            <input type="checkbox" id="py-kb" ${pv.kasbon_total > 0 ? "checked" : "disabled"}>
            <span>Potong Kasbon Aktif: <b>${fmtMoney(pv.kasbon_total)}</b> (${(pv.kasbons || []).length} catatan)</span>
          </label>
          <label>Catatan Slip (opsional)</label>
          <input id="py-note" placeholder="mis. transfer BCA / tunai">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;padding:10px 12px;border-radius:10px;background:rgba(14,165,233,.12);border:1px solid rgba(14,165,233,.4)">
            <span style="font-weight:600">TOTAL DITERIMA</span>
            <b id="py-tot" style="font-size:18px;color:#7dd3fc">Rp 0</b>
          </div>
          <div class="actions" style="margin-top:12px">
            <button type="button" class="primary" id="py-save">Simpan &amp; Proses Gaji</button>
            <button type="button" class="ghost" id="py-cancel">Batal</button>
          </div>`;

        const calcTot = () => {
          const p = Math.max(0, Math.floor(+m.querySelector("#py-pokok").value || 0));
          const bn = Math.max(0, Math.floor(+m.querySelector("#py-bonus").value || 0));
          const tj = Math.max(0, Math.floor(+m.querySelector("#py-tunj").value || 0));
          const lb = Math.max(0, Math.floor(+m.querySelector("#py-lbr").value || 0));
          const pl = Math.max(0, Math.floor(+m.querySelector("#py-potl").value || 0));
          const pa = m.querySelector("#py-skipabs").checked ? 0 : att.potongan_absen;
          const kb = m.querySelector("#py-kb").checked ? pv.kasbon_total : 0;
          const tot = Math.max(0, p + bn + tj + lb - pa - kb - pl);
          m.querySelector("#py-tot").textContent = fmtMoney(tot);
        };
        ["#py-pokok","#py-bonus","#py-tunj","#py-lbr","#py-potl","#py-skipabs","#py-kb"].forEach(s => {
          const node = m.querySelector(s); if (node) { node.oninput = calcTot; node.onchange = calcTot; }
        });
        calcTot();
        m.querySelector("#py-per").onchange = e => loadPv(e.target.value, false);
        const fullChk = m.querySelector("#py-full");
        if (fullChk) fullChk.onchange = e => loadPv(per, e.target.checked);
        m.querySelector("#py-cancel").onclick = () => m.remove();
        m.querySelector("#py-save").onclick = async () => {
          const btn = m.querySelector("#py-save"); btn.disabled = true;
          try {
            const res = await api("/api/employees/payroll", { method: "POST", body: JSON.stringify({
              employee_id: emp.id,
              periode: per,
              full_month: fullM,
              gaji_pokok: Math.floor(+m.querySelector("#py-pokok").value || 0),
              bonus: Math.floor(+m.querySelector("#py-bonus").value || 0),
              tunjangan: Math.floor(+m.querySelector("#py-tunj").value || 0),
              lembur: Math.floor(+m.querySelector("#py-lbr").value || 0),
              potongan_lain: Math.floor(+m.querySelector("#py-potl").value || 0),
              catatan_potongan: m.querySelector("#py-potket").value.trim() || null,
              potong_kasbon: m.querySelector("#py-kb").checked,
              skip_absen_deduction: m.querySelector("#py-skipabs").checked,
              catatan: m.querySelector("#py-note").value.trim() || null,
            }) });
            toast(`Gaji ${emp.nama} (${per}) diproses: ${fmtMoney(res.payroll.total_diterima)}`, "ok", 7000);
            m.remove();
            loadOpsTab();
          } catch (e) { toast(e.message, "err"); btn.disabled = false; }
        };
      };
      const loadPv = async (per, fullM) => {
        try {
          pv = await api(`/api/employees/payroll-preview?employee_id=${empId}&periode=${encodeURIComponent(per)}&full_month=${fullM ? "1" : "0"}`);
          renderPayForm(per, fullM);
        } catch (e) { m.querySelector("#py-body").innerHTML = `<div class="err">${esc(e.message)}</div>`; }
      };
      loadPv(curPer, false);
    });
  } else if (OPS_SUB === "supplier") {
    const [sRes, pRes] = await Promise.all([api("/api/suppliers"), api("/api/products?active_only=false")]);
    body.innerHTML = `<h3>Supplier & Stok Masuk (HPP Rata-Rata)</h3>
      <div class="filters">
        <div><label>Nama Supplier</label><input id="sp-nm" placeholder="Toko Grosir"></div>
        <div><label>Kontak</label><input id="sp-kt" placeholder="08xxx"></div>
        <button class="primary" id="sp-add">Tambah Supplier</button>
      </div>
      <div class="filters">
        <div><label>Produk</label><select id="pu-pr">${pRes.products.map(p=>`<option value="${p.id}">${esc(p.nama)} (stok ${p.stok??"∞"})</option>`).join("")}</select></div>
        <div><label>Qty Masuk</label><input id="pu-qt" type="number" value="12" style="width:80px"></div>
        <div><label>Harga Beli/Unit</label><input id="pu-hg" type="number" value="3000" style="width:110px"></div>
        <button class="primary" id="pu-add">Catat Belanja Stok</button>
      </div>
      <table><thead><tr><th>Tanggal</th><th>Supplier</th><th>Produk</th><th class="num">Qty</th><th class="num">Total</th></tr></thead><tbody>
        ${sRes.purchases.map(p => `<tr><td>${localStamp(p.purchased_at)}</td><td>${esc(p.supplier_nama)}</td><td>${esc(p.product_nama)}</td><td class="num">${p.qty}</td><td class="num">${fmtMoney(p.total)}</td></tr>`).join("")}
      </tbody></table>`;
    $("#sp-add").onclick = async () => { await api("/api/suppliers", { method: "POST", body: JSON.stringify({ nama: $("#sp-nm").value, kontak: $("#sp-kt").value }) }); loadOpsTab(); };
    $("#pu-add").onclick = async () => { await api("/api/purchases", { method: "POST", body: JSON.stringify({ product_id: +$("#pu-pr").value, qty: +$("#pu-qt").value || 1, harga_satuan: +$("#pu-hg").value || 0 }) }); toast("Stok & HPP diperbarui", "ok"); loadOpsTab(); };
  } else {
    const [aRes, adRes] = await Promise.all([api("/api/assets"), api("/api/ads")]);
    body.innerHTML = `<h3>Aset, Mitra Bagi Hasil & Iklan Layar TV</h3>
      <div class="filters">
        <div><label>Nama Aset</label><input id="as-nm" placeholder="PS5 Disc Edition"></div>
        <div><label>Nilai Beli</label><input id="as-vl" type="number" value="8000000" style="width:120px"></div>
        <button class="primary" id="as-add">Tambah Aset</button>
      </div>
      <div class="filters">
        <div><label>Judul Iklan TV</label><input id="ad-ti" placeholder="Promo Paket Malam"></div>
        <div><label>URL Gambar</label><input id="ad-im" placeholder="https://... atau /static/..."></div>
        <button class="primary" id="ad-add">Tambah Iklan TV</button>
      </div>
      <table><tbody>${adRes.ads.map(a => `<tr><td><b>${esc(a.title)}</b></td><td class="small muted">${esc(a.image_url)}</td><td><button class="danger small" data-addel="${a.id}">Hapus</button></td></tr>`).join("")}</tbody></table>`;
    $("#as-add").onclick = async () => { await api("/api/assets", { method: "POST", body: JSON.stringify({ nama: $("#as-nm").value, nilai_beli: +$("#as-vl").value || 0 }) }); toast("Aset disimpan", "ok"); loadOpsTab(); };
    $("#ad-add").onclick = async () => { await api("/api/ads", { method: "POST", body: JSON.stringify({ title: $("#ad-ti").value, image_url: $("#ad-im").value }) }); toast("Iklan TV ditambahkan", "ok"); loadOpsTab(); };
    body.querySelectorAll("[data-addel]").forEach(b => b.onclick = async () => { await api(`/api/ads/${b.dataset.addel}`, { method: "DELETE" }); loadOpsTab(); });
  }
  } catch (e) {
    if (body && body.isConnected) {
      body.innerHTML = `<div class="err" style="padding:14px;border:1px solid rgba(239,68,68,.4);border-radius:10px;background:rgba(239,68,68,.08)">Gagal memuat data: ${esc(e.message || e)} <button class="small" style="margin-left:8px" id="ops-retry">Coba Lagi</button></div>`;
      const rb = $("#ops-retry"); if (rb) rb.onclick = () => loadOpsTab();
    }
  }
}

/* ---------- Analisa, Pajak, Log Unit & Tes Stik Tab ---------- */
let AN_SUB = "smart";
async function loadAnalyticsTab() {
  const el = $("#tab-analytics");
  el.innerHTML = `<div class="subtabs">
    <button class="${AN_SUB==='smart'?'active':''}" data-sub="smart">Analisa Pintar & Audit</button>
    <button class="${AN_SUB==='logs'?'active':''}" data-sub="logs">Log Unit (Nyala / Mati)</button>
    <button class="${AN_SUB==='tax'?'active':''}" data-sub="tax">Pajak (PBJT & PPh UMKM)</button>
    <button class="${AN_SUB==='finance'?'active':''}" data-sub="finance">Neraca & Laba F&B</button>
    <button class="${AN_SUB==='stik'?'active':''}" data-sub="stik">Tes Stik / Gamepad</button>
  </div><div id="an-body">Memuat...</div>`;
  el.querySelectorAll("[data-sub]").forEach(b => b.onclick = () => { AN_SUB = b.dataset.sub; loadAnalyticsTab(); });
  const body = $("#an-body");
  const curSub = AN_SUB;

  try {
  if (AN_SUB === "smart") {
    const [sm, au] = await Promise.all([api("/api/analytics/smart"), api("/api/audit?limit=40")]);
    if (AN_SUB !== curSub || !body.isConnected) return;
    body.innerHTML = `
      <div class="stats">
        <div class="stat"><div class="k">Omzet Bulan Ini</div><div class="v">${fmtMoney(sm.financial.omzet_bulan_ini)}</div></div>
        <div class="stat"><div class="k">Proyeksi Akhir Bulan</div><div class="v">${fmtMoney(sm.financial.proyeksi_akhir_bulan)}</div></div>
        <div class="stat"><div class="k">Titik Impas Harian</div><div class="v">${fmtMoney(sm.financial.titik_impas_harian)}</div></div>
        <div class="stat"><div class="k">Stok Menipis (≤5)</div><div class="v">${sm.operational.stok_menipis.length}</div></div>
      </div>
      <h3>Audit Kecurangan Kasir (Skor Risiko 0-100, Offline Rule Engine)</h3>
      <table><thead><tr><th>Kasir / Akun</th><th class="num">Skor Risiko</th><th>Catatan</th></tr></thead><tbody>
        ${sm.fraud_audit.length ? sm.fraud_audit.map(f => `<tr><td><b>${esc(f.actor)}</b></td><td class="num ${f.score>=50?'risk-high':f.score>=20?'risk-med':'risk-low'}">${f.score}/100</td><td class="small muted">${esc(f.notes.join(" · "))}</td></tr>`).join("") : '<tr><td colspan="3" class="muted">Belum ada anomali tercatat.</td></tr>'}
      </tbody></table>
      <hr><h3>Log Audit Terbaru</h3>
      <table><tbody>${au.logs.length ? au.logs.map(l => `<tr><td class="small muted">${localStamp(l.created_at)}</td><td><b>${esc(l.actor||"system")}</b></td><td>${esc(l.action)}</td><td class="small">${esc(l.target||"")} ${esc(l.detail||"")}</td></tr>`).join("") : '<tr><td colspan="4" class="muted">Belum ada aktivitas audit.</td></tr>'}</tbody></table>`;
  } else if (AN_SUB === "logs") {
    const r = await api("/api/unit-logs?limit=150");
    if (AN_SUB !== curSub || !body.isConnected) return;
    const evLabel = {
      started: ["Dinyalakan", "available"],
      ended: ["Dimatikan", "offline"],
      extended: ["Tambah Waktu", "in_use"],
      paused: ["Dijeda", ""],
      resumed: ["Dilanjutkan", "available"],
      moved: ["Pindah Unit", ""],
      order_approved: ["Order ACC", "available"],
      order_rejected: ["Order Tolak", "offline"],
      member_checkin: ["Member Login", "available"],
      member_checkout: ["Member Keluar", "offline"],
    };
    const logs = r.logs || [];
    body.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
        <h3 style="margin:0">Log Aktivitas Unit (${logs.length})</h3>
        <button class="small" id="ul-ref">Muat Ulang</button>
      </div>
      <p class="small muted" style="margin-top:0">Mencatat otomatis setiap waktu PS/TV dinyalakan, dimatikan, dijeda, ditambah waktu, atau order di-ACC/ditolak.</p>
      <table><thead><tr><th>Waktu</th><th>Unit</th><th>Kejadian</th><th>Oleh</th><th>Durasi / Rp</th><th>Detail</th></tr></thead><tbody>
        ${logs.length ? logs.map(l => {
          const info = evLabel[l.event] || [l.event, ""];
          return `<tr>
            <td class="small muted">${localStamp(l.created_at)}</td>
            <td><b>${esc(l.pc_name)}</b></td>
            <td><span class="badge ${info[1]}">${esc(info[0])}</span></td>
            <td>${esc(l.actor || "system")} <span class="small muted">(${esc(l.source || "-")})</span></td>
            <td class="num small">${l.duration_minutes ? l.duration_minutes + " mnt" : "-"}${l.amount_rp ? " · " + fmtMoney(l.amount_rp) : ""}</td>
            <td class="small muted">${esc(l.detail || "-")}</td>
          </tr>`;
        }).join("") : '<tr><td colspan="6" class="muted">Belum ada log aktivitas unit. Mulai atau matikan sesi untuk melihat catatan otomatis di sini.</td></tr>'}
      </tbody></table>`;
    const rf = $("#ul-ref"); if (rf) rf.onclick = () => loadAnalyticsTab();
  } else if (AN_SUB === "tax") {
    const t = await api("/api/tax/summary");
    if (AN_SUB !== curSub || !body.isConnected) return;
    body.innerHTML = `<h3>Laporan Pajak Bulanan (${esc(t.periode)})</h3>
      <div class="stats">
        <div class="stat"><div class="k">Omzet Total Bulan Ini</div><div class="v">${fmtMoney(t.omzet_total)}</div></div>
        <div class="stat"><div class="k">PBJT Hiburan (DPP ${fmtMoney(t.dpp_hiburan)})</div><div class="v">${fmtMoney(t.pbjt_hiburan)}</div></div>
        <div class="stat"><div class="k">PBJT F&B (DPP ${fmtMoney(t.dpp_fnb)})</div><div class="v">${fmtMoney(t.pbjt_fnb)}</div></div>
        <div class="stat"><div class="k">PPh Final UMKM 0,5% (${esc(t.kode_billing_pph)})</div><div class="v">${fmtMoney(t.pph_final_umkm)}</div></div>
      </div>
      <p class="small muted">Omzet kumulatif tahun berjalan: <b>${fmtMoney(t.ytd_omzet)}</b> (Orang pribadi bebas PPh UMKM s.d. Rp 500.000.000/tahun).</p>
      <button class="primary" id="tax-csv">Unduh CSV Rekap SPTPD</button>`;
    const cb = $("#tax-csv");
    if (cb) cb.onclick = async () => {
      try {
        const res = await fetch(apiUrl("/api/tax/sptpd.csv", "GET"), { headers: S.token ? { Authorization: "Bearer " + S.token } : {} });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const blob = await res.blob(), a = document.createElement("a");
        a.href = URL.createObjectURL(blob); a.download = `sptpd-${t.periode}.csv`; a.click();
      } catch (e) { toast("Gagal unduh CSV: " + e.message, "err"); }
    };
  } else if (AN_SUB === "finance") {
    const f = await api("/api/finance/summary");
    if (AN_SUB !== curSub || !body.isConnected) return;
    body.innerHTML = `<h3>Neraca & Laba Rugi (${esc(f.periode)})</h3>
      <div class="stats">
        <div class="stat"><div class="k">Omzet Rental</div><div class="v">${fmtMoney(f.omzet_rental)}</div></div>
        <div class="stat"><div class="k">Omzet F&B (HPP ${fmtMoney(f.hpp_fnb)})</div><div class="v">${fmtMoney(f.omzet_fnb)}</div></div>
        <div class="stat"><div class="k">Pengeluaran</div><div class="v">${fmtMoney(f.pengeluaran)}</div></div>
        <div class="stat"><div class="k">Laba Bersih Estimasi</div><div class="v">${fmtMoney(f.laba_bersih)}</div></div>
      </div>
      <h3>Laba Penjualan F&B per Produk</h3>
      <table><thead><tr><th>Produk</th><th class="num">Qty</th><th class="num">Omzet</th><th class="num">HPP</th><th class="num">Laba</th></tr></thead><tbody>
        ${f.fnb_profit.length ? f.fnb_profit.map(p => `<tr><td>${esc(p.nama)}</td><td class="num">${p.qty}</td><td class="num">${fmtMoney(p.omzet)}</td><td class="num">${fmtMoney(p.hpp)}</td><td class="num">${fmtMoney(p.laba)}</td></tr>`).join("") : '<tr><td colspan="5" class="muted">Belum ada penjualan F&B bulan ini.</td></tr>'}
      </tbody></table>`;
  } else {
    body.innerHTML = `<h3>Tes Stik / Gamepad (PS4 / PS5 DualSense / Xbox)</h3>
      <p class="small muted">Colokkan stik via USB atau Bluetooth, lalu tekan tombol atau gerakkan analog untuk melihat respon langsung di browser.</p>
      <div id="gp-status" class="warnbox">Menunggu stik terdeteksi... Tekan tombol apa saja pada stik.</div>
      <div id="gp-live"></div>`;
    let gpLoop = null;
    const pollGp = () => {
      if (S.tab !== "analytics" || AN_SUB !== "stik") return;
      const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : [];
      const st = $("#gp-status"), lv = $("#gp-live");
      if (!st || !lv) return;
      if (pads.length) {
        const g = pads[0];
        st.textContent = `Terhubung: ${g.id} (${g.buttons.length} tombol, ${g.axes.length} axis)`;
        lv.innerHTML = `
          <div class="stats">${g.axes.map((a, i) => `<div class="stat"><div class="k">Axis ${i}</div><div class="v">${a.toFixed(3)}</div></div>`).join("")}</div>
          <div class="gamepad-grid">${g.buttons.map((b, i) => `<div class="gp-btn ${b.pressed ? "pressed" : ""}">B${i}<br><small>${(b.value * 100).toFixed(0)}%</small></div>`).join("")}</div>`;
      }
      gpLoop = requestAnimationFrame(pollGp);
    };
    gpLoop = requestAnimationFrame(pollGp);
  }
  } catch (e) {
    if (body && body.isConnected) {
      body.innerHTML = `<div class="err" style="padding:14px;border:1px solid rgba(239,68,68,.4);border-radius:10px;background:rgba(239,68,68,.08)">Gagal memuat data: ${esc(e.message || e)} <button class="small" style="margin-left:8px" id="an-retry">Coba Lagi</button></div>`;
      const rb = $("#an-retry"); if (rb) rb.onclick = () => loadAnalyticsTab();
    }
  }
}

/* ---------- Extend Setup Tab with Settings & Backup ---------- */
const _origLoadSetup = window.loadSetup;
window.loadSetup = async function () {
  await _origLoadSetup();
  const el = $("#tab-setup");
  if (!el || (typeof isOwnerRole === "function" && !isOwnerRole())) return;
  try {
    const [stRes, netRes, gdRes] = await Promise.all([api("/api/settings"), api("/api/network/info"), api("/api/backup/gdrive")]);
    const st = stRes.settings;
    const box = document.createElement("div");
    box.innerHTML = `<hr><h3>Pengaturan Operasional, Open Billing, Pajak & Backup</h3>
      <div class="filters">
        <div><label>Open Billing Blok (mnt)</label><input id="st-blk" type="number" value="${st.open_billing_block_minutes}" style="width:90px"></div>
        <div><label>Minimal Tagih (mnt)</label><input id="st-min" type="number" value="${st.open_billing_min_minutes}" style="width:90px"></div>
        <div><label>Pembulatan Rp</label><input id="st-rnd" type="number" value="${st.open_billing_rounding}" style="width:100px"></div>
        <div><label>Bersihkan Unit (mnt)</label><input id="st-cln" type="number" value="${st.cleaning_minutes}" style="width:90px"></div>
        <div><label>PBJT Hiburan (%)</label><input id="st-tax" type="number" value="${st.tax_pbjt_hiburan_pct}" style="width:80px"></div>
      </div>
      <div class="filters">
        <div style="flex:1;min-width:220px"><label>URL Publik Vercel / Tunnel (opsional, untuk QR Pelanggan tanpa Wi-Fi)</label><input id="st-pub" placeholder="https://warnet-kamu.vercel.app" value="${esc(st.public_url || "")}"></div>
        <div style="flex:1;min-width:220px"><label>Running Text TV</label><input id="st-rt" value="${esc(st.running_text || "")}"></div>
        <div><label>Telegram Bot Token (opsional)</label><input id="st-tbt" value="${esc(st.telegram_bot_token || "")}"></div>
        <div><label>Telegram Chat ID</label><input id="st-tci" value="${esc(st.telegram_chat_id || "")}" style="width:130px"></div>
        <button class="primary" id="st-save">Simpan Pengaturan</button>
      </div>
      <div class="filters" style="align-items:center">
        <label style="display:flex;gap:8px;align-items:center;margin:4px 0;color:var(--text);cursor:pointer">
          <input id="st-conv" type="checkbox" ${st.auto_convert_time !== false ? "checked" : ""} style="width:auto;min-height:auto">
          <b>Otomatis Konversi Waktu saat Pindah PS</b> (mis. PS5 20k → PS4 10k: sisa 30 mnt otomatis jadi 60 mnt, presisi mikrodetik)
        </label>
      </div>
      <div class="filters">
        <div style="flex:1;min-width:220px"><label>Nama Merchant QRIS</label><input id="st-qm" value="${esc(st.qris_merchant_name || "PREMIUM GAMING - GAME")}"></div>
        <div><label>NMID QRIS</label><input id="st-qn" value="${esc(st.qris_nmid || "ID1026670759228")}" style="width:180px"></div>
        <div style="flex:2;min-width:260px"><label>Payload QRIS Statis (EMVCo)</label><input id="st-qp" value="${esc(st.qris_static_payload || "")}"></div>
        <button type="button" class="qris-btn" id="st-qpreview">Preview QRIS</button>
      </div>
      <div style="margin:12px 0;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--surface2)">
        <div style="font-weight:700;font-size:13px;margin-bottom:8px">Reward Referral &amp; Level Member (Tampil di Portal Member)</div>
        <div class="filters" style="margin-bottom:8px">
          <div><label>Bonus Ajak Teman (poin, maks 50.000)</label><input id="st-ref-pts" type="number" min="0" max="50000" value="${Number.isFinite(Number(st.referral_bonus_points)) ? Number(st.referral_bonus_points) : 1000}" style="width:150px"></div>
          <div style="flex:1;min-width:220px;font-size:12px;color:var(--muted);align-self:center">Cair otomatis saat teman main ≥ 1 jam berbayar (aktif mulai 6 Jan 2027). Benefit level di bawah ditampilkan sebagai info kartu member.</div>
        </div>
        ${(() => {
          const defTiers = [
            { name: "Reguler", min_hours: 0, discount_hint: "Main 10 jam untuk naik ke Silver" },
            { name: "Silver", min_hours: 10, discount_hint: "Bonus streak mingguan" },
            { name: "Gold", min_hours: 40, discount_hint: "Akses Happy Hour spesial" },
            { name: "VIP", min_hours: 100, discount_hint: "Prioritas booking + bonus poin event" },
          ];
          const curTiers = Array.isArray(st.member_tier_benefits) && st.member_tier_benefits.length >= 2 ? st.member_tier_benefits : defTiers;
          return curTiers.slice(0, 4).map((t, i) => `
            <div class="filters" style="margin-bottom:6px">
              <div><label>Level ${i + 1}</label><input class="st-tier-name" data-idx="${i}" value="${esc(t.name || "")}" style="width:120px"></div>
              <div><label>Min Jam</label><input class="st-tier-hrs" data-idx="${i}" type="number" min="0" max="10000" value="${Number(t.min_hours) || 0}" style="width:90px"></div>
              <div style="flex:1;min-width:220px"><label>Teks Benefit Member</label><input class="st-tier-hint" data-idx="${i}" value="${esc(t.discount_hint || "")}"></div>
            </div>`).join("");
        })()}
      </div>
      <div class="actions">
        <button class="primary" id="st-wz">Wizard Buat Banyak Unit</button>
        <button id="st-bkp">Unduh Backup Database (.zip)</button>
        <button id="st-pin">Atur PIN Staf Saya</button>
        <a href="/billboard" target="_blank" rel="noopener noreferrer"><button type="button">Buka Billboard Publik ↗</button></a>
        <a href="/booking" target="_blank" rel="noopener noreferrer"><button type="button">Buka Portal Booking HP ↗</button></a>
      </div>
      <p class="small muted">Akses dari HP (satu Wi-Fi): <b>${esc(netRes.dashboard_url)}</b> · Billboard: <b>${esc(netRes.billboard_url)}</b></p>
      <hr><h3>Backup Otomatis ke Google Drive Pemilik (OAuth Device Code)</h3>
      <p class="small muted">Setiap rental menghubungkan akun Google miliknya sendiri lewat <code>google.com/device</code> (scope <code>drive.file</code> - aplikasi hanya bisa melihat folder backup buatannya sendiri).</p>
      <div class="filters">
        <div style="flex:1;min-width:180px"><label>Google OAuth Client ID</label><input id="gd-cid" placeholder="xxx.apps.googleusercontent.com"></div>
        <div style="flex:1;min-width:180px"><label>Google OAuth Client Secret</label><input id="gd-sec" type="password" placeholder="GOCSPX-..."></div>
        <div><label>Simpan N Backup</label><input id="gd-keep" type="number" min="1" max="30" value="${gdRes.keep_count || 4}" style="width:90px"></div>
        <button id="gd-save-cli">Simpan Klien</button>
      </div>
      <div class="actions">
        ${gdRes.connected
          ? `<span class="pill ok">Terhubung: <b>${esc(gdRes.email || "Google Drive")}</b>${gdRes.last_upload_at ? " · Terakhir: " + localStamp(gdRes.last_upload_at) : ""}</span>
             <button class="primary" id="gd-up">Kirim Backup Sekarang</button>
             <button class="danger" id="gd-disc">Putuskan</button>`
          : `<button class="primary" id="gd-conn">Hubungkan Google Drive</button>`}
      </div>
      <div id="gd-flow" class="small"></div>`;
    el.appendChild(box);
    $("#st-save").onclick = async () => {
      await api("/api/settings", { method: "PUT", body: JSON.stringify({
        open_billing_block_minutes: +$("#st-blk").value || 15,
        open_billing_min_minutes: +$("#st-min").value || 30,
        open_billing_rounding: +$("#st-rnd").value || 500,
        cleaning_minutes: +$("#st-cln").value || 0,
        tax_pbjt_hiburan_pct: +$("#st-tax").value || 10,
        public_url: $("#st-pub").value.trim(),
        qris_merchant_name: $("#st-qm").value.trim(),
        qris_nmid: $("#st-qn").value.trim(),
        qris_static_payload: $("#st-qp").value.trim(),
        running_text: $("#st-rt").value,
        auto_convert_time: !!($("#st-conv") && $("#st-conv").checked),
        referral_bonus_points: Math.max(0, Math.min(50000, Math.floor(Number($("#st-ref-pts") && $("#st-ref-pts").value) || 0))),
        member_tier_benefits: [...document.querySelectorAll(".st-tier-name")].map((inp) => {
          const i = inp.dataset.idx;
          const hrsEl = document.querySelector(`.st-tier-hrs[data-idx="${i}"]`);
          const hintEl = document.querySelector(`.st-tier-hint[data-idx="${i}"]`);
          return {
            name: String(inp.value || "").trim().slice(0, 24),
            min_hours: Math.max(0, Math.min(10000, Math.floor(Number(hrsEl && hrsEl.value) || 0))),
            discount_hint: String(hintEl && hintEl.value || "").trim().slice(0, 140),
          };
        }).filter((t) => t.name).sort((a, b) => a.min_hours - b.min_hours),
        telegram_bot_token: $("#st-tbt").value,
        telegram_chat_id: $("#st-tci").value,
      }) });
      toast("Pengaturan disimpan", "ok");
    };
    $("#st-wz").onclick = () => { openQuickWizard(); };
    $("#st-qpreview").onclick = () => { openQrisModal(0, $("#st-qm").value.trim() || "PREMIUM GAMING - GAME"); };
    $("#st-bkp").onclick = () => { window.open(apiBase() + "/api/backup/download", "_blank"); };
    $("#st-pin").onclick = async () => {
      const pin = await uiPrompt("Masukkan PIN baru (4-12 angka):", "", { title: "Atur PIN Staf", inputType: "password", inputmode: "numeric", minLength: 4, okText: "Simpan PIN", required: true }); if (!pin) return;
      try { await api("/api/auth/pin", { method: "POST", body: JSON.stringify({ pin }) }); toast("PIN staf disimpan", "ok"); }
      catch (e) { toast(e.message, "err"); }
    };
    $("#gd-save-cli").onclick = async () => {
      try {
        await api("/api/backup/gdrive/client", { method: "POST", body: JSON.stringify({ client_id: $("#gd-cid").value, client_secret: $("#gd-sec").value, keep_count: +$("#gd-keep").value || 4 }) });
        toast("Klien OAuth Google disimpan", "ok"); loadSetup();
      } catch (e) { toast(e.message, "err"); }
    };
    if ($("#gd-conn")) $("#gd-conn").onclick = async () => {
      try {
        const res = await api("/api/backup/gdrive/connect", { method: "POST" });
        $("#gd-flow").innerHTML = `<div class="warnbox">1. Buka <a href="${esc(res.verification_url)}" target="_blank" rel="noopener noreferrer">${esc(res.verification_url)}</a><br>2. Masukkan kode: <b style="font-size:18px;letter-spacing:2px">${esc(res.user_code)}</b><br>3. Pilih akun Gmail Anda & klik <b>Izinkan</b>, lalu tekan: <button class="primary small" id="gd-poll">Cek Persetujuan</button></div>`;
        $("#gd-poll").onclick = async () => {
          const pr = await api("/api/backup/gdrive/poll", { method: "POST" });
          if (pr.status === "connected") { toast(`Terhubung ke ${pr.email}`, "ok"); loadSetup(); }
          else toast("Masih menunggu persetujuan di google.com/device...", "err");
        };
      } catch (e) { toast(e.message, "err"); }
    };
    if ($("#gd-up")) $("#gd-up").onclick = async () => {
      try { const r = await api("/api/backup/gdrive/upload", { method: "POST" }); toast(`Backup terkirim: ${r.file_name}`, "ok"); loadSetup(); }
      catch (e) { toast(e.message, "err"); }
    };
    if ($("#gd-disc")) $("#gd-disc").onclick = async () => {
      await api("/api/backup/gdrive/disconnect", { method: "POST" }); toast("Google Drive diputus", "ok"); loadSetup();
    };
  } catch (e) {}
};

/* =====================================================================
   MEMBER PORTAL (Vercel / Remote - No Wi-Fi, No Staff Endpoints)
   ===================================================================== */
let MBR_TAB = "home";
let MBR_DATA = { me: null, live: null, liveReceivedAt: 0 };
let MBR_CART = [];
let MBR_PTS_CART = {};
let MBR_PTS_BUSY = false;
let MBR_ORDER_MODE = "time";
let MBR_BRANCH = "";
let MBR_UNIT_FILTER = "all";

const MBR_META = {
  home: { title: "Beranda & TV Live", sub: "Kartu digital, saldo, poin, dan status unit real-time" },
  order_time: { title: "Pesan Waktu Main", sub: "Tambah durasi atau mulai sesi unit TV & PS" },
  order_fnb: { title: "Makan & Minum", sub: "Pesan F&B langsung ke unit atau ambil di kasir" },
  points: { title: "Poin & Tukar Hadiah", sub: "Cek saldo poin dan tukar ke waktu main atau F&B" },
  history: { title: "Riwayat & Order", sub: "Booking, pesanan aktif, dan mutasi saldo / waktu" },
};

function getMbrNavKey() {
  if (MBR_TAB === "order") return MBR_ORDER_MODE === "fnb" ? "order_fnb" : "order_time";
  return MBR_TAB;
}

function setMbrSidebarOpen(open) {
  const sb = $("#mbr-sidebar"), ov = $("#mbr-sb-overlay");
  if (sb) sb.classList.toggle("open", !!open);
  if (ov) ov.classList.toggle("open", !!open);
}

function moveAeMemCardInside() {
  const card = $("#ae-mem-card");
  const main = $("#mbr-main");
  if (card && main && card.parentNode !== main) {
    main.appendChild(card);
  }
}

function setMbrTab(tab, orderMode) {
  if (orderMode) MBR_ORDER_MODE = orderMode;
  MBR_TAB = tab;
  const navKey = getMbrNavKey();
  const meta = MBR_META[navKey] || MBR_META.home;
  if ($("#mbr-page-title")) $("#mbr-page-title").textContent = meta.title;
  if ($("#mbr-page-sub")) $("#mbr-page-sub").textContent = meta.sub;
  const ws = $("#main-content");
  if (ws) {
    ws.classList.remove("mbr-tab-home", "mbr-tab-order", "mbr-tab-points", "mbr-tab-history");
    ws.classList.add("mbr-tab-" + MBR_TAB);
  }
  document.querySelectorAll("[data-mnav]").forEach(btn => {
    const act = btn.dataset.mnav === navKey;
    btn.classList.toggle("active", act);
    if (act) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  setMbrSidebarOpen(false);
  renderMemberBody();
  moveAeMemCardInside();
  if (window.scrollY > 120) window.scrollTo({ top: 0, behavior: "smooth" });
}

function updateMemberSidebar() {
  if (!MBR_DATA.me || !MBR_DATA.live) return;
  const m = MBR_DATA.me.member;
  const live = MBR_DATA.live;
  const units = live.units || [];
  const avail = units.filter(u => u.status === "available" && !u.is_cleaning).length;
  const pendOrders = (MBR_DATA.me.orders || []).filter(o => o.status === "pending").length;
  const pendBook = (MBR_DATA.me.bookings || []).filter(b => b.status === "pending_dp").length;
  const pendTotal = pendOrders + pendBook;
  const cartCnt = MBR_CART.reduce((a, l) => a + (l.qty || 0), 0);

  if ($("#mbr-sb-tier")) $("#mbr-sb-tier").textContent = `${m.tier || "MEMBER"}${m.discount_pct ? " · -" + m.discount_pct + "%" : ""}`;
  if ($("#mbr-sb-code")) $("#mbr-sb-code").textContent = m.kode || "-";
  if ($("#mbr-sb-min")) $("#mbr-sb-min").textContent = `${Number(m.saved_minutes || 0)} mnt`;
  if ($("#mbr-sb-saldo")) $("#mbr-sb-saldo").textContent = fmtMoney(m.saldo || 0);
  if ($("#mbr-sb-poin")) $("#mbr-sb-poin").textContent = `${Number(m.poin || 0).toLocaleString("id-ID")} pt`;
  if ($("#mbr-sb-uname")) $("#mbr-sb-uname").textContent = m.nama || (S.user && S.user.username) || "Member";
  if ($("#mbr-sb-avatar")) $("#mbr-sb-avatar").textContent = String(m.nama || "MB").trim().slice(0, 2).toUpperCase();
  if ($("#mbr-sb-unit-cnt")) $("#mbr-sb-unit-cnt").textContent = `${avail}/${units.length}`;
  if ($("#mbr-hdr-avail")) $("#mbr-hdr-avail").textContent = `${avail}/${units.length} kosong`;
  if ($("#mbr-hdr-dot")) $("#mbr-hdr-dot").className = "dot " + (avail > 0 ? "ok" : "warn");
  const cb = $("#mbr-sb-cart-cnt");
  if (cb) { cb.textContent = String(cartCnt); cb.hidden = cartCnt <= 0; }
  const pb = $("#mbr-sb-pend-cnt");
  if (pb) { pb.textContent = String(pendTotal); pb.hidden = pendTotal <= 0; }
}

window.renderMemberShell = async function () {
  stopScreen();
  if (S.memberTimer) { clearInterval(S.memberTimer); S.memberTimer = null; }
  const b = S.brand || {};
  const cafeTitle = b.cafe_name || (S.meta && S.meta.cafe_name) || "Premium Gaming";
  const tagline = (b.tagline || "PORTAL MEMBER").toUpperCase();
  const uname = (S.user && (S.user.full_name || S.user.username)) || "Member";
  const initCh = uname.trim().slice(0, 2).toUpperCase();
  const navKey = getMbrNavKey();
  const meta = MBR_META[navKey] || MBR_META.home;

  $("#app").innerHTML = `
  <div class="shell">
    <div class="sb-overlay" id="mbr-sb-overlay"></div>
    <aside class="sidebar" id="mbr-sidebar" aria-label="Menu member">
      <div class="sb-brand">
        <div class="logo"><img src="${esc(brandLogoSrc(b.logo_url))}" alt="${esc(cafeTitle)}" width="38" height="38" data-fb="/static/logo.webp"></div>
        <div class="sb-brand-txt"><h1>${esc(cafeTitle)}</h1><small>${esc(tagline)}</small></div>
        <button type="button" class="ghost icon-btn sb-close" id="mbr-sb-close" aria-label="Tutup menu">${IC.x}</button>
      </div>

      <div class="sb-wallet-card" id="mbr-wallet-card">
        <div class="sb-wallet-top">
          <span id="mbr-sb-tier">MEMBER</span>
          <span class="badge available" style="font-size:9px;padding:2px 6px">DIGITAL</span>
        </div>
        <div class="sb-wallet-code">
          <span id="mbr-sb-code">MBR-···</span>
          <button type="button" id="mbr-sb-copy" title="Salin kode member">${IC.copy}</button>
        </div>
        <div class="sb-wallet-grid">
          <div class="sb-wallet-stat"><div class="k">Sisa Waktu</div><div class="v" id="mbr-sb-min" style="color:#7dd3fc">-</div></div>
          <div class="sb-wallet-stat"><div class="k">Saldo</div><div class="v" id="mbr-sb-saldo" style="color:#4ade80">-</div></div>
          <div class="sb-wallet-stat wide"><span class="k">Poin Member</span><span class="v" id="mbr-sb-poin">-</span></div>
        </div>
        <button type="button" class="primary sb-wallet-btn" id="mbr-sb-scan">${IC.qr}<span>Scan QR TV</span></button>
      </div>

      <nav class="sb-nav" aria-label="Navigasi member">
        <div class="sb-group">
          <div class="sb-group-lbl">Utama</div>
          <button type="button" data-mnav="home" class="${navKey === "home" ? "active" : ""}" aria-current="${navKey === "home" ? "page" : "false"}">${IC.home}<span class="sb-lbl">Beranda &amp; TV Live</span><span class="sb-count" id="mbr-sb-unit-cnt">-/-</span></button>
          <button type="button" data-mnav="order_time" class="${navKey === "order_time" ? "active" : ""}">${IC.clock}<span class="sb-lbl">Pesan Waktu Main</span></button>
          <button type="button" data-mnav="order_fnb" class="${navKey === "order_fnb" ? "active" : ""}">${IC.coffee}<span class="sb-lbl">Makan &amp; Minum</span><span class="sb-count" id="mbr-sb-cart-cnt" hidden>0</span></button>
          <button type="button" data-mnav="points" class="${navKey === "points" ? "active" : ""}">${IC.star}<span class="sb-lbl">Poin &amp; Tukar</span></button>
        </div>
        <div class="sb-group">
          <div class="sb-group-lbl">Aktivitas</div>
          <button type="button" data-mnav="history" class="${navKey === "history" ? "active" : ""}">${IC.list}<span class="sb-lbl">Riwayat &amp; Order</span><span class="ops-pend-badge" id="mbr-sb-pend-cnt" hidden>0</span></button>
          <a class="sb-nav-link" href="/booking">${IC.calendar}<span class="sb-lbl">Booking Kursi</span></a>
          <a class="sb-nav-link" href="/billboard">${IC.tv}<span class="sb-lbl">Denah &amp; Promo</span></a>
        </div>
      </nav>

      <div class="sb-foot">
        <div class="sb-user">
          <div class="sb-avatar" id="mbr-sb-avatar">${esc(initCh)}</div>
          <div class="sb-user-meta">
            <b id="mbr-sb-uname">${esc(uname)}</b>
            <span class="role-tag member">member</span>
          </div>
        </div>
        <div class="sb-foot-btns">
          <button type="button" id="mbr-account" title="Akun &amp; Password">${IC.user}<span>Akun</span></button>
          <button type="button" class="ghost" id="mbr-out" title="Keluar">${IC.logout}<span>Keluar</span></button>
        </div>
      </div>
    </aside>

    <div class="shell-main">
      <header class="top">
        <button type="button" class="ghost icon-btn sb-toggle" id="mbr-sb-toggle" aria-label="Buka menu">${IC.menu}</button>
        <div class="top-heading">
          <h2 id="mbr-page-title">${esc(meta.title)}</h2>
          <p id="mbr-page-sub">${esc(meta.sub)}</p>
        </div>
        <div class="hdr-meta">
          <span class="pill" title="Unit tersedia saat ini"><span class="dot ok" id="mbr-hdr-dot"></span><span id="mbr-hdr-avail">Memuat…</span></span>
        </div>
        <div class="hdr-actions">
          <button type="button" class="primary" id="mbr-scan-top" title="Scan QR di layar TV">${IC.qr}<span class="mbr-hdr-qr-lbl">Scan QR TV</span></button>
          <button type="button" class="icon-btn" id="mbr-qr-top" title="Tampilkan QR Member" aria-label="Tampilkan QR Member">${IC.card}</button>
          <button type="button" class="icon-btn" id="mbr-refresh" title="Muat ulang data" aria-label="Muat ulang data">${IC.refresh}</button>
        </div>
      </header>

      <main id="main-content" class="workspace mbr-ws mbr-tab-${esc(MBR_TAB)}" tabindex="-1">
        <section id="mbr-main" class="panel-plain"><div class="empty">Memuat data member...</div></section>
      </main>
    </div>

    <nav class="mbr-bottom-nav" aria-label="Navigasi cepat member">
      <button type="button" data-mnav="home" class="${navKey === "home" ? "active" : ""}">${IC.home}<span>Beranda</span></button>
      <button type="button" data-mnav="order_time" class="${navKey === "order_time" ? "active" : ""}">${IC.clock}<span>Waktu</span></button>
      <button type="button" data-mnav="order_fnb" class="${navKey === "order_fnb" ? "active" : ""}">${IC.coffee}<span>F&amp;B</span></button>
      <button type="button" data-mnav="points" class="${navKey === "points" ? "active" : ""}">${IC.star}<span>Poin</span></button>
      <button type="button" data-mnav="history" class="${navKey === "history" ? "active" : ""}">${IC.list}<span>Riwayat</span></button>
    </nav>
  </div>`;

  $("#mbr-sb-toggle").onclick = () => setMbrSidebarOpen(true);
  $("#mbr-sb-close").onclick = () => setMbrSidebarOpen(false);
  $("#mbr-sb-overlay").onclick = () => setMbrSidebarOpen(false);
  $("#mbr-out").onclick = () => doLogout();
  if ($("#mbr-account")) $("#mbr-account").onclick = () => window.openAccountModal && window.openAccountModal();
  $("#mbr-refresh").onclick = () => loadMemberData(true);
  $("#mbr-sb-scan").onclick = $("#mbr-scan-top").onclick = () => { setMbrSidebarOpen(false); openMemberTvScanModal(); };
  $("#mbr-qr-top").onclick = () => {
    const m = MBR_DATA.me && MBR_DATA.me.member;
    if (m) openMemberQrZoom(m.kode, m.nama);
  };
  $("#mbr-sb-copy").onclick = () => {
    const m = MBR_DATA.me && MBR_DATA.me.member;
    if (m && m.kode) {
      navigator.clipboard && navigator.clipboard.writeText(m.kode);
      toast("Kode disalin: " + m.kode, "ok");
    }
  };
  document.querySelectorAll("[data-mnav]").forEach(btn => {
    btn.onclick = () => {
      const k = btn.dataset.mnav;
      if (k === "order_time") setMbrTab("order", "time");
      else if (k === "order_fnb") setMbrTab("order", "fnb");
      else setMbrTab(k);
    };
  });
  if (!window._mbrEscBound) {
    window._mbrEscBound = true;
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && isMemberRole()) setMbrSidebarOpen(false);
    });
  }
  await loadMemberData(false);
  let lastMbrPoll = 0;
  S.memberTimer = setInterval(() => {
    if (document.hidden || !isMemberRole()) return;
    if (window.ArenaQuotaGuard && !window.ArenaQuotaGuard.canPoll()) return;
    const rtOk = window.ArenaRealtime && typeof window.ArenaRealtime.isConnected === "function" && window.ArenaRealtime.isConnected();
    const minGap = rtOk ? 300000 : 60000;
    if (Date.now() - lastMbrPoll < minGap) return;
    lastMbrPoll = Date.now();
    loadMemberData(false);
  }, 15000);
};

async function loadMemberData(showToast) {
  try {
    const [me, live] = await Promise.all([api("/api/member/me"), api("/api/member/live")]);
    MBR_DATA = { me, live, liveReceivedAt: Date.now() };
    updateMemberSidebar();
    renderMemberBody();
    if (showToast) toast("Data diperbarui", "ok", 2000);
  } catch (e) {
    if (e.message !== "unauthorized") {
      const box = $("#mbr-main");
      if (box) box.innerHTML = `<div class="err">${esc(e.message)}</div>`;
    }
  }
}

setInterval(() => {
  if (document.hidden || !isMemberRole() || !MBR_DATA.live) return;
  document.querySelectorAll("[data-mrem]").forEach(el => {
    const uid = +el.dataset.mrem;
    const u = (MBR_DATA.live.units || []).find(x => x.id === uid);
    if (!u || u.status !== "in_use") return;
    if (u.is_open_billing) { el.textContent = "OPEN"; return; }
    const left = (u.remaining_seconds || 0) - (u.is_paused ? 0 : (Date.now() - MBR_DATA.liveReceivedAt) / 1000);
    el.textContent = fmtClock(left);
    el.className = "timer " + (left <= 60 ? "low" : left <= 300 ? "warn" : "");
  });
}, 1000);

/* Universal QR Scanner (BarcodeDetector + pure-JS jsQR fallback + photo upload) */
async function decodeQrFromImageSource(srcEl) {
  const cv = document.createElement("canvas");
  const w = srcEl.videoWidth || srcEl.naturalWidth || srcEl.width || 0;
  const h = srcEl.videoHeight || srcEl.naturalHeight || srcEl.height || 0;
  if (!w || !h) return null;
  const max = 640, scale = Math.min(1, max / Math.max(w, h));
  cv.width = Math.max(1, Math.round(w * scale));
  cv.height = Math.max(1, Math.round(h * scale));
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(srcEl, 0, 0, cv.width, cv.height);
  if (typeof window.jsQR === "function") {
    const imgData = ctx.getImageData(0, 0, cv.width, cv.height);
    const hit = window.jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: "dontInvert" });
    if (hit && hit.data) return hit.data;
  }
  if ("BarcodeDetector" in window) {
    try {
      const det = new BarcodeDetector({ formats: ["qr_code"] });
      const codes = await det.detect(cv);
      if (codes.length && codes[0].rawValue) return codes[0].rawValue;
    } catch (e) {}
  }
  return null;
}

function openMemberTvScanModal() {
  let camStream = null, scanTimer = null;
  const stopCam = () => {
    if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
    if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; }
  };
  const goToken = raw => {
    const val = String(raw || "").trim();
    if (!val) return;
    stopCam();
    const fullMatch = val.match(/\/play\/([a-zA-Z0-9_-]+)(\?[^\s#]*)?/);
    if (fullMatch) {
      location.href = `/play/${encodeURIComponent(fullMatch[1])}${fullMatch[2] || ""}`;
      return;
    }
    const m = val.match(/\/(?:tv|main)\/([a-zA-Z0-9_-]+)/);
    const token = m ? m[1] : val;
    location.href = `/play/${encodeURIComponent(token)}`;
  };
  const d = document.createElement("div");
  d.className = "back";
  d.innerHTML = `<div class="modal" style="max-width:440px">
    <h2>Scan QR di Layar TV<button class="close" id="mtv-c">x</button></h2>
    <p class="small muted">Scan QR yang tampil di layar TV langsung lewat kamera web ini (mendukung Android, iPhone &amp; semua browser).</p>
    <video id="mtv-vid" class="cam-box" hidden playsinline muted></video>
    <div id="mtv-hint" class="small muted" style="margin-bottom:6px"></div>
    <div class="actions" style="margin:6px 0 10px">
      <button type="button" class="primary" id="mtv-cam" style="flex:1">Aktifkan Kamera</button>
      <button type="button" id="mtv-file-btn" style="flex:1">Scan dari Foto</button>
      <input type="file" id="mtv-file" accept="image/*" capture="environment" hidden>
    </div>
    <div class="filters" style="margin-top:8px">
      <div style="flex:1"><input id="mtv-in" placeholder="Atau tempel link / token TV"></div>
      <button type="button" id="mtv-go">Buka TV</button>
    </div>
  </div>`;
  const closeAll = () => { stopCam(); d.remove(); };
  d.onclick = e => { if (e.target === d) closeAll(); };
  document.body.appendChild(d);
  $("#mtv-c").onclick = closeAll;
  $("#mtv-go").onclick = () => goToken($("#mtv-in").value);
  $("#mtv-in").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); goToken($("#mtv-in").value); } });
  $("#mtv-file-btn").onclick = () => $("#mtv-file").click();
  $("#mtv-file").onchange = async e => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const u = URL.createObjectURL(f), img = new Image();
    img.onload = async () => {
      URL.revokeObjectURL(u);
      const val = await decodeQrFromImageSource(img);
      if (val) goToken(val);
      else toast("QR tidak terbaca di foto. Pastikan gambar jelas & tidak silau.", "err");
    };
    img.onerror = () => { URL.revokeObjectURL(u); toast("File gambar tidak valid.", "err"); };
    img.src = u;
  };
  $("#mtv-cam").onclick = async () => {
    const video = $("#mtv-vid");
    try {
      stopCam();
      camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } } });
      video.srcObject = camStream; video.hidden = false; await video.play();
      $("#mtv-hint").textContent = "Arahkan kotak QR di layar TV ke dalam kamera...";
      scanTimer = setInterval(async () => {
        if (video.readyState < 2) return;
        const val = await decodeQrFromImageSource(video);
        if (val) goToken(val);
      }, 300);
    } catch (e) {
      toast("Kamera gagal dibuka: " + e.message + ". Coba tombol Scan dari Foto.", "err", 6000);
    }
  };
}

function openMemberQrZoom(kode, nama) {
  const qrUrl = `${apiBase()}/api/public/qr?text=${encodeURIComponent(kode)}`;
  const d = document.createElement("div");
  d.className = "back";
  d.innerHTML = `<div class="modal" style="max-width:380px;text-align:center">
    <h2>QR Member<button class="close" id="mqz-c">✕</button></h2>
    <p class="small muted">Tunjukkan ke kasir untuk pakai sisa waktu / saldo Anda.</p>
    <div style="background:#fff;padding:14px;border-radius:16px;display:inline-block;margin:8px 0">
      <img src="${qrUrl}" alt="${esc(kode)}" style="width:240px;height:240px;display:block">
    </div>
    <div style="font-size:22px;font-weight:800;font-family:monospace;letter-spacing:2px;color:var(--neon-blue)">${esc(kode)}</div>
    <div class="muted" style="margin-top:4px">${esc(nama)}</div>
  </div>`;
  d.onclick = e => { if (e.target === d) d.remove(); };
  document.body.appendChild(d);
  $("#mqz-c").onclick = () => d.remove();
}

function renderMemberBody() {
  const box = $("#mbr-main");
  if (!box || !MBR_DATA.me || !MBR_DATA.live) return;
  const m = MBR_DATA.me.member;
  const live = MBR_DATA.live;
  const branches = live.branches || [];
  const allUnits = live.units || [];
  const units = MBR_BRANCH ? allUnits.filter(u => String(u.branch_id || "") === MBR_BRANCH) : allUnits;
  const availCount = units.filter(u => u.status === "available" && !u.is_cleaning).length;
  const useCount = units.filter(u => u.status === "in_use").length;
  const cleanCount = units.filter(u => u.is_cleaning).length;
  const qrUrl = `${apiBase()}/api/public/qr?text=${encodeURIComponent(m.kode)}`;
  const pp = MBR_DATA.me.points_program || live.points_program || { enabled: true, rate_pct: 10, start_at: "2027-01-05T17:00:00+00:00", active_now: false, value_per_point_rp: 1 };
  const ptsActive = Boolean(pp.enabled && pp.active_now);
  const ptsRate = Number(pp.rate_pct || 10);
  const fmtPts = n => Number(n || 0).toLocaleString("id-ID") + " pt";

  const totalUnits = units.length || 1;
  const pctUse = Math.round((useCount / totalUnits) * 100);
  const pctAvail = Math.round((availCount / totalUnits) * 100);
  const filteredUnits = units.filter(u => {
    if (MBR_UNIT_FILTER === "avail") return u.status === "available" && !u.is_cleaning;
    if (MBR_UNIT_FILTER === "use") return u.status === "in_use";
    return true;
  });

  // Preserve #ae-mem-card across re-renders so member progression stays visible without re-fetching
  const savedMemCard = $("#ae-mem-card");
  if (savedMemCard && savedMemCard.parentNode === box) savedMemCard.remove();
  if (MBR_TAB === "home") {
    box.innerHTML = `
      <div class="mbr-hero-grid">
        <div class="mbr-id-card">
          <div>
            <div class="mbr-id-eyebrow">
              <span>Kartu Member Digital</span>
              <span class="badge available">${esc(m.tier)}${m.discount_pct ? " · -" + m.discount_pct + "%" : ""}</span>
            </div>
            <h2 class="mbr-id-name">${esc(m.nama)}</h2>
            <div class="mbr-id-meta">
              <span>WhatsApp: <b style="color:var(--text)">${esc(m.hp || "-")}</b></span>
              <span>Kode: <code>${esc(m.kode)}</code></span>
            </div>
          </div>
          <div class="mbr-id-acts">
            <button type="button" class="primary" id="mc-scan-tv">${IC.qr}<span>Scan QR TV</span></button>
            <button type="button" id="mc-order-time">${IC.clock}<span>Pesan Waktu</span></button>
            <button type="button" class="qris-btn" id="mc-order-btn">${IC.coffee}<span>Pesan F&amp;B</span></button>
            <button type="button" class="ghost" id="mc-copy">${IC.copy}<span>Salin Kode</span></button>
          </div>
        </div>
        <button type="button" class="mbr-qr-card" id="mc-qr-click" aria-label="Perbesar QR Member">
          <span class="mbr-qr-frame"><img src="${qrUrl}" alt="QR ${esc(m.kode)}" width="128" height="128"></span>
          <span>
            <span class="qr-code" style="display:block">${esc(m.kode)}</span>
            <span class="qr-hint" style="display:block;margin-top:2px">Scan di kasir · ketuk untuk perbesar</span>
          </span>
        </button>
      </div>

      <div class="mbr-kpis">
        <div class="mbr-kpi time">
          <div class="mbr-kpi-ic">${IC.clock}</div>
          <div class="mbr-kpi-body">
            <div class="k">Sisa Waktu Tersimpan</div>
            <div class="v">${Number(m.saved_minutes || 0)} mnt</div>
            <div class="s">${m.saved_minutes_expires_at ? "Berlaku s.d. " + localStamp(m.saved_minutes_expires_at) : "Siap dipakai main kapan saja"}</div>
          </div>
        </div>
        <div class="mbr-kpi saldo">
          <div class="mbr-kpi-ic">${IC.wallet}</div>
          <div class="mbr-kpi-body">
            <div class="k">Saldo Member</div>
            <div class="v">${fmtMoney(m.saldo)}</div>
            <div class="s">Top-up langsung di kasir</div>
          </div>
        </div>
        <div class="mbr-kpi poin">
          <div class="mbr-kpi-ic">${IC.star}</div>
          <div class="mbr-kpi-body">
            <div class="k">Poin Member</div>
            <div class="v">${fmtPts(m.poin)}</div>
            <div class="s">Senilai ${fmtMoney(m.poin)} · ${ptsActive ? "+" + ptsRate + "% beli waktu" : "Aktif 6 Jan 2027"}</div>
          </div>
        </div>
      </div>

      <div class="mbr-promo-strip ${ptsActive ? "active" : ""}">
        <div style="flex:1;min-width:220px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="badge ${ptsActive ? "available" : "warn"}">${ptsActive ? "AKTIF" : "MULAI 6 JAN 2027"}</span>
            <b style="font-size:13.5px">${ptsActive ? `Program Poin ${ptsRate}% Aktif` : "Promo berlaku tanggal 6 Januari 2027"}</b>
          </div>
          <div class="small" style="opacity:.92;margin-top:4px">Setiap pembelian waktu main dapat <b>${ptsRate}% poin</b> (contoh: Rp 10.000 → <b>1.000 pt</b> = Rp 1.000). Tukar ke waktu main atau F&amp;B${ptsActive ? " sekarang." : " mulai 6 Januari 2027."}</div>
        </div>
        <button type="button" class="small ${ptsActive ? "primary" : ""}" id="mc-points-btn">Lihat &amp; Tukar Poin</button>
      </div>

      ${live.running_text ? `<div class="mbr-ticker">${IC.bell}<span>${esc(live.running_text)}</span></div>` : ""}

      <div class="mbr-section-card">
        <div class="mbr-section-head">
          <div>
            <h3>Status TV &amp; Unit Live</h3>
            <p>${availCount} kosong · ${useCount} sedang main${cleanCount ? ` · ${cleanCount} dibersihkan` : ""} dari ${units.length} unit</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <div class="chip-row">
              <button type="button" class="chip-btn ${MBR_UNIT_FILTER === "all" ? "active" : ""}" data-muf="all">Semua (${units.length})</button>
              <button type="button" class="chip-btn ${MBR_UNIT_FILTER === "avail" ? "active" : ""}" data-muf="avail">Kosong (${availCount})</button>
              <button type="button" class="chip-btn ${MBR_UNIT_FILTER === "use" ? "active" : ""}" data-muf="use">Main (${useCount})</button>
            </div>
            ${branches.length > 1 ? `<select id="mbr-branch" style="width:auto;min-width:150px;min-height:34px;padding:4px 10px"><option value="">Semua Cabang</option>${branches.map(br => `<option value="${br.id}" ${MBR_BRANCH === String(br.id) ? "selected" : ""}>${esc(br.nama)}</option>`).join("")}</select>` : ""}
          </div>
        </div>
        <div class="occ-bar" style="margin-bottom:14px" aria-label="Okupansi unit">
          <div class="occ-seg-avail" style="width:${pctAvail}%"></div>
          <div class="occ-seg-use" style="width:${pctUse}%"></div>
        </div>
        <div class="grid">
          ${filteredUnits.length ? filteredUnits.map(u => {
            const st = u.is_cleaning ? "offline" : u.status;
            const lbl = u.is_cleaning ? "dibersihkan" : (u.status === "available" ? "kosong" : u.status === "in_use" ? "main" : "offline");
            const rem = u.remaining_seconds || 0;
            const tCls = u.status === "in_use" ? (rem <= 60 ? "low" : rem <= 300 ? "warn" : "") : "";
            return `<div class="card ${esc(st)} ${esc(u.device_type)}" data-munit="${u.id}" style="min-height:178px">
              <div class="uc-top">
                <div class="uc-name-wrap"><h3>${esc(u.name)}</h3><span class="typetag ${esc(u.device_type)}">${esc(u.device_type.toUpperCase())}</span></div>
                <span class="badge ${esc(u.status)}">${esc(lbl)}</span>
              </div>
              <div class="uc-mid">
                <div class="${u.status === "in_use" ? "timer " + tCls : "uc-idle-txt"}" ${u.status === "in_use" ? `data-mrem="${u.id}"` : ""}>${u.status === "in_use" ? (u.is_open_billing ? "OPEN" : fmtClock(rem)) : "Siap dimainkan"}</div>
                <div class="uc-sub">${u.status === "in_use" ? (u.is_paused ? "dijeda (pause)" : (u.tier ? esc(u.tier) : "sedang dipakai")) : (u.status === "available" ? "Langsung pesan atau scan QR di TV" : "Tidak tersedia sementara")}</div>
              </div>
              <div class="uc-foot">
                <span class="uc-meta">${u.status === "in_use" ? "Sedang berjalan" : "Tersedia"}</span>
                <button type="button" class="uc-cta ${u.status === "available" ? "start" : "manage"}" data-mqo="${u.id}" data-mqm="${u.status === "in_use" ? "fnb" : "time"}">${u.status === "available" ? "Pesan Unit" : "Tambah / F&amp;B"}</button>
              </div>
            </div>`;
          }).join("") : '<div class="empty" style="grid-column:1/-1">Tidak ada unit pada filter ini.</div>'}
        </div>
      </div>`;
    if ($("#mc-scan-tv")) $("#mc-scan-tv").onclick = () => openMemberTvScanModal();
    $("#mc-qr-click").onclick = () => openMemberQrZoom(m.kode, m.nama);
    $("#mc-copy").onclick = () => { navigator.clipboard && navigator.clipboard.writeText(m.kode); toast("Kode disalin: " + m.kode, "ok"); };
    if ($("#mc-points-btn")) $("#mc-points-btn").onclick = () => setMbrTab("points");
    if ($("#mc-order-time")) $("#mc-order-time").onclick = () => setMbrTab("order", "time");
    $("#mc-order-btn").onclick = () => setMbrTab("order", "fnb");
    if ($("#mbr-branch")) $("#mbr-branch").onchange = e => { MBR_BRANCH = e.target.value; renderMemberBody(); };
    box.querySelectorAll("[data-muf]").forEach(btn => {
      btn.onclick = () => { MBR_UNIT_FILTER = btn.dataset.muf; renderMemberBody(); };
    });
    box.querySelectorAll("[data-mqo]").forEach(btn => {
      btn.onclick = () => {
        MBR_DATA.selectedPc = +btn.dataset.mqo;
        setMbrTab("order", btn.dataset.mqm);
      };
    });
  } else if (MBR_TAB === "order") {
    const selPcId = MBR_DATA.selectedPc || (units[0] && units[0].id) || 0;
    const selPc = allUnits.find(u => u.id === selPcId) || units[0];
    const tiers = live.tiers || [];
    const products = live.products || [];
    const uniqueOn = Boolean(live.qris_unique_code_enabled);
    const fnbView = localStorage.getItem("mbr_fnb_view") || (window.innerWidth <= 640 ? "list" : "grid");
    const cartTotal = MBR_CART.reduce((a, l) => a + l.harga * l.qty, 0);
    const openProductDetailModal = pr => {
      const pd = document.createElement("div");
      pd.className = "back";
      let qty = 1;
      pd.innerHTML = `<div class="modal" style="max-width:440px">
        <h2><span>${esc(pr.nama)}</span><button class="close" id="pd-x">x</button></h2>
        ${pr.image_url ? `<img src="${esc(pr.image_url)}" alt="${esc(pr.nama)}" style="width:100%;max-height:220px;object-fit:cover;border-radius:12px;border:1px solid var(--line);margin:6px 0 12px">` : ""}
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
          <span style="font:700 20px var(--font-mono);color:var(--neon-blue)">${fmtMoney(pr.harga)}</span>
          <span class="small muted">${pr.stok === null ? "Tersedia" : "Stok: " + pr.stok}</span>
        </div>
        <p class="small muted" style="margin:0 0 12px;line-height:1.5">${esc(pr.deskripsi || "Tidak ada deskripsi tambahan. Anda tetap bisa menulis request di bawah.")}</p>
        <label for="pd-note">Catatan / Request (opsional)</label>
        <input id="pd-note" maxlength="160" placeholder="Mis. pedas, ga pake sawi, ga pake daun bawang">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:14px;gap:12px">
          <div style="display:inline-flex;align-items:center;gap:10px;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:4px 8px">
            <button type="button" class="small" id="pd-dec">-</button>
            <b id="pd-qty" style="min-width:22px;text-align:center;font-family:var(--font-mono)">1</b>
            <button type="button" class="small" id="pd-inc">+</button>
          </div>
          <button type="button" class="primary" id="pd-add" style="flex:1">Tambah - ${fmtMoney(pr.harga)}</button>
        </div>
      </div>`;
      pd.onclick = e => { if (e.target === pd) pd.remove(); };
      document.body.appendChild(pd);
      $("#pd-x").onclick = () => pd.remove();
      const sync = () => {
        $("#pd-qty").textContent = String(qty);
        $("#pd-add").textContent = `Tambah - ${fmtMoney(pr.harga * qty)}`;
      };
      $("#pd-dec").onclick = () => { qty = Math.max(1, qty - 1); sync(); };
      $("#pd-inc").onclick = () => { qty = pr.stok !== null ? Math.min(pr.stok, qty + 1) : Math.min(99, qty + 1); sync(); };
      $("#pd-add").onclick = () => {
        const note = ($("#pd-note").value || "").trim();
        const existing = MBR_CART.find(l => l.id === pr.id && (l.note || "") === note);
        if (existing) existing.qty += qty;
        else MBR_CART.push({ id: pr.id, nama: pr.nama, harga: pr.harga, qty, note });
        pd.remove();
        toast(`${pr.nama} x${qty} masuk keranjang`, "ok", 2200);
        updateMemberSidebar();
        renderMemberBody();
      };
    };
    box.innerHTML = `<div class="mbr-section-card">
      <div class="mbr-section-head">
        <div>
          <h3>${MBR_ORDER_MODE === "time" ? "Pesan Waktu Main" : "Makan &amp; Minum"}</h3>
          <p>${MBR_ORDER_MODE === "time" ? "Pilih unit TV / PS, durasi minimal 1 jam, dan metode pembayaran" : "Pilih menu F&amp;B, tambahkan request, lalu bayar atau antar ke unit"}</p>
        </div>
        <div class="subtabs" style="margin:0">
          <button type="button" id="mo-mode-time" class="${MBR_ORDER_MODE === "time" ? "active" : ""}">Waktu Main</button>
          <button type="button" id="mo-mode-fnb" class="${MBR_ORDER_MODE === "fnb" ? "active" : ""}">Makan &amp; Minum</button>
        </div>
      </div>
      <div class="filters">
        <div style="flex:1;min-width:220px"><label>Pilih Unit / TV</label>
          <select id="mo-pc">${allUnits.map(u => `<option value="${u.id}" ${selPc && selPc.id === u.id ? "selected" : ""}>${esc(u.name)} - ${u.status === "available" ? "KOSONG" : u.status === "in_use" ? "MAIN (sisa " + fmtClock(u.remaining_seconds || 0) + ")" : u.status}</option>`).join("")}</select>
        </div>
      </div>
      ${MBR_ORDER_MODE === "time" ? `
        <div class="filters">
          <div><label>Paket Tarif</label><select id="mo-tier">${tiers.map(t => `<option value="${t.id}" ${selPc && selPc.default_tier_id === t.id ? "selected" : ""}>${esc(t.tier_name)} - ${fmtMoney(t.price_per_hour)}/jam${t.normal_price_per_hour && t.normal_price_per_hour > t.price_per_hour ? ` (normal ${fmtMoney(t.normal_price_per_hour)})` : ""}</option>`).join("")}</select></div>
          <div><label>Durasi (menit, min. 60)</label><input id="mo-min" type="number" min="60" max="1440" value="60" style="width:120px"></div>
          <div><label>Bayar Dengan</label><select id="mo-pay">
            <option value="qris_unik">${uniqueOn ? "QRIS (Kode Unik)" : "QRIS Dinamis"}</option>
            <option value="saldo">Saldo Member (${fmtMoney(m.saldo)})</option>
            <option value="saved_minutes">Sisa Waktu (${m.saved_minutes} mnt)</option>
            <option value="tunai">Bayar di Kasir (Tunai)</option>
          </select></div>
        </div>
        <div class="chip-row" style="margin-bottom:10px">
          <button type="button" class="chip-btn" data-qmin="60">1 jam</button>
          <button type="button" class="chip-btn" data-qmin="120">2 jam</button>
          <button type="button" class="chip-btn" data-qmin="180">3 jam</button>
          <button type="button" class="chip-btn" data-qmin="300">5 jam</button>
        </div>
        <div id="mo-quote" class="mbr-ticker" style="margin-bottom:12px">Menghitung...</div>
        <div class="actions" style="margin-top:0">
          <button type="button" class="primary" id="mo-submit-time">Kirim Pesanan Waktu</button>
          <button type="button" class="qris-btn" id="mo-preview-qris">Lihat QRIS</button>
        </div>
      ` : `
        <div class="prod-view-bar">
          <span class="small muted">${products.length} menu tersedia · ketuk untuk detail &amp; request</span>
          <div class="prod-view-toggle">
            <button type="button" id="fv-list" class="${fnbView === "list" ? "active" : ""}">Daftar</button>
            <button type="button" id="fv-grid" class="${fnbView === "grid" ? "active" : ""}">Ikon</button>
          </div>
        </div>
        ${fnbView === "list" ? `
          <div class="prodlist">${products.length ? products.map(pr => `
            <button type="button" class="prod-row ${!pr.available ? "habis" : ""}" data-mprod="${pr.id}" ${!pr.available ? "disabled" : ""}>
              ${pr.image_url ? `<img class="prod-row-thumb" src="${esc(pr.image_url)}" alt="${esc(pr.nama)}" loading="lazy">` : `<div class="prod-row-thumb" style="display:flex;align-items:center;justify-content:center;font-size:10px;color:var(--subtle)">F&amp;B</div>`}
              <div class="prod-row-body">
                <span class="prod-row-title">${esc(pr.nama)}</span>
                ${pr.deskripsi ? `<span class="prod-row-desc">${esc(pr.deskripsi)}</span>` : ""}
                <span class="prod-row-meta"><span>${fmtMoney(pr.harga)}</span><span class="small muted">${pr.stok === null ? "" : "stok " + pr.stok}</span></span>
              </div>
            </button>`).join("") : '<div class="empty">Menu F&amp;B belum tersedia.</div>'}
          </div>
        ` : `
          <div class="prodgrid">${products.length ? products.map(pr => `
            <button type="button" class="prod ${!pr.available ? "habis" : ""}" data-mprod="${pr.id}" ${!pr.available ? "disabled" : ""}>
              ${pr.image_url ? `<img class="prod-thumb" src="${esc(pr.image_url)}" alt="${esc(pr.nama)}" loading="lazy">` : ""}
              <b>${esc(pr.nama)}</b>
              <span class="p-meta"><span>${fmtMoney(pr.harga)}</span><span>${pr.stok === null ? "" : "stok " + pr.stok}</span></span>
            </button>`).join("") : '<div class="empty">Menu F&amp;B belum tersedia.</div>'}
          </div>
        `}
        <div class="mb-cart-bar">
          ${MBR_CART.length ? `
            <div>${MBR_CART.map((l, i) => `<div class="cart-row"><span class="nm"><b>${esc(l.nama)}</b>${l.note ? `<div class="small" style="color:#fde68a">Catatan: ${esc(l.note)}</div>` : ""}</span><span class="qtybox"><button type="button" data-md="${i}">-</button> <b>${l.qty}</b> <button type="button" data-mi="${i}">+</button></span><span class="num">${fmtMoney(l.harga * l.qty)}</span></div>`).join("")}</div>
            <div class="filters" style="margin:10px 0 0;align-items:flex-end">
              <div><label>Bayar Dengan</label><select id="mo-fpay">
                <option value="qris_unik">${uniqueOn ? "QRIS (Kode Unik)" : "QRIS Dinamis"}</option>
                <option value="saldo">Saldo Member (${fmtMoney(m.saldo)})</option>
                <option value="tunai">Bayar di Kasir (Tunai)</option>
              </select></div>
              <button type="button" class="primary" id="mo-submit-fnb">Pesan F&amp;B - ${fmtMoney(cartTotal)}</button>
            </div>
          ` : '<div class="small muted">Ketuk menu makanan/minuman di atas untuk melihat deskripsi, tulis request, lalu tambah ke keranjang.</div>'}
        </div>
      `}
    </div>`;
    $("#mo-pc").onchange = e => { MBR_DATA.selectedPc = +e.target.value; renderMemberBody(); };
    $("#mo-mode-time").onclick = () => setMbrTab("order", "time");
    $("#mo-mode-fnb").onclick = () => setMbrTab("order", "fnb");
    if (MBR_ORDER_MODE === "time") {
      const calcRaw = () => {
        const mins = Math.max(60, +$("#mo-min").value || 60);
        const tier = tiers.find(t => t.id === +$("#mo-tier").value);
        if (!tier) return 0;
        let raw = Math.round((tier.price_per_hour * mins) / 60 / 100) * 100;
        if (m.discount_pct > 0) raw = Math.max(0, raw - Math.round(raw * m.discount_pct / 100));
        return raw;
      };
      const updQ = () => {
        const pay = $("#mo-pay").value, mins = Math.max(60, +$("#mo-min").value || 60);
        const tier = tiers.find(t => t.id === +$("#mo-tier").value);
        if (pay === "saved_minutes") {
          $("#mo-quote").innerHTML = `Menggunakan <b>${mins} menit</b> dari Sisa Waktu Tersimpan (sisa Anda: ${m.saved_minutes} mnt) &rarr; <b>Rp 0</b>.`;
        } else if (tier) {
          const raw = calcRaw();
          $("#mo-quote").innerHTML = `Estimasi: <b>${mins} mnt (${(mins/60).toFixed(mins%60?1:0)} jam)</b> (${esc(tier.tier_name)}) &rarr; <b>${fmtMoney(raw)}</b>${m.discount_pct ? ` (diskon member ${m.discount_pct}%)` : ""}${pay === "qris_unik" && uniqueOn ? " + kode unik 3 digit" : ""}.`;
        }
      };
      box.querySelectorAll("[data-qmin]").forEach(b => b.onclick = () => { $("#mo-min").value = b.dataset.qmin; updQ(); });
      $("#mo-min").oninput = $("#mo-tier").onchange = $("#mo-pay").onchange = updQ;
      $("#mo-preview-qris").onclick = () => openQrisModal(calcRaw(), "Preview QRIS Pembayaran");
      updQ();
      $("#mo-submit-time").onclick = async () => {
        if (!selPc) return toast("Belum ada unit tersedia", "err");
        const mins = Math.floor(+$("#mo-min").value || 0);
        if (mins < 60) return toast("Durasi minimal 1 jam (60 menit).", "err");
        const orderType = selPc.status === "in_use" ? "extend" : "session";
        const body = {
          pc_id: +$("#mo-pc").value,
          order_type: orderType,
          tier_id: +$("#mo-tier").value || null,
          minutes: mins,
          pay_method: $("#mo-pay").value,
        };
        try {
          const r = await api("/api/member/order", { method: "POST", body: JSON.stringify(body) });
          await loadMemberData(false);
          setMbrTab("history");
          if (r.auto_approved) {
            toast(`Order ${r.order.order_code} langsung aktif!`, "ok", 6000);
          } else if (r.order.pay_method === "qris_unik") {
            const lbl = r.order.unique_code ? `Order ${r.order.order_code} (incl. kode unik +${r.order.unique_code})` : `Order ${r.order.order_code}`;
            openQrisModal(r.order.total_amount, lbl);
          } else {
            toast(`Order ${r.order.order_code} dibuat - bayar di kasir.`, "ok", 6000);
          }
        } catch (e) { toast(e.message, "err"); }
      };
    } else {
      if ($("#fv-list")) $("#fv-list").onclick = () => { localStorage.setItem("mbr_fnb_view", "list"); renderMemberBody(); };
      if ($("#fv-grid")) $("#fv-grid").onclick = () => { localStorage.setItem("mbr_fnb_view", "grid"); renderMemberBody(); };
      box.querySelectorAll("[data-mprod]").forEach(btn => {
        btn.onclick = () => {
          const pr = products.find(x => x.id === +btn.dataset.mprod);
          if (pr) openProductDetailModal(pr);
        };
      });
      box.querySelectorAll("[data-mi]").forEach(b => b.onclick = () => { MBR_CART[+b.dataset.mi].qty += 1; updateMemberSidebar(); renderMemberBody(); });
      box.querySelectorAll("[data-md]").forEach(b => b.onclick = () => { const i = +b.dataset.md; MBR_CART[i].qty -= 1; if (MBR_CART[i].qty <= 0) MBR_CART.splice(i, 1); updateMemberSidebar(); renderMemberBody(); });
      const sf = $("#mo-submit-fnb");
      if (sf) sf.onclick = async () => {
        try {
          const r = await api("/api/member/order", { method: "POST", body: JSON.stringify({
            pc_id: +$("#mo-pc").value,
            order_type: "fnb",
            items: MBR_CART.map(l => ({ product_id: l.id, qty: l.qty, note: l.note || "" })),
            pay_method: $("#mo-fpay").value,
          }) });
          MBR_CART = [];
          await loadMemberData(false);
          setMbrTab("history");
          if (r.auto_approved) toast(`Pesanan F&B ${r.order.order_code} lunas via saldo!`, "ok", 6000);
          else if (r.order.pay_method === "qris_unik") {
            const lbl = r.order.unique_code ? `F&B ${r.order.order_code} (unik +${r.order.unique_code})` : `F&B ${r.order.order_code}`;
            openQrisModal(r.order.total_amount, lbl);
          } else toast(`Pesanan F&B ${r.order.order_code} dikirim ke kasir!`, "ok", 6000);
        } catch (e) { toast(e.message, "err"); }
      };
    }
  } else if (MBR_TAB === "points") {
    const tiers = live.tiers || [];
    const products = (live.products || []).filter(pr => pr.available);
    const ptsMutasi = (MBR_DATA.me.mutasi || []).filter(x => String(x.jenis || "").toLowerCase().includes("poin"));
    const uniRate = Number(pp.universal_time_rate_rp || Math.max(0, ...tiers.map(t => Number(t.price_per_hour || 0))) || 20000);
    const selMins = MBR_DATA.ptsMinutes || 60;
    const timeCost = Math.round(((uniRate * selMins) / 60) / 100) * 100;
    const fnbRows = Object.entries(MBR_PTS_CART).filter(([, q]) => q > 0).map(([pid, q]) => {
      const pr = products.find(x => String(x.id) === String(pid));
      return pr ? { pr, qty: q, subtotal: pr.harga * q } : null;
    }).filter(Boolean);
    const fnbTotalPts = fnbRows.reduce((a, x) => a + x.subtotal, 0);
    const exCalc = amt => Math.floor(amt * ptsRate / 100);
    box.innerHTML = `
      <div class="mbr-promo-strip ${ptsActive ? "active" : ""}">
        <div style="flex:1;min-width:220px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
            <span class="badge ${ptsActive ? "available" : "warn"}">${ptsActive ? "AKTIF" : "BELUM BERLAKU"}</span>
            <b style="font-size:15px">${ptsActive ? `Program Poin ${ptsRate}% Aktif` : "Promo berlaku tanggal 6 Januari 2027"}</b>
          </div>
          <div class="small" style="line-height:1.5;opacity:.94">
            ${ptsActive
              ? `Setiap pembelian waktu main berbayar otomatis dapat <b>${ptsRate}% poin</b> (1 pt = Rp 1). Poin bisa ditukar ke waktu main atau makanan &amp; minuman di bawah.`
              : "Perolehan poin (10% dari pembelian waktu main) dan penukaran poin ke waktu atau F&amp;B akan aktif otomatis mulai <b>6 Januari 2027</b>. Halaman ini sudah disiapkan agar Anda bisa cek saldo &amp; estimasi hadiah sejak sekarang."}
          </div>
        </div>
      </div>
      <div class="mbr-kpis">
        <div class="mbr-kpi poin"><div class="mbr-kpi-ic">${IC.star}</div><div class="mbr-kpi-body"><div class="k">Saldo Poin Anda</div><div class="v">${fmtPts(m.poin)}</div><div class="s">Setara ${fmtMoney(m.poin)} (1 pt = Rp 1)</div></div></div>
        <div class="mbr-kpi time"><div class="mbr-kpi-ic">${IC.clock}</div><div class="mbr-kpi-body"><div class="k">Reward Pembelian Waktu</div><div class="v">${ptsRate}%</div><div class="s">Khusus pembelian waktu berbayar</div></div></div>
        <div class="mbr-kpi saldo"><div class="mbr-kpi-ic">${IC.calendar}</div><div class="mbr-kpi-body"><div class="k">Tanggal Mulai Berlaku</div><div class="v" style="font-size:18px;color:${ptsActive ? "#4ade80" : "#fbbf24"}">6 Jan 2027</div><div class="s">${ptsActive ? "Sudah aktif otomatis" : "Otomatis aktif 00:00 WIB"}</div></div></div>
      </div>
      <div class="mbr-split-2">
        <div class="mbr-subcard">
          <h3>Cara Kerja Poin</h3>
          <ol class="small muted" style="margin:0;padding-left:18px;line-height:1.65">
            <li><b style="color:var(--text)">Beli waktu main</b> (tunai, QRIS, transfer, atau saldo member).</li>
            <li><b style="color:var(--text)">Dapat ${ptsRate}% poin</b> otomatis masuk ke akun member Anda.</li>
            <li><b style="color:var(--text)">Tukar poin</b> kapan saja ke waktu main atau F&amp;B.</li>
          </ol>
          <div class="small muted" style="margin-top:8px">Catatan: Tidak berlaku untuk pembelian F&amp;B, sesi free/bonus, pemakaian sisa waktu, atau penukaran poin.</div>
        </div>
        <div class="mbr-subcard">
          <h3>Contoh Perhitungan (${ptsRate}%)</h3>
          <div class="table-wrap"><table style="margin:0"><thead><tr><th>Beli Waktu</th><th class="num">Dapat Poin</th><th class="num">Nilai</th></tr></thead><tbody>
            ${[10000, 20000, 50000].map(amt => `<tr><td>${fmtMoney(amt)}</td><td class="num" style="color:#fbbf24;font-weight:700">+${fmtPts(exCalc(amt))}</td><td class="num">${fmtMoney(exCalc(amt))}</td></tr>`).join("")}
          </tbody></table></div>
        </div>
      </div>
      <div class="mbr-split-2">
        <div class="mbr-section-card" style="margin-bottom:0">
          <h3 style="margin:0 0 10px">Tukar Poin ke Waktu Main</h3>
          <div class="filters" style="margin-bottom:10px">
            <div style="flex:1;min-width:140px"><label>Jenis Waktu</label><input value="Universal (PS3 / PS4 / PS5) - ${fmtMoney(uniRate)}/jam" disabled></div>
            <div style="min-width:120px"><label>Durasi</label><select id="pt-min">${[30, 60, 120, 180].map(v => `<option value="${v}" ${selMins === v ? "selected" : ""}>${v >= 60 ? (v / 60) + " jam" : v + " mnt"}</option>`).join("")}</select></div>
          </div>
          <div class="small muted" style="margin-bottom:12px">Biaya: <b style="color:#fbbf24;font-family:var(--font-mono)">${fmtPts(timeCost)}</b> &rarr; masuk ke <b>Sisa Waktu Tersimpan</b> (berlaku semua unit).</div>
          <button type="button" class="${ptsActive && m.poin >= timeCost ? "primary" : ""}" id="pt-redeem-time" style="width:100%" ${!ptsActive || MBR_PTS_BUSY || m.poin < timeCost ? "disabled" : ""}>
            ${!ptsActive ? "Belum Berlaku (Mulai 6 Jan 2027)" : (m.poin < timeCost ? `Poin Kurang (butuh ${fmtPts(timeCost)})` : `Tukar ${fmtPts(timeCost)} ke ${selMins} mnt`)}
          </button>
        </div>
        <div class="mbr-section-card" style="margin-bottom:0">
          <h3 style="margin:0 0 10px">Tukar Poin ke Makanan &amp; Minuman</h3>
          <div style="margin-bottom:10px"><label>Antar ke Unit / Ambil di Kasir</label>
            <select id="pt-pc"><option value="">Ambil di Kasir</option>${allUnits.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join("")}</select>
          </div>
          <div class="table-wrap" style="max-height:220px;overflow-y:auto;margin-bottom:10px">
            <table style="margin:0"><tbody>
              ${products.length ? products.map(pr => {
                const q = Number(MBR_PTS_CART[pr.id] || 0);
                return `<tr>
                  <td><b>${esc(pr.nama)}</b><div class="small" style="color:#fbbf24">${fmtPts(pr.harga)}</div></td>
                  <td style="text-align:right;white-space:nowrap">
                    <button type="button" class="small" data-ptd="${pr.id}">-</button>
                    <b style="display:inline-block;min-width:22px;text-align:center">${q}</b>
                    <button type="button" class="small" data-pti="${pr.id}">+</button>
                  </td>
                </tr>`;
              }).join("") : '<tr><td class="small muted">Menu F&amp;B belum tersedia.</td></tr>'}
            </tbody></table>
          </div>
          <div class="small muted" style="margin-bottom:10px">Total penukaran: <b style="color:#fbbf24;font-family:var(--font-mono)">${fmtPts(fnbTotalPts)}</b>${fnbRows.length ? ` (${fnbRows.reduce((a, x) => a + x.qty, 0)} item)` : ""}</div>
          <button type="button" class="${ptsActive && fnbTotalPts > 0 && m.poin >= fnbTotalPts ? "primary" : ""}" id="pt-redeem-fnb" style="width:100%" ${!ptsActive || !fnbRows.length || m.poin < fnbTotalPts ? "disabled" : ""}>
            ${!ptsActive ? "Belum Berlaku (Mulai 6 Jan 2027)" : (!fnbRows.length ? "Pilih Menu F&B Dulu" : (m.poin < fnbTotalPts ? `Poin Kurang (butuh ${fmtPts(fnbTotalPts)})` : `Tukar ${fmtPts(fnbTotalPts)} untuk F&B`))}
          </button>
        </div>
      </div>
      <div class="mbr-section-card">
        <div class="mbr-section-head"><div><h3>Riwayat Poin (${ptsMutasi.length})</h3><p>Catatan perolehan &amp; penukaran poin member</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Jenis</th><th class="num">Poin</th><th>Keterangan</th></tr></thead><tbody>
          ${ptsMutasi.length ? ptsMutasi.map(x => `<tr>
            <td class="small muted">${localStamp(x.created_at)}</td>
            <td><span class="badge">${esc(x.jenis)}</span></td>
            <td class="num" style="color:${Number(x.jumlah) >= 0 ? "var(--green)" : "#fbbf24"};font-weight:700">${Number(x.jumlah) > 0 ? "+" : ""}${fmtPts(x.jumlah)}</td>
            <td class="small">${esc(x.keterangan || "")}</td>
          </tr>`).join("") : '<tr><td colspan="4" class="muted">Belum ada riwayat poin. Promo berlaku tanggal 6 Januari 2027.</td></tr>'}
        </tbody></table></div>
      </div>`;
    if ($("#pt-min")) $("#pt-min").onchange = e => { MBR_DATA.ptsMinutes = +e.target.value; renderMemberBody(); };
    const mkReqId = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    box.querySelectorAll("[data-pti]").forEach(b => b.onclick = () => {
      const pid = b.dataset.pti;
      const pr = products.find(x => String(x.id) === String(pid));
      const cur = Number(MBR_PTS_CART[pid] || 0);
      const maxQ = pr && pr.stok !== null ? Math.min(20, pr.stok) : 20;
      MBR_PTS_CART[pid] = Math.min(maxQ, cur + 1);
      renderMemberBody();
    });
    box.querySelectorAll("[data-ptd]").forEach(b => b.onclick = () => {
      const pid = b.dataset.ptd;
      const next = Math.max(0, Number(MBR_PTS_CART[pid] || 0) - 1);
      if (next <= 0) delete MBR_PTS_CART[pid];
      else MBR_PTS_CART[pid] = next;
      renderMemberBody();
    });
    if ($("#pt-redeem-time")) $("#pt-redeem-time").onclick = async () => {
      if (!ptsActive || MBR_PTS_BUSY) return;
      MBR_PTS_BUSY = true;
      $("#pt-redeem-time").disabled = true;
      try {
        const res = await api("/api/member/points/redeem", { method: "POST", body: JSON.stringify({ target: "time", minutes: selMins, client_req_id: mkReqId() }) });
        toast(`Berhasil tukar ${fmtPts(res.points_used || timeCost)} ke ${selMins} menit sisa waktu!`, "ok", 6000);
        await loadMemberData(false);
      } catch (e) { toast(e.message, "err"); }
      finally { MBR_PTS_BUSY = false; renderMemberBody(); }
    };
    if ($("#pt-redeem-fnb")) $("#pt-redeem-fnb").onclick = async () => {
      if (!ptsActive || !fnbRows.length || MBR_PTS_BUSY) return;
      MBR_PTS_BUSY = true;
      $("#pt-redeem-fnb").disabled = true;
      try {
        const pcIdVal = $("#pt-pc") ? +$("#pt-pc").value || null : null;
        const res = await api("/api/member/points/redeem", {
          method: "POST",
          body: JSON.stringify({ target: "fnb", pc_id: pcIdVal, items: fnbRows.map(x => ({ product_id: x.pr.id, qty: x.qty })), client_req_id: mkReqId() }),
        });
        MBR_PTS_CART = {};
        toast(`Berhasil tukar ${fmtPts(res.points_used || fnbTotalPts)} untuk F&B (${res.order_code || "diproses kasir"})!`, "ok", 6000);
        await loadMemberData(false);
      } catch (e) { toast(e.message, "err"); }
      finally { MBR_PTS_BUSY = false; renderMemberBody(); }
    };
  } else {
    const orders = MBR_DATA.me.orders || [];
    const mutasi = MBR_DATA.me.mutasi || [];
    const myBookings = MBR_DATA.me.bookings || [];
    box.innerHTML = `
      ${myBookings.length ? `<div class="mbr-section-card">
        <div class="mbr-section-head"><div><h3>Booking Saya (${myBookings.length})</h3><p>Reservasi kursi yang terhubung ke akun Anda</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>Kode / Unit</th><th>Jadwal</th><th class="num">DP</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
          ${myBookings.map(b => `<tr>
            <td><b>${esc(b.kode)}</b><div class="small muted">${esc(b.pc_name)}</div></td>
            <td class="small">${localStamp(b.start_at)} · ${b.duration_minutes}m</td>
            <td class="num">${fmtMoney(b.dp_amount)}</td>
            <td><span class="badge">${esc(b.status)}</span></td>
            <td>${b.status === "pending_dp" ? `<button class="qris-btn small" data-mbkpay="${b.dp_amount}" data-mbkc="${esc(b.kode)}">Bayar QRIS DP</button>` : "-"}</td>
          </tr>`).join("")}
        </tbody></table></div>
      </div>` : ""}
      <div class="mbr-section-card">
        <div class="mbr-section-head"><div><h3>Pesanan Saya (${orders.length})</h3><p>Pesanan waktu main &amp; F&amp;B terbaru</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>Kode / Unit</th><th>Detail</th><th class="num">Total</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
          ${orders.length ? orders.map(o => `<tr>
            <td><b>${esc(o.order_code)}</b><div class="small muted">${esc(o.pc_name)} · ${localStamp(o.created_at)}</div></td>
            <td>${esc(o.order_type.toUpperCase())} ${o.minutes ? o.minutes + "m" : ""} (${esc(o.pay_method)})</td>
            <td class="num">${fmtMoney(o.total_amount)}${o.unique_code ? `<div class="small muted">unik +${o.unique_code}</div>` : ""}</td>
            <td><span class="badge">${esc(o.status)}</span></td>
            <td>${o.status === "pending" ? `${o.pay_method === "qris_unik" ? `<button class="qris-btn small" data-mqpay="${o.total_amount}" data-mqc="${esc(o.order_code)}">QRIS</button> ` : ""}<button class="danger small" data-mcan="${o.id}">Batal</button>` : (o.invoice_url ? `<a href="${esc(o.invoice_url)}" target="_blank" rel="noopener noreferrer"><button type="button" class="small">Struk</button></a>` : "-")}</td>
          </tr>`).join("") : '<tr><td colspan="5" class="muted">Belum ada pesanan.</td></tr>'}
        </tbody></table></div>
      </div>
      <div class="mbr-section-card">
        <div class="mbr-section-head"><div><h3>Mutasi Waktu &amp; Saldo</h3><p>Riwayat perubahan sisa waktu, saldo, dan poin</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Jenis</th><th class="num">Jumlah</th><th>Keterangan</th></tr></thead><tbody>
          ${mutasi.length ? mutasi.map(x => `<tr>
            <td class="small muted">${localStamp(x.created_at)}</td>
            <td><span class="badge">${esc(x.jenis)}</span></td>
            <td class="num">${String(x.jenis || "").toLowerCase().includes("poin") ? (Number(x.jumlah) > 0 ? "+" : "") + fmtPts(x.jumlah) : (String(x.jenis || "").toLowerCase().includes("waktu") ? x.jumlah + " mnt" : fmtMoney(x.jumlah))}</td>
            <td class="small">${esc(x.keterangan || "")}</td>
          </tr>`).join("") : '<tr><td colspan="4" class="muted">Belum ada mutasi.</td></tr>'}
        </tbody></table></div>
      </div>`;
    box.querySelectorAll("[data-mbkpay]").forEach(b => b.onclick = () => openQrisModal(+b.dataset.mbkpay, `DP Booking ${b.dataset.mbkc}`));
    box.querySelectorAll("[data-mqpay]").forEach(b => b.onclick = () => openQrisModal(+b.dataset.mqpay, `Order ${b.dataset.mqc}`));
    box.querySelectorAll("[data-mcan]").forEach(b => b.onclick = async () => {
      if (!(await uiConfirm("Batalkan pesanan pending ini?", { title: "Batalkan Pesanan", danger: true, okText: "Ya, Batalkan" }))) return;
      try { await api(`/api/member/orders/${b.dataset.mcan}/cancel`, { method: "POST" }); toast("Pesanan dibatalkan", "ok"); loadMemberData(false); }
      catch (e) { toast(e.message, "err"); }
    });
  }
  if (savedMemCard && savedMemCard.parentNode !== box) box.appendChild(savedMemCard);
}

/* =====================================================================
   CASHIER QR MEMBER SCANNER & QUICK START
   ===================================================================== */
window.openMemberQrScanModal = function (preselectPcId) {
  let camStream = null, scanTimer = null;
  const stopCam = () => {
    if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
    if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; }
  };
  const d = document.createElement("div");
  d.className = "back";
  d.innerHTML = `<div class="modal" style="max-width:540px">
    <h2>Scan QR Member<button class="close" id="mq-close">×</button></h2>
    <p class="small muted">Scan dengan scanner USB, kamera perangkat, atau ketik kode <b>MBR-XXXXXX</b> / nomor WhatsApp.</p>
    <div class="filters">
      <div style="flex:1"><input id="mq-code" placeholder="MBR-XXXXXX atau 0812xxx" autofocus></div>
      <button type="button" class="primary" id="mq-find">Cari</button>
      <button type="button" id="mq-cam">Kamera</button>
    </div>
    <video id="mq-video" class="cam-box" hidden playsinline muted></video>
    <div id="mq-res"></div>
  </div>`;
  const closeAll = () => { stopCam(); d.remove(); };
  d.onclick = e => { if (e.target === d) closeAll(); };
  document.body.appendChild(d);
  $("#mq-close").onclick = closeAll;

  const lookup = async code => {
    const q = (code || "").trim();
    if (!q) return;
    $("#mq-res").innerHTML = `<p class="muted small">Mencari…</p>`;
    try {
      const r = await api(`/api/members/lookup?code=${encodeURIComponent(q)}`);
      const m = r.member;
      const avail = Array.from(S.pcs.values()).filter(u => !u.session && u.status !== "offline");
      const tiers = S.tiers.filter(t => t.is_active);
      $("#mq-res").innerHTML = `
        <div class="member-card" style="padding:14px;margin:10px 0">
          <div>
            <b style="font-size:17px">${esc(m.nama)}</b> <span class="badge available">${esc(m.tier)}${m.discount_pct ? " -" + m.discount_pct + "%" : ""}</span>
            <div class="small muted">${esc(m.kode)} · ${isOwnerRole() ? esc(m.hp || "-") : (m.has_wa ? "WA aktif" : "-")} · Poin ${Number(m.poin || 0).toLocaleString("id-ID")} pt</div>
            <div style="margin-top:6px;display:flex;gap:14px;flex-wrap:wrap">
              <span>Sisa Waktu: <b style="color:var(--neon-blue)">${m.saved_minutes} mnt</b></span>
              <span>Saldo: <b style="color:var(--green)">${fmtMoney(m.saldo)}</b></span>
            </div>
          </div>
        </div>
        ${avail.length ? `
          <div class="filters">
            <div><label>Pilih Unit</label><select id="mq-pc">${avail.map(u => `<option value="${u.id}" ${preselectPcId === u.id ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select></div>
            <div><label>Tarif</label><select id="mq-tier">${tiers.map(t => `<option value="${t.id}">${esc(t.tier_name)} (${fmtMoney(t.price_per_hour)}/j)</option>`).join("")}</select></div>
            <div><label>Menit</label><input id="mq-min" type="number" min="1" value="${m.saved_minutes > 0 ? Math.min(60, m.saved_minutes) : 60}" style="width:90px"></div>
            <div><label>Bayar</label><select id="mq-pay">
              ${m.saved_minutes > 0 ? `<option value="saved_minutes">Sisa Waktu (${m.saved_minutes} mnt)</option>` : ""}
              ${m.saldo > 0 ? `<option value="saldo">Saldo (${fmtMoney(m.saldo)})</option>` : ""}
              <option value="tunai">Tunai</option>
              <option value="qris">QRIS</option>
            </select></div>
          </div>
          <button type="button" class="primary" id="mq-start" style="width:100%">Mulai Sesi Pakai Member</button>
        ` : '<div class="warnbox">Tidak ada unit kosong yang online saat ini.</div>'}`;
      const stBtn = $("#mq-start");
      if (stBtn) stBtn.onclick = async () => {
        const pcId = +$("#mq-pc").value, mins = +$("#mq-min").value || 60, pay = $("#mq-pay").value;
        const body = pay === "saved_minutes"
          ? { tier_id: +$("#mq-tier").value || null, minutes: 0, use_saved_minutes: mins, member_id: m.id, pay_method: "saved_minutes", note: `QR Member ${m.kode}` }
          : { tier_id: +$("#mq-tier").value || null, minutes: mins, member_id: m.id, pay_method: pay, note: `QR Member ${m.kode}` };
        try {
          const sr = await api(`/api/pcs/${pcId}/sessions`, { method: "POST", body: JSON.stringify(body) });
          toast(`Sesi member ${m.nama} dimulai! (${fmtMoney(sr.transaction.amount_paid)})`, "ok", 6000);
          refreshToday(); loadShift(); closeAll();
        } catch (e) { toast(e.message, "err"); }
      };
    } catch (e) {
      $("#mq-res").innerHTML = `<div class="err">${esc(e.message)}</div>`;
    }
  };
  $("#mq-find").onclick = () => lookup($("#mq-code").value);
  $("#mq-code").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); lookup($("#mq-code").value); } });
  $("#mq-cam").onclick = async () => {
    const video = $("#mq-video");
    try {
      stopCam();
      camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } } });
      video.srcObject = camStream; video.hidden = false; await video.play();
      scanTimer = setInterval(async () => {
        if (video.readyState < 2) return;
        const val = await decodeQrFromImageSource(video);
        if (val) {
          $("#mq-code").value = val;
          stopCam(); video.hidden = true;
          lookup(val);
        }
      }, 320);
    } catch (e) {
      toast("Kamera gagal diakses: " + e.message, "err");
    }
  };
};

window.showInvoiceToast = function (msg, url) {
  const wrap = $("#toasts") || document.body;
  const el = document.createElement("div");
  el.className = "toast ok";
  el.style.cssText = "display:flex;flex-direction:column;gap:8px;max-width:360px";
  const waText = encodeURIComponent(`${msg}\nUnduh struk digital:\n${url}`);
  el.innerHTML = `<div><b>${esc(msg)}</b></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      <a href="${esc(url)}" target="_blank" rel="noopener"><button type="button" class="small primary">Buka Struk</button></a>
      <a href="https://wa.me/?text=${waText}" target="_blank" rel="noopener"><button type="button" class="small">Kirim WA</button></a>
      <button type="button" class="small ghost" id="_icp">Salin Link</button>
    </div>`;
  el.querySelector("#_icp").onclick = () => {
    navigator.clipboard && navigator.clipboard.writeText(url);
    toast("Link struk disalin!", "ok", 2000);
  };
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 12000);
};

window.openMoveUnitModal = async function (fromPc) {
  const avail = Array.from(S.pcs.values()).filter(u => u.id !== fromPc.id && !u.session && u.status !== "offline");
  if (!avail.length) return toast("Tidak ada unit kosong untuk tujuan pindah.", "err");
  const d = document.createElement("div");
  d.className = "back";
  d.innerHTML = `<div class="modal" style="max-width:460px">
    <h2>Pindah Unit - ${esc(fromPc.name)}<button class="close" id="mv-c">×</button></h2>
    <label for="mv-to">Pindah ke Unit Kosong</label>
    <select id="mv-to">${avail.map(u => `<option value="${u.id}">${esc(u.name)} (${esc((u.console_model || u.device_type || "ps").toUpperCase())})</option>`).join("")}</select>
    <label style="display:flex;gap:8px;align-items:center;margin:14px 0 6px;color:var(--text);cursor:pointer">
      <input type="checkbox" id="mv-conv" checked style="width:auto;min-height:auto">
      <span><b>Otomatis konversi sisa waktu sesuai tarif PS</b></span>
    </label>
    <div id="mv-prev" class="warnbox" style="margin:10px 0">Menghitung estimasi konversi…</div>
    <div class="actions">
      <button type="button" class="primary" id="mv-go" style="flex:1">Konfirmasi Pindah Unit</button>
      <button type="button" id="mv-cancel">Batal</button>
    </div>
  </div>`;
  const close = () => d.remove();
  d.onclick = e => { if (e.target === d) close(); };
  document.body.appendChild(d);
  $("#mv-c").onclick = $("#mv-cancel").onclick = close;

  let loadedPrev = null;
  const drawPrev = () => {
    const pv = $("#mv-prev");
    if (!pv || !loadedPrev) return;
    const conv = $("#mv-conv").checked;
    const oldMin = (loadedPrev.old_remaining_seconds / 60).toFixed(1);
    const newMin = (loadedPrev.new_remaining_seconds / 60).toFixed(1);
    if (conv) {
      pv.innerHTML = `<b>${esc(loadedPrev.from_tier)}</b> (Rp${Number(loadedPrev.rate_from).toLocaleString("id-ID")}/jam): <b>${oldMin} mnt</b> (nilai <b>${fmtMoney(loadedPrev.preserved_value_rp)}</b>)<br>
        → <b>${esc(loadedPrev.to_tier)}</b> (Rp${Number(loadedPrev.rate_to).toLocaleString("id-ID")}/jam): <b>${newMin} mnt</b><br>
        <span class="small muted">Rumus presisi: sisa detik × (tarif asal ÷ tarif tujuan), tanpa pembulatan ke atas.</span>`;
    } else {
      pv.innerHTML = `Konversi dimatikan: sisa waktu tetap <b>${oldMin} mnt</b> di <b>${esc(loadedPrev.to_name)}</b> (${esc(loadedPrev.to_tier)}).`;
    }
  };
  let first = true;
  const fetchPrev = async () => {
    try {
      loadedPrev = await api(`/api/sessions/${fromPc.id}/move-preview?to_pc_id=${encodeURIComponent($("#mv-to").value)}`);
      if (first) { $("#mv-conv").checked = loadedPrev.default_auto_convert !== false; first = false; }
      drawPrev();
    } catch (e) { $("#mv-prev").textContent = e.message; }
  };
  $("#mv-to").onchange = fetchPrev;
  $("#mv-conv").onchange = drawPrev;
  await fetchPrev();

  $("#mv-go").onclick = async () => {
    $("#mv-go").disabled = true;
    try {
      const r = await api(`/api/sessions/${fromPc.id}/move`, {
        method: "POST",
        body: JSON.stringify({ to_pc_id: +$("#mv-to").value, convert_time: $("#mv-conv").checked }),
      });
      toast(`Pindah ke ${r.to_name}: ${(r.new_remaining_seconds / 60).toFixed(1)} mnt (${r.auto_converted ? "dikonversi otomatis" : "tetap"})`, "ok", 6000);
      if (typeof loadPcs === "function") await loadPcs();
      close();
      closeDialog();
    } catch (e) {
      toast(e.message, "err");
      $("#mv-go").disabled = false;
    }
  };
};

/* =====================================================================
   OWNER STUDIO (Laporan Per Kasir, Staf, Cabang, Brand/Logo, Fonnte WA)
   ===================================================================== */
let OWN_SUB = "cashiers";
window.loadOwnerTab = async function () {
  const el = $("#tab-owner");
  if (!el || !isOwnerRole()) return;
  el.innerHTML = `<div class="subtabs">
    <button class="${OWN_SUB === "cashiers" ? "active" : ""}" data-osub="cashiers">Laporan Per Kasir</button>
    <button class="${OWN_SUB === "shifts" ? "active" : ""}" data-osub="shifts">Shift &amp; Serah Terima</button>
    <button class="${OWN_SUB === "staff" ? "active" : ""}" data-osub="staff">Buat Akun Kasir / Staf</button>
    <button class="${OWN_SUB === "branches" ? "active" : ""}" data-osub="branches">Cabang</button>
    <button class="${OWN_SUB === "brand" ? "active" : ""}" data-osub="brand">Brand &amp; Logo</button>
    <button class="${OWN_SUB === "fonnte" ? "active" : ""}" data-osub="fonnte">WhatsApp (Fonnte)</button>
  </div><div id="own-body">Memuat…</div>`;
  el.querySelectorAll("[data-osub]").forEach(b => b.onclick = () => { OWN_SUB = b.dataset.osub; window.loadOwnerTab(); });
  const body = $("#own-body");
  const curSub = OWN_SUB;

  if (OWN_SUB === "cashiers") {
    const today = new Date().toISOString().slice(0, 10);
    const load = async (f, t) => {
      const q = new URLSearchParams();
      if (f) q.set("from_date", f);
      if (t) q.set("to_date", t);
      const r = await api("/api/platform/cashier-report" + (q.toString() ? "?" + q.toString() : ""));
      const out = $("#cr-out");
      if (!out || OWN_SUB !== "cashiers") return;
      out.innerHTML = `
        <div class="stats">
          <div class="stat"><div class="k">Total Omzet Semua Kasir</div><div class="v">${fmtMoney(r.totals.grand_total)}</div></div>
          <div class="stat"><div class="k">Total Sewa</div><div class="v">${fmtMoney(r.totals.sewa_total)}</div></div>
          <div class="stat"><div class="k">Total F&B</div><div class="v">${fmtMoney(r.totals.fnb_total)}</div></div>
          <div class="stat"><div class="k">Pengeluaran</div><div class="v">${fmtMoney(r.totals.pengeluaran)}</div></div>
        </div>
        <table><thead><tr><th>Kasir</th><th class="num">Sewa</th><th class="num">F&B</th><th class="num">Tunai</th><th class="num">QRIS</th><th class="num">Transfer/Saldo</th><th class="num">Selisih Shift</th><th class="num">Risk</th><th class="num">Total Masuk</th></tr></thead><tbody>
          ${r.cashiers.length ? r.cashiers.map(c => `<tr>
            <td><b>${esc(c.cashier)}</b><div class="small muted">${c.sewa_count} sesi · ${c.fnb_count} F&B · ${c.void_count} void · ${c.shift_count} shift</div></td>
            <td class="num">${fmtMoney(c.sewa_total)}</td>
            <td class="num">${fmtMoney(c.fnb_total)}</td>
            <td class="num">${fmtMoney(c.tunai)}</td>
            <td class="num">${fmtMoney(c.qris)}</td>
            <td class="num">${fmtMoney((c.transfer || 0) + (c.saldo || 0))}</td>
            <td class="num ${c.selisih_total < 0 ? "selisih-neg" : c.selisih_total > 0 ? "selisih-pos" : ""}">${fmtMoney(c.selisih_total)}</td>
            <td class="num ${c.risk_score >= 50 ? "risk-high" : c.risk_score >= 20 ? "risk-med" : "risk-low"}">${c.risk_score}</td>
            <td class="num"><b>${fmtMoney(c.grand_total)}</b></td>
          </tr>`).join("") : '<tr><td colspan="9" class="muted">Belum ada transaksi pada rentang tanggal ini.</td></tr>'}
        </tbody></table>`;
    };
    body.innerHTML = `<h3 style="margin-top:0">Laporan Pemasukan Per Kasir</h3>
      <div class="filters">
        <div><label>Dari Tanggal</label><input id="cr-from" type="date" value=""></div>
        <div><label>Sampai Tanggal</label><input id="cr-to" type="date" value=""></div>
        <button class="primary" id="cr-go">Tampilkan</button>
        <button type="button" id="cr-today">Hari Ini</button>
        <button type="button" id="cr-all">Semua Waktu</button>
      </div><div id="cr-out">Memuat…</div>`;
    $("#cr-go").onclick = () => load($("#cr-from").value, $("#cr-to").value);
    $("#cr-today").onclick = () => { $("#cr-from").value = today; $("#cr-to").value = today; load(today, today); };
    $("#cr-all").onclick = () => { $("#cr-from").value = ""; $("#cr-to").value = ""; load("", ""); };
    await load("", "");
  } else if (OWN_SUB === "shifts") {
    const r = await api("/api/shifts");
    if (OWN_SUB !== curSub || !body.isConnected) return;
    const cfg = r.config || { float_standar: null, cash_no_shift_policy: "require_shift", shift_kas_fisik_window_min: 120 };
    const list = r.shifts || [];
    const stBadge = s => {
      const hs = String(s.handover_status || "");
      if (s.status === "buka") return '<span class="badge available">AKTIF</span>';
      if (hs === "joint_handover") return '<span class="badge available">HITUNG BERSAMA</span>';
      if (hs === "auto_clockout_uncounted") return '<span class="badge warn">BELUM DIHITUNG</span>';
      if (hs === "post_counted") return '<span class="badge">SUSULAN</span>';
      return '<span class="badge">NORMAL</span>';
    };
    body.innerHTML = `<h3 style="margin-top:0">Pengaturan Shift &amp; Serah Terima Kas</h3>
      <div class="shift-note" style="margin-top:0">
        💡 Tidak ada angka default wajib untuk uang kembalian laci. Kalau dikosongkan, sistem hanya memberi saran lembut kepada kasir: <b>disarankan minimal Rp 200.000 (uang receh/kembalian) atau lebih</b>.
      </div>
      <div class="filters" style="align-items:flex-end">
        <div style="flex:1 1 220px"><label>Target Uang Kembalian Laci (opsional)</label><input id="sc-float" type="number" min="0" inputmode="numeric" value="${cfg.float_standar != null ? cfg.float_standar : ""}" placeholder="Kosong = tanpa target wajib"></div>
        <div style="flex:1 1 220px"><label>Saat Shift Belum Dibuka</label><select id="sc-pol">
          <option value="require_shift" ${cfg.cash_no_shift_policy !== "warn_only" ? "selected" : ""}>Tolak bayar tunai (wajib buka shift)</option>
          <option value="warn_only" ${cfg.cash_no_shift_policy === "warn_only" ? "selected" : ""}>Izinkan bayar tunai (tidak disarankan)</option>
        </select></div>
        <div style="flex:0 1 180px"><label>Batas Isi Fisik Susulan (mnt)</label><input id="sc-win" type="number" min="15" max="1440" value="${cfg.shift_kas_fisik_window_min || 120}"></div>
        <button type="button" class="primary" id="sc-save">Simpan Aturan</button>
      </div>
      <hr>
      <h3>Riwayat Rantai Serah Terima Shift (${list.length})</h3>
      <div class="table-wrap"><table><thead><tr><th>Shift</th><th>Dari &rarr; Ke</th><th>Status</th><th class="num">Awal</th><th class="num">Seharusnya</th><th class="num">Fisik</th><th class="num">Selisih</th><th class="num">Ditinggal</th><th class="num">Setoran</th><th>Aksi</th></tr></thead><tbody>
        ${list.length ? list.map(s => `<tr>
          <td><b>#${s.id}</b>${s.prev_shift_id ? `<div class="small muted">dari #${s.prev_shift_id}</div>` : ""}<div class="small muted">${localStamp(s.opened_at)}</div></td>
          <td><b>${esc(s.opened_by_username || s.closed_by || "-")}</b>${s.handover_to ? `<div class="small muted">&rarr; @${esc(s.handover_to)}</div>` : ""}${s.kas_awal_note ? `<div class="small muted">${esc(s.kas_awal_note)}</div>` : ""}</td>
          <td>${stBadge(s)}</td>
          <td class="num">${fmtMoney(s.kas_awal || 0)}</td>
          <td class="num">${s.kas_seharusnya != null ? fmtMoney(s.kas_seharusnya) : "-"}</td>
          <td class="num">${s.kas_fisik != null ? fmtMoney(s.kas_fisik) : '<span class="muted">-</span>'}</td>
          <td class="num ${Number(s.selisih || 0) < 0 ? "selisih-neg" : Number(s.selisih || 0) > 0 ? "selisih-pos" : ""}">${s.selisih != null ? fmtMoney(s.selisih) : "-"}</td>
          <td class="num">${s.kas_ditinggal != null ? fmtMoney(s.kas_ditinggal) : "-"}</td>
          <td class="num">${s.setoran != null ? fmtMoney(s.setoran) : "-"}</td>
          <td>${s.status === "tutup" && s.kas_fisik == null ? `<button type="button" class="small primary" data-skf="${s.id}">Isi Fisik</button>` : "-"}</td>
        </tr>`).join("") : '<tr><td colspan="10" class="muted">Belum ada riwayat shift.</td></tr>'}
      </tbody></table></div>`;
    $("#sc-save").onclick = async () => {
      try {
        const fv = $("#sc-float").value.trim();
        await api("/api/shifts/config", { method: "PUT", body: JSON.stringify({
          float_standar: fv === "" ? null : Math.floor(+fv),
          cash_no_shift_policy: $("#sc-pol").value,
          shift_kas_fisik_window_min: Math.max(15, Math.min(1440, Math.floor(+$("#sc-win").value || 120))),
        }) });
        toast("Aturan shift & serah terima disimpan", "ok");
        if (typeof loadShift === "function") loadShift();
        window.loadOwnerTab();
      } catch (e) { toast(e.message, "err"); }
    };
    body.querySelectorAll("[data-skf]").forEach(b => {
      b.onclick = () => {
        const row = list.find(x => String(x.id) === String(b.dataset.skf));
        if (row && window.openShiftKasFisikModal) {
          window.openShiftKasFisikModal(row, () => { window.loadOwnerTab(); });
        }
      };
    });
  } else if (OWN_SUB === "staff") {
    const [stRes, brRes] = await Promise.all([api("/api/platform/staff"), api("/api/platform/branches")]);
    if (OWN_SUB !== curSub || !body.isConnected) return;
    const brs = brRes.branches || [];
    const brMap = Object.fromEntries(brs.map(b => [b.id, b.nama]));
    body.innerHTML = `<h3 style="margin-top:0">Kelola Akun Kasir, Supervisor & Teknisi</h3>
      <div class="filters">
        <div><label>Username</label><input id="sf-u" placeholder="kasir1"></div>
        <div><label>Password</label><input id="sf-p" type="password" placeholder="Min 6 kar"></div>
        <div><label>Nama Lengkap</label><input id="sf-n" placeholder="Budi"></div>
        <div><label>WhatsApp</label><input id="sf-w" placeholder="08xxx"></div>
        <div><label>Peran</label><select id="sf-r"><option value="cashier">Kasir</option><option value="supervisor">Supervisor</option><option value="teknisi">Teknisi</option></select></div>
        <div><label>Cabang</label><select id="sf-b"><option value="">Semua/Utama</option>${brs.map(b => `<option value="${b.id}">${esc(b.nama)}</option>`).join("")}</select></div>
        <button class="primary" id="sf-add">Buat Akun</button>
      </div>
      <table><thead><tr><th>Akun</th><th>Peran</th><th>Cabang</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
        ${stRes.staff.length ? stRes.staff.map(u => `<tr>
          <td><b>${esc(u.username)}</b><div class="small muted">${esc(u.full_name || "-")} · ${esc(u.whatsapp || "-")}</div></td>
          <td><span class="role-tag">${esc(u.role)}</span></td>
          <td>${esc(u.branch_id ? (brMap[u.branch_id] || "#" + u.branch_id) : "Pusat")}</td>
          <td><span class="toggle-pill ${u.is_active ? "on" : "off"}">${u.is_active ? "Aktif" : "Nonaktif"}</span></td>
          <td>${u.id !== S.user.id && !["owner", "admin"].includes(u.role) ? `<button class="small" data-stog="${u.id}" data-sact="${u.is_active ? 0 : 1}">${u.is_active ? "Nonaktifkan" : "Aktifkan"}</button> <button class="small" data-spw="${u.id}">Reset PW</button>` : "-"}</td>
        </tr>`).join("") : '<tr><td colspan="5" class="muted">Belum ada akun kasir / staf. Isi form di atas lalu klik Buat Akun.</td></tr>'}
      </tbody></table>`;
    $("#sf-add").onclick = async () => {
      try {
        await api("/api/platform/staff", { method: "POST", body: JSON.stringify({
          username: $("#sf-u").value.trim(), password: $("#sf-p").value,
          full_name: $("#sf-n").value.trim() || null, whatsapp: $("#sf-w").value.trim() || null,
          role: $("#sf-r").value, branch_id: $("#sf-b").value ? +$("#sf-b").value : null,
        }) });
        toast("Akun staf berhasil dibuat", "ok"); window.loadOwnerTab();
      } catch (e) { toast(e.message, "err"); }
    };
    body.querySelectorAll("[data-stog]").forEach(b => b.onclick = async () => {
      await api(`/api/platform/staff/${b.dataset.stog}`, { method: "PATCH", body: JSON.stringify({ is_active: b.dataset.sact === "1" }) });
      toast("Status staf diperbarui", "ok"); window.loadOwnerTab();
    });
    body.querySelectorAll("[data-spw]").forEach(b => b.onclick = async () => {
      const pw = await uiPrompt("Password baru (minimal 6 karakter):", "", { title: "Reset Password Staf", inputType: "password", minLength: 6, okText: "Reset Password", required: true }); if (!pw || pw.length < 6) return;
      try { await api(`/api/platform/staff/${b.dataset.spw}`, { method: "PATCH", body: JSON.stringify({ new_password: pw }) }); toast("Password berhasil direset", "ok"); }
      catch (e) { toast(e.message, "err"); }
    });
  } else if (OWN_SUB === "branches") {
    const r = await api("/api/platform/branches");
    body.innerHTML = `<h3 style="margin-top:0">Cabang Rental (${r.branches.length})</h3>
      <div class="filters">
        <div><label>Kode</label><input id="br-k" placeholder="CAB2" style="width:100px"></div>
        <div><label>Nama Cabang</label><input id="br-n" placeholder="Premium Gaming Barat"></div>
        <div><label>Alamat</label><input id="br-a" placeholder="Jl. ..."></div>
        <div><label>WhatsApp</label><input id="br-w" placeholder="08xxx"></div>
        <button class="primary" id="br-add">Tambah Cabang</button>
      </div>
      <table><thead><tr><th>Kode / Nama</th><th>Alamat & WA</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
        ${r.branches.map(br => `<tr>
          <td><b>${esc(br.kode)}</b> - ${esc(br.nama)}</td>
          <td class="small muted">${esc(br.alamat || "-")} · ${esc(br.whatsapp || "-")}</td>
          <td><span class="toggle-pill ${br.is_active ? "on" : "off"}">${br.is_active ? "Aktif" : "Tutup"}</span></td>
          <td><button class="small" data-btog="${br.id}" data-bact="${br.is_active ? 0 : 1}">${br.is_active ? "Tutup" : "Buka"}</button> <button class="danger small" data-bdel="${br.id}">Hapus</button></td>
        </tr>`).join("")}
      </tbody></table>`;
    $("#br-add").onclick = async () => {
      try {
        await api("/api/platform/branches", { method: "POST", body: JSON.stringify({
          kode: $("#br-k").value, nama: $("#br-n").value, alamat: $("#br-a").value || null, whatsapp: $("#br-w").value || null,
        }) });
        toast("Cabang ditambahkan", "ok"); window.loadOwnerTab();
      } catch (e) { toast(e.message, "err"); }
    };
    body.querySelectorAll("[data-btog]").forEach(b => b.onclick = async () => {
      await api(`/api/platform/branches/${b.dataset.btog}`, { method: "PATCH", body: JSON.stringify({ is_active: b.dataset.bact === "1" }) });
      window.loadOwnerTab();
    });
    body.querySelectorAll("[data-bdel]").forEach(b => b.onclick = async () => {
      if (!(await uiConfirm("Hapus cabang ini?", { title: "Hapus Cabang", danger: true, okText: "Hapus" }))) return;
      try { await api(`/api/platform/branches/${b.dataset.bdel}`, { method: "DELETE" }); window.loadOwnerTab(); }
      catch (e) { toast(e.message, "err"); }
    });
  } else if (OWN_SUB === "brand") {
    const b = await api("/api/platform/branding");
    body.innerHTML = `<h3 style="margin-top:0">Custom Nama Brand, Logo & Warna Tema</h3>
      <div style="display:flex;gap:16px;align-items:center;margin-bottom:14px;flex-wrap:wrap">
        <img id="br-logo-prev" class="logo-prev" src="${esc(brandLogoSrc(b.logo_url))}" alt="Preview logo toko" data-fb="/static/logo.webp">
        <div>
          <label style="margin-top:0">Upload Logo Baru (PNG/JPG/WebP, maks 2 MB)</label>
          <input id="br-logo-file" type="file" accept="image/png,image/jpeg,image/webp">
        </div>
      </div>
      <div class="filters">
        <div><label>Nama Rental</label><input id="bd-name" value="${esc(b.cafe_name)}"></div>
        <div><label>Tagline</label><input id="bd-tag" value="${esc(b.tagline)}"></div>
        <div><label>Warna Utama (Neon)</label><input id="bd-c1" type="color" value="${esc(b.primary_color || "#00d4ff")}" style="width:70px;height:38px;padding:2px"></div>
        <div><label>Warna Aksen (Neon)</label><input id="bd-c2" type="color" value="${esc(b.accent_color || "#ff1fb3")}" style="width:70px;height:38px;padding:2px"></div>
      </div>
      <div class="filters">
        <div style="flex:1;min-width:200px"><label>Alamat Toko</label><input id="bd-addr" value="${esc(b.cafe_address || "")}" style="width:100%"></div>
        <div style="min-width:160px"><label>No. WA / Telp Toko</label><input id="bd-tel" value="${esc(b.cafe_phone || "")}" style="width:100%"></div>
        <div style="flex:1;min-width:220px"><label>URL Publik Vercel / Tunnel</label><input id="bd-pub" value="${esc(b.public_url || "")}" placeholder="https://..." style="width:100%"></div>
        <button class="primary" id="bd-save">Simpan Brand & Tema</button>
      </div>`;
    $("#br-logo-file").onchange = e => {
      const f = e.target.files[0]; if (!f) return;
      const fr = new FileReader();
      fr.onload = async () => {
        try {
          const r = await api("/api/platform/logo", { method: "POST", body: JSON.stringify({ data_url: fr.result }) });
          $("#br-logo-prev").src = brandLogoSrc(r.logo_url);
          await loadPublicBranding();
          toast("Logo baru tersimpan!", "ok");
        } catch (err) { toast(err.message, "err"); }
      };
      fr.readAsDataURL(f);
    };
    $("#bd-save").onclick = async () => {
      try {
        const res = await api("/api/platform/branding", { method: "PUT", body: JSON.stringify({
          cafe_name: $("#bd-name").value.trim(), tagline: $("#bd-tag").value.trim(),
          primary_color: $("#bd-c1").value, accent_color: $("#bd-c2").value,
          cafe_address: $("#bd-addr").value, cafe_phone: $("#bd-tel").value,
          public_url: $("#bd-pub").value.trim(),
        }) });
        applyBrand(res); toast("Brand & tema disimpan! Muat ulang untuk semua header.", "ok");
      } catch (e) { toast(e.message, "err"); }
    };
  } else {
    const [ws, tplRes] = await Promise.all([
      api("/api/wa/status"),
      api("/api/wa/templates").catch(() => ({ templates: [] })),
    ]);
    if (OWN_SUB !== curSub || !body.isConnected) return;
    const kr = ws.kirimi || {};
    const fn = ws.fonnte || {};
    const missing = Array.isArray(ws.missing) ? ws.missing : [];
    const tpls = Array.isArray(tplRes.templates) ? tplRes.templates : [];
    const logs = Array.isArray(ws.recent_logs) ? ws.recent_logs : [];
    const orderStr = Array.isArray(ws.provider_order) ? ws.provider_order.join(",") : "fonnte";
    const localSender = String(ws.sender_phone || "6282366644402").replace(/^62/, "0");
    const krBadge = kr.reason === "disabled_paid_only" ? '<span class="toggle-pill off">NONAKTIF (BERBAYAR)</span>' : (kr.ready ? '<span class="toggle-pill on">SIAP</span>' : '<span class="toggle-pill off">BELUM AKTIF</span>');
    const fnBadge = fn.ready ? '<span class="toggle-pill on">SIAP</span>' : fn.configured ? '<span class="toggle-pill off">DISCONNECT</span>' : '<span class="toggle-pill off">BELUM DISET</span>';
    body.innerHTML = `<h3 style="margin-top:0">WhatsApp Gateway (Fonnte Aktif · Tanpa Auto-Reply)</h3>
      <p class="small muted">Mode aktif: <b>Fonnte-Only</b> (Kirimi dilewati karena berbayar). 3 tugas utama otomatis: <b>(1) Ucapan terima kasih daftar member</b>, <b>(2) Panggil nama &amp; username otomatis</b>, dan <b>(3) Kirim link struk digital</b>. Tidak ada auto-reply.</p>
      <div class="stats" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">
        <div class="stat">
          <div class="k" style="display:flex;justify-content:space-between;align-items:center"><span>1. Fonnte.com (Aktif)</span>${fnBadge}</div>
          <div class="v" style="font-size:18px">${esc(fn.device || localSender)}</div>
          <div class="small muted" style="margin-top:6px;line-height:1.5">
            Paket: <b>${esc(fn.package || "Free")}</b> | Sisa Kuota: <b>${fn.quota_remaining == null ? "Unlimited" : Number(fn.quota_remaining).toLocaleString("id-ID")}</b> | Terkirim: ${Number(fn.messages_sent || 0)}<br>
            Status Device: <b>${esc(fn.device_status || "disconnect")}</b> | Exp: ${esc(fn.expired || "-")}<br>
            Attachment: <b>${fn.attachment_supported ? "Ya" : "Tidak (teks + link saja)"}</b> | Auto-Reply: <b>OFF</b><br>
            Token: Device ${fn.device_token_masked ? "terpasang" : "kosong"} | Akun ${fn.account_token_masked ? "terpasang" : "kosong"}
          </div>
        </div>
        <div class="stat">
          <div class="k" style="display:flex;justify-content:space-between;align-items:center"><span>2. Kirimi.id (Opsional)</span>${krBadge}</div>
          <div class="v" style="font-size:18px">${esc(kr.user_code || "Belum diset")}</div>
          <div class="small muted" style="margin-top:6px;line-height:1.5">
            Status: <code>${esc(kr.reason || "disabled_paid_only")}</code><br>
            Tidak ada free tier / trial (paket Lite mulai Rp29.000/bln).<br>
            Dinonaktifkan otomatis saat urutan provider diset ke <b>Fonnte saja</b>.
          </div>
        </div>
      </div>
      ${missing.length ? `<div style="border:1px solid rgba(255,179,0,.45);background:rgba(255,179,0,.08);padding:12px 14px;border-radius:10px;margin:12px 0">
        <b>Checklist yang Belum Terhubung:</b>
        <ul style="margin:6px 0 0 18px;padding:0;line-height:1.55">${missing.map(m => `<li class="small">${esc(m)}</li>`).join("")}</ul>
      </div>` : ""}
      <div style="border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:12px 14px;margin:12px 0">
        <h4 style="margin:0 0 10px">Pengaturan Routing &amp; Kredensial</h4>
        <div class="filters" style="margin-bottom:8px">
          <label style="display:flex;gap:8px;align-items:center;margin:0"><input id="wa-en" type="checkbox" style="width:auto" ${ws.enabled ? "checked" : ""}> Aktifkan Gateway WA</label>
          <label style="display:flex;gap:8px;align-items:center;margin:0"><input id="fn-en" type="checkbox" style="width:auto" ${fn.enabled !== false ? "checked" : ""}> Izinkan Fallback Fonnte</label>
          <div><label>Urutan Provider</label><select id="wa-order">
            <option value="fonnte" ${orderStr === "fonnte" ? "selected" : ""}>Fonnte saja (Gratis)</option>
            <option value="kirimi,fonnte" ${orderStr === "kirimi,fonnte" ? "selected" : ""}>Kirimi dulu, lalu Fonnte</option>
            <option value="fonnte,kirimi" ${orderStr === "fonnte,kirimi" ? "selected" : ""}>Fonnte dulu, lalu Kirimi</option>
            <option value="kirimi" ${orderStr === "kirimi" ? "selected" : ""}>Kirimi saja</option>
          </select></div>
          <div><label>Nomor WA Rental</label><input id="wa-sender" value="${esc(localSender)}" placeholder="082366644402"></div>
          <div><label>Kirimi Device ID (opsional)</label><input id="kr-devid" value="${esc(kr.device_id_override || "")}" placeholder="Auto-detect"></div>
        </div>
        <div class="filters" style="margin-bottom:8px">
          <div><label>Kirimi User Code</label><input id="kr-uc" value="${esc(kr.user_code || "")}" placeholder="KME5..."></div>
          <div><label>Kirimi Secret Key (kosongkan jika tetap)</label><input id="kr-sec" type="password" value="${esc(kr.secret_masked || "")}" placeholder="Tersimpan rahasia"></div>
          <div><label>Kirimi API Key krm_ (kosongkan jika tetap)</label><input id="kr-api" type="password" value="${esc(kr.api_key_masked || "")}" placeholder="Tersimpan rahasia"></div>
          <div><label>Fonnte Device Token</label><input id="fn-tok" type="password" value="${esc(fn.device_token_masked || "")}" placeholder="Tersimpan rahasia"></div>
          <div><label>Fonnte Account Token</label><input id="fn-acc" type="password" value="${esc(fn.account_token_masked || "")}" placeholder="Tersimpan rahasia"></div>
          <button class="primary" id="wa-save">Simpan Konfigurasi</button>
        </div>
        <div class="small muted">Nilai rahasia tidak pernah ditampilkan kembali ke browser dan disamarkan sebagai <code>********</code>. Biarkan apa adanya bila tidak ingin mengganti.</div>
      </div>
      <div style="border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:12px 14px;margin:12px 0">
        <h4 style="margin:0 0 10px">Tes Kirim Pesan WA</h4>
        <div class="filters">
          <div><label>Nomor Tujuan</label><input id="wa-to" value="${esc(localSender)}" placeholder="082366644402"></div>
          <div><label>Template</label><select id="wa-test-tpl">
            <option value="">Pesan bebas</option>
            ${tpls.map(t => `<option value="${esc(t.slug)}">${esc(t.nama)} (${esc(t.slug)})</option>`).join("")}
          </select></div>
          <div style="flex:1;min-width:200px"><label>Pesan Bebas (jika tanpa template)</label><input id="wa-msg" placeholder="Tes koneksi Kirimi + Fonnte"></div>
          <button class="primary" id="wa-test">Kirim Tes WA</button>
        </div>
        <div id="wa-test-out" class="small muted" style="margin-top:6px"></div>
      </div>
      <div style="border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:12px 14px;margin:12px 0">
        <h4 style="margin:0 0 10px">Kirim Promo ke Member</h4>
        <div class="filters">
          <div><label>Judul Promo</label><input id="wp-title" placeholder="Main 2 Jam Gratis 30 Menit"></div>
          <div style="flex:1;min-width:220px"><label>Detail Promo</label><input id="wp-detail" placeholder="Berlaku PS4 & PS5"></div>
          <div><label>Berlaku Sampai</label><input id="wp-exp" value="5 Januari 2027"></div>
          <div><label>Target WA (kosong = broadcast member)</label><input id="wp-to" placeholder="08xxx"></div>
          <div><label>URL Gambar/Poster (Kirimi)</label><input id="wp-media" placeholder="https://..."></div>
          <button class="primary" id="wp-send">Kirim Promo</button>
        </div>
        <div id="wp-out" class="small muted" style="margin-top:6px"></div>
      </div>
      <h4 style="margin:14px 0 8px">Template Pesan (${tpls.length})</h4>
      <div style="display:grid;gap:10px">
        ${tpls.map(t => `<div class="wa-tpl-card" data-slug="${esc(t.slug)}" style="border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:12px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <div><b>${esc(t.nama)}</b> <code class="small">${esc(t.slug)}</code></div>
            <label style="display:flex;gap:6px;align-items:center;margin:0"><input type="checkbox" class="wt-active" style="width:auto" ${t.is_active ? "checked" : ""}> Aktif</label>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px">
            <div><label>Versi Kirimi.id (boleh sertakan media_url)</label><textarea class="wt-kirimi" rows="5" style="width:100%">${esc(t.body_kirimi || "")}</textarea></div>
            <div><label>Versi Fonnte (teks + link saja)</label><textarea class="wt-fonnte" rows="5" style="width:100%">${esc(t.body_fonnte || "")}</textarea></div>
          </div>
          <div class="filters" style="margin-top:8px;margin-bottom:0">
            <div style="flex:1;min-width:220px"><label>Media URL default (opsional, khusus Kirimi)</label><input class="wt-media" value="${esc(t.media_url || "")}" placeholder="https://.../poster.jpg"></div>
            <button class="primary small wt-save">Simpan Template</button>
          </div>
        </div>`).join("") || '<div class="muted small">Belum ada template di database.</div>'}
      </div>
      <h4 style="margin:16px 0 8px">Log Pengiriman Terakhir (${logs.length})</h4>
      <table><thead><tr><th>Waktu</th><th>Provider</th><th>Template</th><th>Tujuan</th><th>Status</th><th>Fallback</th><th>Catatan</th></tr></thead><tbody>
        ${logs.length ? logs.map(l => `<tr>
          <td class="small">${esc(String(l.created_at || "").replace("T", " ").slice(0, 19))}</td>
          <td><code>${esc(l.provider || "-")}</code></td>
          <td class="small">${esc(l.template_slug || "-")}</td>
          <td class="small">${esc(l.receiver || "-")}</td>
          <td><span class="toggle-pill ${l.status === "sent" ? "on" : "off"}">${esc(l.status || "-")}</span></td>
          <td class="small muted">${esc(l.fallback_from || "-")}</td>
          <td class="small muted">${esc(l.response_summary || "-")}</td>
        </tr>`).join("") : '<tr><td colspan="7" class="muted">Belum ada log pengiriman.</td></tr>'}
      </tbody></table>`;
    $("#wa-save").onclick = async () => {
      try {
        await api("/api/wa/config", { method: "POST", body: JSON.stringify({
          wa_enabled: $("#wa-en").checked,
          fonnte_enabled: $("#fn-en").checked,
          wa_provider_order: $("#wa-order").value,
          wa_sender_phone: $("#wa-sender").value.trim(),
          kirimi_device_id: $("#kr-devid").value.trim(),
          kirimi_user_code: $("#kr-uc").value.trim(),
          kirimi_secret_key: $("#kr-sec").value.trim(),
          kirimi_api_key: $("#kr-api").value.trim(),
          fonnte_token: $("#fn-tok").value.trim(),
          fonnte_account_token: $("#fn-acc").value.trim(),
        }) });
        toast("Konfigurasi WhatsApp disimpan", "ok"); window.loadOwnerTab();
      } catch (e) { toast(e.message, "err"); }
    };
    $("#wa-test").onclick = async () => {
      const out = $("#wa-test-out");
      out.textContent = "Mengirim tes...";
      try {
        const r = await api("/api/wa/test", { method: "POST", body: JSON.stringify({
          whatsapp: $("#wa-to").value.trim(),
          template_slug: $("#wa-test-tpl").value || null,
          message: $("#wa-msg").value.trim() || null,
        }) });
        const detail = r.ok
          ? `Terkirim via ${r.provider}${r.fallback_from ? " (fallback dari " + r.fallback_from + ")" : ""}.`
          : `Belum terkirim: ${r.reason || r.detail || "provider belum aktif"}${r.fallback_from ? " (sudah coba " + r.fallback_from + ")" : ""}`;
        out.textContent = detail;
        toast(detail, r.ok ? "ok" : "err", 7000);
      } catch (e) { out.textContent = e.message; toast(e.message, "err"); }
    };
    $("#wp-send").onclick = async () => {
      const out = $("#wp-out");
      out.textContent = "Memproses pengiriman promo...";
      try {
        const r = await api("/api/wa/send-promo", { method: "POST", body: JSON.stringify({
          promo_judul: $("#wp-title").value.trim(),
          promo_detail: $("#wp-detail").value.trim(),
          berlaku_sampai: $("#wp-exp").value.trim(),
          whatsapp: $("#wp-to").value.trim() || null,
          media_url: $("#wp-media").value.trim() || null,
        }) });
        const summary = `Selesai: ${r.sent} terkirim, ${r.failed} gagal.`;
        out.textContent = summary;
        toast(summary, r.sent > 0 ? "ok" : "err", 6000);
      } catch (e) { out.textContent = e.message; toast(e.message, "err"); }
    };
    body.querySelectorAll(".wa-tpl-card").forEach(card => {
      const btn = card.querySelector(".wt-save");
      if (!btn) return;
      btn.onclick = async () => {
        try {
          await api(`/api/wa/templates/${card.dataset.slug}`, { method: "PATCH", body: JSON.stringify({
            is_active: card.querySelector(".wt-active").checked,
            body_kirimi: card.querySelector(".wt-kirimi").value,
            body_fonnte: card.querySelector(".wt-fonnte").value,
            media_url: card.querySelector(".wt-media").value.trim() || null,
          }) });
          toast(`Template ${card.dataset.slug} disimpan`, "ok");
        } catch (e) { toast(e.message, "err"); }
      };
    });
  }
};

/* =====================================================================
   MASTER DEVELOPER PANEL (Buka/Tutup Akses Owner & Buat Owner Baru)
   ===================================================================== */
window.loadDevTab = async function () {
  const el = $("#tab-dev");
  if (!el || !isDevRole()) return;
  const [sys, ow] = await Promise.all([api("/api/developer/system"), api("/api/developer/owners")]);
  el.innerHTML = `<h2 style="margin-top:0">Panel Developer</h2>
    <div class="stats">
      <div class="stat"><div class="k">Total Owner</div><div class="v">${sys.owners}</div></div>
      <div class="stat"><div class="k">Kasir / Staf</div><div class="v">${sys.staff}</div></div>
      <div class="stat"><div class="k">Member Terdaftar</div><div class="v">${sys.members}</div></div>
      <div class="stat"><div class="k">Cabang / Unit</div><div class="v">${sys.branches} / ${sys.units}</div></div>
      <div class="stat"><div class="k">Order Pending</div><div class="v">${sys.pending_orders}</div></div>
      <div class="stat"><div class="k">Fonnte WA</div><div class="v">${sys.fonnte_configured ? "SIAP" : "OFF"}</div></div>
    </div>
    <h3>Buat Akun Owner / Klien Baru (White-Label)</h3>
    <div class="filters">
      <div><label>Username Owner</label><input id="dv-u" placeholder="owner_klien"></div>
      <div><label>Password</label><input id="dv-p" type="password" placeholder="Min 6 kar"></div>
      <div><label>Nama Pemilik</label><input id="dv-n" placeholder="Pak Andi"></div>
      <div><label>Custom Nama Brand</label><input id="dv-b" placeholder="Nama Rental Klien"></div>
      <div><label>WhatsApp</label><input id="dv-w" placeholder="08xxx"></div>
      <div><label>URL Logo Custom</label><input id="dv-l" placeholder="https://... (opsional)"></div>
      <button class="primary" id="dv-add">Buka Owner Baru</button>
    </div>
    <hr><h3>Daftar Owner & Kontrol Akses</h3>
    <p class="small muted">Menutup akses owner akan langsung mengunci login owner tersebut <b>beserta seluruh akun kasir di bawahnya</b>.</p>
    <table><thead><tr><th>Owner</th><th>Custom Brand</th><th>Kasir / Cabang</th><th>Status Akses</th><th>Aksi</th></tr></thead><tbody>
      ${ow.owners.map(o => `<tr>
        <td><b>${esc(o.username)}</b> <span class="role-tag">${esc(o.role)}</span><div class="small muted">${esc(o.full_name || "-")} · ${esc(o.whatsapp || "-")}</div></td>
        <td>${o.brand_logo_url ? `<img src="${esc(brandLogoSrc(o.brand_logo_url))}" alt="Logo ${esc(o.brand_name || o.username)}" style="width:24px;height:24px;border-radius:50%;vertical-align:middle;margin-right:6px">` : ""}${esc(o.brand_name || "Default")}</td>
        <td>${o.cashier_count} kasir · ${o.branch_count} cabang</td>
        <td><span class="toggle-pill ${o.is_active ? "on" : "off"}">${o.is_active ? "Akses TERBUKA" : "Akses DITUTUP"}</span></td>
        <td>
          <button class="${o.is_active ? "danger" : "primary"} small" data-dtog="${o.id}" data-dact="${o.is_active ? 0 : 1}">${o.is_active ? "Tutup Akses" : "Buka Akses"}</button>
          <button class="small" data-dbrand="${o.id}" data-dbn="${esc(o.brand_name || "")}">Set Brand</button>
          <button class="small" data-dpw="${o.id}">Reset PW</button>
        </td>
      </tr>`).join("")}
    </tbody></table>`;
  $("#dv-add").onclick = async () => {
    try {
      await api("/api/developer/owners", { method: "POST", body: JSON.stringify({
        username: $("#dv-u").value.trim(), password: $("#dv-p").value,
        full_name: $("#dv-n").value.trim() || null, brand_name: $("#dv-b").value.trim() || null,
        whatsapp: $("#dv-w").value.trim() || null, brand_logo_url: $("#dv-l").value.trim() || null,
      }) });
      toast("Owner baru berhasil dibuat!", "ok"); window.loadDevTab();
    } catch (e) { toast(e.message, "err"); }
  };
  el.querySelectorAll("[data-dtog]").forEach(b => b.onclick = async () => {
    const act = b.dataset.dact === "1";
    await api(`/api/developer/owners/${b.dataset.dtog}`, { method: "PATCH", body: JSON.stringify({ is_active: act }) });
    toast(act ? "Akses owner DIBUKA" : "Akses owner DITUTUP (beserta kasirnya)", "ok"); window.loadDevTab();
  });
  el.querySelectorAll("[data-dbrand]").forEach(b => b.onclick = async () => {
    const bn = await uiPrompt("Custom nama brand owner:", b.dataset.dbn || "", { title: "Ubah Nama Brand", placeholder: "mis. Premium Gaming", okText: "Simpan" });
    if (bn === null) return;
    try { await api(`/api/developer/owners/${b.dataset.dbrand}`, { method: "PATCH", body: JSON.stringify({ brand_name: bn.trim() }) }); toast("Brand owner diperbarui", "ok"); window.loadDevTab(); }
    catch (e) { toast(e.message, "err"); }
  });
  el.querySelectorAll("[data-dpw]").forEach(b => b.onclick = async () => {
    const pw = await uiPrompt("Password baru owner (minimal 6 karakter):", "", { title: "Reset Password Owner", inputType: "password", minLength: 6, okText: "Reset Password", required: true }); if (!pw || pw.length < 6) return;
    try { await api(`/api/developer/owners/${b.dataset.dpw}`, { method: "PATCH", body: JSON.stringify({ new_password: pw }) }); toast("Password owner direset", "ok"); }
    catch (e) { toast(e.message, "err"); }
  });
};

/* =====================================================================
   ACCOUNT SECURITY MODAL (ALL ROLES: Member, Kasir, Owner, Developer)
   Ganti Password, Profil Email/WA, & 2FA (Authenticator / WA / Email)
   ===================================================================== */
window.openAccountModal = async function () {
  const d = document.createElement("div");
  d.className = "back";
  d.innerHTML = `<div class="modal" style="max-width:520px">
    <h2>Keamanan Akun<button class="close" id="acc-x">x</button></h2>
    <div id="acc-body" class="small muted">Memuat profil...</div>
  </div>`;
  d.onclick = e => { if (e.target === d) d.remove(); };
  document.body.appendChild(d);
  $("#acc-x").onclick = () => d.remove();

  const render = async () => {
    let me = S.user || {};
    try { const r = await api("/api/auth/me"); me = r.user || me; S.user = Object.assign({}, S.user, me); } catch (e) {}
    const isOwner = typeof isOwnerRole === "function" && isOwnerRole();
    let integ = null;
    if (isOwner) { try { integ = await api("/api/auth/integrations"); } catch (e) {} }
    $("#acc-body").innerHTML = `
      <div class="small muted" style="margin-bottom:10px">Login sebagai <b>${esc(me.username)}</b> <span class="role-tag">${esc(me.role)}</span></div>
      <h3 style="margin:6px 0 4px">Ganti Password</h3>
      <form id="acc-pw-form">
        <label for="acc-old">Password Lama</label>
        <input id="acc-old" type="password" autocomplete="current-password" placeholder="Masukkan password lama" required>
        <label for="acc-new">Password Baru (min. 6 karakter)</label>
        <input id="acc-new" type="password" autocomplete="new-password" placeholder="Masukkan password baru" required>
        <div class="actions"><button type="submit" class="primary">Simpan Password Baru</button></div>
      </form>
      <hr>
      <h3 style="margin:6px 0 4px">Username, Gmail / Email &amp; WhatsApp</h3>
      <div class="filters">
        <div style="flex:1;min-width:160px"><label>Username</label><input id="acc-un" value="${esc(me.username || "")}" placeholder="username_kamu"></div>
        <div style="flex:1;min-width:180px"><label>Email / Gmail</label><input id="acc-em" type="email" value="${esc(me.email || "")}" placeholder="nama@gmail.com"></div>
        <div style="flex:1;min-width:160px"><label>Nomor WhatsApp</label><input id="acc-wa" value="${esc(me.whatsapp || "")}" placeholder="0812xxx"></div>
        <button type="button" id="acc-prof-save">Simpan Profil</button>
      </div>
      <div class="small muted">Status: Email ${me.email_verified ? "<b>terverifikasi</b>" : "belum verifikasi"} · Google ${me.google_linked ? "<b>tertaut</b>" : "belum tertaut"}</div>
      <hr>
      <h3 style="margin:6px 0 4px">Verifikasi 2 Langkah (2FA)</h3>
      <div class="small" style="margin-bottom:8px">Status: <span class="toggle-pill ${me.twofa_enabled ? "on" : "off"}">${me.twofa_enabled ? "AKTIF (" + esc(me.twofa_method) + ")" : "NONAKTIF"}</span></div>
      ${me.twofa_enabled ? `
        <div class="filters">
          <input id="acc-2fa-pw" type="password" placeholder="Password untuk matikan 2FA" style="flex:1">
          <button type="button" class="danger" id="acc-2fa-off">Matikan 2FA</button>
        </div>
      ` : `
        <div class="actions" style="margin-top:6px">
          <button type="button" class="primary small" id="acc-totp-start">Aktifkan Authenticator (Gratis)</button>
          <button type="button" class="small" id="acc-otp-wa">Kirim OTP via WA</button>
          <button type="button" class="small" id="acc-otp-em">Kirim OTP via Email</button>
        </div>
        <div id="acc-2fa-box" style="margin-top:10px"></div>
      `}
      ${isOwner && integ ? `
        <hr>
        <h3 style="margin:6px 0 4px">Integrasi Gmail &amp; Email Gratis (Owner/Dev)</h3>
        <p class="small muted" style="margin:4px 0">Gratis: <b>Google Sign-In</b> pakai Client ID OAuth, <b>Email OTP &amp; Struk</b> pakai Brevo (300/hari gratis) atau Resend (3.000/bulan gratis).</p>
        <label>Google OAuth Client ID (untuk tombol Login Google)</label>
        <input id="int-gcid" value="${esc(integ.google_client_id || "")}" placeholder="xxxx.apps.googleusercontent.com">
        <div class="filters">
          <div style="flex:1"><label>Email Pengirim</label><input id="int-from" value="${esc(integ.email_from || "")}" placeholder="onboarding@resend.dev"></div>
          <div style="flex:1"><label>Brevo API Key (${integ.brevo_configured ? "terisi" : "kosong"})</label><input id="int-brevo" type="password" placeholder="xkeysib-..."></div>
          <div style="flex:1"><label>Resend API Key (${integ.resend_configured ? "terisi" : "kosong"})</label><input id="int-resend" type="password" placeholder="re_..."></div>
        </div>
        <div class="actions"><button type="button" class="primary small" id="int-save">Simpan Integrasi</button></div>
      ` : ""}`;

    $("#acc-pw-form").onsubmit = async ev => {
      ev.preventDefault();
      try {
        await api("/api/auth/change-password", { method: "POST", body: JSON.stringify({ current_password: $("#acc-old").value, new_password: $("#acc-new").value }) });
        toast("Password berhasil diganti!", "ok");
        $("#acc-old").value = ""; $("#acc-new").value = "";
      } catch (e) { toast(e.message, "err"); }
    };
    $("#acc-prof-save").onclick = async () => {
      try {
        const res = await api("/api/auth/profile", { method: "PATCH", body: JSON.stringify({ username: $("#acc-un").value.trim(), email: $("#acc-em").value.trim(), whatsapp: $("#acc-wa").value.trim() }) });
        if (res && res.user) {
          S.user = Object.assign({}, S.user, res.user);
          try { if (typeof renderShell === "function" && !isMemberRole()) renderShell(); } catch (e) {}
        }
        toast("Username & profil disimpan!", "ok"); render();
      } catch (e) { toast(e.message, "err"); }
    };
    if ($("#acc-2fa-off")) $("#acc-2fa-off").onclick = async () => {
      try {
        await api("/api/auth/2fa/disable", { method: "POST", body: JSON.stringify({ current_password: $("#acc-2fa-pw").value }) });
        toast("2FA dimatikan", "ok"); render();
      } catch (e) { toast(e.message, "err"); }
    };
    if ($("#acc-totp-start")) $("#acc-totp-start").onclick = async () => {
      try {
        const s = await api("/api/auth/2fa/totp/setup", { method: "POST" });
        $("#acc-2fa-box").innerHTML = `<div class="warnbox">
          Scan QR ini pakai <b>Google Authenticator / Authy</b>:<br>
          <img src="${esc(s.qr_svg_url)}" alt="QR Code 2FA Authenticator" style="width:160px;height:160px;background:#fff;padding:6px;border-radius:8px;margin:8px 0;display:block">
          <div class="small">Kode manual: <code>${esc(s.secret)}</code></div>
          <div class="filters" style="margin-top:8px"><input id="acc-totp-code" maxlength="6" placeholder="Kode 6 digit"><button type="button" class="primary small" id="acc-totp-ok">Verifikasi</button></div>
        </div>`;
        $("#acc-totp-ok").onclick = async () => {
          try { await api("/api/auth/2fa/enable", { method: "POST", body: JSON.stringify({ method: "totp", code: $("#acc-totp-code").value.trim() }) }); toast("2FA Authenticator aktif!", "ok"); render(); }
          catch (e) { toast(e.message, "err"); }
        };
      } catch (e) { toast(e.message, "err"); }
    };
    const wireOtp = (btnId, ch) => {
      const btn = $(btnId); if (!btn) return;
      btn.onclick = async () => {
        try {
          await api("/api/auth/2fa/send-otp", { method: "POST", body: JSON.stringify({ channel: ch }) });
          toast(`OTP dikirim via ${ch}!`, "ok");
          $("#acc-2fa-box").innerHTML = `<div class="filters"><input id="acc-otp-code" maxlength="6" placeholder="Kode 6 digit dari ${ch}"><button type="button" class="primary small" id="acc-otp-ok">Aktifkan</button></div>`;
          $("#acc-otp-ok").onclick = async () => {
            try { await api("/api/auth/2fa/enable", { method: "POST", body: JSON.stringify({ method: ch, code: $("#acc-otp-code").value.trim() }) }); toast(`2FA ${ch} aktif!`, "ok"); render(); }
            catch (e) { toast(e.message, "err"); }
          };
        } catch (e) { toast(e.message, "err"); }
      };
    };
    wireOtp("#acc-otp-wa", "whatsapp");
    wireOtp("#acc-otp-em", "email");
    if ($("#int-save")) $("#int-save").onclick = async () => {
      try {
        await api("/api/auth/integrations", { method: "PUT", body: JSON.stringify({
          google_client_id: $("#int-gcid").value.trim(),
          email_from: $("#int-from").value.trim(),
          brevo_api_key: $("#int-brevo").value.trim(),
          resend_api_key: $("#int-resend").value.trim(),
        }) });
        toast("Integrasi Gmail/Email disimpan!", "ok"); render();
      } catch (e) { toast(e.message, "err"); }
    };
  };
  await render();
};

/* =====================================================================
   LOUD INCOMING ORDER MONITOR (Billing / Tambah Waktu / F&B)
   Badge merah di tab Operasional + banner atas + nada dering keras!
   ===================================================================== */
let ORDER_RING_TIMER = null;
let LAST_PENDING_IDS = new Set();
let ORDER_ALARM_MUTED = false;

function playLoudOrderRing() {
  if (ORDER_ALARM_MUTED) return;
  try {
    const ctx = ensureAudio ? ensureAudio() : null;
    if (!ctx) return;
    let t = ctx.currentTime;
    // Urgent high-volume siren pattern (2 alternating tones, 4 bursts)
    const seq = [
      [1046, 0.16], [1318, 0.16], [1568, 0.22], [0, 0.08],
      [1046, 0.16], [1318, 0.16], [1568, 0.28], [0, 0.12],
      [1568, 0.18], [1318, 0.18], [1568, 0.30],
    ];
    seq.forEach(([freq, dur]) => {
      if (!freq) { t += dur; return; }
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sawtooth";
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.45, t);
      g.gain.exponentialRampToValueAtTime(0.01, t + dur);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(t);
      o.stop(t + dur);
      t += dur + 0.02;
    });
  } catch (e) {}
}

function ensureOrderBanner() {
  let bar = $("#order-alert-bar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "order-alert-bar";
    bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:70;background:linear-gradient(90deg,#be123c,#e11d48);color:#fff;padding:12px 18px;display:none;align-items:center;gap:12px;box-shadow:0 6px 24px rgba(0,0,0,.55);border-bottom:2px solid #fda4af;font-weight:600";
    bar.innerHTML = `<span style="background:#fff;color:#be123c;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:.6px">ORDER MASUK</span>
      <span id="order-alert-text" style="flex:1;font-size:14px"></span>
      <button type="button" id="order-alert-open" style="background:#fff;color:#881337;border:none;font-weight:700">Buka &amp; ACC</button>
      <button type="button" id="order-alert-mute" style="background:rgba(0,0,0,.25);color:#fff;border:1px solid rgba(255,255,255,.45)">Bisukan</button>`;
    document.body.appendChild(bar);
    $("#order-alert-open").onclick = () => {
      ORDER_ALARM_MUTED = true;
      clearInterval(ORDER_RING_TIMER); ORDER_RING_TIMER = null;
      OPS_SUB = "orders";
      switchTab("ops");
    };
    $("#order-alert-mute").onclick = () => {
      ORDER_ALARM_MUTED = true;
      clearInterval(ORDER_RING_TIMER); ORDER_RING_TIMER = null;
      toast("Suara dering order dibisukan sampai ada order baru.", "ok", 3000);
    };
  }
  return bar;
}

function updateOpsBadge(pendingCount) {
  const navBtn = document.querySelector('nav button[data-ops-sub="orders"]') || document.querySelector('nav button[data-tab="ops"]');
  if (!navBtn) return;
  let b = navBtn.querySelector(".ops-pend-badge");
  if (pendingCount > 0) {
    if (!b) {
      b = document.createElement("span");
      b.className = "ops-pend-badge";
      navBtn.appendChild(b);
    }
    b.textContent = String(pendingCount);
  } else if (b) {
    b.remove();
  }
}

async function pollPendingOrders() {
  if (typeof S === "undefined" || !S.token || !S.user || (typeof isMemberRole === "function" && isMemberRole())) return;
  try {
    const r = await api("/api/self-orders");
    const pend = (r.orders || []).filter(o => o.status === "pending");
    updateOpsBadge(pend.length);
    const bar = ensureOrderBanner();
    const curIds = new Set(pend.map(o => o.id));
    const hasNew = pend.some(o => !LAST_PENDING_IDS.has(o.id));
    LAST_PENDING_IDS = curIds;

    if (pend.length > 0) {
      const summary = pend.slice(0, 3).map(o => `${o.pc_name} (${String(o.order_type).toUpperCase()} Rp${Number(o.total_amount || 0).toLocaleString("id-ID")})`).join(" · ");
      $("#order-alert-text").textContent = `${pend.length} order menunggu ACC: ${summary}${pend.length > 3 ? " ..." : ""}`;
      bar.style.display = "flex";
      if (hasNew) {
        ORDER_ALARM_MUTED = false;
        playLoudOrderRing();
        toast(`Order baru masuk! (${pend.length} pending)`, "err", 7000);
      }
      if (!ORDER_RING_TIMER && !ORDER_ALARM_MUTED) {
        ORDER_RING_TIMER = setInterval(() => {
          if (LAST_PENDING_IDS.size > 0 && !ORDER_ALARM_MUTED) playLoudOrderRing();
        }, 7000);
      }
    } else {
      bar.style.display = "none";
      ORDER_ALARM_MUTED = false;
      if (ORDER_RING_TIMER) { clearInterval(ORDER_RING_TIMER); ORDER_RING_TIMER = null; }
    }
  } catch (e) {}
}

let LAST_ORDER_POLL = 0;
setInterval(() => {
  if (document.hidden) return;
  if (typeof S === "undefined" || !S.token || !S.user || (typeof isMemberRole === "function" && isMemberRole())) return;
  if (window.ArenaQuotaGuard && !window.ArenaQuotaGuard.canPoll()) return;
  const rtOk = window.ArenaRealtime && typeof window.ArenaRealtime.isConnected === "function" && window.ArenaRealtime.isConnected();
  const minGap = rtOk ? 600000 : 60000;
  if (Date.now() - LAST_ORDER_POLL < minGap) return;
  LAST_ORDER_POLL = Date.now();
  pollPendingOrders();
}, 15000);
setTimeout(pollPendingOrders, 2200);
document.addEventListener("pointerdown", () => { try { ensureAudio(); } catch (e) {} }, { once: true });

window.openAttendanceModal = function () {
  OPS_SUB = "hr";
  switchTab("ops", { navKey: "hr", opsSub: "hr" });
};
