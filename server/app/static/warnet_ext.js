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
  d.innerHTML = `<div class="modal" onclick="event.stopPropagation()">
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
    <div style="display:flex;gap:6px;margin-top:6px"><input readonly value="${esc(url)}"><button onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(url)}');toast('Disalin!','ok')">Salin</button></div></div>
  </div>`;
  d.innerHTML = `<div class="modal" style="max-width:640px" onclick="event.stopPropagation()">
    <h2>Scan QR dari HP<button class="close" id="hpclose">✕</button></h2>
    <p class="small muted">${pubBase ? "QR Pelanggan memakai URL Publik Vercel/Tunnel (bisa pakai kuota data tanpa Wi-Fi rental)." : "Arahkan kamera HP ke QR Code di bawah (pastikan HP di Wi-Fi yang sama, atau isi URL Publik Vercel di Setup):"}</p>
    ${row("Dashboard Kasir / Owner", pubBase || info.dashboard_url, "Untuk pemilik/kasir pantau & mulai sesi dari HP")}
    ${row("Billboard Status Unit", custBillboard, "Tempel di dinding/meja agar pelanggan lihat TV kosong")}
    ${row("Booking & Antrean HP", custBooking, "Pelanggan scan untuk booking atau masuk antrean")}
    ${row("Layar Kiosk TV", info.tv_kiosk_url, "Buka alamat ini di browser Android TV (Wi-Fi/LAN lokal)")}
  </div>`;
  d.onclick = e => { if (e.target === d) d.remove(); };
  document.body.appendChild(d);
  $("#hpclose").onclick = () => d.remove();
}

function openQuickWizard() {
  const d = document.createElement("div");
  d.className = "back";
  d.innerHTML = `<div class="modal" onclick="event.stopPropagation()">
    <h2>Setup Cepat Rental (1 Klik)<button class="close" id="wz-close">✕</button></h2>
    <p class="small muted">Isi nama rental dan jumlah unit PS/TV Anda — semua kartu unit langsung dibuat otomatis.</p>
    <label>Nama Rental / Warnet</label><input id="wz-cafe" value="${esc((S.meta && S.meta.cafe_name) || "Warnet & Rental PS")}">
    <div class="filters">
      <div><label>Awalan Nama</label><input id="wz-prefix" value="PS"></div>
      <div><label>Jumlah Unit</label><input id="wz-count" type="number" min="1" max="50" value="6"></div>
      <div><label>Tipe</label><select id="wz-type"><option value="ps">PlayStation</option><option value="tv">Smart TV</option></select></div>
    </div>
    <div class="actions"><button class="primary" id="wz-go">Buat Unit & Simpan</button></div>
  </div>`;
  d.onclick = e => { if (e.target === d) d.remove(); };
  document.body.appendChild(d);
  $("#wz-close").onclick = () => d.remove();
  $("#wz-go").onclick = async () => {
    const cafe = $("#wz-cafe").value.trim();
    if (cafe) await api("/api/settings", { method: "PUT", body: JSON.stringify({ cafe_name: cafe }) });
    const count = Math.max(1, Math.min(50, +$("#wz-count").value || 1));
    await api("/api/pcs/bulk", { method: "POST", body: JSON.stringify({ name: $("#wz-prefix").value || "PS", count, device_type: $("#wz-type").value }) });
    toast(`${count} unit berhasil dibuat!`, "ok");
    d.remove();
    ingestPcs(await api("/api/pcs"));
    updateGrid();
  };
}

