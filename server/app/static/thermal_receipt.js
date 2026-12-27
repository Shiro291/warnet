/* Thermal Receipt Printer (58mm 32-col default / 80mm 48-col / Custom mm).
   Supports 1-click direct print via:
   - Browser Print (USB/Wi-Fi/Windows driver; Chrome --kiosk-printing for silent 1-click)
   - Web Bluetooth BLE (direct raw ESC/POS bytes, GATT profiles per @point-of-sale/webbluetoothreceiptprinter)
   - WebUSB Cable (direct raw ESC/POS bytes, silent reconnect per @point-of-sale/webusbreceiptprinter)
   - RawBT Android Intent (classic Bluetooth SPP printers like Panda/Eppos/VSC/RPP02N)
   Zero external dependencies. */
"use strict";

(function () {
  if (window.__pgThermalReceiptLoaded) return;
  window.__pgThermalReceiptLoaded = true;

  const LS_KEY = "pg_thermal_receipt_cfg_v2";
  const DEFAULT_CFG = {
    paper_mm: 58,
    print_mode: "browser", // browser | ble | usb | rawbt
    auto_direct: false,    // true = 1-click print straight out without preview modal
    font_size: "md",
    show_logo: true,
    thanks_line: "Terima kasih sudah mampir!",
    sub_thanks: "Play More, Feel Premium!",
    instagram: "@premiumgaming.id",
    tiktok: "@premiumgaming.id",
    whatsapp: "",
    address_override: "",
    footer_note: "Simpan struk sebagai bukti.",
    ble_device_id: "",
    ble_device_name: "",
    usb_serial: "",
    usb_vendor: 0,
    usb_product: 0,
    usb_name: "",
  };

  // Verified GATT profiles from @point-of-sale/webbluetoothreceiptprinter
  const BLE_PROFILES = [
    { name: "Generic 18F0 (Xprinter/POS-58/MPT-II)", service: "000018f0-0000-1000-8000-00805f9b34fb", char: "00002af1-0000-1000-8000-00805f9b34fb" },
    { name: "Epson TM-P / Star ISSC", service: "49535343-fe7d-4ae5-8fa9-9fafd205e455", char: "49535343-8841-43f4-a8d4-ecbe34729bb3" },
    { name: "Nordic UART Printer", service: "6e400001-b5a3-f393-e0a9-e50e24dcca9e", char: "6e400002-b5a3-f393-e0a9-e50e24dcca9e" },
    { name: "FFF0 Thermal", service: "0000fff0-0000-1000-8000-00805f9b34fb", char: "0000fff2-0000-1000-8000-00805f9b34fb" },
    { name: "FFE0 Thermal", service: "0000ffe0-0000-1000-8000-00805f9b34fb", char: "0000ffe1-0000-1000-8000-00805f9b34fb" },
  ];

  let liveBleChar = null;
  let liveUsbDev = null;
  let liveUsbEp = 0;

  function loadLocalCfg() {
    try {
      const raw = localStorage.getItem(LS_KEY) || localStorage.getItem("pg_thermal_receipt_cfg_v1");
      if (!raw) return Object.assign({}, DEFAULT_CFG);
      return Object.assign({}, DEFAULT_CFG, JSON.parse(raw) || {});
    } catch (e) {
      return Object.assign({}, DEFAULT_CFG);
    }
  }
  function saveLocalCfg(cfg) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  function safePaperMm(v) {
    const n = Math.round(Number(v) || 58);
    return Math.max(48, Math.min(120, n));
  }
  // 58mm roll = 48mm printable = 384 dots = 32 Font-A chars; 80mm roll = 72mm printable = 576 dots = 48 chars
  function colsForMm(mm) {
    const w = safePaperMm(mm);
    if (w >= 76) return 48;
    if (w <= 60) return 32;
    return Math.max(32, Math.min(48, Math.floor((w - 10) / 1.5)));
  }

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function asciiSafe(v) {
    return String(v == null ? "" : v)
      .normalize("NFKD").replace(/[^\x20-\x7E]/g, " ")
      .replace(/\s+/g, " ").trim();
  }
  function rpShort(n) {
    const val = Math.round(Number(n) || 0);
    const sign = val < 0 ? "-" : "";
    return sign + Math.abs(val).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }
  function rp(n) {
    const val = Math.round(Number(n) || 0);
    const sign = val < 0 ? "-" : "";
    return sign + "Rp" + Math.abs(val).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }
  function shortDur(mins) {
    const m = Math.round(Math.abs(Number(mins) || 0));
    const h = Math.floor(m / 60), rem = m % 60;
    const sign = Number(mins) < 0 ? "-" : "";
    if (h > 0 && rem > 0) return `${sign}${h}j ${rem}m`;
    if (h > 0) return `${sign}${h}j`;
    return `${sign}${rem}m`;
  }
  function shortStamp(iso) {
    const d = iso ? new Date(iso) : new Date();
    const valid = Number.isNaN(d.getTime()) ? new Date() : d;
    try {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Jakarta",
        day: "2-digit", month: "2-digit", year: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false,
      }).formatToParts(valid);
      const get = t => (parts.find(p => p.type === t) || {}).value || "00";
      return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}`;
    } catch (e) {
      return valid.toISOString().slice(2, 16).replace("T", " ");
    }
  }
  function padLine(left, right, width) {
    const lRaw = String(left == null ? "" : left);
    const leadSpaces = (lRaw.match(/^ +/) || [""])[0].slice(0, 4);
    const l = leadSpaces + asciiSafe(lRaw), r = asciiSafe(right);
    if (l.length + r.length + 1 <= width) {
      return l + " ".repeat(width - l.length - r.length) + r;
    }
    const maxL = Math.max(4, width - r.length - 1);
    return l.slice(0, maxL) + " " + r;
  }
  function centerLine(txt, width) {
    const s = asciiSafe(txt).slice(0, width);
    const pad = Math.max(0, Math.floor((width - s.length) / 2));
    return " ".repeat(pad) + s;
  }
  function wrapText(txt, width) {
    const words = asciiSafe(txt).split(" ").filter(Boolean);
    const lines = [];
    let cur = "";
    for (const w of words) {
      if (!cur) cur = w.slice(0, width);
      else if (cur.length + 1 + w.length <= width) cur += " " + w;
      else { lines.push(cur); cur = w.slice(0, width); }
    }
    if (cur) lines.push(cur);
    return lines;
  }
  // Smart readable abbreviations so every item fits cleanly at a glance on 58mm (32 chars)
  function shortItemName(it) {
    let nm = asciiSafe(it.nama || "Item");
    nm = nm.replace(/^Tambah Waktu\s+/i, "Tmbh ")
      .replace(/^Kurangi Waktu\s*\(?/i, "Krng ")
      .replace(/^Sisa Member\s+/i, "Sisa ")
      .replace(/^Promo:\s*/i, "")
      .replace(/\s*\(PS\d\)\s*$/i, "")
      .replace(/\)\s*$/, "")
      .replace(/\s*\(BONUS\)/i, " [FREE]");
    if (it.is_promo || it.kind === "bonus") return "[PROMO] " + nm;
    if (it.kind === "refund" || Number(it.subtotal || 0) < 0) return "[REFUND] " + nm;
    return nm;
  }
  function currentCashierText(data) {
    const u = (typeof S !== "undefined" && S && S.user) || null;
    const pName = data.printed_by || (u ? (u.full_name || u.username) : "") || data.tx_cashier || "-";
    const pUser = data.printed_by_username || (u ? u.username : "") || "";
    const clean = asciiSafe(pName);
    if (pUser && clean.toLowerCase() !== asciiSafe(pUser).toLowerCase() && clean.length <= 16) {
      return `${clean}`;
    }
    return clean || asciiSafe(pUser) || "-";
  }
  function parseShortQtyPrice(it) {
    if (it.is_promo || it.kind === "bonus") {
      return asciiSafe(it.qty_label || "Bonus").replace(/\s*menit\s*/gi, "m ").replace(/\s*GRATIS/gi, " GRATIS");
    }
    if (it.kind === "fnb") {
      const m = String(it.qty_label || "1").match(/[\d.]+/);
      const q = m ? m[0] : "1";
      return `${q} x ${rpShort(it.unit_price || 0)}`;
    }
    if (it.kind === "refund") {
      const m = String(it.detail_line || it.qty_label || "").match(/-?\d+\s*j(?:\s*\d+\s*m)?|-?\d+\s*m/i);
      const dur = m ? m[0] : asciiSafe(it.qty_label || "");
      const p = Math.abs(Number(it.unit_price || 0));
      return p > 0 ? `${dur} x ${rpShort(p)}/j` : dur;
    }
    // Sewa / add_time
    let durStr = "";
    const rawDetail = String(it.detail_line || "");
    const hm = rawDetail.match(/(\d+)\s*jam(?:\s*(\d+)\s*mnt)?/i);
    const mm = rawDetail.match(/^(\d+)\s*mnt/i);
    if (hm) durStr = hm[2] ? `${hm[1]}j${hm[2]}m` : `${hm[1]}j`;
    else if (mm) durStr = `${mm[1]}m`;
    else durStr = asciiSafe(it.qty_label || "").replace(/\s*jam\s*/gi, "j").replace(/\s*(mnt|menit)\s*/gi, "m").trim();
    const pph = Number(it.unit_price || 0);
    if (pph <= 0) return `${durStr} x Rp0 (FREE)`;
    return `${durStr} x ${rpShort(pph)}/j`;
  }
  function compactTotalQty(lbl) {
    return asciiSafe(lbl || "")
      .replace(/\s*jam\s*/gi, "j ")
      .replace(/\s*mnt\s*/gi, "m ")
      .replace(/\s*menit\s*/gi, "m ")
      .replace(/\s*item\s*/gi, " itm")
      .replace(/\s+/g, " ").trim();
  }

  // Build exact 32-col (58mm) or 48-col (80mm) structured lines used by BOTH visual preview AND raw ESC/POS
  function buildLines(data, cfg) {
    const W = colsForMm(cfg.paper_mm);
    const sepEq = "=".repeat(W);
    const sepDash = "-".repeat(W);
    const cafe = asciiSafe(data.cafe_name || "Premium Gaming").toUpperCase();
    const tagline = asciiSafe(data.tagline || "PS Rental");
    const addr = asciiSafe((cfg.address_override || "").trim() || (data.cafe_address || "").trim());
    const rawPhone = (cfg.whatsapp || "").trim() || (data.cafe_phone || "").trim();
    const phone = asciiSafe(rawPhone);
    const isSamplePreview = Boolean(data.is_sample);
    const txTs = shortStamp(data.sold_at);
    const prtTs = shortStamp(data.printed_at || new Date().toISOString());
    const kasir = currentCashierText(data);
    const pay = asciiSafe(String(data.pay_method || "TUNAI").toUpperCase());
    const total = Math.round(Number(data.total) || 0);
    const normalTotal = Math.round(Number(data.normal_total) || total);
    const discAmt = Math.round(Number(data.discount_amount) || 0);
    const totalSavings = Math.max(0, Math.round(Number(data.total_savings) || Math.max(0, normalTotal - total)));

    const out = []; // { text, bold?, center?, big?, sep?, kv?, social?, saveBox?, total? }
    out.push({ text: cafe, bold: true, center: true, big: cafe.length <= Math.floor(W / 2) });
    if (tagline) out.push({ text: tagline, center: true });
    if (addr) wrapText(addr, W).forEach(l => out.push({ text: l, center: true }));
    if (phone) out.push({ text: `WA: ${phone}`, center: true });
    else if (isSamplePreview) out.push({ text: `WA: 08xx-xxxx-xxxx`, center: true });
    out.push({ text: sepEq, bold: true, sep: "thick" });
    out.push({ text: padLine("No", data.invoice_no || "-", W), kv: ["No", data.invoice_no || "-"] });
    out.push({ text: padLine("Tanggal", txTs, W), kv: ["Tanggal", txTs] });
    if (prtTs !== txTs) out.push({ text: padLine("Dicetak", prtTs, W), kv: ["Dicetak", prtTs] });
    if (data.unit_name) out.push({ text: padLine("Unit", asciiSafe(data.unit_name), W), bold: true, kv: ["Unit", asciiSafe(data.unit_name)] });
    out.push({ text: padLine("Kasir", kasir, W), kv: ["Kasir", kasir] });
    if (data.is_void) {
      out.push({ text: centerLine("** VOID / BATAL **", W), bold: true, center: true });
    }
    out.push({ text: sepDash, sep: "thin" });

    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) {
      out.push({ text: centerLine("(Tanpa rincian)", W), center: true });
    } else {
      for (const it of items) {
        const isPromo = Boolean(it.is_promo) || String(it.kind || "") === "bonus";
        wrapText(shortItemName(it), W).forEach(l => out.push({ text: l, bold: true }));
        const leftDet = "  " + parseShortQtyPrice(it);
        const rightAmt = isPromo ? "Rp0" : rp(it.subtotal || 0);
        out.push({ text: padLine(leftDet, rightAmt, W), kv: [leftDet.trim(), rightAmt], indent: true });
        const normP = Number(it.normal_unit_price || 0), curP = Number(it.unit_price || 0);
        if (!isPromo && Number(it.subtotal || 0) >= 0 && normP > curP && curP > 0) {
          out.push({ text: padLine(`  Normal ${rpShort(normP)}/j`, `-${rpShort(it.savings || 0)}`, W), kv: [`Normal ${rpShort(normP)}/j`, `-${rpShort(it.savings || 0)}`], indent: true, muted: true });
        }
      }
    }

    out.push({ text: sepEq, bold: true, sep: "thick" });
    if (data.total_qty_label) out.push({ text: padLine("Total", compactTotalQty(data.total_qty_label), W), kv: ["Total", compactTotalQty(data.total_qty_label)] });
    if (totalSavings > 0 && normalTotal > total) out.push({ text: padLine("Normal", rp(normalTotal), W), kv: ["Normal", rp(normalTotal)] });
    if (discAmt > 0) out.push({ text: padLine("Diskon", "-" + rp(discAmt), W), kv: ["Diskon", "-" + rp(discAmt)] });
    out.push({ text: padLine("TOTAL", rp(total), W), bold: true, total: true, kv: ["TOTAL", rp(total)] });
    out.push({ text: padLine("Bayar", pay, W), bold: true, kv: ["Bayar", pay] });
    if (totalSavings > 0) {
      out.push({ text: sepDash, sep: "thin" });
      out.push({ text: `HEMAT ${rp(totalSavings)}`, bold: true, center: true, saveBox: true });
    }
    if ((data.note || "").trim()) {
      wrapText("Catatan: " + data.note.trim(), W).forEach(l => out.push({ text: l }));
    }
    out.push({ text: sepDash, sep: "thin" });
    if ((cfg.thanks_line || "").trim()) wrapText(cfg.thanks_line, W).forEach(l => out.push({ text: l, bold: true, center: true }));
    if ((cfg.sub_thanks || "").trim()) wrapText(cfg.sub_thanks, W).forEach(l => out.push({ text: l, center: true }));
    if ((cfg.footer_note || "").trim()) wrapText(cfg.footer_note, W).forEach(l => out.push({ text: l, center: true }));
    if ((cfg.instagram || "").trim()) out.push({ text: asciiSafe(`IG: ${cfg.instagram.trim()}`), bold: true, center: true, social: "ig", handle: cfg.instagram.trim() });
    if ((cfg.tiktok || "").trim()) out.push({ text: asciiSafe(`TikTok: ${cfg.tiktok.trim()}`), bold: true, center: true, social: "tt", handle: cfg.tiktok.trim() });
    return out;
  }

  // Convert logo image to monochrome ESC/POS raster bitmap (GS v 0)
  async function imageToEscPosRaster(logoSrc, maxWidthDots) {
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = "anonymous";
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = logoSrc;
      });
      const targetW = Math.min(maxWidthDots, 160);
      const scale = targetW / (img.naturalWidth || img.width || targetW);
      const w = Math.ceil(targetW / 8) * 8;
      const h = Math.max(8, Math.min(160, Math.round((img.naturalHeight || img.height || targetW) * scale)));
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      const dx = Math.round((w - (img.naturalWidth || targetW) * scale) / 2);
      ctx.drawImage(img, dx, 0, Math.round((img.naturalWidth || targetW) * scale), h);
      const px = ctx.getImageData(0, 0, w, h).data;
      const wb = w / 8;
      const raster = new Uint8Array(8 + wb * h);
      raster[0] = 0x1D; raster[1] = 0x76; raster[2] = 0x30; raster[3] = 0x00;
      raster[4] = wb & 0xFF; raster[5] = (wb >> 8) & 0xFF;
      raster[6] = h & 0xFF; raster[7] = (h >> 8) & 0xFF;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
          if (lum < 145 && px[i + 3] > 60) {
            raster[8 + y * wb + (x >> 3)] |= (0x80 >> (x & 7));
          }
        }
      }
      return raster;
    } catch (e) {
      return null;
    }
  }

  async function encodeEscPosBytes(data, cfg) {
    const enc = new TextEncoder();
    const chunks = [];
    const push = (arr) => chunks.push(arr instanceof Uint8Array ? arr : new Uint8Array(arr));
    push([0x1B, 0x40]); // ESC @ initialize
    push([0x1B, 0x61, 0x01]); // center
    if (cfg.show_logo !== false) {
      const rawLogo = data.logo_url || "/static/logo.png";
      const logoSrc = rawLogo.startsWith("http") || rawLogo.startsWith("data:") ? rawLogo : (rawLogo.startsWith("/") ? rawLogo : "/static/logo.png");
      const dots = safePaperMm(cfg.paper_mm) >= 76 ? 240 : 160;
      const raster = await imageToEscPosRaster(logoSrc, dots);
      if (raster) { push(raster); push([0x0A]); }
    }
    const lines = buildLines(data, cfg);
    for (const l of lines) {
      push([0x1B, 0x61, l.center ? 0x01 : 0x00]);
      push([0x1B, 0x45, l.bold ? 0x01 : 0x00]);
      push([0x1D, 0x21, l.big ? 0x11 : 0x00]);
      push(enc.encode(l.text + "\n"));
    }
    push([0x1D, 0x21, 0x00, 0x1B, 0x45, 0x00, 0x1B, 0x61, 0x00]);
    push([0x0A, 0x0A, 0x0A]);
    push([0x1D, 0x56, 0x01]); // GS V 1 partial cut (per Context7 ReceiptPrinterEncoder)
    let len = 0; for (const c of chunks) len += c.length;
    const out = new Uint8Array(len);
    let off = 0; for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  }

  function bytesToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  async function findBleCharacteristic(server) {
    for (const prof of BLE_PROFILES) {
      try {
        const svc = await server.getPrimaryService(prof.service);
        const ch = await svc.getCharacteristic(prof.char);
        return ch;
      } catch (e) {}
    }
    throw new Error("Karakteristik ESC/POS Bluetooth tidak ditemukan di printer ini. Coba mode RawBT (Android) atau Browser Print.");
  }

  async function ensureBleConnected(cfg, allowPicker) {
    if (liveBleChar && liveBleChar.service && liveBleChar.service.device && liveBleChar.service.device.gatt.connected) {
      return liveBleChar;
    }
    if (!navigator.bluetooth) throw new Error("Browser ini belum mendukung Web Bluetooth. Pakai Chrome atau mode RawBT/Browser.");
    let device = null;
    if (cfg.ble_device_id && typeof navigator.bluetooth.getDevices === "function") {
      try {
        const devs = await navigator.bluetooth.getDevices();
        device = devs.find(d => d.id === cfg.ble_device_id) || null;
      } catch (e) {}
    }
    if (!device) {
      if (!allowPicker) return null;
      device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: BLE_PROFILES.map(p => p.service),
      });
    }
    const server = await device.gatt.connect();
    const ch = await findBleCharacteristic(server);
    liveBleChar = ch;
    cfg.ble_device_id = device.id || "";
    cfg.ble_device_name = device.name || "Printer BLE";
    saveLocalCfg(cfg);
    return ch;
  }

  async function writeBleBytes(ch, bytes) {
    const chunk = 160;
    for (let i = 0; i < bytes.length; i += chunk) {
      const part = bytes.slice(i, i + chunk);
      if (typeof ch.writeValueWithoutResponse === "function" && ch.properties && ch.properties.writeWithoutResponse) {
        await ch.writeValueWithoutResponse(part);
      } else {
        await ch.writeValue(part);
      }
      await new Promise(r => setTimeout(r, 18));
    }
  }

  async function openUsbDevice(dev) {
    await dev.open();
    if (!dev.configuration) await dev.selectConfiguration(1);
    let epNum = 0, ifNum = 0;
    for (const iface of dev.configuration.interfaces) {
      const alt = iface.alternate;
      const outEp = (alt.endpoints || []).find(e => e.direction === "out");
      if (outEp) { ifNum = iface.interfaceNumber; epNum = outEp.endpointNumber; break; }
    }
    if (!epNum) throw new Error("Endpoint USB OUT printer tidak ditemukan.");
    await dev.claimInterface(ifNum);
    liveUsbDev = dev;
    liveUsbEp = epNum;
    return { dev, epNum };
  }

  async function ensureUsbConnected(cfg, allowPicker) {
    if (liveUsbDev && liveUsbDev.opened && liveUsbEp) return { dev: liveUsbDev, epNum: liveUsbEp };
    if (!navigator.usb) throw new Error("Browser ini belum mendukung WebUSB. Pakai Chrome atau mode Browser Print.");
    let dev = null;
    try {
      const devs = await navigator.usb.getDevices();
      if (cfg.usb_serial) dev = devs.find(d => d.serialNumber === cfg.usb_serial) || null;
      if (!dev && cfg.usb_vendor && cfg.usb_product) dev = devs.find(d => d.vendorId === cfg.usb_vendor && d.productId === cfg.usb_product) || null;
    } catch (e) {}
    if (!dev) {
      if (!allowPicker) return null;
      dev = await navigator.usb.requestDevice({ filters: [{ classCode: 7 }] }).catch(() => navigator.usb.requestDevice({ filters: [] }));
    }
    const res = await openUsbDevice(dev);
    cfg.usb_serial = dev.serialNumber || "";
    cfg.usb_vendor = dev.vendorId || 0;
    cfg.usb_product = dev.productId || 0;
    cfg.usb_name = dev.productName || "Printer USB";
    saveLocalCfg(cfg);
    return res;
  }

  const IG_SVG = `<svg class="tic" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="2.5" width="19" height="19" rx="5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.5" cy="6.5" r="1.2" fill="#000" stroke="none"/></svg>`;
  const TT_SVG = `<svg class="tic" viewBox="0 0 24 24" fill="#000"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z"/></svg>`;

  function buildBrowserHtml(data, cfg) {
    const mm = safePaperMm(cfg.paper_mm);
    const lines = buildLines(data, cfg);
    const padMm = mm >= 74 ? 4 : 3.5;
    const fpx = mm >= 76 ? 11 : 10.2;
    const rawLogo = data.logo_url || "/static/logo.png";
    const logoSrc = rawLogo.startsWith("http") || rawLogo.startsWith("data:") ? rawLogo : (rawLogo.startsWith("/") ? rawLogo : "/static/logo.png");
    const socItems = [];
    const bodyParts = [];
    for (const l of lines) {
      if (l.social) {
        socItems.push(`<span class="tsoc">${l.social === "ig" ? IG_SVG : TT_SVG}<span>${esc(l.handle)}</span></span>`);
        continue;
      }
      if (l.sep === "thick") { bodyParts.push(`<div class="tsep thick"></div>`); continue; }
      if (l.sep === "thin") { bodyParts.push(`<div class="tsep thin"></div>`); continue; }
      if (l.kv) {
        const cls = ["tkv", l.bold ? "b" : "", l.total ? "tot" : "", l.indent ? "ind" : "", l.muted ? "mut" : ""].filter(Boolean).join(" ");
        bodyParts.push(`<div class="${cls}"><span>${esc(l.kv[0])}</span><span>${esc(l.kv[1])}</span></div>`);
        continue;
      }
      const cls = ["tl", l.bold ? "b" : "", l.big ? "big" : "", l.center ? "c" : "", l.saveBox ? "sbox" : ""].filter(Boolean).join(" ");
      bodyParts.push(`<div class="${cls}">${esc(l.text)}</div>`);
    }
    if (socItems.length) {
      bodyParts.push(`<div class="tsoc-wrap">${socItems.join("")}</div>`);
    }
    return {
      css: `
        @page{size:${mm}mm auto;margin:0}
        *{box-sizing:border-box}
        html,body{margin:0;padding:0;background:#fff;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}
        .tp{width:${mm}mm;padding:${padMm}mm ${padMm}mm 6mm;font-family:"JetBrains Mono","Courier New",Courier,monospace;font-size:${fpx}px;line-height:1.38;color:#000;background:#fff}
        .tsep{width:100%;margin:5px 0}
        .tsep.thick{border-top:2px solid #000}
        .tsep.thin{border-top:1px dashed #000}
        .tkv{display:flex;justify-content:space-between;align-items:baseline;gap:8px;width:100%;font-variant-numeric:tabular-nums}
        .tkv span:first-child{text-align:left}
        .tkv span:last-child{text-align:right;white-space:nowrap}
        .tkv.b{font-weight:700}
        .tkv.ind{padding-left:6px}
        .tkv.mut{font-size:.9em}
        .tkv.tot{font-size:1.12em;margin:2px 0;padding-top:2px;border-top:1px dashed #000}
        .tl{width:100%;word-break:break-word}
        .tl.c{text-align:center}
        .tl.b{font-weight:700}
        .tl.big{font-size:1.28em;letter-spacing:.5px;margin-bottom:1px}
        .tl.sbox{border:1.5px solid #000;padding:3px 4px;margin:2px 0;letter-spacing:.3px}
        .tsoc-wrap{display:flex;flex-direction:column;align-items:center;gap:3px;margin-top:5px}
        .tsoc{display:inline-flex;align-items:center;gap:5px;font-weight:700;font-size:.95em}
        .tic{width:12px;height:12px;flex-shrink:0;display:block}
        .tlogo{display:block;width:${mm >= 76 ? 18 : 14}mm;height:${mm >= 76 ? 18 : 14}mm;object-fit:contain;margin:0 auto 2.5mm;filter:grayscale(1) contrast(2.2) brightness(1.06);border-radius:50%}
      `,
      inner: `<div class="tp">${cfg.show_logo !== false ? `<img class="tlogo" src="${esc(logoSrc)}" alt="" onerror="this.style.display='none'">` : ""}${bodyParts.join("")}</div>`,
    };
  }

  function printViaBrowser(data, cfg) {
    const built = buildBrowserHtml(data, cfg);
    const full = `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Struk ${esc(data.invoice_no || "58mm")}</title><style>${built.css}</style></head><body>${built.inner}</body></html>`;
    const old = document.getElementById("pg-thermal-iframe"); if (old) old.remove();
    const iframe = document.createElement("iframe");
    iframe.id = "pg-thermal-iframe";
    iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow.document;
    doc.open(); doc.write(full); doc.close();
    const fire = () => {
      try { iframe.contentWindow.focus(); iframe.contentWindow.print(); }
      catch (e) { if (typeof toast === "function") toast("Gagal buka dialog print: " + e.message, "err"); }
      setTimeout(() => { if (iframe.isConnected) iframe.remove(); }, 60000);
    };
    const img = doc.querySelector("img");
    if (!img || img.complete) setTimeout(fire, 100);
    else { img.onload = () => setTimeout(fire, 80); img.onerror = () => setTimeout(fire, 80); setTimeout(fire, 1400); }
  }

  async function executePrint(data, cfg, allowPicker) {
    const mode = cfg.print_mode || "browser";
    if (mode === "ble") {
      const ch = await ensureBleConnected(cfg, allowPicker);
      if (!ch) throw new Error("Printer Bluetooth belum terhubung. Klik Pasangkan Bluetooth sekali di Atur Struk Thermal.");
      const bytes = await encodeEscPosBytes(data, cfg);
      await writeBleBytes(ch, bytes);
      if (typeof toast === "function") toast("Struk terkirim ke " + (cfg.ble_device_name || "Bluetooth"), "ok");
      return true;
    }
    if (mode === "usb") {
      const u = await ensureUsbConnected(cfg, allowPicker);
      if (!u) throw new Error("Printer USB belum dipasangkan. Klik Pasangkan Kabel USB sekali di Atur Struk Thermal.");
      const bytes = await encodeEscPosBytes(data, cfg);
      await u.dev.transferOut(u.epNum, bytes);
      if (typeof toast === "function") toast("Struk terkirim ke " + (cfg.usb_name || "Printer USB"), "ok");
      return true;
    }
    if (mode === "rawbt") {
      const bytes = await encodeEscPosBytes(data, cfg);
      const b64 = bytesToBase64(bytes);
      location.href = "rawbt:base64," + b64;
      if (typeof toast === "function") toast("Mengirim struk ke aplikasi RawBT...", "ok");
      return true;
    }
    printViaBrowser(data, cfg);
    return true;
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
      const payload = {
        paper_mm: cfg.paper_mm, font_size: cfg.font_size, show_logo: cfg.show_logo,
        thanks_line: cfg.thanks_line, sub_thanks: cfg.sub_thanks,
        instagram: cfg.instagram, tiktok: cfg.tiktok, whatsapp: cfg.whatsapp,
        address_override: cfg.address_override, footer_note: cfg.footer_note,
      };
      await api("/api/receipt/settings", { method: "POST", body: JSON.stringify(payload) });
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
      is_sample: true,
      logo_url: b.logo_url || "/static/logo.png",
      invoice_no: "SES-69",
      sold_at: new Date().toISOString(),
      printed_at: new Date().toISOString(),
      printed_by: "Budi",
      unit_name: "PS5 01",
      pay_method: "TUNAI",
      items: [
        { kind: "sale", nama: "Sewa PS5 01 (PS5)", qty_label: "2 jam", unit_price: 20000, normal_unit_price: 25000, subtotal: 40000, savings: 10000 },
        { kind: "bonus", nama: "PROMO2J30M", qty_label: "30m GRATIS", unit_price: 0, subtotal: 0, savings: 12500, is_promo: true },
        { kind: "fnb", nama: "Sosis", qty_label: "2x", unit_price: 10000, detail_line: "2 x Rp 10.000", subtotal: 20000, savings: 0 },
      ],
      total_qty_label: "2j 30m + 2 item",
      normal_total: 82500,
      discount_amount: 0,
      total_savings: 22500,
      total: 60000,
    };
  }

  function normalizeFromPublicInvoice(inv) {
    const rawItems = Array.isArray(inv.items) ? inv.items : [];
    const items = rawItems.map(it => ({
      kind: inv.type === "fnb" ? "fnb" : "sale",
      nama: it.nama || "Item",
      qty_label: it.detail || (it.qty != null ? String(it.qty) : "1"),
      unit_price: it.harga != null ? Number(it.harga) : 0,
      detail_line: it.detail || "",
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
      pay_method: inv.pay_method || "TUNAI",
      is_void: Boolean(inv.is_void),
      items,
      total_qty_label: `${items.length} item`,
      normal_total: Number(inv.total || 0) + disc,
      discount_amount: disc,
      total_savings: disc,
      total: Number(inv.total || 0),
      note: inv.note || "",
    };
  }

  function injectModalCss() {
    if (document.getElementById("pg-tr-style")) return;
    const s = document.createElement("style");
    s.id = "pg-tr-style";
    s.textContent = `
      .pg-tr-back{position:fixed;inset:0;z-index:99980;background:rgba(4,6,12,.82);backdrop-filter:blur(7px);display:flex;align-items:center;justify-content:center;padding:14px}
      .pg-tr-modal{width:100%;max-width:820px;max-height:92vh;background:#111520;border:1px solid #2b3348;border-radius:16px;box-shadow:0 26px 70px rgba(0,0,0,.7);color:#f1f4f9;display:flex;flex-direction:column;overflow:hidden;font-family:"Plus Jakarta Sans",system-ui,sans-serif}
      .pg-tr-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 18px;border-bottom:1px solid #232a3c;background:#0c0f16}
      .pg-tr-head h3{margin:0;font-size:15.5px;font-weight:700}
      .pg-tr-x{background:transparent;border:1px solid transparent;color:#9aa5ba;width:32px;height:32px;min-height:32px;border-radius:8px;font-size:19px;cursor:pointer}
      .pg-tr-x:hover{background:#1c2333;color:#fff}
      .pg-tr-grid{display:grid;grid-template-columns:minmax(260px,1fr) minmax(260px,330px);overflow:auto;flex:1}
      .pg-tr-ctrl{padding:16px 18px;border-right:1px solid #232a3c;display:flex;flex-direction:column;gap:10px;font-size:12.5px}
      .pg-tr-ctrl label{margin:0 0 4px;font-size:11.5px;color:#9aa5ba;display:block;font-weight:600}
      .pg-tr-ctrl input,.pg-tr-ctrl select{width:100%;min-height:36px;padding:6px 10px;background:#080a0f;border:1px solid #333d57;border-radius:8px;color:#f1f4f9;font:400 12.5px/1.35 "Plus Jakarta Sans",system-ui,sans-serif;box-sizing:border-box}
      .pg-tr-seg{display:flex;gap:6px;flex-wrap:wrap}
      .pg-tr-seg button{flex:1;min-height:34px;padding:6px 8px;font-size:12px;border-radius:8px;background:#171c2a;border:1px solid #333d57;color:#c7d0e0;cursor:pointer;font-weight:600}
      .pg-tr-seg button.active{background:#0ea5e9;border-color:#0ea5e9;color:#04121d}
      .pg-tr-stage{padding:18px;background:#080a0f;display:flex;flex-direction:column;align-items:center;gap:8px;overflow:auto}
      .pg-tr-paper{background:#fff;color:#000;box-shadow:0 12px 34px rgba(0,0,0,.55);border-radius:3px;padding:12px 10px;width:100%;max-width:255px}
      .pg-tr-paper.wide{max-width:310px}
      .pg-tr-pill{font-size:11px;color:#9aa5ba;background:#171c2a;border:1px solid #2b3348;padding:4px 10px;border-radius:999px}
      .pg-tr-pair{padding:10px;border-radius:9px;background:#0c0f16;border:1px solid #232a3c;display:flex;flex-direction:column;gap:8px}
      .pg-tr-foot{display:flex;gap:8px;justify-content:flex-end;align-items:center;flex-wrap:wrap;padding:12px 18px;border-top:1px solid #232a3c;background:#0c0f16}
      .pg-tr-btn{min-height:38px;padding:8px 16px;border-radius:9px;font:600 13px/1 "Plus Jakarta Sans",system-ui,sans-serif;cursor:pointer;border:1px solid #333d57;background:#171c2a;color:#e5e9f2}
      .pg-tr-btn.primary{background:#0ea5e9;border-color:#0ea5e9;color:#04121d}
      .pg-tr-btn:hover{filter:brightness(1.08)}
      @media(max-width:720px){.pg-tr-grid{grid-template-columns:1fr}.pg-tr-ctrl{border-right:none;border-bottom:1px solid #232a3c}}
    `;
    document.head.appendChild(s);
  }

  async function openPreviewModal(receiptData, mode) {
    injectModalCss();
    let cfg = Object.assign({}, loadLocalCfg(), (receiptData && receiptData.settings) || {});
    if (!receiptData || !receiptData.settings) {
      const srv = await fetchServerCfg();
      if (srv) cfg = Object.assign({}, loadLocalCfg(), srv, {
        print_mode: loadLocalCfg().print_mode,
        auto_direct: loadLocalCfg().auto_direct,
        ble_device_id: loadLocalCfg().ble_device_id,
        ble_device_name: loadLocalCfg().ble_device_name,
        usb_serial: loadLocalCfg().usb_serial,
        usb_vendor: loadLocalCfg().usb_vendor,
        usb_product: loadLocalCfg().usb_product,
        usb_name: loadLocalCfg().usb_name,
      });
    }
    const isOwner = typeof isOwnerRole === "function" ? isOwnerRole() : false;
    const isSettingsOnly = mode === "settings";
    const back = document.createElement("div");
    back.className = "pg-tr-back";

    back.innerHTML = `
      <div class="pg-tr-modal" onclick="event.stopPropagation()">
        <div class="pg-tr-head">
          <h3>${isSettingsOnly ? "Pengaturan Printer & Preview Struk 58mm" : "Struk Thermal 58mm (32 Karakter/Baris)"}</h3>
          <button type="button" class="pg-tr-x" id="tr-x" aria-label="Tutup">&times;</button>
        </div>
        <div class="pg-tr-grid">
          <div class="pg-tr-ctrl">
            <div class="pg-tr-pair">
              <label style="margin:0;color:#e5e9f2">Koneksi Printer (Setting Sekali, Habis Itu 1 Klik)</label>
              <select id="tr-mode">
                <option value="browser">Kabel USB / Driver / Wi-Fi (Dialog Browser)</option>
                <option value="ble">Bluetooth BLE Langsung (Tanpa Dialog)</option>
                <option value="usb">Kabel USB Langsung WebUSB (Tanpa Dialog)</option>
                <option value="rawbt">Bluetooth Klasik Android (via RawBT)</option>
              </select>
              <div id="tr-pair-row" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <button type="button" class="pg-tr-btn" id="tr-pair-btn" style="min-height:34px;font-size:12px">Pasangkan Printer</button>
                <span id="tr-pair-status" style="font-size:11.5px;color:#9aa5ba"></span>
              </div>
              <label style="display:flex;gap:8px;align-items:center;margin:2px 0 0;cursor:pointer;color:#bae6fd;font-weight:500">
                <input id="tr-auto" type="checkbox" style="width:16px;min-height:16px;accent-color:#0ea5e9">
                <span>Aktifkan 1-Klik Cetak Langsung (lewati preview)</span>
              </label>
            </div>
            <div>
              <label>Ukuran Kertas</label>
              <div class="pg-tr-seg" id="tr-paper-seg">
                <button type="button" data-mm="58">58mm (32 kol)</button>
                <button type="button" data-mm="80">80mm (48 kol)</button>
                <button type="button" data-mm="custom">Custom</button>
              </div>
              <div style="margin-top:6px;display:flex;gap:8px;align-items:center">
                <input id="tr-mm-inp" type="number" min="48" max="120" value="${safePaperMm(cfg.paper_mm)}" style="width:84px">
                <span id="tr-col-info" style="color:#9aa5ba;font-size:11.5px"></span>
                <label style="display:flex;gap:6px;align-items:center;margin:0 0 0 auto;cursor:pointer;color:#e5e9f2;white-space:nowrap">
                  <input id="tr-logo-chk" type="checkbox" style="width:15px;min-height:15px;accent-color:#0ea5e9"> Logo B&amp;W
                </label>
              </div>
            </div>
            <details ${isSettingsOnly ? "open" : ""} style="border:1px solid #232a3c;border-radius:9px;padding:8px 10px;background:#0c0f16">
              <summary style="cursor:pointer;font-weight:600;color:#c7d0e0">Edit Ucapan &amp; Sosmed di Struk</summary>
              <div style="margin-top:8px;display:flex;flex-direction:column;gap:7px">
                <div><label>Instagram</label><input id="tr-ig" placeholder="@akun.instagram" value="${esc(cfg.instagram || "")}"></div>
                <div><label>TikTok</label><input id="tr-tt" placeholder="@akun.tiktok" value="${esc(cfg.tiktok || "")}"></div>
                <div><label>WhatsApp / Telp Rental</label><input id="tr-wa" placeholder="08xx-xxxx-xxxx (nomor rental)" value="${esc(cfg.whatsapp || "")}"></div>
                <div><label>Alamat (opsional)</label><input id="tr-addr" placeholder="Jl. Contoh No. 12" value="${esc(cfg.address_override || "")}"></div>
                <div><label>Ucapan Terima Kasih</label><input id="tr-thanks" value="${esc(cfg.thanks_line || "")}"></div>
                <div><label>Slogan Bawah</label><input id="tr-sub" value="${esc(cfg.sub_thanks || "")}"></div>
                <div><label>Catatan Kaki</label><input id="tr-fnote" value="${esc(cfg.footer_note || "")}"></div>
              </div>
            </details>
          </div>
          <div class="pg-tr-stage">
            <span class="pg-tr-pill" id="tr-badge">Preview Asli 58mm · 32 karakter/baris</span>
            ${receiptData && receiptData.has_member_wa ? `<span class="pg-tr-pill" style="color:#86efac;border-color:rgba(34,197,94,.4);background:rgba(34,197,94,.1)">WA member aktif - otomatis kirim saat cetak</span>` : ""}
            <div class="pg-tr-paper" id="tr-preview"></div>
          </div>
        </div>
        <div class="pg-tr-foot">
          <button type="button" class="pg-tr-btn" id="tr-save-cfg">${isOwner ? "Simpan Pengaturan" : "Simpan di Perangkat"}</button>
          <button type="button" class="pg-tr-btn primary" id="tr-print">Cetak Struk Sekarang</button>
        </div>
      </div>`;

    document.body.appendChild(back);
    back.addEventListener("mousedown", e => { if (e.target === back) back.remove(); });
    back.querySelector("#tr-x").onclick = () => back.remove();

    const modeSel = back.querySelector("#tr-mode");
    const pairRow = back.querySelector("#tr-pair-row");
    const pairBtn = back.querySelector("#tr-pair-btn");
    const pairStatus = back.querySelector("#tr-pair-status");
    const autoChk = back.querySelector("#tr-auto");
    const mmInp = back.querySelector("#tr-mm-inp");
    const colInfo = back.querySelector("#tr-col-info");
    const logoChk = back.querySelector("#tr-logo-chk");
    const previewEl = back.querySelector("#tr-preview");
    const badgeEl = back.querySelector("#tr-badge");
    const segBtns = Array.from(back.querySelectorAll("#tr-paper-seg button"));

    modeSel.value = cfg.print_mode || "browser";
    autoChk.checked = !!cfg.auto_direct;
    logoChk.checked = cfg.show_logo !== false;

    const syncUi = () => {
      const m = modeSel.value;
      if (m === "ble") {
        pairRow.style.display = "flex";
        pairBtn.textContent = "Pasangkan Bluetooth BLE";
        pairStatus.textContent = cfg.ble_device_name ? `Tersimpan: ${cfg.ble_device_name}` : "Belum dipasangkan";
      } else if (m === "usb") {
        pairRow.style.display = "flex";
        pairBtn.textContent = "Pasangkan Kabel USB";
        pairStatus.textContent = cfg.usb_name ? `Tersimpan: ${cfg.usb_name}` : "Belum dipasangkan";
      } else if (m === "rawbt") {
        pairRow.style.display = "flex";
        pairBtn.textContent = "Tes RawBT";
        pairStatus.textContent = "Install app RawBT di Android lalu pairing Bluetooth sekali";
      } else {
        pairRow.style.display = "none";
      }
      const mm = safePaperMm(cfg.paper_mm), cols = colsForMm(mm);
      colInfo.textContent = `mm (${cols} kar)`;
      badgeEl.textContent = `Preview Asli ${mm}mm · ${cols} karakter/baris`;
      previewEl.classList.toggle("wide", mm >= 76);
      segBtns.forEach(b => {
        const t = b.dataset.mm;
        b.classList.toggle("active", (t === "58" && mm === 58) || (t === "80" && mm === 80) || (t === "custom" && mm !== 58 && mm !== 80));
      });
    };

    const readCfg = () => {
      cfg.print_mode = modeSel.value || "browser";
      cfg.auto_direct = !!autoChk.checked;
      cfg.paper_mm = safePaperMm(mmInp.value);
      cfg.show_logo = !!logoChk.checked;
      cfg.instagram = back.querySelector("#tr-ig").value.trim();
      cfg.tiktok = back.querySelector("#tr-tt").value.trim();
      cfg.whatsapp = back.querySelector("#tr-wa").value.trim();
      cfg.address_override = back.querySelector("#tr-addr").value.trim();
      cfg.thanks_line = back.querySelector("#tr-thanks").value;
      cfg.sub_thanks = back.querySelector("#tr-sub").value;
      cfg.footer_note = back.querySelector("#tr-fnote").value;
      saveLocalCfg(cfg);
      syncUi();
    };

    const renderPreview = () => {
      const built = buildBrowserHtml(receiptData, cfg);
      const isWide = safePaperMm(cfg.paper_mm) >= 76;
      previewEl.innerHTML = `<style>${built.css.replace(/@page\{[^}]+\}/g, "").replace(/\.tp\{[^}]+\}/g, ".tp{width:100%;font-family:'JetBrains Mono','Courier New',Courier,monospace;font-size:" + (isWide ? "10.5px" : "10.8px") + ";line-height:1.4;color:#000;background:#fff}")}</style>${built.inner}`;
    };

    pairBtn.onclick = async () => {
      readCfg();
      try {
        if (cfg.print_mode === "ble") {
          await ensureBleConnected(cfg, true);
          if (typeof toast === "function") toast("Bluetooth terhubung: " + (cfg.ble_device_name || "Printer"), "ok");
        } else if (cfg.print_mode === "usb") {
          await ensureUsbConnected(cfg, true);
          if (typeof toast === "function") toast("USB terhubung: " + (cfg.usb_name || "Printer"), "ok");
        } else if (cfg.print_mode === "rawbt") {
          await executePrint(receiptData, cfg, false);
        }
        syncUi();
      } catch (e) {
        if (typeof toast === "function") toast(e.message, "err", 7000);
      }
    };

    segBtns.forEach(b => b.onclick = () => {
      if (b.dataset.mm === "58") mmInp.value = "58";
      else if (b.dataset.mm === "80") mmInp.value = "80";
      else mmInp.focus();
      readCfg(); renderPreview();
    });
    ["#tr-mode", "#tr-auto", "#tr-mm-inp", "#tr-logo-chk", "#tr-ig", "#tr-tt", "#tr-wa", "#tr-addr", "#tr-thanks", "#tr-sub", "#tr-fnote"].forEach(sel => {
      const el = back.querySelector(sel);
      if (el) {
        el.addEventListener("input", () => { readCfg(); renderPreview(); });
        el.addEventListener("change", () => { readCfg(); renderPreview(); });
      }
    });

    back.querySelector("#tr-save-cfg").onclick = async () => {
      readCfg();
      const okSrv = isOwner ? await saveServerCfg(cfg) : false;
      if (typeof toast === "function") toast(okSrv ? "Pengaturan disimpan untuk semua kasir" : "Pengaturan disimpan di perangkat ini", "ok");
    };
    back.querySelector("#tr-print").onclick = async () => {
      readCfg();
      try {
        await executePrint(receiptData, cfg, true);
        await maybeSendWaAfterPrint(receiptData);
      }
      catch (e) { if (typeof toast === "function") toast(e.message, "err", 7000); }
    };

    syncUi();
    renderPreview();
  }

  async function maybeSendWaAfterPrint(data) {
    if (!data || data.is_sample || !data.receipt_type || !data.receipt_target_id) return;
    if (!data.has_member_wa || data._waSent) return;
    if (typeof api !== "function") return;
    data._waSent = true;
    try {
      const r = await api(`/api/receipt/${encodeURIComponent(data.receipt_type)}/${encodeURIComponent(data.receipt_target_id)}/send-wa`, { method: "POST" });
      if (r && r.sent) {
        if (typeof toast === "function") toast("Struk terkirim ke WA member" + (r.member_name ? " (" + r.member_name + ")" : ""), "ok");
      } else if (r && !r.skipped && r.reason && typeof toast === "function") {
        toast("Struk tercetak. WA belum terkirim: " + r.reason, "err", 6000);
      }
    } catch (e) {
      data._waSent = false;
      if (typeof toast === "function") toast("Struk tercetak, gagal kirim WA otomatis.", "err", 5000);
    }
  }

  async function handleOpen(fetchData) {
    try {
      const data = await fetchData();
      const cfg = Object.assign({}, loadLocalCfg());
      if (cfg.auto_direct) {
        try {
          await executePrint(data, cfg, false);
          await maybeSendWaAfterPrint(data);
          return;
        } catch (e) {
          if (typeof toast === "function") toast(e.message + " (membuka preview)", "err", 6000);
        }
      }
      await openPreviewModal(data, "print");
    } catch (e) {
      if (typeof toast === "function") toast("Gagal memuat struk: " + e.message, "err");
    }
  }

  window.ThermalReceipt = {
    openSettings: () => openPreviewModal(sampleReceiptData(), "settings"),
    openFromInvoice: (inv) => openPreviewModal(normalizeFromPublicInvoice(inv), "print"),
    openBySession: (pcId) => handleOpen(() => api(`/api/receipt/session/${pcId}`)),
    openByTx: (txId) => handleOpen(() => api(`/api/receipt/tx/${txId}`)),
    openByPos: (saleId) => handleOpen(() => api(`/api/receipt/pos/${saleId}`)),
    buildBrowserHtml,
    buildLines,
    sampleReceiptData,
  };
})();
