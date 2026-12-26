/* Interactive Spotlight Tutorial Tour for Premium Gaming (Kasir & Owner).
   Auto-shows a small floating "?" button in the bottom-right corner for staff/owner only. */
(function () {
  if (window.__pgHelpTourLoaded) return;
  window.__pgHelpTourLoaded = true;

  const STAFF = new Set(["developer", "owner", "admin", "supervisor", "cashier", "teknisi"]);
  const OWNER = new Set(["developer", "owner", "admin"]);

  const style = document.createElement("style");
  style.textContent = `
  #pg-help-fab{
    position:fixed;right:18px;bottom:18px;z-index:9980;
    width:46px;height:46px;min-height:46px;padding:0;border-radius:50%;
    background:linear-gradient(135deg,#0ea5e9,#ec4899);color:#fff;
    border:1px solid rgba(255,255,255,.28);font:800 20px/1 var(--font-sans,sans-serif);
    box-shadow:0 8px 28px rgba(14,165,233,.42);cursor:pointer;
    display:none;align-items:center;justify-content:center;transition:transform .15s,box-shadow .15s;
  }
  #pg-help-fab:hover{transform:scale(1.08);box-shadow:0 10px 34px rgba(236,72,153,.52)}
  #pg-tour-mask{position:fixed;inset:0;z-index:10050;pointer-events:auto;background:transparent}
  #pg-tour-ring{
    position:fixed;z-index:10051;pointer-events:none;border-radius:12px;
    border:2px solid #38bdf8;
    box-shadow:0 0 0 9999px rgba(5,7,14,.74),0 0 24px rgba(56,189,248,.65),inset 0 0 12px rgba(56,189,248,.22);
    transition:all .24s cubic-bezier(.2,.8,.2,1);
  }
  #pg-tour-card{
    position:fixed;z-index:10052;width:min(390px,calc(100vw - 24px));
    background:#12131d;border:1px solid rgba(56,189,248,.45);border-radius:16px;
    padding:16px 18px;color:#ededf2;
    box-shadow:0 18px 50px rgba(0,0,0,.65);
    font:400 13px/1.55 var(--font-sans,system-ui,sans-serif);
  }
  #pg-tour-card .pgt-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
  #pg-tour-card .pgt-badge{
    display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;
    font:700 10px/1 var(--font-mono,monospace);letter-spacing:.4px;
    background:rgba(14,165,233,.16);color:#7dd3fc;border:1px solid rgba(14,165,233,.4);
  }
  #pg-tour-card .pgt-badge.own{background:rgba(236,72,153,.16);color:#f9a8d4;border-color:rgba(236,72,153,.4)}
  #pg-tour-card h4{margin:0 0 6px;font-size:15px;font-weight:700;color:#fff;letter-spacing:-.2px}
  #pg-tour-card .pgt-body{color:#c9cad8;max-height:42vh;overflow:auto;padding-right:4px}
  #pg-tour-card .pgt-body ul{margin:6px 0 0;padding-left:18px}
  #pg-tour-card .pgt-body li{margin:4px 0}
  #pg-tour-card .pgt-body b{color:#fff}
  #pg-tour-card .pgt-foot{display:flex;flex-wrap:wrap;gap:6px;justify-content:space-between;align-items:center;margin-top:12px;padding-top:10px;border-top:1px solid #242432}
  #pg-tour-card .pgt-btns{display:flex;gap:6px}
  #pg-tour-card button{min-height:31px;padding:6px 11px;font-size:12px}
  #pg-tour-menu{
    position:fixed;inset:0;z-index:10060;background:rgba(5,7,14,.78);
    display:flex;align-items:center;justify-content:center;padding:16px;
  }
  #pg-tour-menu-box{
    width:min(680px,100%);max-height:86vh;overflow:auto;
    background:#12131d;border:1px solid #2d2d40;border-radius:18px;padding:20px;
    box-shadow:0 24px 70px rgba(0,0,0,.7);
  }
  .pgt-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:8px;margin-top:12px}
  .pgt-item{
    text-align:left;display:flex;flex-direction:column;align-items:flex-start;gap:3px;
    padding:10px 12px;border-radius:10px;background:#171825;border:1px solid #262738;
    white-space:normal;min-height:auto;
  }
  .pgt-item:hover{border-color:#38bdf8;background:#1b1d2e}
  .pgt-item b{color:#fff;font-size:13px}
  .pgt-item span{color:#9898aa;font-size:11px;line-height:1.35}
  `;
  document.head.appendChild(style);

  const fab = document.createElement("button");
  fab.id = "pg-help-fab";
  fab.type = "button";
  fab.title = "Panduan Interaktif Kasir & Owner";
  fab.setAttribute("aria-label", "Panduan Interaktif");
  fab.textContent = "?";
  document.body.appendChild(fab);

  function curUser() {
    try { return (typeof S !== "undefined" && S && S.user) ? S.user : null; }
    catch { return null; }
  }
  function syncFab() {
    const u = curUser();
    const loginEl = document.getElementById("login");
    const loginVis = loginEl && !loginEl.hidden && getComputedStyle(loginEl).display !== "none";
    const show = Boolean(u && STAFF.has(String(u.role)) && !loginVis);
    fab.style.display = show ? "inline-flex" : "none";
  }
  setInterval(syncFab, 800);

  const STEPS = [
    {
      role: "kasir", tab: null, sel: "#shift-pill", fallbackSel: "aside.sidebar",
      title: "Status Shift Kas di Sidebar",
      short: "Buka shift awal atau tutup kas dengan hitungan uang laci otomatis.",
      html: `<ul>
        <li><b>Dot Hijau (Shift Aktif):</b> semua transaksi tunai otomatis dicatat ke shift aktif.</li>
        <li><b>Dot Kuning (Belum Dibuka):</b> klik kartu shift di sidebar untuk <b>buka shift</b> dengan modal awal laci.</li>
        <li><b>Tutup Shift &amp; PDF:</b> saat tutup shift atau absen pulang (clock out), PDF laporan otomatis terunduh (format <code>username-shift-tgl-bln-thn.pdf</code>) lengkap dengan pengingat kirim ke WhatsApp Owner. Akun <code>kasir1</code> / <code>kasir2</code> wajib ganti ke nama asli terlebih dahulu.</li>
      </ul>`,
    },
    {
      role: "kasir", tab: "promos", sel: "#tab-promos",
      title: "Tab Promo & Paket Bonus",
      short: "Buat promo otomatis seperti 2 jam gratis 30 menit atau gratis makanan/minuman.",
      html: `<ul>
        <li><b>Template Cepat:</b> klik 1 tombol untuk promo seperti <i>2 Jam Gratis 30 mnt</i> atau <i>Gratis French Fries / Es Teh</i>.</li>
        <li><b>Batas Waktu Otomatis:</b> atur tanggal berakhir (WIB); lewat tanggal tersebut promo otomatis berhenti dan hilang.</li>
        <li><b>Transparan di Ledger:</b> bonus promo tercatat terpisah dengan label <b>BONUS PROMO / FREE</b> bernilai Rp 0 sehingga tidak merusak hitungan uang kas.</li>
      </ul>`,
    },
    {
      role: "kasir", tab: null, sel: "header.top .hdr-actions", fallbackSel: "header.top",
      title: "Tombol Cepat Topbar: Scan QR, QRIS, Mata & Notif",
      short: "Scan kartu member, tampilkan QRIS pembayaran, sembunyikan omzet, cek notif.",
      html: `<ul>
        <li><b>Scan QR:</b> scan kode member (<code>MBR-XXXXXX</code>) dari kamera HP, webcam, upload foto, atau ketik manual untuk langsung memulai sesi.</li>
        <li><b>QRIS:</b> menampilkan kartu QRIS bertema Premium Gaming (mode Hybrid <code>010211+Tag54</code>) + tombol salin nominal &amp; simpan PNG.</li>
        <li><b>Ikon Mata:</b> menyembunyikan angka uang di layar saat ada pelanggan di meja kasir.</li>
        <li><b>Lonceng:</b> menampilkan order mandiri masuk, panggilan kasir dari TV, booking, dan peringatan QRIS.</li>
        <li><b>Akun (bawah sidebar):</b> tempat <b>ganti username &amp; password sendiri</b> serta atur 2FA.</li>
      </ul>`,
    },
    {
      role: "kasir", tab: "grid", sel: "#tab-grid",
      title: "Tab Unit: Pantau & Kelola Semua TV / PS",
      short: "Klik unit untuk mulai sesi, pause, tambah/kurangi waktu, pindah PS, atau buka QR TV.",
      html: `<ul>
        <li>Setiap kartu menampilkan status unit (<b>Tersedia</b> / <b>Dipakai</b> + sisa menit berjalan).</li>
        <li><b>Mulai Sesi:</b> pilih paket (PS3/PS4/PS5) atau Open Billing, isi durasi (minimal 1 jam untuk order mandiri), pilih Tunai / QRIS / Saldo Member.</li>
        <li><b>Konversi Waktu Otomatis:</b> kalau pelanggan pindah dari PS5 (20k/jam) ke PS4 (10k/jam), sisa waktu otomatis dikonversi adil sesuai rasio harga (contoh 30 mnt PS5 = 60 mnt PS4) dan sebaliknya.</li>
        <li><b>Pause / Bonus / Kurangi / Simpan Sisa Waktu:</b> simpan sisa menit ke akun member jika pelanggan harus pulang duluan.</li>
        <li><b>Auto-Sleep TV:</b> begitu waktu habis, TV Android (<code>tv-agent v1.6.0</code>) otomatis kembali ke layar kunci &amp; standby tanpa smart plug.</li>
      </ul>`,
    },
    {
      role: "kasir", tab: "kasir", sel: "#tab-kasir",
      title: "Tab Kasir: POS Makanan/Minuman & Pengeluaran",
      short: "Jual F&B, potong stok otomatis, catat belanja laci, cetak/kirim struk WA.",
      html: `<ul>
        <li><b>POS F&amp;B:</b> tap menu makanan/minuman untuk masuk keranjang, pilih nomor meja/unit (opsional), lalu pilih metode bayar <b>Tunai</b> atau <b>QRIS</b>. Stok berkurang otomatis dan mencegah oversell.</li>
        <li><b>Pengeluaran:</b> catat uang keluar selama shift. Pilih sumber <b>Laci</b> (mengurangi hitungan kas fisik saat tutup shift) atau <b>Rekening</b> (tidak memotong laci).</li>
        <li><b>Tutup Kas:</b> hitung uang fisik di laci, ketik nominalnya, sistem menampilkan <b>Selisih</b> hijau/merah. Wajib isi catatan jika selisih &ne; 0. Hasilnya bisa langsung disalin ke WhatsApp Owner.</li>
      </ul>`,
    },
    {
      role: "kasir", tab: "members", sel: "#tab-members",
      title: "Tab Member: Saldo, Sisa Waktu & Riwayat Mutasi",
      short: "Cari member via nama/WA/kode, top-up saldo, tambah menit, cek mutasi.",
      html: `<ul>
        <li>Member baru yang daftar sendiri lewat <code>/daftar</code> mulai dari <b>0 menit &amp; Rp 0</b>.</li>
        <li><b>Top-Up Saldo / Tambah Waktu:</b> terima pembayaran tunai/QRIS dulu, lalu tambahkan ke akun member. Setiap perubahan otomatis tercatat di riwayat mutasi (siapa yang input, kapan, berapa).</li>
        <li><b>Scan QR di TV:</b> saat member scan QR di layar TV (yang berganti tiap 5 menit), TV langsung login dan memakai sisa waktu miliknya tanpa mengetik password.</li>
      </ul>`,
    },
    {
      role: "kasir", tab: "ops", sub: "orders", sel: "#or-uniq",
      title: "Order Mandiri & Pengaman Kode Unik (+1..99)",
      short: "Toggle kode unik kecil anti-bentrok dan mode otomatis notif QRIS (default mati).",
      html: `<ul>
        <li><b>Alur Order Masuk:</b> saat pelanggan memesan waktu/F&amp;B dari HP, banner merah <b>ORDER MASUK</b> dan suara sirine berbunyi di layar kasir.</li>
        <li><b>Cek Uang &rarr; ACC / Tolak:</b> selalu cocokkan mutasi/QRIS masuk dulu sebelum klik <b>ACC</b>. Catatan request pelanggan (mis. <i>pedas, ga pake sawi</i>) tampil jelas di kolom Detail.</li>
        <li><b>Aktifkan Kode Unik Kecil (+1..99):</b> default <b>MATI</b>. Kalau dinyalakan, sistem memberi angka unik terkecil yang belum dipakai (mis. <code>Rp 20.001</code>) agar tidak bentrok.</li>
        <li><b>Mode Otomatis Baca Notif QRIS:</b> default <b>MATI</b>. Tidak ada TV yang akan menyala sendiri tanpa izin kasir. Jika dinyalakan + App Android Owner aktif, sistem tetap menahan auto-ACC apabila ada &gt;1 order pending bernominal sama (anti salah nyala).</li>
      </ul>`,
    },
    {
      role: "kasir", tab: "ops", sub: "playbox", sel: "#ops-body",
      title: "Sub-tab Sewa Playbox, Booking & Turnamen",
      short: "Kelola sewa konsol bawa pulang, antrean lounge, dan event turnamen.",
      html: `<ul>
        <li><b>Sewa Playbox:</b> catat penyewa (nama, WA), unit Playbox, durasi jam, total biaya, dan denda keterlambatan saat pengembalian.</li>
        <li><b>Booking &amp; Antrean:</b> terima pelanggan yang menunggu saat semua TV penuh; klik selesai saat sudah masuk bermain.</li>
        <li><b>Turnamen:</b> buat jadwal lomba game lengkap dengan hadiah dan status pendaftaran/berjalan.</li>
      </ul>`,
    },
    {
      role: "owner", tab: "ops", sub: "hr", sel: "#ops-body",
      title: "Sub-tab Karyawan & Gaji (Absen PIN, Kasbon, Payroll)",
      short: "Catat absensi masuk/pulang kasir, kasbon, dan hitung gaji bersih otomatis.",
      html: `<ul>
        <li><b>Absen PIN:</b> kasir cukup memasukkan PIN masing-masing untuk clock-in / clock-out.</li>
        <li><b>Kasbon:</b> semua pinjaman kasir tercatat dan otomatis dipotong saat kamu menekan tombol <b>Bayar Gaji / Payroll</b> (ditambah bonus bila ada).</li>
      </ul>`,
    },
    {
      role: "owner", tab: "ops", sub: "supplier", sel: "#ops-body",
      title: "Sub-tab Supplier, Stok & Aset/Iklan TV",
      short: "Input barang masuk (HPP rata-rata otomatis), daftar aset, dan slide promo TV.",
      html: `<ul>
        <li><b>Supplier &amp; Pembelian:</b> setiap input stok masuk otomatis memperbarui jumlah stok dan menghitung ulang <b>HPP rata-rata tertimbang</b> untuk laporan laba F&amp;B yang akurat.</li>
        <li><b>Aset, Mitra &amp; Iklan TV:</b> catat nilai aset (TV, PS, AC) untuk neraca dan atur slide promo di layar TV.</li>
      </ul>`,
    },
    {
      role: "owner", tab: "analytics", sel: "#tab-analytics",
      title: "Tab Analisa: Fraud Audit & Proyeksi Omzet",
      short: "Pantau skor risiko kasir (void/selisih kas), rata-rata harian, dan stok menipis.",
      html: `<ul>
        <li><b>Fraud Audit:</b> setiap pembatalan transaksi (void) atau selisih kas negatif menambah poin risiko pada akun pelaku sehingga anomali langsung terlihat.</li>
        <li><b>Proyeksi Akhir Bulan:</b> dihitung otomatis dari omzet bulan berjalan dan titik impas harian.</li>
        <li><b>Stok Menipis:</b> daftar item F&amp;B dengan sisa &le; 5 agar segera kulakan.</li>
      </ul>`,
    },
    {
      role: "owner", tab: "pricing", sel: "#tab-pricing",
      title: "Tab Tarif & Harga Promo + Menu F&B",
      short: "Atur harga coret promo PS3/PS4/PS5, deskripsi menu, dan upload foto terkompresi.",
      html: `<ul>
        <li>Isi <b>Harga Normal</b> (dicoret) dan <b>Harga Promo</b> agar efek diskon tampil otomatis di landing page dan portal member.</li>
        <li>Pada menu F&amp;B, Owner bisa mengisi <b>Deskripsi</b> (muncul saat pelanggan tap kartu di HP) dan upload foto (otomatis dikompres agar &le; 1 MB).</li>
      </ul>`,
    },
    {
      role: "owner", tab: "ledger", sel: "#tab-ledger",
      title: "Tab Ledger & Void Transaksi",
      short: "Audit seluruh transaksi sewa PS dan F&B, filter tanggal, batalkan bila salah input.",
      html: `<ul>
        <li>Semua transaksi tersimpan permanen (tidak dihapus).</li>
        <li>Hanya <b>Owner</b> yang bisa melakukan <b>Void</b> transaksi dengan alasan wajib; otomatis masuk ke log Audit.</li>
      </ul>`,
    },
    {
      role: "owner", tab: "reports", sel: "#tab-reports",
      title: "Tab Laporan, Pajak (PBJT / PPh UMKM) & Neraca",
      short: "Unduh CSV SPTPD, lihat laba bersih F&B vs sewa, dan estimasi bagi hasil mitra.",
      html: `<ul>
        <li>Menampilkan ringkasan <b>omzet sewa, F&amp;B, Playbox, HPP, dan laba bersih</b> per periode.</li>
        <li><b>Pajak Pintar:</b> hitung otomatis DPP &amp; PBJT hiburan/F&amp;B serta PPh Final UMKM 0,5% (jika omzet setahun &gt; Rp 500 juta).</li>
        <li><b>Bagi Hasil Mitra:</b> estimasi bagian laba bersih otomatis sesuai persentase modal masing-masing mitra.</li>
      </ul>`,
    },
    {
      role: "owner", tab: "owner", sel: "#tab-owner",
      title: "Tab Owner Studio: Kasir, Cabang, Brand & Fonnte WA",
      short: "Cek omzet per kasir, buat/nonaktifkan akun kasir, atur logo, QRIS, dan WA otomatis.",
      html: `<ul>
        <li><b>Laporan Pemasukan Per Kasir:</b> lihat rincian uang masuk masing-masing kasir (<code>kasir1</code> vs <code>kasir2</code>) per metode bayar.</li>
        <li><b>Kelola Kasir / Staf:</b> buat akun baru (contoh <code>kasir1</code>, <code>kasir2</code>), atur cabang, reset password, atau nonaktifkan akun jika karyawan resign.</li>
        <li><b>Brand &amp; QRIS:</b> ubah nama usaha, logo, warna tema, nama merchant QRIS, NMID, dan payload QRIS statis.</li>
        <li><b>WhatsApp Fonnte:</b> masukkan token dari <code>fonnte.com</code> agar struk link invoice otomatis terkirim ke WA pelanggan.</li>
      </ul>`,
    },
    {
      role: "kasir", tab: "setup", sel: "#tab-setup",
      title: "Tab Setup: Wizard Unit Baru & Backup Database",
      short: "Tambah unit TV/PS dengan cepat, unduh backup, dan cek alamat server.",
      html: `<ul>
        <li><b>Quick Wizard:</b> menambah banyak unit baru sekaligus lengkap dengan pilihan tipe konsol (PS3/PS4/PS5) &amp; branding.</li>
        <li><b>Backup Database:</b> unduh arsip data rutin (minimal seminggu sekali) untuk arsip offline.</li>
        <li><b>Password Sendiri:</b> klik tombol <b>Akun</b> di pojok kanan atas kapan saja untuk mengganti password bawaan.</li>
      </ul>`,
    },
  ];

  let activeIdx = -1;
  let maskEl = null, ringEl = null, cardEl = null, menuEl = null;

  function allowedSteps() {
    const u = curUser();
    const isOwn = u && OWNER.has(String(u.role));
    return STEPS.filter(s => (s.role === "kasir" || isOwn));
  }

  function closeTour() {
    [maskEl, ringEl, cardEl, menuEl].forEach(el => { if (el) el.remove(); });
    maskEl = ringEl = cardEl = menuEl = null;
    activeIdx = -1;
    document.removeEventListener("keydown", onKey);
  }

  function onKey(e) {
    if (e.key === "Escape") closeTour();
    else if (e.key === "ArrowRight" && activeIdx >= 0) goStep(activeIdx + 1);
    else if (e.key === "ArrowLeft" && activeIdx >= 0) goStep(activeIdx - 1);
  }

  function openMenu() {
    closeTour();
    const steps = allowedSteps();
    const u = curUser();
    const isOwn = u && OWNER.has(String(u.role));
    menuEl = document.createElement("div");
    menuEl.id = "pg-tour-menu";
    menuEl.onclick = e => { if (e.target === menuEl) closeTour(); };
    menuEl.innerHTML = `<div id="pg-tour-menu-box" onclick="event.stopPropagation()">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:6px">
        <div>
          <h3 style="margin:0;font-size:18px;color:#fff">Panduan Interaktif Premium Gaming</h3>
          <div class="small muted">Mode: <b style="color:#7dd3fc">${isOwn ? "Owner (Akses Penuh)" : "Kasir (Operasional Harian)"}</b> - klik materi untuk langsung menyorot bagiannya.</div>
        </div>
        <button type="button" class="small" id="pgt-m-close">Tutup</button>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0 4px">
        <button type="button" class="primary" id="pgt-start-all">Mulai Tur Lengkap (${steps.length} langkah)</button>
        <button type="button" id="pgt-start-kasir">Fokus Alur Kasir</button>
      </div>
      <div class="pgt-grid">
        ${steps.map((s, i) => `<button type="button" class="pgt-item" data-pgt-idx="${i}">
          <b>${i + 1}. ${s.title}</b>
          <span>${s.role === "owner" ? "[OWNER] " : "[KASIR] "}${s.short}</span>
        </button>`).join("")}
      </div>
    </div>`;
    document.body.appendChild(menuEl);
    menuEl.querySelector("#pgt-m-close").onclick = closeTour;
    menuEl.querySelector("#pgt-start-all").onclick = () => { menuEl.remove(); menuEl = null; goStep(0); };
    menuEl.querySelector("#pgt-start-kasir").onclick = () => {
      menuEl.remove(); menuEl = null;
      const firstKasir = steps.findIndex(s => s.role === "kasir");
      goStep(Math.max(0, firstKasir));
    };
    menuEl.querySelectorAll("[data-pgt-idx]").forEach(btn => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.pgtIdx);
        menuEl.remove(); menuEl = null;
        goStep(idx);
      };
    });
    document.addEventListener("keydown", onKey);
  }

  function positionCard(rect) {
    if (!cardEl) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const cw = cardEl.offsetWidth || 380, ch = cardEl.offsetHeight || 220;
    let top = rect.bottom + 14;
    if (top + ch > vh - 14) top = Math.max(14, rect.top - ch - 14);
    if (top + ch > vh - 14) top = Math.max(14, vh - ch - 14);
    let left = rect.left;
    if (left + cw > vw - 14) left = Math.max(14, vw - cw - 14);
    if (left < 14) left = 14;
    cardEl.style.top = top + "px";
    cardEl.style.left = left + "px";
  }

  function findTarget(step) {
    let el = step.sel ? document.querySelector(step.sel) : null;
    if (!el && step.fallbackSel) el = document.querySelector(step.fallbackSel);
    if (el && getComputedStyle(el).display === "none") el = step.fallbackSel ? document.querySelector(step.fallbackSel) : null;
    return el;
  }

  function renderStep(steps, idx) {
    const step = steps[idx];
    const target = findTarget(step) || document.querySelector("main:not([hidden])") || document.querySelector("header.top") || document.body;
    if (target && target.scrollIntoView) target.scrollIntoView({ behavior: "smooth", block: "center" });

    if (!maskEl) {
      maskEl = document.createElement("div");
      maskEl.id = "pg-tour-mask";
      maskEl.onclick = closeTour;
      document.body.appendChild(maskEl);
    }
    if (!ringEl) {
      ringEl = document.createElement("div");
      ringEl.id = "pg-tour-ring";
      document.body.appendChild(ringEl);
    }
    if (!cardEl) {
      cardEl = document.createElement("div");
      cardEl.id = "pg-tour-card";
      cardEl.onclick = e => e.stopPropagation();
      document.body.appendChild(cardEl);
    }

    const r = target.getBoundingClientRect();
    const pad = 6;
    const rr = {
      top: Math.max(4, r.top - pad),
      left: Math.max(4, r.left - pad),
      width: Math.min(window.innerWidth - 8, r.width + pad * 2),
      height: Math.min(window.innerHeight - 8, Math.min(r.height + pad * 2, window.innerHeight * 0.65)),
    };
    rr.bottom = rr.top + rr.height;
    ringEl.style.top = rr.top + "px";
    ringEl.style.left = rr.left + "px";
    ringEl.style.width = rr.width + "px";
    ringEl.style.height = rr.height + "px";

    cardEl.innerHTML = `<div class="pgt-top">
        <span class="pgt-badge ${step.role === "owner" ? "own" : ""}">${step.role === "owner" ? "OWNER" : "KASIR"} · ${idx + 1}/${steps.length}</span>
        <button type="button" class="small ghost" id="pgt-x" title="Tutup">x</button>
      </div>
      <h4>${step.title}</h4>
      <div class="pgt-body">${step.html}</div>
      <div class="pgt-foot">
        <button type="button" class="small" id="pgt-list">Daftar</button>
        <div class="pgt-btns">
          <button type="button" class="small" id="pgt-prev" ${idx === 0 ? "disabled" : ""}>&larr; Sebelum</button>
          <button type="button" class="small primary" id="pgt-next">${idx === steps.length - 1 ? "Selesai" : "Lanjut &rarr;"}</button>
        </div>
      </div>`;
    positionCard(rr);
    cardEl.querySelector("#pgt-x").onclick = closeTour;
    cardEl.querySelector("#pgt-list").onclick = openMenu;
    cardEl.querySelector("#pgt-prev").onclick = () => goStep(idx - 1);
    cardEl.querySelector("#pgt-next").onclick = () => (idx === steps.length - 1 ? closeTour() : goStep(idx + 1));
  }

  function goStep(idx) {
    const steps = allowedSteps();
    if (!steps.length) return;
    if (idx < 0) idx = 0;
    if (idx >= steps.length) { closeTour(); return; }
    activeIdx = idx;
    const step = steps[idx];
    if (step.tab) {
      const btn = step.sub
        ? (document.querySelector(`nav button[data-ops-sub="${step.sub}"]`) || document.querySelector(`nav button[data-tab="${step.tab}"]`))
        : document.querySelector(`nav button[data-tab="${step.tab}"]`);
      if (btn) btn.click();
    }
    const waitMs = step.tab ? 360 : 80;
    setTimeout(() => {
      if (step.sub) {
        const subBtn = document.querySelector(`[data-sub="${step.sub}"]`);
        if (subBtn) subBtn.click();
        setTimeout(() => renderStep(steps, idx), 320);
      } else {
        renderStep(steps, idx);
      }
    }, waitMs);
  }

  fab.onclick = openMenu;
  window.addEventListener("resize", () => {
    if (activeIdx >= 0) renderStep(allowedSteps(), activeIdx);
  });
})();
