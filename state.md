# WARNET — State & Inspiration Extraction (`state.md`)

> Last updated: 2026-12-23
> Workspace: `C:\Users\fatha\OneDrive\Desktop\WARNET` (`Shiro291/warnet`, `main`)
> Live Cloud Portal: `https://premiumgaming.vercel.app` (Vercel + Supabase `dgmltfhweiisxadmvhpm`, Edge Function `portal-api` v3 `cloud-1.2-atomic`)

---

## 1. Sumber Inspirasi & Bukti Ekstraksi (REA + Unpack)

Semua komponen dari dua sumber inspirasi telah diekstrak dan diinspeksi secara statis (tanpa eksekusi target):

1. **Windows Installer**: `C:\Users\fatha\Downloads\BillingPS-Setup-LowRam-1.4.23.exe`
   - Format: PE32 x86 Inno Setup 6.7.0 (`159,536,056` bytes, SHA-256 `88ea54f07ca1ebcec2962eb684eb0248e2ef5da9f383b7574ceb218b36d9f4b2`).
   - Diekstrak penuh dengan `innounp-2` -> `{app}\app` berisi aplikasi Laravel 13 + Livewire 4 + Filament 5 + Reverb + `whatsapp-service`.
2. **GitHub Repo & Release `v1.4.23`**: `https://github.com/deindr4/billing-rental-ps/releases/tag/v1.4.23`
   - Repo `main`: dokumentasi (`README.md`, `docs/pajak.md`, `docs/backup-google-drive.md`, `docs/pasang-windows.md`, `docs/gambar/*`).
   - Release `v1.4.23` assets:
     - `BillingPS-cloud-1.4.23.tar.gz` (`29,358,120` bytes) — source lengkap server (`app/`, `database/migrations/`, `resources/views/`, `routes/`, `whatsapp-service/`, skrip deploy).
     - `tv-agent-1.0.11.apk` (`7,817,581` bytes, SHA-256 `0d49fab65178f5d3cb076860d231d45bb6bad0faa38b0bd7f1d831478a282c6c`).
     - `pasang-debian.sh`, `pasang-vps.sh`, `PANDUAN-SERVER-CLOUD.md`, `PANDUAN-CLOUDPANEL.md`.