setTimeout(() => {
  if (typeof S !== "undefined" && S.user && S.pcs && S.pcs.size === 0 && !sessionStorage.getItem("wz_shown")) {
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
      const em = document.createElement("button");
      em.textContent = "Kode Darurat TV";
      em.onclick = async () => {
        const r = await api(`/api/tv/${p.id}/emergency-code`);
        toast(`Kode Darurat ${p.name}: ${r.code} (berlaku 5 mnt)`, "ok", 10000);
      };
      actions.appendChild(em);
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
      ${!s.is_open_billing ? `<button id="x-reduce">− Kurangi Menit</button><button id="x-save">💾 Simpan Sisa Waktu</button>` : ""}
      <button id="x-move">⇄ Pindah Unit</button>
    </div>`;
    dsession.appendChild(ext);
    $("#x-pause").onclick = async () => {
      try { await api(`/api/sessions/${s.id}/${s.is_paused ? "resume" : "pause"}`, { method: "POST" }); toast(s.is_paused ? "Sesi dilanjutkan" : "Sesi dijeda", "ok"); closeDialog(); }
      catch (e) { toast(e.message, "err"); }
    };
    $("#x-bonus").onclick = async () => {
      const m = +prompt("Tambah bonus menit gratis:", "10"); if (!m) return;
      const rsn = prompt("Alasan bonus:", "Kompensasi") || "";
      try { await api(`/api/sessions/${s.id}/bonus`, { method: "POST", body: JSON.stringify({ minutes: m, reason: rsn }) }); toast(`+${m} menit bonus`, "ok"); closeDialog(); }
      catch (e) { toast(e.message, "err"); }
    };
    if ($("#x-reduce")) $("#x-reduce").onclick = async () => {
      const m = +prompt("Kurangi berapa menit (refund proporsional)?", "30"); if (!m) return;
      try { await api(`/api/sessions/${s.id}/reduce`, { method: "POST", body: JSON.stringify({ minutes: m, reason: "Pulang awal" }) }); toast(`Dikurangi ${m} menit`, "ok"); refreshToday(); loadShift(); closeDialog(); }
      catch (e) { toast(e.message, "err"); }
    };
    if ($("#x-save")) $("#x-save").onclick = async () => {
      const mems = (await api("/api/members")).members;
      if (!mems.length) return toast("Belum ada member terdaftar", "err");
      const list = mems.map(m => `${m.id}: ${m.nama} (${m.kode})`).join("\n");
      const mid = +prompt("Masukkan ID Member untuk simpan sisa waktu:\n" + list); if (!mid) return;
      try { const r = await api(`/api/sessions/${s.id}/save-time`, { method: "POST", body: JSON.stringify({ member_id: mid }) }); toast(`Tersimpan ${r.saved_minutes} menit ke member`, "ok"); closeDialog(); }
      catch (e) { toast(e.message, "err"); }
    };
    $("#x-move").onclick = async () => {
      const avail = Array.from(S.pcs.values()).filter(u => u.id !== p.id && !u.session && u.status !== "offline");
      if (!avail.length) return toast("Tidak ada unit kosong yang online", "err");
      const list = avail.map(u => `${u.id}: ${u.name} (${u.device_type.toUpperCase()})`).join("\n");
      const tid = +prompt("Pindah ke Unit ID:\n" + list); if (!tid) return;
      try { const r = await api(`/api/sessions/${s.id}/move`, { method: "POST", body: JSON.stringify({ target_pc_id: tid }) }); toast(`Dipindahkan! Selisih tarif: ${fmtMoney(r.price_diff)}`, "ok"); refreshToday(); closeDialog(); }
      catch (e) { toast(e.message, "err"); }
    };
  } else {
    const ext = document.createElement("div");
    ext.innerHTML = `<div class="filters" style="margin-top:8px">
      <label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="newopen" style="width:auto"> Open Billing (hitung saat selesai)</label>
      <div><label>Voucher (opsional)</label><input id="newvoucher" placeholder="KODE" style="width:120px"></div>
      <div><label>Diskon Rp</label><input id="newdisc" type="number" min="0" value="0" style="width:100px"></div>
    </div>`;
    dsession.appendChild(ext);
    const dstart = $("#dstart");
    if (dstart) {
      dstart.onclick = async function () {
        const tierId = $("#newtier").value, minutes = +$("#newmin").value || 60;
        const isOpen = !!($("#newopen") && $("#newopen").checked);
        let note = $("#newnote").value.trim();
        const checks = document.querySelectorAll("#pclist .pcchk");
        if (checks.length) {
          const done = document.querySelectorAll("#pclist .pcchk:checked").length;
          if (done < checks.length && !confirm(`Checklist parental control (${done}/${checks.length}). Tetap mulai?`)) return;
          note = note + ` [parental ${done}/${checks.length}]`;
        }
        try {
          const r = await api(`/api/pcs/${p.id}/sessions`, { method: "POST", body: JSON.stringify({
            tier_id: tierId ? +tierId : null, minutes, note: note || null,
            pay_method: ($("#newpay") || {}).value || "tunai",
            is_open_billing: isOpen,
            voucher_code: ($("#newvoucher") || {}).value || null,
            discount_amount: +($("#newdisc") || {}).value || 0,
          }) });
          toast(isOpen ? `Open Billing dimulai di ${p.name}` : `Sesi dimulai di ${p.name}: ${fmtMoney(r.transaction.amount_paid)}`, "ok");
          refreshToday(); loadShift(); closeDialog();
        } catch (e) { toast(e.message, "err"); }
      };
    }
  }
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
            <td><b>${esc(m.nama)}</b> <span class="badge">${esc(m.tier)} ${m.discount_pct ? m.discount_pct+"%" : ""}</span><div class="small muted">${esc(m.kode)} · ${esc(m.hp || "-")} · Poin ${m.poin}</div></td>
            <td class="num">${fmtMoney(m.saldo)}</td>
            <td class="num">${m.saved_minutes} mnt</td>
            <td><button class="small" data-topup="${m.id}">+ Saldo</button></td>
          </tr>`).join("")}
        </tbody></table>
      </div>
      <div>
        <h3>Voucher & Promo (${vRes.vouchers.length})</h3>
        <div class="filters">
          <div><label>Kode</label><input id="vc-kode" placeholder="PROMO10" style="width:110px"></div>
          <div><label>Nama</label><input id="vc-nama" placeholder="Diskon Akhir Pekan"></div>
          <div><label>Jenis</label><select id="vc-jenis"><option value="persen">Persen (%)</option><option value="nominal">Nominal (Rp)</option><option value="gratis_menit">Gratis Menit</option></select></div>
          <div><label>Nilai</label><input id="vc-nilai" type="number" value="10" style="width:90px"></div>
          <button class="primary" id="vc-add">Buat Voucher</button>
        </div>
        <table><tbody>${vRes.vouchers.map(v => `<tr>
          <td><b>${esc(v.kode)}</b> — ${esc(v.nama)}<div class="small muted">${esc(v.jenis)}: ${v.nilai} · Terpakai ${v.terpakai}${v.kuota ? "/"+v.kuota : ""}</div></td>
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
  el.querySelectorAll("[data-topup]").forEach(b => b.onclick = async () => {
    const amt = +prompt("Nominal top-up saldo (Rp):", "50000"); if (!amt) return;
    await api(`/api/members/${b.dataset.topup}/topup`, { method: "POST", body: JSON.stringify({ amount: amt }) });
    toast("Saldo ditambahkan", "ok"); loadMembersTab();
  });
  $("#vc-add").onclick = async () => {
    await api("/api/vouchers", { method: "POST", body: JSON.stringify({ kode: $("#vc-kode").value, nama: $("#vc-nama").value, jenis: $("#vc-jenis").value, nilai: +$("#vc-nilai").value || 10 }) });
    toast("Voucher dibuat", "ok"); loadMembersTab();
  };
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

  if (OPS_SUB === "orders") {
    const [oRes, stRes] = await Promise.all([api("/api/self-orders"), api("/api/settings")]);
    const st = stRes.settings;
    body.innerHTML = `<h3>Order Mandiri Pelanggan & Verifikasi Notif QRIS</h3>
      <div class="filters" style="background:var(--panel2);padding:12px;border-radius:10px;border:1px solid var(--line)">
        <label style="display:flex;gap:8px;align-items:center;margin:0"><input type="checkbox" id="or-auto" style="width:auto" ${st.qris_auto_verify_enabled ? "checked" : ""}> <b>Mode Otomatis Baca Notif QRIS</b> (jika mati: wajib klik ACC / Tolak manual)</label>
        <div style="flex:1;min-width:200px"><label>Webhook Secret (untuk App Android)</label><input id="or-sec" value="${esc(st.qris_webhook_secret || "")}"></div>
        <button class="primary" id="or-save">Simpan Mode</button>
      </div>
      <table><thead><tr><th>Kode / Unit</th><th>Detail</th><th class="num">Total (Kode Unik)</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
        ${oRes.orders.length ? oRes.orders.map(o => `<tr>
          <td><b>${esc(o.order_code)}</b><div class="small muted">${esc(o.pc_name)} · ${localStamp(o.created_at)}</div></td>
          <td>${esc(o.order_type)} ${o.minutes ? o.minutes+"m" : ""} (${esc(o.pay_method)})${o.notif_raw ? `<div class="small muted">Notif: ${esc(o.notif_raw)}</div>` : ""}</td>
          <td class="num"><b>${fmtMoney(o.total_amount)}</b>${o.unique_code ? `<div class="small muted">unik +${o.unique_code}</div>` : ""}</td>
          <td><span class="badge">${esc(o.status)}</span>${o.approved_by ? `<div class="small muted">${esc(o.approved_by)}</div>` : ""}</td>
          <td>${o.status === "pending" ? `<button class="primary small" data-oacc="${o.id}">ACC</button> <button class="danger small" data-orej="${o.id}">Tolak</button>` : "—"}</td>
        </tr>`).join("") : '<tr><td colspan="5" class="muted">Belum ada order mandiri.</td></tr>'}
      </tbody></table>`;
    $("#or-save").onclick = async () => {
      await api("/api/settings", { method: "PUT", body: JSON.stringify({ qris_auto_verify_enabled: $("#or-auto").checked, qris_webhook_secret: $("#or-sec").value.trim() }) });
      toast("Mode verifikasi disimpan", "ok");
    };
    body.querySelectorAll("[data-oacc]").forEach(b => b.onclick = async () => {
      try { await api(`/api/self-orders/${b.dataset.oacc}/approve`, { method: "POST" }); toast("Order di-ACC!", "ok"); refreshToday(); loadOpsTab(); }
      catch (e) { toast(e.message, "err"); }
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
        ${r.rentals.map(x => `<tr><td><b>${esc(x.penyewa_nama)}</b> (${esc(x.penyewa_hp)})</td><td>${localStamp(x.due_at)}</td><td class="num">${fmtMoney(x.total_biaya)}</td><td>${esc(x.status)}</td>
          <td>${x.status==="berjalan" ? `<button class="primary small" data-pbret="${x.id}">Kembalikan</button>` : "—"}</td></tr>`).join("")}
      </tbody></table>`;
    $("#pb-uadd").onclick = async () => { await api("/api/playbox/units", { method: "POST", body: JSON.stringify({ kode: $("#pb-kode").value, nama: $("#pb-nama").value, tarif_hari: +$("#pb-hari").value || 120000 }) }); loadOpsTab(); };
    $("#pb-rent").onclick = async () => { await api("/api/playbox/rentals", { method: "POST", body: JSON.stringify({ playbox_id: +$("#pb-uid").value, penyewa_nama: $("#pb-p").value, penyewa_hp: $("#pb-hp").value, durasi_jam: +$("#pb-jam").value || 24, total_biaya: +$("#pb-biaya").value || 0 }) }); loadOpsTab(); };
    body.querySelectorAll("[data-pbret]").forEach(b => b.onclick = async () => {
      const denda = +prompt("Denda keterlambatan (Rp, 0 jika tepat waktu):", "0") || 0;
      await api(`/api/playbox/rentals/${b.dataset.pbret}/return?denda=${denda}`, { method: "POST" }); loadOpsTab();
    });
  } else if (OPS_SUB === "booking") {
    const [bRes, qRes] = await Promise.all([api("/api/bookings"), api("/api/queue")]);
    body.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px">
      <div><h3>Booking (${bRes.bookings.length})</h3>
        <table><tbody>${bRes.bookings.map(b => `<tr><td><b>${esc(b.kode)}</b> · ${esc(b.customer_name)}<div class="small muted">${esc(b.device_type.toUpperCase())} ${b.duration_minutes}m · ${esc(b.customer_hp||"")}</div></td><td><span class="badge">${esc(b.status)}</span></td></tr>`).join("")}</tbody></table>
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
        <td><b>${esc(t.nama)}</b> (${esc(t.game)})<div class="small muted">Hadiah: ${esc(t.hadiah||"-")} · <a href="/turnamen/${esc(t.slug)}" target="_blank">Bagan Publik ↗</a></div></td>
        <td><button class="small" data-trpart="${t.id}">+ Peserta</button> <button class="primary small" data-trgen="${t.id}">Buat Bagan</button></td>
      </tr>`).join("")}</tbody></table>`;
    $("#tr-add").onclick = async () => { await api("/api/tournaments", { method: "POST", body: JSON.stringify({ nama: $("#tr-nm").value, game: $("#tr-gm").value, hadiah: $("#tr-hd").value }) }); loadOpsTab(); };
    body.querySelectorAll("[data-trpart]").forEach(b => b.onclick = async () => {
      const nm = prompt("Nama peserta:"); if (!nm) return;
      await api(`/api/tournaments/${b.dataset.trpart}/participants`, { method: "POST", body: JSON.stringify({ nama: nm }) }); toast("Peserta ditambahkan", "ok");
    });
    body.querySelectorAll("[data-trgen]").forEach(b => b.onclick = async () => {
      try { await api(`/api/tournaments/${b.dataset.trgen}/generate-bracket`, { method: "POST" }); toast("Bagan turnamen dibuat!", "ok"); loadOpsTab(); }
      catch (e) { toast(e.message, "err"); }
    });
  } else if (OPS_SUB === "hr") {
    const r = await api("/api/employees");
    body.innerHTML = `<h3>Karyawan, Absen PIN, Kasbon & Gaji</h3>
      <div class="filters">
        <div><label>Nama</label><input id="em-nm" placeholder="Nama"></div>
        <div><label>PIN</label><input id="em-pin" value="1234" style="width:80px"></div>
        <div><label>Gaji Pokok</label><input id="em-gj" type="number" value="1500000" style="width:120px"></div>
        <button class="primary" id="em-add">Tambah Karyawan</button>
      </div>
      <table><thead><tr><th>Nama / Jabatan</th><th class="num">Gaji Pokok</th><th>Aksi</th></tr></thead><tbody>
        ${r.employees.map(e => `<tr><td><b>${esc(e.nama)}</b> (${esc(e.jabatan)})</td><td class="num">${fmtMoney(e.gaji_pokok)}</td>
          <td><button class="small" data-absen="${e.id}">Absen PIN</button> <button class="small" data-kasbon="${e.id}">+ Kasbon</button> <button class="primary small" data-gaji="${e.id}">Proses Gaji</button></td></tr>`).join("")}
      </tbody></table>`;
    $("#em-add").onclick = async () => { await api("/api/employees", { method: "POST", body: JSON.stringify({ nama: $("#em-nm").value, pin_code: $("#em-pin").value, gaji_pokok: +$("#em-gj").value || 0 }) }); loadOpsTab(); };
    body.querySelectorAll("[data-absen]").forEach(b => b.onclick = async () => {
      const pin = prompt("Masukkan PIN karyawan:"); if (!pin) return;
      try { const res = await api("/api/employees/absen", { method: "POST", body: JSON.stringify({ employee_id: +b.dataset.absen, pin_code: pin }) }); toast("Absen: " + res.action, "ok"); }
      catch (e) { toast(e.message, "err"); }
    });
    body.querySelectorAll("[data-kasbon]").forEach(b => b.onclick = async () => {
      const amt = +prompt("Nominal kasbon (Rp):", "200000"); if (!amt) return;
      await api("/api/employees/kasbon", { method: "POST", body: JSON.stringify({ employee_id: +b.dataset.kasbon, jumlah: amt }) }); toast("Kasbon dicatat", "ok");
    });
    body.querySelectorAll("[data-gaji]").forEach(b => b.onclick = async () => {
      const per = new Date().toISOString().slice(0, 7);
      const res = await api("/api/employees/payroll", { method: "POST", body: JSON.stringify({ employee_id: +b.dataset.gaji, periode: per, bonus: 0 }) });
      toast(`Gaji ${per} diproses: diterima ${fmtMoney(res.payroll.total_diterima)} (pot. kasbon ${fmtMoney(res.payroll.potongan_kasbon)})`, "ok", 7000);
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
}

/* ---------- Analisa, Pajak & Tes Stik Tab ---------- */
let AN_SUB = "smart";
async function loadAnalyticsTab() {
  const el = $("#tab-analytics");
  el.innerHTML = `<div class="subtabs">
    <button class="${AN_SUB==='smart'?'active':''}" data-sub="smart">Analisa Pintar & Audit</button>
    <button class="${AN_SUB==='tax'?'active':''}" data-sub="tax">Pajak (PBJT & PPh UMKM)</button>
    <button class="${AN_SUB==='finance'?'active':''}" data-sub="finance">Neraca & Laba F&B</button>
    <button class="${AN_SUB==='stik'?'active':''}" data-sub="stik">🎮 Tes Stik / Gamepad</button>
  </div><div id="an-body">Memuat...</div>`;
  el.querySelectorAll("[data-sub]").forEach(b => b.onclick = () => { AN_SUB = b.dataset.sub; loadAnalyticsTab(); });
  const body = $("#an-body");

  if (AN_SUB === "smart") {
    const [sm, au] = await Promise.all([api("/api/analytics/smart"), api("/api/audit?limit=40")]);
    body.innerHTML = `
      <div class="stats">
        <div class="stat"><div class="k">Omzet Bulan Ini</div><div class="v">${fmtMoney(sm.financial.omzet_bulan_ini)}</div></div>
        <div class="stat"><div class="k">Proyeksi Akhir Bulan</div><div class="v">${fmtMoney(sm.financial.proyeksi_akhir_bulan)}</div></div>
        <div class="stat"><div class="k">Titik Impas Harian</div><div class="v">${fmtMoney(sm.financial.titik_impas_harian)}</div></div>
        <div class="stat"><div class="k">Stok Menipis (≤5)</div><div class="v">${sm.operational.stok_menipis.length}</div></div>
      </div>
      <h3>Audit Kecurangan Kasir (Skor Risiko 0–100, Offline Rule Engine)</h3>
      <table><thead><tr><th>Kasir / Akun</th><th class="num">Skor Risiko</th><th>Catatan</th></tr></thead><tbody>
        ${sm.fraud_audit.length ? sm.fraud_audit.map(f => `<tr><td><b>${esc(f.actor)}</b></td><td class="num ${f.score>=50?'risk-high':f.score>=20?'risk-med':'risk-low'}">${f.score}/100</td><td class="small muted">${esc(f.notes.join(" · "))}</td></tr>`).join("") : '<tr><td colspan="3" class="muted">Belum ada anomali tercatat.</td></tr>'}
      </tbody></table>
      <hr><h3>Log Audit Terbaru</h3>
      <table><tbody>${au.logs.map(l => `<tr><td class="small muted">${localStamp(l.created_at)}</td><td><b>${esc(l.actor||"system")}</b></td><td>${esc(l.action)}</td><td class="small">${esc(l.target||"")} ${esc(l.detail||"")}</td></tr>`).join("")}</tbody></table>`;
  } else if (AN_SUB === "tax") {
    const t = await api("/api/tax/summary");
    body.innerHTML = `<h3>Laporan Pajak Bulanan (${esc(t.periode)})</h3>
      <div class="stats">
        <div class="stat"><div class="k">Omzet Total Bulan Ini</div><div class="v">${fmtMoney(t.omzet_total)}</div></div>
        <div class="stat"><div class="k">PBJT Hiburan (DPP ${fmtMoney(t.dpp_hiburan)})</div><div class="v">${fmtMoney(t.pbjt_hiburan)}</div></div>
        <div class="stat"><div class="k">PBJT F&B (DPP ${fmtMoney(t.dpp_fnb)})</div><div class="v">${fmtMoney(t.pbjt_fnb)}</div></div>
        <div class="stat"><div class="k">PPh Final UMKM 0,5% (${esc(t.kode_billing_pph)})</div><div class="v">${fmtMoney(t.pph_final_umkm)}</div></div>
      </div>
      <p class="small muted">Omzet kumulatif tahun berjalan: <b>${fmtMoney(t.ytd_omzet)}</b> (Orang pribadi bebas PPh UMKM s.d. Rp 500.000.000/tahun).</p>
      <a href="${apiBase()}/api/tax/sptpd.csv" target="_blank"><button class="primary">Unduh CSV Rekap SPTPD</button></a>`;
  } else if (AN_SUB === "finance") {
    const f = await api("/api/finance/summary");
    body.innerHTML = `<h3>Neraca & Laba Rugi (${esc(f.periode)})</h3>
      <div class="stats">
        <div class="stat"><div class="k">Omzet Rental</div><div class="v">${fmtMoney(f.omzet_rental)}</div></div>
        <div class="stat"><div class="k">Omzet F&B (HPP ${fmtMoney(f.hpp_fnb)})</div><div class="v">${fmtMoney(f.omzet_fnb)}</div></div>
        <div class="stat"><div class="k">Pengeluaran</div><div class="v">${fmtMoney(f.pengeluaran)}</div></div>
        <div class="stat"><div class="k">Laba Bersih Estimasi</div><div class="v">${fmtMoney(f.laba_bersih)}</div></div>
      </div>
      <h3>Laba Penjualan F&B per Produk</h3>
      <table><thead><tr><th>Produk</th><th class="num">Qty</th><th class="num">Omzet</th><th class="num">HPP</th><th class="num">Laba</th></tr></thead><tbody>
        ${f.fnb_profit.map(p => `<tr><td>${esc(p.nama)}</td><td class="num">${p.qty}</td><td class="num">${fmtMoney(p.omzet)}</td><td class="num">${fmtMoney(p.hpp)}</td><td class="num">${fmtMoney(p.laba)}</td></tr>`).join("")}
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
}

/* ---------- Extend Setup Tab with Settings & Backup ---------- */
const _origLoadSetup = window.loadSetup;
window.loadSetup = async function () {
  await _origLoadSetup();
  const el = $("#tab-setup");
  if (!el) return;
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
      <div class="actions">
        <button class="primary" id="st-wz">Wizard Buat Banyak Unit</button>
        <button id="st-bkp">Unduh Backup Database (.zip)</button>
        <button id="st-pin">Atur PIN Staf Saya</button>
        <a href="/billboard" target="_blank"><button type="button">Buka Billboard Publik ↗</button></a>
        <a href="/booking" target="_blank"><button type="button">Buka Portal Booking HP ↗</button></a>
      </div>
      <p class="small muted">Akses dari HP (satu Wi-Fi): <b>${esc(netRes.dashboard_url)}</b> · Billboard: <b>${esc(netRes.billboard_url)}</b></p>
      <hr><h3>Backup Otomatis ke Google Drive Pemilik (OAuth Device Code)</h3>
      <p class="small muted">Setiap rental menghubungkan akun Google miliknya sendiri lewat <code>google.com/device</code> (scope <code>drive.file</code> — aplikasi hanya bisa melihat folder backup buatannya sendiri).</p>
      <div class="filters">
        <div style="flex:1;min-width:180px"><label>Google OAuth Client ID</label><input id="gd-cid" placeholder="xxx.apps.googleusercontent.com"></div>
        <div style="flex:1;min-width:180px"><label>Google OAuth Client Secret</label><input id="gd-sec" type="password" placeholder="GOCSPX-..."></div>
        <div><label>Simpan N Backup</label><input id="gd-keep" type="number" min="1" max="30" value="${gdRes.keep_count || 4}" style="width:90px"></div>
        <button id="gd-save-cli">Simpan Klien</button>
      </div>
      <div class="actions">
        ${gdRes.connected
          ? `<span class="pill">✅ Terhubung: <b>${esc(gdRes.email || "Google Drive")}</b>${gdRes.last_upload_at ? " · Terakhir: " + localStamp(gdRes.last_upload_at) : ""}</span>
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
        running_text: $("#st-rt").value,
        telegram_bot_token: $("#st-tbt").value,
        telegram_chat_id: $("#st-tci").value,
      }) });
      toast("Pengaturan disimpan", "ok");
    };
    $("#st-wz").onclick = () => { openQuickWizard(); };
    $("#st-bkp").onclick = () => { window.open(apiBase() + "/api/backup/download", "_blank"); };
    $("#st-pin").onclick = async () => {
      const pin = prompt("Masukkan PIN baru (4-12 angka):"); if (!pin) return;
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
        $("#gd-flow").innerHTML = `<div class="warnbox">1. Buka <a href="${esc(res.verification_url)}" target="_blank">${esc(res.verification_url)}</a><br>2. Masukkan kode: <b style="font-size:18px;letter-spacing:2px">${esc(res.user_code)}</b><br>3. Pilih akun Gmail Anda & klik <b>Izinkan</b>, lalu tekan: <button class="primary small" id="gd-poll">Cek Persetujuan</button></div>`;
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
