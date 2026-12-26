/* Thermal Receipt Printer (58mm / 80mm / Custom mm) - Monochrome High-Contrast Black & White.
   Zero external dependencies. Includes live preview modal, editable social placeholders,
   paper-width adjuster, B&W logo rendering, itemized pricing (unit price -> subtotal),
   promo/bonus details, and automatic "Anda Menghemat Rp X" calculation. */
"use strict";

(function () {
  if (window.__pgThermalReceiptLoaded) return;
  window.__pgThermalReceiptLoaded = true;

  const LS_KEY = "pg_thermal_receipt_cfg_v1";
  const DEFAULT_CFG = {
    paper_mm: 58,
    font_size: "md", // sm | md | lg
    show_logo: true,
    thanks_line: "Terima kasih atas kunjungan Anda!",
    sub_thanks: "Play More, Feel Premium!",
    instagram: "@premiumgaming.id",
    tiktok: "@premiumgaming.id",
    whatsapp: "",
    address_override: "",
    footer_note: "Simpan struk ini sebagai bukti pembayaran sah.",
  };

  function loadLocalCfg() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return Object.assign({}, DEFAULT_CFG);
      return Object.assign({}, DEFAULT_CFG, JSON.parse(raw) || {});
    } catch (e) {
      return Object.assign({}, DEFAULT_CFG);
    }
  }
  function saveLocalCfg(cfg) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function rp(n) {
    const val = Math.round(Number(n) || 0);
    const sign = val < 0 ? "-" : "";
    return sign + "Rp " + Math.abs(val).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }
  function wibStamp(iso) {
    const d = iso ? new Date(iso) : new Date();
    const valid = Number.isNaN(d.getTime()) ? new Date() : d;
    try {
      return valid.toLocaleString("id-ID", {
        timeZone: "Asia/Jakarta",
        day: "2-digit", month: "2-digit", year: "numeric",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
      }).replace(/\./g, ":") + " WIB";
    } catch (e) {
      return valid.toISOString().slice(0, 19).replace("T", " ") + " WIB";
    }
  }
  function fmtDur(mins) {
    const m = Math.round(Math.abs(Number(mins) || 0));
    const h = Math.floor(m / 60), rem = m % 60;
    const sign = Number(mins) < 0 ? "-" : "";
    if (h > 0 && rem > 0) return `${sign}${h} jam ${rem} mnt`;
    if (h > 0) return `${sign}${h} jam`;
    return `${sign}${rem} mnt`;
  }
  function currentCashierText(data) {
    const u = (typeof S !== "undefined" && S && S.user) || null;
    const printerName = data.printed_by || (u ? (u.full_name || u.username) : "") || data.tx_cashier || "-";
    const printerUser = data.printed_by_username || (u ? u.username : "") || "";
    if (printerUser && printerName && printerName.toLowerCase() !== printerUser.toLowerCase()) {
      return `${printerName} (${printerUser})`;
    }
    return printerName || printerUser || "-";
  }
  function safePaperMm(v) {
    const n = Math.round(Number(v) || 58);
    return Math.max(48, Math.min(120, n));
  }
  function fontPx(sz, paperMm) {
    const wide = paperMm >= 74;
    if (sz === "sm") return wide ? 10.5 : 9.5;
    if (sz === "lg") return wide ? 13 : 11.5;
    return wide ? 11.5 : 10.5;
  }

  function injectModalCss() {
    if (document.getElementById("pg-tr-style")) return;
    const s = document.createElement("style");
    s.id = "pg-tr-style";
    s.textContent = `
      .pg-tr-back{position:fixed;inset:0;z-index:99980;background:rgba(4,6,12,.8);backdrop-filter:blur(7px);display:flex;align-items:center;justify-content:center;padding:14px}
      .pg-tr-modal{width:100%;max-width:780px;max-height:92vh;background:#111520;border:1px solid #2b3348;border-radius:16px;box-shadow:0 26px 70px rgba(0,0,0,.7);color:#f1f4f9;display:flex;flex-direction:column;overflow:hidden;font-family:"Plus Jakarta Sans",system-ui,sans-serif}
      .pg-tr-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 18px;border-bottom:1px solid #232a3c;background:#0c0f16}
      .pg-tr-head h3{margin:0;font-size:15.5px;font-weight:700}
      .pg-tr-x{background:transparent;border:1px solid transparent;color:#9aa5ba;width:32px;height:32px;min-height:32px;border-radius:8px;font-size:19px;cursor:pointer}
      .pg-tr-x:hover{background:#1c2333;color:#fff}
      .pg-tr-grid{display:grid;grid-template-columns:minmax(240px,1fr) minmax(260px,360px);gap:0;overflow:auto;flex:1}
      .pg-tr-ctrl{padding:16px 18px;border-right:1px solid #232a3c;display:flex;flex-direction:column;gap:10px;font-size:12.5px}
      .pg-tr-ctrl label{margin:0 0 4px;font-size:11.5px;color:#9aa5ba;display:block;font-weight:600}
      .pg-tr-ctrl input,.pg-tr-ctrl select,.pg-tr-ctrl textarea{width:100%;min-height:36px;padding:6px 10px;background:#080a0f;border:1px solid #333d57;border-radius:8px;color:#f1f4f9;font:400 12.5px/1.35 "Plus Jakarta Sans",system-ui,sans-serif;box-sizing:border-box}
      .pg-tr-ctrl textarea{min-height:54px;resize:vertical}
      .pg-tr-seg{display:flex;gap:6px;flex-wrap:wrap}
      .pg-tr-seg button{flex:1;min-height:34px;padding:6px 10px;font-size:12px;border-radius:8px;background:#171c2a;border:1px solid #333d57;color:#c7d0e0;cursor:pointer;font-weight:600}
      .pg-tr-seg button.active{background:#0ea5e9;border-color:#0ea5e9;color:#04121d}
      .pg-tr-stage{padding:18px;background:#080a0f;display:flex;align-items:flex-start;justify-content:center;overflow:auto}
      .pg-tr-paper{background:#fff;color:#000;box-shadow:0 12px 34px rgba(0,0,0,.55);border-radius:3px;padding:12px 10px;box-sizing:border-box;width:100%;font-family:"Courier New",Courier,"JetBrains Mono",monospace;line-height:1.35}
      .pg-tr-foot{display:flex;gap:8px;justify-content:flex-end;align-items:center;flex-wrap:wrap;padding:12px 18px;border-top:1px solid #232a3c;background:#0c0f16}
      .pg-tr-btn{min-height:38px;padding:8px 16px;border-radius:9px;font:600 13px/1 "Plus Jakarta Sans",system-ui,sans-serif;cursor:pointer;border:1px solid #333d57;background:#171c2a;color:#e5e9f2}
      .pg-tr-btn.primary{background:#0ea5e9;border-color:#0ea5e9;color:#04121d}
      .pg-tr-btn:hover{filter:brightness(1.08)}
      @media(max-width:700px){.pg-tr-grid{grid-template-columns:1fr}.pg-tr-ctrl{border-right:none;border-bottom:1px solid #232a3c}}
    `;
    document.head.appendChild(s);
  }

  function buildReceiptInnerHtml(data, cfg) {
    const paperMm = safePaperMm(cfg.paper_mm);
    const fpx = fontPx(cfg.font_size, paperMm);
    const cafe = data.cafe_name || "Premium Gaming";
    const tagline = data.tagline || "PS Rental";
    const addr = (cfg.address_override || "").trim() || (data.cafe_address || "").trim();
    const phone = (cfg.whatsapp || "").trim() || (data.cafe_phone || "").trim();
    const rawLogo = data.logo_url || "/static/logo.png";
    const logoSrc = rawLogo.startsWith("http") || rawLogo.startsWith("data:") ? rawLogo : (rawLogo.startsWith("/") ? rawLogo : "/static/logo.png");
    const items = Array.isArray(data.items) ? data.items : [];
    const printTs = wibStamp(data.printed_at || new Date().toISOString());
    const txTs = data.sold_at ? wibStamp(data.sold_at) : printTs;
    const kasir = currentCashierText(data);
    const payLabel = String(data.pay_method || "tunai").toUpperCase();
    const total = Math.round(Number(data.total) || 0);
    const normalTotal = Math.round(Number(data.normal_total) || total);
    const discountAmt = Math.round(Number(data.discount_amount) || 0);
    const totalSavings = Math.max(0, Math.round(Number(data.total_savings) || Math.max(0, normalTotal - total)));
    const sepThick = "================================";
    const sepThin = "--------------------------------";

    const linesHtml = items.map(it => {
      const isPromo = Boolean(it.is_promo) || String(it.kind || "") === "bonus";
      const isRefund = Number(it.subtotal || 0) < 0 || String(it.kind || "") === "refund";
      const unitInfo = it.detail_line
        ? it.detail_line
        : (it.unit_price != null && it.qty_label
            ? `${it.qty_label} x ${rp(it.unit_price)}`
            : (it.qty_label || ""));
      const normalInfo = !isPromo && !isRefund && Number(it.normal_unit_price || 0) > Number(it.unit_price || 0)
        ? `<div class="tr-sub">(Normal ${rp(it.normal_unit_price)}${it.unit_suffix || ""}, hemat ${rp(it.savings || 0)})</div>`
        : "";
      const promoTag = isPromo ? "[PROMO] " : (isRefund ? "[REFUND] " : "");
      return `<div class="tr-item">
        <div class="tr-iname">${promoTag}${esc(it.nama || "Item")}</div>
        <div class="tr-row">
          <span class="tr-detail">${esc(unitInfo)}</span>
          <span class="tr-amt">${isPromo ? "GRATIS" : rp(it.subtotal)}</span>
        </div>
        ${normalInfo}
      </div>`;
    }).join("");

    const socialLines = [];
    if ((cfg.instagram || "").trim()) socialLines.push(`IG: ${cfg.instagram.trim()}`);
    if ((cfg.tiktok || "").trim()) socialLines.push(`TikTok: ${cfg.tiktok.trim()}`);
    if (phone) socialLines.push(`WA: ${phone}`);

    return `
      <div class="tr-wrap" style="font-size:${fpx}px">
        <div class="tr-center">
          ${cfg.show_logo ? `<img class="tr-logo" src="${esc(logoSrc)}" alt="${esc(cafe)}" onerror="this.style.display='none'">` : ""}
          <div class="tr-brand">${esc(cafe.toUpperCase())}</div>
          ${tagline ? `<div class="tr-sm">${esc(tagline)}</div>` : ""}
          ${addr ? `<div class="tr-sm">${esc(addr)}</div>` : ""}
          ${phone ? `<div class="tr-sm">Tel/WA: ${esc(phone)}</div>` : ""}
        </div>
        <div class="tr-sep tr-thick">${sepThick}</div>
        <div class="tr-kv"><span>No. Struk</span><span>${esc(data.invoice_no || "-")}</span></div>
        <div class="tr-kv"><span>Tanggal</span><span>${esc(txTs)}</span></div>
        <div class="tr-kv"><span>Dicetak</span><span>${esc(printTs)}</span></div>
        ${data.unit_name ? `<div class="tr-kv"><span>Unit / Meja</span><span>${esc(data.unit_name)}</span></div>` : ""}
        <div class="tr-kv"><span>Kasir</span><span>${esc(kasir)}</span></div>
        ${data.is_void ? `<div class="tr-box tr-center">** VOID / DIBATALKAN **</div>` : ""}
        <div class="tr-sep">${sepThin}</div>
        ${linesHtml || `<div class="tr-sm tr-center">(Tidak ada rincian item)</div>`}
        <div class="tr-sep tr-thick">${sepThick}</div>
        ${data.total_qty_label ? `<div class="tr-kv"><span>Total Item/Jam</span><span>${esc(data.total_qty_label)}</span></div>` : ""}
        ${totalSavings > 0 && normalTotal > total ? `<div class="tr-kv"><span>Harga Normal</span><span>${rp(normalTotal)}</span></div>` : ""}
        ${discountAmt > 0 ? `<div class="tr-kv"><span>Diskon/Voucher</span><span>-${rp(discountAmt)}</span></div>` : ""}
        <div class="tr-kv tr-total"><span>TOTAL BAYAR</span><span>${rp(total)}</span></div>
        <div class="tr-kv"><span>Metode Bayar</span><span><b>${esc(payLabel)}</b></span></div>
        ${totalSavings > 0 ? `<div class="tr-save-box">ANDA MENGHEMAT ${rp(totalSavings)}</div>` : ""}
        ${data.note ? `<div class="tr-sm" style="margin-top:5px">Catatan: ${esc(data.note)}</div>` : ""}
        <div class="tr-sep">${sepThin}</div>
        <div class="tr-center">
          ${(cfg.thanks_line || "").trim() ? `<div class="tr-bold">${esc(cfg.thanks_line.trim())}</div>` : ""}
          ${(cfg.sub_thanks || "").trim() ? `<div class="tr-sm">${esc(cfg.sub_thanks.trim())}</div>` : ""}
          ${(cfg.footer_note || "").trim() ? `<div class="tr-sm" style="margin-top:4px">${esc(cfg.footer_note.trim())}</div>` : ""}
          ${socialLines.length ? `<div class="tr-social">${socialLines.map(esc).join("<br>")}</div>` : ""}
        </div>
      </div>`;
  }

  function receiptDocCss(paperMm) {
    const padMm = paperMm >= 74 ? 4 : 2.5;
    return `
      @page{size:${paperMm}mm auto;margin:0}
      *{box-sizing:border-box}
      html,body{margin:0;padding:0;background:#fff;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .tr-wrap{width:${paperMm}mm;padding:${padMm}mm ${padMm}mm 6mm;font-family:"Courier New",Courier,monospace;color:#000;line-height:1.32;word-break:break-word}
      .tr-center{text-align:center}
      .tr-logo{width:${paperMm >= 74 ? 18 : 14}mm;height:${paperMm >= 74 ? 18 : 14}mm;object-fit:contain;margin:0 auto 2mm;display:block;filter:grayscale(1) contrast(2) brightness(1.05);border-radius:50%}
      .tr-brand{font-weight:700;font-size:1.25em;letter-spacing:.4px}
      .tr-bold{font-weight:700}
      .tr-sm{font-size:.86em}
      .tr-sep{overflow:hidden;white-space:nowrap;font-size:.85em;letter-spacing:-.2px;margin:2mm 0;text-align:center}
      .tr-thick{font-weight:700}
      .tr-kv{display:flex;justify-content:space-between;gap:6px;margin:0.8mm 0;font-size:.92em}
      .tr-kv span:last-child{text-align:right}
      .tr-item{margin:1.8mm 0}
      .tr-iname{font-weight:700;font-size:.96em}
      .tr-row{display:flex;justify-content:space-between;gap:6px;font-size:.9em}
      .tr-detail{flex:1}
      .tr-amt{font-weight:700;white-space:nowrap}
      .tr-sub{font-size:.8em;padding-left:2px}
      .tr-total{font-weight:700;font-size:1.2em;margin:1.6mm 0 1mm;padding-top:1mm;border-top:1px dashed #000}
      .tr-save-box{margin:2mm 0 1mm;padding:1.4mm 2mm;border:1.5px solid #000;text-align:center;font-weight:700;font-size:.95em;letter-spacing:.2px}
      .tr-box{margin:2mm 0;padding:1.4mm;border:1.5px solid #000;font-weight:700}
      .tr-social{margin-top:2.2mm;font-size:.86em;font-weight:700;line-height:1.45}
    `;
  }

  function printThermalHtml(data, cfg) {
    const paperMm = safePaperMm(cfg.paper_mm);
    const fullHtml = `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Struk ${esc(data.invoice_no || "Thermal")}</title><style>${receiptDocCss(paperMm)}</style></head><body>${buildReceiptInnerHtml(data, cfg)}</body></html>`;
    const old = document.getElementById("pg-thermal-iframe");
    if (old) old.remove();
    const iframe = document.createElement("iframe");
    iframe.id = "pg-thermal-iframe";
    iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow.document;
    doc.open(); doc.write(fullHtml); doc.close();
    const runPrint = () => {
      try { iframe.contentWindow.focus(); iframe.contentWindow.print(); }
      catch (e) { if (typeof toast === "function") toast("Gagal membuka dialog cetak: " + e.message, "err"); }
      setTimeout(() => { if (iframe.isConnected) iframe.remove(); }, 60000);
    };
    const imgs = doc.querySelectorAll("img");
    if (!imgs.length) { setTimeout(runPrint, 120); return; }
    let left = imgs.length, done = false;
    const tick = () => { if (done) return; left--; if (left <= 0) { done = true; setTimeout(runPrint, 100); } };
    imgs.forEach(img => { if (img.complete) tick(); else { img.onload = tick; img.onerror = tick; } });
    setTimeout(() => { if (!done) { done = true; runPrint(); } }, 1500);
  }

  async function fetchServerCfg() {
    if (typeof api !== "function") return null;
    try {
      const r = await api("/api/receipt/settings");
      if (r && r.settings) {
        const merged = Object.assign({}, loadLocalCfg(), r.settings);
        saveLocalCfg(merged);
        return merged;
      }
    } catch (e) {}
    return null;
  }

  async function saveServerCfg(cfg) {
    saveLocalCfg(cfg);
    if (typeof api !== "function") return false;
    try {
      await api("/api/receipt/settings", { method: "POST", body: JSON.stringify(cfg) });
      return true;
    } catch (e) { return false; }
  }

  function sampleReceiptData() {
    const b = (typeof S !== "undefined" && S && S.brand) || {};
    return {
      cafe_name: b.cafe_name || "Premium Gaming",
      tagline: b.tagline || "PS Rental",
      cafe_address: b.cafe_address || "",
      cafe_phone: b.cafe_phone || "",
      logo_url: b.logo_url || "/static/logo.png",
      invoice_no: "CONTOH-001",
      sold_at: new Date().toISOString(),
      printed_at: new Date().toISOString(),
      unit_name: "PS5 01",
      pay_method: "tunai",
      items: [
        { kind: "sale", nama: "Sewa PS5 01 (PS5)", qty_label: "2 jam", unit_price: 20000, normal_unit_price: 25000, unit_suffix: "/jam", subtotal: 40000, normal_subtotal: 50000, savings: 10000 },
        { kind: "bonus", nama: "PROMO2J30M (Gratis 30 mnt)", qty_label: "30 mnt GRATIS", unit_price: 0, subtotal: 0, savings: 10000, is_promo: true },
        { kind: "fnb", nama: "Sosis", qty_label: "2 pcs", unit_price: 10000, subtotal: 20000, normal_subtotal: 20000, savings: 0 },
      ],
      total_qty_label: "2 jam 30 mnt + 2 item",
      normal_total: 70000,
      discount_amount: 0,
      total_savings: 20000,
      total: 60000,
      note: "Contoh tampilan cetak struk thermal",
    };
  }

  function normalizeFromPublicInvoice(inv) {
    const rawItems = Array.isArray(inv.items) ? inv.items : [];
    const items = rawItems.map(it => ({
      kind: inv.type === "fnb" ? "fnb" : "sale",
      nama: it.nama || "Item",
      qty_label: it.detail || (it.qty != null ? String(it.qty) : "1"),
      unit_price: it.harga != null ? Number(it.harga) : null,
      subtotal: Number(it.subtotal || 0),
      savings: 0,
    }));
    const disc = Number(inv.discount_amount || 0);
    return {
      cafe_name: inv.cafe_name || "Premium Gaming",
      tagline: inv.tagline || "PS Rental",
      cafe_address: inv.cafe_address || "",
      cafe_phone: inv.cafe_phone || "",
      logo_url: inv.logo_url || "/static/logo.png",
      invoice_no: inv.invoice_no || "-",
      sold_at: inv.sold_at,
      printed_at: new Date().toISOString(),
      tx_cashier: inv.cashier || "-",
      unit_name: inv.unit_name || "-",
      pay_method: inv.pay_method || "tunai",
      is_void: Boolean(inv.is_void),
      items,
      total_qty_label: `${items.length} baris`,
      normal_total: Number(inv.total || 0) + disc,
      discount_amount: disc,
      total_savings: disc,
      total: Number(inv.total || 0),
      note: inv.note || "",
    };
  }

  async function openPreviewModal(receiptData, mode) {
    injectModalCss();
    let cfg = Object.assign({}, loadLocalCfg(), (receiptData && receiptData.settings) || {});
    if (!receiptData || !receiptData.settings) {
      const srv = await fetchServerCfg();
      if (srv) cfg = srv;
    }
    const isOwner = typeof isOwnerRole === "function" ? isOwnerRole() : false;
    const isSettingsOnly = mode === "settings";
    const back = document.createElement("div");
    back.className = "pg-tr-back";
    const paperPreviewPx = () => Math.min(340, Math.round(safePaperMm(cfg.paper_mm) * 4.3));

    back.innerHTML = `
      <div class="pg-tr-modal" onclick="event.stopPropagation()">
        <div class="pg-tr-head">
          <h3>${isSettingsOnly ? "Pengaturan & Preview Struk Thermal" : "Cetak Struk Fisik (Thermal Hitam-Putih)"}</h3>
          <button type="button" class="pg-tr-x" id="tr-x" aria-label="Tutup">&times;</button>
        </div>
        <div class="pg-tr-grid">
          <div class="pg-tr-ctrl">
            <div>
              <label>Ukuran Kertas Thermal</label>
              <div class="pg-tr-seg" id="tr-paper-seg">
                <button type="button" data-mm="58">58mm</button>
                <button type="button" data-mm="80">80mm</button>
                <button type="button" data-mm="custom">Custom</button>
              </div>
              <div id="tr-mm-wrap" style="margin-top:6px;display:flex;gap:8px;align-items:center">
                <input id="tr-mm-inp" type="number" min="48" max="120" step="1" value="${safePaperMm(cfg.paper_mm)}" style="width:92px">
                <span style="color:#9aa5ba;font-size:11.5px">mm (bisa diubah kapan saja)</span>
              </div>
            </div>
            <div style="display:flex;gap:10px;align-items:center">
              <div style="flex:1">
                <label>Ukuran Teks</label>
                <select id="tr-font">
                  <option value="sm">Kecil (padat)</option>
                  <option value="md">Sedang (standar)</option>
                  <option value="lg">Besar (jelas)</option>
                </select>
              </div>
              <label style="display:flex;gap:7px;align-items:center;margin:16px 0 0;cursor:pointer;color:#e5e9f2;white-space:nowrap">
                <input id="tr-logo-chk" type="checkbox" style="width:16px;min-height:16px;accent-color:#0ea5e9"> Logo B&amp;W
              </label>
            </div>
            <details ${isSettingsOnly ? "open" : ""} style="border:1px solid #232a3c;border-radius:9px;padding:8px 10px;background:#0c0f16">
              <summary style="cursor:pointer;font-weight:600;color:#c7d0e0">Edit Ucapan &amp; Sosmed di Struk</summary>
              <div style="margin-top:8px;display:flex;flex-direction:column;gap:7px">
                <div><label>Instagram</label><input id="tr-ig" placeholder="@akun.instagram" value="${esc(cfg.instagram || "")}"></div>
                <div><label>TikTok</label><input id="tr-tt" placeholder="@akun.tiktok" value="${esc(cfg.tiktok || "")}"></div>
                <div><label>WhatsApp / Telp</label><input id="tr-wa" placeholder="08xxxxxxxxxx" value="${esc(cfg.whatsapp || "")}"></div>
                <div><label>Alamat (opsional)</label><input id="tr-addr" placeholder="Jl. Contoh No. 12" value="${esc(cfg.address_override || "")}"></div>
                <div><label>Ucapan Terima Kasih</label><input id="tr-thanks" value="${esc(cfg.thanks_line || "")}"></div>
                <div><label>Tagline / Slogan Bawah</label><input id="tr-sub" value="${esc(cfg.sub_thanks || "")}"></div>
                <div><label>Catatan Kaki</label><input id="tr-fnote" value="${esc(cfg.footer_note || "")}"></div>
              </div>
            </details>
            <div style="font-size:11.5px;color:#8e99b0;line-height:1.45">
              Tip cetak panas: di dialog Print Chrome/Android, matikan <b>Headers &amp; footers</b> dan set Margins ke <b>None</b> agar struk pas tanpa terpotong.
            </div>
          </div>
          <div class="pg-tr-stage">
            <div class="pg-tr-paper" id="tr-preview"></div>
          </div>
        </div>
        <div class="pg-tr-foot">
          <button type="button" class="pg-tr-btn" id="tr-save-cfg">${isOwner ? "Simpan Format Struk" : "Simpan di Perangkat"}</button>
          <button type="button" class="pg-tr-btn primary" id="tr-print">Cetak Struk Sekarang</button>
        </div>
      </div>`;

    document.body.appendChild(back);
    back.addEventListener("mousedown", e => { if (e.target === back) back.remove(); });
    back.querySelector("#tr-x").onclick = () => back.remove();

    const previewEl = back.querySelector("#tr-preview");
    const mmInp = back.querySelector("#tr-mm-inp");
    const fontSel = back.querySelector("#tr-font");
    const logoChk = back.querySelector("#tr-logo-chk");
    const segBtns = Array.from(back.querySelectorAll("#tr-paper-seg button"));

    fontSel.value = cfg.font_size || "md";
    logoChk.checked = cfg.show_logo !== false;

    const syncSeg = () => {
      const mm = safePaperMm(cfg.paper_mm);
      segBtns.forEach(b => {
        const target = b.dataset.mm;
        const active = (target === "58" && mm === 58) || (target === "80" && mm === 80) || (target === "custom" && mm !== 58 && mm !== 80);
        b.classList.toggle("active", active);
      });
    };

    const readCfg = () => {
      cfg.paper_mm = safePaperMm(mmInp.value);
      cfg.font_size = fontSel.value || "md";
      cfg.show_logo = !!logoChk.checked;
      cfg.instagram = back.querySelector("#tr-ig").value.trim();
      cfg.tiktok = back.querySelector("#tr-tt").value.trim();
      cfg.whatsapp = back.querySelector("#tr-wa").value.trim();
      cfg.address_override = back.querySelector("#tr-addr").value.trim();
      cfg.thanks_line = back.querySelector("#tr-thanks").value;
      cfg.sub_thanks = back.querySelector("#tr-sub").value;
      cfg.footer_note = back.querySelector("#tr-fnote").value;
      saveLocalCfg(cfg);
      syncSeg();
    };

    const renderPreview = () => {
      const mm = safePaperMm(cfg.paper_mm);
      previewEl.style.maxWidth = paperPreviewPx() + "px";
      previewEl.innerHTML = `<style>${receiptDocCss(mm).replace(/@page\{[^}]+\}/g, "").replace(/\.tr-wrap\{[^}]+\}/g, ".tr-wrap{width:100%;color:#000;line-height:1.34;word-break:break-word}")}</style>${buildReceiptInnerHtml(receiptData, cfg)}`;
    };

    segBtns.forEach(b => b.onclick = () => {
      if (b.dataset.mm === "58") mmInp.value = "58";
      else if (b.dataset.mm === "80") mmInp.value = "80";
      else mmInp.focus();
      readCfg(); renderPreview();
    });
    ["#tr-mm-inp", "#tr-font", "#tr-logo-chk", "#tr-ig", "#tr-tt", "#tr-wa", "#tr-addr", "#tr-thanks", "#tr-sub", "#tr-fnote"].forEach(sel => {
      const el = back.querySelector(sel);
      if (el) {
        el.addEventListener("input", () => { readCfg(); renderPreview(); });
        el.addEventListener("change", () => { readCfg(); renderPreview(); });
      }
    });

    back.querySelector("#tr-save-cfg").onclick = async () => {
      readCfg();
      const okSrv = isOwner ? await saveServerCfg(cfg) : false;
      if (typeof toast === "function") {
        toast(okSrv ? "Format struk disimpan untuk semua kasir" : "Format struk disimpan di perangkat ini", "ok");
      }
    };
    back.querySelector("#tr-print").onclick = () => {
      readCfg();
      printThermalHtml(receiptData, cfg);
    };

    syncSeg();
    renderPreview();
  }

  window.ThermalReceipt = {
    openSettings: () => openPreviewModal(sampleReceiptData(), "settings"),
    openFromInvoice: (inv) => openPreviewModal(normalizeFromPublicInvoice(inv), "print"),
    openBySession: async (pcId) => {
      try {
        const d = await api(`/api/receipt/session/${pcId}`);
        await openPreviewModal(d, "print");
      } catch (e) {
        if (typeof toast === "function") toast("Gagal memuat struk sesi: " + e.message, "err");
      }
    },
    openByTx: async (txId) => {
      try {
        const d = await api(`/api/receipt/tx/${txId}`);
        await openPreviewModal(d, "print");
      } catch (e) {
        if (typeof toast === "function") toast("Gagal memuat struk transaksi: " + e.message, "err");
      }
    },
    openByPos: async (saleId) => {
      try {
        const d = await api(`/api/receipt/pos/${saleId}`);
        await openPreviewModal(d, "print");
      } catch (e) {
        if (typeof toast === "function") toast("Gagal memuat struk F&B: " + e.message, "err");
      }
    },
    printQuick: async (kind, id) => {
      if (kind === "session") return window.ThermalReceipt.openBySession(id);
      if (kind === "pos") return window.ThermalReceipt.openByPos(id);
      return window.ThermalReceipt.openByTx(id);
    },
  };
})();