3. **Inspeksi APK via REA (`jadx-headless-mcp` 0.7.1)**:
   - Package: `id.rentalps.tvagent` (`versionName: 1.0.11`, `versionCode: 31`, `minSdk: 26`, `targetSdk: 34`), 6,623 classes, 149 resources.
   - Komponen inti yang terverifikasi:
     - `ui.MainActivity` (`LAUNCHER`, `LEANBACK_LAUNCHER`, `HOME` kiosk launcher).
     - `service.AgentService` (`foregroundServiceType="specialUse"` untuk lock screen & countdown lokal).
     - `service.KunciRemote` (`AccessibilityService` dengan whitelist tombol `DITERUSKAN` untuk blokir tombol Home/Back/Recents).
     - `service.AdminReceiver` (`DeviceAdminReceiver` untuk matikan layar) & `service.BootReceiver` (`BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, `QUICKBOOT_POWERON`).
     - `service.OverlayTimer`, `service.OverlayPemberitahuan`, `service.OverlayRunningText` (`SYSTEM_ALERT_WINDOW`).
     - `core.Hdmi` (`daftarInput`, `pilih`, `buka`, `bukaInput` — auto-switch HDMI input).
     - `core.Remote` (kontrol volume, layar, restart, HDMI, notifikasi, running text).
     - `core.PinOffline` (`BERLAKU_MS`, `ITERASI`, `MAKS_ENTRI` — verifikasi PIN staf offline dengan salted hash).
     - `core.KodeDarurat` (`PERIODE_DETIK`, `buat`, `cocok` — kode darurat offline berbasis waktu).
     - `ui.LatarSlideKt` / `CacheGambar` / `PutarVideoKt` (slideshow iklan layar kunci + mode iklan idle).
     - `ui.TransisiKt` (`GayaDenyut`, `GayaGeser`, `GayaHitung`, `GayaKilat`, `GayaMuncul` — transisi logo).
     - `ui.BayarMandiriKt` (`TagihanQris` — scan QRIS langsung di TV untuk mulai/tambah waktu).
     - `core.Updater` (`REQUEST_INSTALL_PACKAGES` — push update APK dari server).

---

## 2. Status Saat Ini di `WARNET` (`Shiro291/warnet`) — 100% Self-Hosted

Stack `WARNET`: **FastAPI + SQLAlchemy Async + SQLite (WAL) + WebSocket** (`server/`), **Responsive Mobile-First SPA** (`server/app/static/index.html` + `warnet_ext.js` + `tv.html` + `public.html`), **Python Client Agent + PyInstaller** (`agent/`), **Rust Launcher** (`launcher/`).

### Semua Modul yang Sudah Diimplementasikan (From Scratch, Tanpa Service Pihak Ketiga):
- **PC & Console/TV Billing**: `WarnetAgent.exe` (lock screen, countdown lokal, remote screenshot, WoL magic packet), `/tv` kiosk (6-digit pairing, slideshow iklan, running text, open-billing count-up, pause, cleaning, emergency code 6-digit + staff PIN), Smart Plug Sonoff/Tasmota, Parental Control checklist.
- **Rental Engine Lengkap**: Paket durasi, **Open Billing** (blok menit, minimal tagih, grace period, pembulatan), **Pause / Resume**, **Kurangi Waktu** (refund proporsional), **Bonus Menit**, **Simpan Sisa Waktu** ke member, **Pindah Unit + Konversi Tarif**, **Status Dibersihkan**, **Aksesori Sesi**, **Voucher & Diskon Kasir** (dengan PIN supervisor).
- **Kasir, Shift, POS & Stok**: **Shift / Tutup Kas** + **Serah Terima**, **F&B POS** + **Supplier & Stok Masuk (HPP Rata-Rata)** + **Stock Opname**, **Pengeluaran**, **Void & Koreksi Metode Bayar** (tercatat di Audit Log), **Tombol Mata** (blur/mask nominal `Rp *******`).
- **Member, Playbox, Booking, Antrean & Turnamen**: **Member** (saldo top-up, poin, stamp, tier diskon, simpan waktu), **Sewa Playbox** (unit, sewa/kembali, denda), **Booking & Antrean Lounge**, **Turnamen** (peserta & bagan otomatis).
- **HR, Aset, Pajak & Analisa Pintar**: **Karyawan** (absen PIN, kasbon cicil otomatis, proses gaji), **Aset, Maintenance & Mitra Bagi Hasil**, **Pajak** (PBJT Hiburan/F&B + PPh Final UMKM 0,5% + export CSV SPTPD), **Neraca & Laba F&B**, **Analisa Pintar** (Audit Kecurangan Kasir 0–100, proyeksi akhir bulan, titik impas), **Tes Stik / Gamepad** di browser.
- **Branding `Premium Gaming` + Tema Biru Neon & Pink Neon + QRIS Dinamis EMVCo**:
  - Logo resmi: `server/app/static/logo.png` (circular crop), `logo.jpg`, `favicon.png`, plus Android `ic_logo.png` di `mobile-admin/` & `tv-agent/`.
  - QRIS resmi **PREMIUM GAMING - GAME** (`NMID ID1026670759228`): `server/app/static/qris.jpg` + konverter statis→dinamis EMVCo (`server/app/services/qris_dynamic.py`, CRC-16/CCITT-FALSE, round-trip terverifikasi `zxingcpp`), terpasang di header (`💳 QRIS`), Kasir POS, Start/Extend Sesi, Order Mandiri HP (`/main/{token}`), Top-up Member, Billboard (`/billboard`), TV Kiosk (`/tv/{token}`), dan Struk (`receipt.html`).
  - Remote setup 1-perintah untuk PC klien: [remote-setup.ps1](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/tools/remote-setup.ps1) (via RustDesk/AnyDesk atau Tailscale + OpenSSH).
- **Login Terpadu (RBAC Ketat) + Portal Member Vercel + TV QR Auto-Login + WhatsApp Fonnte + Owner & Developer Panel**:
  - **Backend Cloud Supabase LIVE (`premium-gaming`, ref `dgmltfhweiisxadmvhpm`, `ap-southeast-1`)**: 22 tabel Postgres dengan **RLS aktif di seluruh tabel** (hanya `app_branding` read-only publik; seluruh tabel sensitif terkunci `401` bagi publishable/anon key) + Edge Function `portal-api` **v3 (`cloud-1.2-atomic`)** di `https://dgmltfhweiisxadmvhpm.supabase.co/functions/v1/portal-api`. Frontend Vercel (`https://premiumgaming.vercel.app` — landing `/`, login `/login`, daftar `/daftar`, member `/member`, billboard `/billboard`, booking `/booking`, TV kiosk `/tv/:token`, phone QR login `/play/:token`) terhubung otomatis ke Supabase Cloud tanpa perlu Cloudflare Tunnel / Wi-Fi pelanggan atau input alamat server.
  - **Akun Awal Supabase**: tersimpan lokal (gitignored) di `server/data/supabase-initial-accounts.txt` (`developer` & `owner`). Member baru mulai strictly di `0 menit` dan `Rp 0`.
  - **TV QR Auto-Login (gaya Discord / Netflix / WhatsApp)**:
    - Layar TV ([tv.html](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/static/tv.html)) menampilkan QR unik unit (`/play/<tv_token>`).
    - Pemain scan pakai kamera HP → membuka [play.html](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/static/play.html) di HP (bukan mengetik password di TV!).
    - Jika belum login/punya akun: diarahkan masuk atau **daftar gratis lalu isi waktu / saldo di kasir** (atau bayar QRIS Dinamis).
    - Jika sudah login & punya sisa waktu > 0: **otomatis login & menyalakan TV**; layar TV otomatis berubah ke *"Selamat datang, <Nama>"* + countdown live + mini QR kontrol (polling 3 detik). Jika sisa waktu 0: menampilkan saldo/tier/kode & instruksi isi waktu/QRIS.
    - Tombol **Berhenti & Simpan Sisa Waktu** di HP mengakhiri sesi & mengembalikan menit tersisa ke akun member.
  - **Hardening Keamanan & Atomic Postgres RPCs** (migrasi `add_atomic_tv_qr_rpcs`, terverifikasi E2E paralel):
    - `tv_checkin_saved_atomic`, `tv_checkin_saldo_atomic`, `tv_checkout_atomic` memakai `SELECT ... FOR UPDATE` row locks (`REVOKE EXECUTE` dari `PUBLIC, anon, authenticated`). Terbukti bebas double-spend (2 checkin paralel `60m` → 1× `201 started`, 1× `200 needs_time`) dan bebas double-refund (3 checkout paralel → 1× `200`, 2× `403`).
    - Validasi integer ketat (`422`) untuk durasi/qty negatif atau pecahan; `member` ditolak `403` pada seluruh endpoint staf/owner/developer; `/api/tv/:token/status` tidak membocorkan data pribadi.
  - **Redesign UI/UX Anti-Slop** ([index.html](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/static/index.html), [public.html](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/static/public.html), [warnet_ext.js](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/static/warnet_ext.js), [tv.html](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/static/tv.html), [play.html](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/static/play.html)): tema dark layered (`#09090d` → `#111117` → `#171721`), hairline `#242432`, tipografi `Plus Jakarta Sans` + `JetBrains Mono` (`tabular-nums`), ikon SVG outline (tanpa emoji struktural), landing page bersih tanpa QRIS, login bersih tanpa `"Satu pintu"` maupun input server kecuali `?advanced=1`.
  - **Owner Studio & Master Developer Panel**: Laporan Pemasukan Per Kasir, kelola kasir/staf, cabang, custom brand/logo/warna, **WhatsApp Fonnte** (token dimasking untuk non-owner), serta panel developer untuk buat owner white-label & buka/tutup akses owner (cascading lock).
  - **Scan QR Member di Kasir** (opsional selain TV QR): modal header **Scan QR** (scanner USB / kamera `BarcodeDetector` / ketik `MBR-XXXXXX` atau WA).
- **Mobile, Publik, Android Owner & TV Agent Native (`mobile-admin/` & `tv-agent/`)**:
  - UI dashboard responsif HP + tombol `📱 HP` (QR SVG lokal + URL Vercel/Tunnel), `👁` sembunyi nominal, `🔔` lonceng, `🎮 Tes Stik`, `/billboard`, `/booking`, `/main/{token}` (Self-Order waktu/F&B dengan kode unik 3 digit `100–999`), `/turnamen/{slug}`, serta `/tv`.
  - **Backup Google Drive Pemilik (OAuth Device Code)**: [gdrive.py](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/services/gdrive.py) & endpoint `/api/backup/gdrive/*` — pemilik rental menghubungkan akun Gmail miliknya sendiri lewat `google.com/device` (scope `drive.file`, retensi otomatis N backup terakhir), tidak pernah masuk ke Drive developer.
  - **Native Android TV Agent (`tv-agent/`)**: [MainActivity.kt](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/tv-agent/app/src/main/java/id/warnet/tvagent/MainActivity.kt), [TvAgentService.kt](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/tv-agent/app/src/main/java/id/warnet/tvagent/TvAgentService.kt) (floating `OverlayTimer` di atas game HDMI), [KunciRemote.kt](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/tv-agent/app/src/main/java/id/warnet/tvagent/KunciRemote.kt) (`AccessibilityService` blokir Home/Back saat TV terkunci), [Receivers.kt](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/tv-agent/app/src/main/java/id/warnet/tvagent/Receivers.kt) (`BootReceiver` & `AdminReceiver`), dibangun otomatis via `.github/workflows/build-android.yml`.
- **Self-Order & Strict QRIS Notification Listener**: [self_orders.py](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/routers/self_orders.py), [qris_parser.py](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/server/app/services/qris_parser.py), dan project Android `mobile-admin/` ([MainActivity.kt](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/mobile-admin/app/src/main/java/id/warnet/owner/MainActivity.kt), [QrisNotifListener.kt](file:///c:/Users/fatha/OneDrive/Desktop/WARNET/mobile-admin/app/src/main/java/id/warnet/owner/QrisNotifListener.kt), GitHub Actions `.github/workflows/build-android.yml`) — PIN-locked owner app untuk kontrol penuh dari mana saja (via Vercel/Tunnel), toggle `Auto QRIS`, mode manual ACC/Tolak, whitelist package bank/e-wallet resmi, dan penolakan pesan chat/transfer keluar/gagal.

---

## 3. Gap Matrix: AMATI (Sudah Ada vs Belum Ada dari BillingPS v1.4.23)

| Domain | Sudah Ada di WARNET | Belum Ada / Perlu Ditarik dari BillingPS v1.4.23 |
|---|---|---|
| **Rental & Sesi** | Paket durasi, tambah waktu, akhiri sesi, pindah/force lock PC, smart plug on/off | **Open billing** (`KalkulatorOpenBilling`: blok menit, min tagih, toleransi, pembulatan), **Pause/Resume**, **Kurangi waktu** (refund proporsional), **Bonus waktu**, **Waktu pilih game**, **Simpan sisa waktu** ke member (`SimpanWaktuService`), **Pindah unit + konversi tarif** (PS5↔PS4), status **Sedang dibersihkan** (`PembersihanUnit`), **Multi-konsol per TV** (`konsol_hdmi`), **Catatan per TV**, **Rental PC + Katalog Game** (`/api/tv/pindai-game`) |
| **TV Agent (Android TV)** | Web kiosk `/tv` (browser TV, countdown, panggil kasir, 6-digit pairing) | **Native Android TV APK** (kiosk `HOME` launcher, `AccessibilityService` blokir remote, `OverlayTimer` melayang di atas game HDMI, auto-switch HDMI, `PinOffline` & `KodeDarurat` offline, slideshow iklan + mode idle, transisi logo, remote volume/layar/restart, OTA push update APK, **Bayar mandiri QRIS di TV**) |
| **POS, Stok & Keuangan** | Produk, stok sederhana, cart POS, pengeluaran, shift tutup kas, tunai/QRIS | **Bundling** (`Beli N = Rp X`), **Aksesori sesi** (stik/headset), **Supplier & Pembelian** (nota masuk, HPP rata-rata, selisih harga pokok, opname, laba F&B), **Diskon kasir + alasan + PIN supervisor**, **Voucher / kode promo**, **Split payment** (`tunai`+`QRIS`+`transfer`+`saldo member`), **Bayar sekaligus** beberapa tagihan, **Serah terima shift**, **Tombol mata** (sembunyi nominal) |
| **Playbox, Karyawan, Aset & Pajak** | — | **Sewa Playbox** (bawa pulang, foto/KTP privat, checklist, surat sewa PDF, denda, reminder WA), **Karyawan** (jadwal, absen PIN+selfie, aturan telat, kasbon cicil otomatis, rekap & slip gaji), **Aset & Maintenance + Mitra Bagi Hasil**, **Menu Pajak** (PBJT hiburan & F&B + PPh Final UMKM 0,5% + CSV SPTPD), **Neraca & Laporan Bulanan PDF** |
| **Member, Publik & Turnamen** | — | **Member** (saldo top-up, poin, stamp, tier diskon otomatis, simpan waktu), **Antrean tunggu / Lounge** (auto-hold 5 menit + WA), **Booking online**, **Billboard publik** + poster QR A4 PDF, **Turnamen** (gugur, gugur ganda, liga, grup + bagan publik) |
| **Payment Gateway & Notifikasi** | Pencatatan metode `QRIS` manual | **Payment Gateway** (Tripay, Midtrans, Duitku, iPaymu, DOKU, Winpay + webhook auto-unlock TV), **WhatsApp Service** (Baileys QR login untuk struk, antrean, Playbox, ringkasan owner), **Telegram Bot**, **Lonceng Notifikasi** (90 hari + audit anomali) |
| **Analisa, Infra & Maintenance** | SQLite, `START-HERE.bat`, Rust launcher, Vercel build | **Analisa Pintar** (audit kecurangan kasir skor 0–100, titik impas, proyeksi), **AI Log/Ringkasan opsional**, **Backup otomatis ke Google Drive** (device-code OAuth), **Cloudflare Tunnel manager**, **Windows Service Monitor**, **Tes Stik (Gamepad/DualSense)** di browser, **Audit Log anti-hapus** |

---

## 4. Rencana TIRU -> MODIFIKASI -> EVOLVE

Prinsip adaptasi ke arsitektur `WARNET` (tetap ringan di **FastAPI + SQLite/WAL + Python/Rust Agent**, tanpa perlu stack berat PHP/MariaDB):

1. **MODIFIKASI (Ringan & Cepat — High Impact)**:
   - **Rental Engine Upgrade**: tambah `open_billing`, `pause/resume`, `kurangi_waktu`, `bonus_detik`, `pindah_unit` (konversi tarif), status `cleaning` (`dibersihkan_sejak`), `catatan` unit, dan `konsol_hdmi`.
   - **Kasir & POS Upgrade**: tambah `Diskon` (dengan supervisor PIN), `Voucher`, `Bundling`, `Split Payment` (`tunai`/`qris`/`transfer`/`saldo`), `SerahTerima` shift, dan **Tombol Mata** (blur/mask nominal di UI).
   - **Tes Stik**: tambah halaman/modal **Gamepad & DualSense Tester** (pure Web Gamepad API + WebHID, zero backend overhead).
   - **Notifikasi & Audit**: tambah tabel `AuditLog` + `Notifikasi` (lonceng UI) + integrasi opsional **Telegram Bot** (tanpa perlu Node.js dulu) & **WhatsApp** (`whatsapp-service` Baileys opsional).

2. **TIRU + EVOLVE (Ekspansi Modul)**:
   - **Member & Simpan Sisa Waktu**: tabel `Member`, `MemberMutasi` (saldo, poin, stamp, tier, menit tersimpan).
   - **Supplier, HPP & Pajak**: tabel `Supplier`, `Pembelian`, `StokMutasi`, laporan laba F&B, PBJT & PPh Final UMKM 0,5%.
   - **Publik & Operasional Lanjutan**: **Antrean Lounge**, **Booking**, **Billboard**, **Turnamen**, **Sewa Playbox**, **Karyawan/Absen/Kasbon/Gaji**, **Mitra Bagi Hasil**, **Analisa Pintar** (fraud score 0–100 + break-even).
   - **Payment Gateway & Cloud Sync**: adapter QRIS (Tripay/Midtrans/Duitku/dll.) + backup otomatis Google Drive + Cloudflare Tunnel helper.

3. **EVOLVE (TV Agent & PC Agent)**:
   - Pertahankan `/tv` browser kiosk untuk TV non-Android/cepat, **plus** bangun **Native Android TV Agent (Kotlin + Compose)** yang kompatibel dengan protokol `/api/tv/*` milik `WARNET` (kiosk `HOME`, `AccessibilityService` kunci remote, floating `OverlayTimer`, HDMI auto-switch, `PinOffline` + `KodeDarurat`, slideshow iklan, QRIS `BayarMandiri`, OTA update).
   - Pertahankan `WarnetAgent.exe` untuk PC Gaming, dan tambahkan **Pindai Game PC** (game launcher kiosk seperti `KatalogGamePc` di BillingPS).

---

## 5. Next Step (Deployment & Perangkat Lapangan)

Semua modul inti, Cloud Supabase + Vercel, TV QR Auto-Login (gaya Discord/Netflix), audit keamanan atomic RPC, dan redesign UI/UX sudah live dan terverifikasi (`docs/screenshots/01`–`36`). Langkah operasional tersisa:

1. **Test live di perangkat nyata**:
   - Buka link TV unit di browser Smart TV: `https://premiumgaming.vercel.app/tv/<tv_token>` (ambil tombol **Layar TV (QR Login)** dari dashboard `https://premiumgaming.vercel.app/login`).
   - Scan QR di layar TV pakai HP → login/daftar member → isi waktu/saldo lewat kasir atau QRIS → TV otomatis menyala.
2. **Opsional — Mirror endpoint TV QR ke backend lokal FastAPI** (`server/app/routers/tv.py`) bila nantinya rental memakai mode server lokal LAN offline (`warnet-launcher.exe` / `START-HERE.bat`).
3. **Opsional — Remote Setup PC Klien (dipasang oleh Developer/Agent)**:
   - Untuk mode **Cloud** (`https://premiumgaming.vercel.app`): **0 setup**.
   - Untuk mode **Server Lokal LAN**: klien cukup memasang **Tailscale + OpenSSH Server** (atau RustDesk/AnyDesk sebagai fallback) lalu menyerahkan akses sementara agar developer menjalankan `tools/remote-setup.ps1 -LockIp` langsung dari terminal. Tutorial lengkap ada di `README.md` bagian **3b**.
