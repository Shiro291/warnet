/* Shift PDF Auto-Generator + WhatsApp Reminder Card + Mandatory Real-Name Gate (kasir1/kasir2).
   Zero external dependencies: writes clean, multi-page A4 PDF 1.4 vector documents directly in browser. */
"use strict";

(function () {
  if (window.__pgShiftPdfLoaded) return;
  window.__pgShiftPdfLoaded = true;

  function isGenericKasirName(name) {
    return /^kasir[\s_-]?[12]$/i.test(String(name || "").trim());
  }
  window.isGenericKasirName = isGenericKasirName;

  function pdfSafe(v) {
    return String(v == null ? "" : v)
      .normalize("NFKD")
      .replace(/[^\x20-\x7E]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  function pdfEsc(s) {
    return pdfSafe(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  }
  function rp(n) {
    const val = Math.round(Number(n) || 0);
    const sign = val < 0 ? "-" : "";
    return sign + "Rp " + Math.abs(val).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }
  function slugPart(s, fb) {
    const out = String(s || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\x00-\x7F]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return out || (fb || "kasir");
  }
  function wibParts(iso) {
    const d = iso ? new Date(iso) : new Date();
    const valid = !Number.isNaN(d.getTime()) ? d : new Date();
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta",
      day: "2-digit", month: "2-digit", year: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(valid);
    const m = {};
    fmt.forEach(p => { m[p.type] = p.value; });
    const hr = Number(m.hour || 0);
    const period = hr >= 5 && hr < 12 ? "pagi" : hr >= 12 && hr < 18 ? "sore" : "malam";
    return {
      dd: m.day || "01",
      mm: m.month || "01",
      yyyy: m.year || "2026",
      hh: m.hour || "00",
      min: m.minute || "00",
      period,
      stamp: `${m.day}/${m.month}/${m.year} ${m.hour}:${m.minute} WIB`,
      dmy: `${m.day}-${m.month}-${m.year}`,
    };
  }
  function shiftPdfFilename(r) {
    const userObj = (typeof S !== "undefined" && S && S.user) ? S.user : null;
    const rawUser = (r && r.closed_by) || (userObj && userObj.username) || (r && r.opened_by_username) || "kasir";
    const wp = wibParts((r && r.opened_at) || new Date().toISOString());
    const shiftLabel = wp.period + (r && r.id ? "-s" + r.id : "");
    return `${slugPart(rawUser, "kasir")}-${shiftLabel}-${wp.dmy}.pdf`;
  }
  window.shiftPdfFilename = shiftPdfFilename;

  /* Minimal A4 PDF 1.4 Vector Builder */
  function buildShiftPdfBlob(r) {
    const W = 595.28, H = 841.89, M = 38;
    const CW = W - M * 2;
    const pages = [];
    let ops = [];
    let y = H - M;

    const pushPage = () => {
      if (ops.length) pages.push(ops.join("\n"));
      ops = [];
      y = H - M;
    };
    const need = (h) => {
      if (y - h < 48) {
        pushPage();
        // Continuation mini-header
        rect(M, H - M - 24, CW, 24, [0.07, 0.09, 0.14], null);
        text(M + 10, H - M - 16, `Lanjutan Laporan Shift #${r.id || "-"} - ${r.cafe_name || "Premium Gaming"}`, 9, true, [0.95, 0.96, 0.98]);
        y = H - M - 38;
      }
    };
    const rgb = (c) => c.map(v => v.toFixed(3)).join(" ");
    const rect = (x, yy, w, h, fill, stroke, lw) => {
      ops.push("q");
      if (lw) ops.push(`${lw} w`);
      if (fill) ops.push(`${rgb(fill)} rg`);
      if (stroke) ops.push(`${rgb(stroke)} RG`);
      ops.push(`${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${fill && stroke ? "B" : fill ? "f" : "S"}`);
      ops.push("Q");
    };
    const estWidth = (str, size, bold) => {
      let w = 0;
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === " " || ch === "." || ch === "," || ch === ":" || ch === "|" || ch === "i" || ch === "l" || ch === "I" || ch === "!") w += 0.28;
        else if (ch === "(" || ch === ")" || ch === "-" || ch === "/" || ch === "t" || ch === "f" || ch === "r" || ch === "j") w += 0.34;
        else if (ch === "W" || ch === "M" || ch === "m" || ch === "w") w += 0.78;
        else if (ch >= "A" && ch <= "Z") w += bold ? 0.67 : 0.64;
        else if (ch >= "0" && ch <= "9") w += 0.56;
        else w += bold ? 0.55 : 0.52;
      }
      return w * size;
    };
    const line = (x1, y1, x2, y2, stroke, lw) => {
      ops.push(`q ${lw || 0.6} w ${rgb(stroke || [0.82, 0.85, 0.89])} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S Q`);
    };
    const text = (x, yy, str, size, bold, color, alignRight) => {
      const clean = pdfSafe(str);
      if (!clean) return;
      const safe = clean.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
      const font = bold ? "/F2" : "/F1";
      const drawX = alignRight ? x - estWidth(clean, size, bold) : x;
      ops.push(`BT ${font} ${size} Tf ${rgb(color || [0.10, 0.12, 0.17])} rg 1 0 0 1 ${drawX.toFixed(2)} ${yy.toFixed(2)} Tm (${safe}) Tj ET`);
    };
    const clipStr = (s, maxLen) => {
      const clean = pdfSafe(s);
      return clean.length > maxLen ? clean.slice(0, maxLen - 2) + ".." : clean;
    };

    const cafeName = (r && r.cafe_name) || (typeof S !== "undefined" && S.brand && S.brand.cafe_name) || "Premium Gaming";
    const openP = wibParts(r && r.opened_at);
    const closeP = wibParts((r && r.closed_at) || new Date().toISOString());
    const userObj = (typeof S !== "undefined" && S && S.user) ? S.user : {};
    const closedUser = (r && r.closed_by) || userObj.username || "-";
    const closedFull = (r && r.closed_by_name) || userObj.full_name || closedUser;
    const openedUser = (r && r.opened_by_username) || (r && r.opened_by_name) || String((r && r.opened_by) || "-");
    const periodCap = openP.period.charAt(0).toUpperCase() + openP.period.slice(1);

    // Header Banner
    rect(M, y - 68, CW, 68, [0.05, 0.08, 0.14], null);
    rect(M, y - 71, CW, 3, [0.05, 0.65, 0.91], null);
    text(M + 16, y - 28, cafeName.toUpperCase(), 17, true, [1, 1, 1]);
    text(M + 16, y - 45, `LAPORAN KEUANGAN SHIFT #${r.id || "-"} (${periodCap})`, 10.5, true, [0.49, 0.83, 0.99]);
    text(M + 16, y - 59, `Kasir Penutup: ${closedFull} (@${closedUser})`, 8.5, false, [0.80, 0.84, 0.90]);
    text(W - M - 16, y - 28, `TANGGAL: ${openP.dmy}`, 9.5, true, [0.95, 0.96, 0.98], true);
    text(W - M - 16, y - 43, `Buka: ${openP.stamp}`, 8, false, [0.75, 0.80, 0.88], true);
    text(W - M - 16, y - 56, `Tutup: ${closeP.stamp}`, 8, false, [0.75, 0.80, 0.88], true);
    y -= 86;

    // Meta Strip
    rect(M, y - 24, CW, 24, [0.95, 0.96, 0.98], [0.84, 0.87, 0.91], 0.6);
    text(M + 10, y - 15, `Dibuka oleh: ${openedUser}`, 8.5, false, [0.22, 0.25, 0.32]);
    text(M + 190, y - 15, `Status Shift: ${String((r && r.status) || "tutup").toUpperCase()}`, 8.5, true, [0.07, 0.45, 0.26]);
    text(W - M - 10, y - 15, `File: ${shiftPdfFilename(r)}`, 7.5, false, [0.35, 0.40, 0.48], true);
    y -= 38;

    // Summary KPI Boxes (2x2)
    const st = Number(r.sewa_tunai || 0), sq = Number(r.sewa_qris || 0);
    const ft = Number(r.fnb_tunai || 0), fq = Number(r.fnb_qris || 0);
    const pl = Number(r.pengeluaran_laci || 0), pr = Number(r.pengeluaran_rekening || 0);
    const kasAwal = Number(r.kas_awal || 0);
    const seh = Number(r.kas_seharusnya != null ? r.kas_seharusnya : (kasAwal + st + ft - pl));
    const fis = r.kas_fisik != null ? Number(r.kas_fisik) : null;
    const sel = r.selisih != null ? Number(r.selisih) : (fis != null ? fis - seh : null);
    const dit = Number(r.kas_ditinggal || 0);
    const setoran = r.setoran != null ? Number(r.setoran) : (fis != null ? fis - dit : null);
    const freeCnt = Number(r.sewa_free_count || 0), freeMin = Number(r.sewa_free_minutes || 0), freeFnb = Number(r.fnb_free_count || 0);

    const kpiW = (CW - 18) / 3;
    const drawKpi = (x, label, val, sub, accent) => {
      rect(x, y - 48, kpiW, 48, [0.98, 0.99, 1], [0.82, 0.86, 0.91], 0.7);
      rect(x, y - 4, kpiW, 4, accent, null);
      text(x + 10, y - 18, label, 7.5, true, [0.39, 0.44, 0.52]);
      text(x + 10, y - 33, val, 12.5, true, [0.07, 0.09, 0.14]);
      text(x + 10, y - 43, sub, 7, false, [0.43, 0.47, 0.55]);
    };
    drawKpi(M, "SEHARUSNYA DI LACI", rp(seh), `Awal + Tunai - Keluar Laci`, [0.05, 0.65, 0.91]);
    drawKpi(M + kpiW + 9, "TOTAL OMZET (TUNAI + QRIS)", rp(st + sq + ft + fq), `Sewa ${rp(st + sq)} + F&B ${rp(ft + fq)}`, [0.13, 0.77, 0.37]);
    drawKpi(M + (kpiW + 9) * 2, fis != null ? "UANG FISIK / SETORAN" : "PENGELUARAN", fis != null ? rp(fis) : rp(pl + pr), fis != null ? `Setoran: ${rp(setoran || 0)} | Selisih: ${rp(sel || 0)}` : `Laci ${rp(pl)} | Transfer ${rp(pr)}`, sel != null && sel < 0 ? [0.94, 0.27, 0.27] : [0.93, 0.28, 0.60]);
    y -= 64;

    // Section 1: Financial Breakdown Table
    text(M, y, "1. RINGKASAN KEUANGAN SHIFT", 10.5, true, [0.05, 0.08, 0.14]);
    y -= 10;
    const finRows = [
      ["Kas Awal (Modal Kembalian)", rp(kasAwal), false],
      [`Sewa Unit - Tunai (${r.sewa_count || 0} sesi, ${r.sewa_minutes || 0} mnt)`, rp(st), false],
      ["Sewa Unit - QRIS (tidak masuk laci)", rp(sq), false],
      [`Penjualan F&B - Tunai (${r.fnb_count || 0} struk)`, rp(ft), false],
      ["Penjualan F&B - QRIS (tidak masuk laci)", rp(fq), false],
      ["Pengeluaran dari Laci", pl > 0 ? "- " + rp(pl) : rp(0), false],
      ["Pengeluaran Transfer / Rekening", rp(pr), false],
      ["Gratis / Bonus Promo (terpisah, tidak masuk kas)", `${freeCnt} sesi (${freeMin} mnt) | ${freeFnb} item`, false],
      ["SEHARUSNYA DI LACI", rp(seh), true],
    ];
    if (fis != null) {
      finRows.push(["Uang Fisik Dihitung di Laci", rp(fis), true]);
      finRows.push(["Selisih Kas", sel === 0 ? "Rp 0 (PAS)" : rp(sel), true]);
      finRows.push(["Ditinggal untuk Shift Berikutnya", rp(dit), false]);
      finRows.push(["SETORAN KE OWNER", rp(setoran || 0), true]);
    }
    if (r.catatan) finRows.push(["Catatan Kasir", clipStr(r.catatan, 62), false]);

    finRows.forEach(([k, v, bold], idx) => {
      need(19);
      if (bold) rect(M, y - 16, CW, 17, [0.92, 0.96, 1], [0.76, 0.85, 0.96], 0.5);
      else if (idx % 2 === 1) rect(M, y - 16, CW, 17, [0.97, 0.98, 0.99], null);
      text(M + 8, y - 11, k, 8.5, bold, [0.12, 0.14, 0.20]);
      text(W - M - 8, y - 11, v, 8.5, bold, bold ? [0.02, 0.36, 0.56] : [0.16, 0.18, 0.24], true);
      line(M, y - 16, W - M, y - 16, [0.88, 0.90, 0.93], 0.4);
      y -= 17;
    });
    y -= 16;

    // Section 2: Transactions (Sewa & Bonus Promo)
    const txs = Array.isArray(r.transactions) ? r.transactions : [];
    need(42);
    text(M, y, `2. DETAIL TRANSAKSI SEWA & BONUS (${txs.length} baris)`, 10.5, true, [0.05, 0.08, 0.14]);
    y -= 12;
    const drawTxHead = () => {
      rect(M, y - 15, CW, 16, [0.09, 0.12, 0.19], null);
      text(M + 5, y - 10, "WAKTU", 7.5, true, [1, 1, 1]);
      text(M + 58, y - 10, "UNIT", 7.5, true, [1, 1, 1]);
      text(M + 125, y - 10, "JENIS / PAKET", 7.5, true, [1, 1, 1]);
      text(M + 250, y - 10, "METODE", 7.5, true, [1, 1, 1]);
      text(M + 332, y - 10, "DURASI", 7.5, true, [1, 1, 1]);
      text(M + 392, y - 10, "KASIR", 7.5, true, [1, 1, 1]);
      text(W - M - 5, y - 10, "NOMINAL", 7.5, true, [1, 1, 1], true);
      y -= 16;
    };
    if (!txs.length) {
      text(M + 6, y - 10, "Tidak ada transaksi sewa tercatat di shift ini.", 8.5, false, [0.45, 0.49, 0.56]);
      y -= 20;
    } else {
      drawTxHead();
      txs.forEach((t, idx) => {
        if (y - 15 < 52) { need(36); drawTxHead(); }
        const tp = wibParts(t.sold_at);
        const pm = String(t.pay_method || "tunai").toUpperCase();
        const isFree = pm === "FREE";
        const kindTxt = t.kind === "bonus" ? "BONUS" : t.kind === "refund" ? "Refund" : t.kind === "add_time" ? "Tambah" : t.kind === "saved_minutes" ? "Member" : "Sewa";
        const isRefund = t.kind === "refund" || Number(t.amount_paid || 0) < 0;
        if (isFree) rect(M, y - 14, CW, 14, [0.96, 0.93, 1], null);
        else if (isRefund) rect(M, y - 14, CW, 14, [1, 0.95, 0.95], null);
        else if (idx % 2 === 1) rect(M, y - 14, CW, 14, [0.97, 0.98, 0.99], null);
        text(M + 5, y - 10, `${tp.hh}:${tp.min}`, 7.5, false, [0.30, 0.34, 0.42]);
        text(M + 58, y - 10, clipStr(t.pc_name || "-", 14), 7.5, true, [0.10, 0.12, 0.17]);
        text(M + 125, y - 10, clipStr(`${kindTxt} (${t.tier || "-"})`, 24), 7.5, isRefund, isRefund ? [0.72, 0.15, 0.15] : [0.20, 0.24, 0.30]);
        text(M + 250, y - 10, pm, 7.5, isFree, isFree ? [0.46, 0.16, 0.72] : [0.14, 0.22, 0.34]);
        text(M + 332, y - 10, `${Number(t.duration_minutes || 0)} mnt`, 7.5, false, isRefund ? [0.72, 0.15, 0.15] : [0.20, 0.24, 0.30]);
        text(M + 392, y - 10, clipStr(t.cashier || "-", 14), 7.5, false, [0.35, 0.39, 0.46]);
        text(W - M - 5, y - 10, isFree ? "Rp 0" : rp(t.amount_paid), 7.5, isFree || isRefund, isFree ? [0.46, 0.16, 0.72] : isRefund ? [0.72, 0.15, 0.15] : [0.08, 0.11, 0.16], true);
        line(M, y - 14, W - M, y - 14, [0.90, 0.92, 0.94], 0.3);
        y -= 14;
      });
    }
    y -= 14;

    // Section 3: F&B Sales
    const sales = Array.isArray(r.pos_sales) ? r.pos_sales : [];
    need(42);
    text(M, y, `3. PENJUALAN F&B (${sales.length} struk)`, 10.5, true, [0.05, 0.08, 0.14]);
    y -= 12;
    if (!sales.length) {
      text(M + 6, y - 10, "Tidak ada penjualan F&B di shift ini.", 8.5, false, [0.45, 0.49, 0.56]);
      y -= 20;
    } else {
      rect(M, y - 15, CW, 16, [0.09, 0.12, 0.19], null);
      text(M + 5, y - 10, "WAKTU", 7.5, true, [1, 1, 1]);
      text(M + 58, y - 10, "ITEM", 7.5, true, [1, 1, 1]);
      text(M + 315, y - 10, "METODE", 7.5, true, [1, 1, 1]);
      text(M + 382, y - 10, "KASIR", 7.5, true, [1, 1, 1]);
      text(W - M - 5, y - 10, "TOTAL", 7.5, true, [1, 1, 1], true);
      y -= 16;
      sales.forEach((s, idx) => {
        need(16);
        const sp = wibParts(s.sold_at);
        const pm = String(s.pay_method || "tunai").toUpperCase();
        const isFree = pm === "FREE";
        const itemTxt = Array.isArray(s.items) && s.items.length
          ? s.items.map(i => `${i.nama} x${i.qty}`).join(", ")
          : (s.seat || s.note || "F&B");
        if (isFree) rect(M, y - 14, CW, 14, [0.96, 0.93, 1], null);
        else if (idx % 2 === 1) rect(M, y - 14, CW, 14, [0.97, 0.98, 0.99], null);
        text(M + 5, y - 10, `${sp.hh}:${sp.min}`, 7.5, false, [0.30, 0.34, 0.42]);
        text(M + 58, y - 10, clipStr(itemTxt, 48), 7.5, false, [0.10, 0.12, 0.17]);
        text(M + 315, y - 10, pm, 7.5, isFree, isFree ? [0.46, 0.16, 0.72] : [0.14, 0.22, 0.34]);
        text(M + 382, y - 10, clipStr(s.cashier || "-", 14), 7.5, false, [0.35, 0.39, 0.46]);
        text(W - M - 5, y - 10, isFree ? "Rp 0" : rp(s.total), 7.5, isFree, isFree ? [0.46, 0.16, 0.72] : [0.08, 0.11, 0.16], true);
        line(M, y - 14, W - M, y - 14, [0.90, 0.92, 0.94], 0.3);
        y -= 14;
      });
    }
    y -= 14;

    // Section 4: Expenses
    const exps = Array.isArray(r.expenses) ? r.expenses : [];
    need(42);
    text(M, y, `4. PENGELUARAN (${exps.length} item)`, 10.5, true, [0.05, 0.08, 0.14]);
    y -= 12;
    if (!exps.length) {
      text(M + 6, y - 10, "Tidak ada pengeluaran dicatat pada shift ini.", 8.5, false, [0.45, 0.49, 0.56]);
      y -= 20;
    } else {
      exps.forEach((e, idx) => {
        const items = Array.isArray(e.items) && e.items.length ? e.items : (Array.isArray(e.items_json) ? e.items_json : []);
        const ep = wibParts(e.created_at);
        const katLbl = e.kategori_label || e.kategori || "Pengeluaran";
        const headLine = `${katLbl} (${e.sumber})${e.supplier ? " - " + e.supplier : ""}`;
        const rowH = items.length ? 15 + items.length * 11 : 15;
        need(rowH + 2);
        if (idx % 2 === 1) rect(M, y - rowH, CW, rowH, [0.97, 0.98, 0.99], null);
        text(M + 5, y - 10, `${ep.hh}:${ep.min}`, 7.5, false, [0.30, 0.34, 0.42]);
        text(M + 58, y - 10, clipStr(items.length ? headLine : `${headLine} - ${e.keterangan || "-"}`, 58), 7.5, true, [0.12, 0.14, 0.20]);
        text(W - M - 5, y - 10, rp(e.jumlah), 7.5, true, [0.75, 0.15, 0.15], true);
        if (items.length) {
          items.forEach((it, j) => {
            const subLine = `- ${it.nama}: ${Number(it.qty)} ${it.satuan} x ${rp(it.harga_satuan)} = ${rp(it.subtotal)}`;
            text(M + 66, y - 20 - j * 11, clipStr(subLine, 68), 7, false, [0.30, 0.34, 0.42]);
          });
        }
        line(M, y - rowH, W - M, y - rowH, [0.90, 0.92, 0.94], 0.3);
        y -= rowH;
      });
    }

    pushPage();

    // Add page footers + build valid PDF 1.4 binary
    const totalPages = pages.length;
    const objects = [];
    const addObj = (body) => { objects.push(body); return objects.length; };
    const catalogId = addObj("");
    const pagesId = addObj("");
    const font1Id = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    const font2Id = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
    const kids = [];
    pages.forEach((content, idx) => {
      const footer = [
        `q 0.5 w 0.85 0.87 0.90 RG ${M} 34 m ${W - M} 34 l S Q`,
        `BT /F1 7.5 Tf 0.45 0.49 0.55 rg 1 0 0 1 ${M} 22 Tm (${pdfEsc(`Laporan otomatis ${cafeName} via ArenaOS - Kirim file ini ke WhatsApp Owner`)}) Tj ET`,
        `BT /F1 7.5 Tf 0.45 0.49 0.55 rg 1 0 0 1 ${W - M - 60} 22 Tm (${pdfEsc(`Hal. ${idx + 1} / ${totalPages}`)}) Tj ET`,
      ].join("\n");
      const fullStream = content + "\n" + footer;
      const contentId = addObj(`<< /Length ${fullStream.length} >>\nstream\n${fullStream}\nendstream`);
      const pageId = addObj(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W.toFixed(2)} ${H.toFixed(2)}] /Resources << /Font << /F1 ${font1Id} 0 R /F2 ${font2Id} 0 R >> >> /Contents ${contentId} 0 R >>`);
      kids.push(`${pageId} 0 R`);
    });
    objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;

    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    objects.forEach((obj, i) => {
      offsets.push(pdf.length);
      pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    });
    const xrefPos = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objects.length; i++) {
      pdf += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;

    const bytes = new Uint8Array(pdf.length);
    for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
    return new Blob([bytes], { type: "application/pdf" });
  }
  window.buildShiftPdfBlob = buildShiftPdfBlob;

  function downloadShiftPdf(r) {
    const filename = shiftPdfFilename(r);
    const blob = buildShiftPdfBlob(r);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    let file = null;
    try { file = new File([blob], filename, { type: "application/pdf" }); } catch (e) {}
    return { blob, filename, file };
  }
  window.downloadShiftPdf = downloadShiftPdf;

  /* Mandatory Real-Name Rename Card (blocks kasir1 / kasir2 from closing shift or clocking out) */
  window.ensureRealKasirName = function (onDone, reasonText) {
    const u = (typeof S !== "undefined" && S && S.user) ? S.user : null;
    if (!u || !isGenericKasirName(u.username)) {
      if (typeof onDone === "function") onDone();
      return;
    }
    const existing = document.getElementById("pg-rename-gate");
    if (existing) existing.remove();
    const d = document.createElement("div");
    d.id = "pg-rename-gate";
    d.className = "back";
    d.style.zIndex = "120";
    d.innerHTML = `<div class="modal" style="max-width:460px;border-color:rgba(245,158,11,.6)" onclick="event.stopPropagation()">
      <h2 style="color:#fde68a">Wajib Ganti Username ke Nama Asli</h2>
      <div class="warnbox" style="margin:10px 0">
        Akun kamu masih memakai username bawaan <b>${esc(u.username)}</b>.
        ${esc(reasonText || "Sebelum tutup kas atau absen pulang (clock out), kamu wajib mengganti username ke nama aslimu supaya laporan PDF & WhatsApp jelas siapa yang bertugas.")}
      </div>
      <form id="pg-rn-form">
        <label for="pg-rn-full">Nama Asli Lengkap</label>
        <input id="pg-rn-full" placeholder="mis. Budi Santoso" required autocomplete="name">
        <label for="pg-rn-user">Username Baru (tanpa spasi, min. 3 karakter)</label>
        <input id="pg-rn-user" placeholder="mis. budi" required autocomplete="username">
        <div class="small muted" style="margin-top:4px">Nanti login berikutnya pakai username baru ini (password tetap sama).</div>
        <div class="err" id="pg-rn-err" role="alert"></div>
        <div class="actions" style="margin-top:14px">
          <button type="submit" class="primary" id="pg-rn-go" style="width:100%;min-height:42px;font-weight:700">Simpan Nama Asli &amp; Lanjutkan</button>
        </div>
      </form>
    </div>`;
    // Deliberately non-dismissible so kasir1/kasir2 cannot bypass renaming
    document.body.appendChild(d);
    const fullInp = d.querySelector("#pg-rn-full");
    const userInp = d.querySelector("#pg-rn-user");
    const errEl = d.querySelector("#pg-rn-err");
    let userEdited = false;
    userInp.oninput = () => { userEdited = true; };
    fullInp.oninput = () => {
      if (userEdited) return;
      userInp.value = fullInp.value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
    };
    setTimeout(() => fullInp.focus(), 60);
    d.querySelector("#pg-rn-form").onsubmit = async (ev) => {
      ev.preventDefault();
      errEl.textContent = "";
      const fullName = fullInp.value.trim();
      const newUser = userInp.value.trim().toLowerCase();
      if (fullName.length < 2) { errEl.textContent = "Masukkan nama asli minimal 2 karakter."; return; }
      if (!/^[a-z0-9._-]{3,32}$/.test(newUser)) { errEl.textContent = "Username baru 3-32 karakter (huruf kecil, angka, titik, strip, atau underscore)."; return; }
      if (isGenericKasirName(newUser)) { errEl.textContent = "Username tidak boleh kasir1 atau kasir2. Pakai nama aslimu."; return; }
      const btn = d.querySelector("#pg-rn-go");
      btn.disabled = true; btn.textContent = "Menyimpan...";
      try {
        const res = await api("/api/auth/profile", {
          method: "PATCH",
          body: JSON.stringify({ username: newUser, full_name: fullName }),
        });
        if (res && res.user) {
          S.user = Object.assign({}, S.user, res.user);
        } else {
          S.user = Object.assign({}, S.user, { username: newUser, full_name: fullName });
        }
        try {
          const bName = document.querySelector(".sb-user-meta b");
          if (bName) bName.textContent = S.user.username;
          const av = document.querySelector(".sb-avatar");
          if (av) av.textContent = String(S.user.username || "U").slice(0, 2).toUpperCase();
        } catch (e) {}
        d.remove();
        toast(`Username diganti ke "${S.user.username}". Melanjutkan...`, "ok", 5000);
        if (typeof onDone === "function") onDone();
      } catch (e) {
        errEl.textContent = e.message || String(e);
        btn.disabled = false; btn.textContent = "Simpan Nama Asli & Lanjutkan";
      }
    };
  };

  /* Auto-download PDF + WhatsApp Reminder Card Modal */
  window.showShiftWaReminderCard = function (r, contextLabel) {
    if (!r) return;
    let pdfInfo = { filename: shiftPdfFilename(r), file: null };
    try { pdfInfo = downloadShiftPdf(r); }
    catch (e) { if (typeof toast === "function") toast("Gagal membuat PDF otomatis: " + e.message, "err", 7000); }

    const waPhoneRaw = String(r.cafe_phone || (typeof S !== "undefined" && S.brand && S.brand.cafe_phone) || "").replace(/\D+/g, "");
    const waPhone = waPhoneRaw.startsWith("0") ? "62" + waPhoneRaw.slice(1) : waPhoneRaw;
    const summaryText = r.wa_text || `*LAPORAN SHIFT #${r.id}*\nKasir: ${r.closed_by || "-"}\nSeharusnya di laci: ${rp(r.kas_seharusnya || 0)}`;
    const shareText = `${summaryText}\n\n(File PDF laporan: ${pdfInfo.filename})`;
    const waHref = waPhone
      ? `https://wa.me/${waPhone}?text=${encodeURIComponent(shareText)}`
      : `https://wa.me/?text=${encodeURIComponent(shareText)}`;

    const prev = document.getElementById("pg-wa-remind");
    if (prev) prev.remove();
    const d = document.createElement("div");
    d.id = "pg-wa-remind";
    d.className = "back";
    d.style.zIndex = "115";
    const sewaPaid = Number(r.sewa_tunai || 0) + Number(r.sewa_qris || 0);
    const fnbPaid = Number(r.fnb_tunai || 0) + Number(r.fnb_qris || 0);
    const freeCnt = Number(r.sewa_free_count || 0), freeMin = Number(r.sewa_free_minutes || 0);
    d.innerHTML = `<div class="modal" style="max-width:540px;border-color:rgba(34,197,94,.55)" onclick="event.stopPropagation()">
      <h2><span>${esc(contextLabel || "Laporan Shift")} - Selesai</span><button class="close" id="wr-x" aria-label="Tutup">x</button></h2>
      <div style="background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.5);border-radius:12px;padding:13px 14px;margin:10px 0;color:#fde68a">
        <b style="display:block;font-size:14px;margin-bottom:3px">Pengingat: Jangan lupa kirim laporan ke WhatsApp!</b>
        <span style="font-size:12.5px">PDF laporan shift sudah <b>otomatis diunduh</b> dengan nama file:<br><code style="color:#fff;font-family:var(--font-mono)">${esc(pdfInfo.filename)}</code><br>Lampirkan file PDF tersebut saat mengirim ke WhatsApp Owner.</span>
      </div>
      <dl class="kv">
        <dt>Kasir</dt><dd><b>${esc(r.closed_by_name || r.closed_by || "-")}</b> (@${esc(r.closed_by || "-")})</dd>
        <dt>Sewa (Tunai + QRIS)</dt><dd>${rp(sewaPaid)} <span class="small muted">(${r.sewa_count || 0} sesi)</span></dd>
        <dt>F&amp;B (Tunai + QRIS)</dt><dd>${rp(fnbPaid)} <span class="small muted">(${r.fnb_count || 0} struk)</span></dd>
        <dt>Gratis / Bonus Promo</dt><dd>${freeCnt} sesi (${freeMin} mnt)${r.fnb_free_count ? ` · ${r.fnb_free_count} item` : ""} <span class="small muted">(Rp 0, di luar kas)</span></dd>
        <dt>Seharusnya di laci</dt><dd><b>${rp(r.kas_seharusnya || 0)}</b></dd>
        ${r.auto_closed ? `<dt>Status Penutupan</dt><dd style="color:#fde68a"><b>Ditutup otomatis saat clock out</b><div class="small muted">Kas fisik belum dihitung manual - laporkan nominal laci ke Owner.</div></dd>` : ""}
        ${r.kas_fisik != null ? `<dt>Fisik / Selisih</dt><dd>${rp(r.kas_fisik)} / <span class="${Number(r.selisih || 0) < 0 ? "selisih-neg" : "selisih-pos"}">${rp(r.selisih || 0)}</span></dd>
        <dt>Setoran</dt><dd><b>${rp(r.setoran || 0)}</b></dd>` : ""}
      </dl>
      <div class="actions" style="flex-wrap:wrap">
        <button type="button" class="primary" id="wr-wa" style="flex:1;min-height:42px;font-weight:700;background:#22c55e;border-color:#22c55e;color:#052010">Kirim ke WhatsApp</button>
        <button type="button" id="wr-dl" style="min-height:42px">Download Ulang PDF</button>
        <button type="button" id="wr-copy" style="min-height:42px">Salin Teks WA</button>
      </div>
      <div style="margin-top:8px;text-align:right">
        <button type="button" class="ghost small" id="wr-done">Saya sudah kirim / Tutup</button>
      </div>
    </div>`;
    document.body.appendChild(d);
    d.querySelector("#wr-x").onclick = d.querySelector("#wr-done").onclick = () => d.remove();
    d.querySelector("#wr-dl").onclick = () => {
      const again = downloadShiftPdf(r);
      toast(`PDF diunduh: ${again.filename}`, "ok", 4500);
    };
    d.querySelector("#wr-copy").onclick = async () => {
      try { await navigator.clipboard.writeText(shareText); toast("Teks laporan tersalin!", "ok", 4500); }
      catch (e) { toast("Gagal menyalin teks.", "err"); }
    };
    d.querySelector("#wr-wa").onclick = async () => {
      // On mobile browsers supporting Web Share Level 2, share the PDF file directly to WhatsApp
      if (pdfInfo.file && navigator.canShare && navigator.canShare({ files: [pdfInfo.file] })) {
        try {
          await navigator.share({ files: [pdfInfo.file], title: pdfInfo.filename, text: shareText });
          return;
        } catch (err) {
          if (err && err.name === "AbortError") return;
        }
      }
      window.open(waHref, "_blank", "noopener");
      toast("WhatsApp dibuka - lampirkan file PDF " + pdfInfo.filename, "ok", 7000);
    };
  };
})();
