# Warnet Management System

LAN management for an internet cafe & PlayStation/TV rental: one server (FastAPI + SQLite), a mobile-friendly web dashboard for the cashier/owner, a client agent for gaming PCs, and a TV kiosk + public portal.

---

## Panduan Pemula (Non-Teknis): 1-Click Setup, Hardware & Wi-Fi

### 1. Daftar Hardware yang Dibutuhkan

| Komponen | Wajib? | Spesifikasi Minimal & Catatan |
|---|---|---|
| **PC Kasir / Server** | **Wajib** | Laptop/PC Windows 10/11 (RAM 4 GB cukup, SSD disarankan). Matikan *Sleep* (`Settings -> Power -> Sleep: Never`). |
| **Router Wi-Fi / LAN** | **Wajib** | Semua perangkat (PC server, HP kasir, TV, PC gaming) harus berada di **jaringan / Wi-Fi yang sama**. |
| **HP / Tablet Kasir** | Opsional | HP Android / iPhone / Tablet dengan browser Chrome atau Safari untuk buka kasir dari mana saja di area rental. |
| **Smart TV / Android TV** | Opsional (untuk PS) | Android TV / Google TV / TV dengan browser untuk menampilkan timer (`/tv`) dan tombol *Panggil Kasir*. |
| **Smart Plug (Tasmota)** | Opsional (untuk PS) | Colokan pintar Wi-Fi firmware Tasmota (`http://IP-PLUG`) untuk memutus/menyalakan listrik TV/PS otomatis saat sesi mulai/habis. |
| **Printer Thermal 58/80mm** | Opsional | Printer Bluetooth via aplikasi **RawBT** (Android) atau print langsung dari browser. |

### 2. Apakah Koneksi Wi-Fi Bisa Dipakai?

**Ya, 100% bisa.**
- **HP Kasir & Pelanggan**: terhubung lewat Wi-Fi yang sama dengan PC Server.
- **TV Android / PS**: bisa lewat Wi-Fi atau kabel LAN.
- **PC Server (Kasir)**: bisa lewat Wi-Fi, **tetapi disarankan kabel LAN** (atau jalankan `START-HERE.bat /lock-ip` sebagai Administrator untuk mengunci IP Wi-Fi/LAN saat ini secara otomatis agar tidak berubah-ubah saat mati lampu). Kalau IP berubah, TV dan HP kasir harus mengetik alamat baru.

### 3. Cara Pasang 1-Click (Tanpa Ribet)

1. Ekstrak/buka folder `WARNET`.
2. Klik dua kali **`warnet-launcher.exe`** (atau **`START-HERE.bat`**).
   - Program otomatis mengecek Python (jika belum ada, otomatis mengunduh via `winget`), membuat environment privat, memasang semua library, membuka port firewall `8000`, memasang auto-start Windows, dan membuka browser ke dashboard.
   - Pada layar hitam/terminal akan langsung tampil alamat untuk **HP / Tablet** (mis. `http://192.168.1.10:8000`) dan **TV** (`http://192.168.1.10:8000/tv`).
3. Login pertama kali dengan username **`admin`** dan password yang ada di file `server/data/initial-admin-password.txt` (file ini otomatis terhapus setelah login pertama — segera ganti password di tab **Setup**).

### 3b. Remote Setup — Biar Developer / AI Agent yang Pasangin (Bukan Kamu)

**Penting — bedakan 2 mode dulu:**
- **Mode Cloud Online (`https://premiumgaming.vercel.app`)**: **0 setup di PC klien.** Sudah live di Vercel + Supabase. Langsung buka `/login` untuk owner/kasir, `/daftar` untuk member, dan `/tv/<token>` di browser Smart TV (klik unit → **Layar TV (QR Login)**).
- **Mode Server Lokal LAN (opsional)**: hanya dibutuhkan kalau kamu mau server jalan lokal di PC kasir (`C:\PremiumGaming`, auto-start Windows, agent PC gaming, atau mode offline tanpa internet).

Kalau butuh **Mode Server Lokal LAN**, ikuti langkah ini agar **agent/developer** yang mengendalikan & memasang semuanya dari komputer developer:

#### Jalur A — Tailscale + OpenSSH Server (Paling Direkomendasikan — Full Otomatis dari Terminal Agent)
Kamu cukup lakukan 4 langkah **sekali saja** di PC klien:
1. **Install Tailscale** di PC klien: buka https://tailscale.com/download/windows → install → login ke akun Tailscale yang kamu izinkan untuk setup ini.
2. **Aktifkan OpenSSH Server di PC klien**: buka **PowerShell (Run as Administrator)** lalu tempel 1 blok perintah ini:
   ```powershell
   Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0; Start-Service sshd; Set-Service -Name sshd -StartupType Automatic; New-NetFirewallRule -Name "OpenSSH-Server-In-TCP" -DisplayName "OpenSSH Server (sshd)" -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 -ErrorAction SilentlyContinue
   ```
3. **Cek IP Tailscale & Username Windows** di PC klien:
   ```powershell
   tailscale ip -4; whoami
   ```
4. **Kirim 3 info ini ke developer/agent** (lewat chat):
   - **IP Tailscale** klien (contoh: `100.x.y.z`)
   - **Username Windows** (hasil `whoami`, contoh: `pc-kasir\kasir`)
   - **Password Windows** sementara (atau tambahkan SSH public key developer agar tanpa password)

Setelah itu **developer/agent yang menjalankan semua perintah lewat SSH**:
```powershell
ssh <USER>@<IP-TAILSCALE-KLIEN> "powershell -NoProfile -ExecutionPolicy Bypass -Command \"irm https://raw.githubusercontent.com/Shiro291/warnet/main/tools/remote-setup.ps1 -OutFile C:\Windows\Temp\pg.ps1; powershell -ExecutionPolicy Bypass -File C:\Windows\Temp\pg.ps1 -LockIp\""
```
Skrip otomatis memasang Git & Python 3.12 (jika belum ada via `winget`), clone/update repo ke `C:\PremiumGaming`, memasang dependencies Python, membuat `server\.env`, membuka Windows Firewall TCP port `8000`, memasang auto-start Windows, mengunci IP LAN/Wi-Fi statis (`-LockIp`), dan menyalakan server **Premium Gaming**.

> Setelah setup selesai & diverifikasi berjalan, kamu bebas mematikan `sshd` atau ganti password Windows kembali (`Stop-Service sshd; Set-Service sshd -StartupType Disabled`).

#### Jalur B — RustDesk / AnyDesk (Fallback Jika Tidak Mau Aktifkan SSH)
1. Install **RustDesk** (https://rustdesk.com) atau **AnyDesk** di PC klien.
2. Kirim **ID + Password sementara** ke developer (manusia).
3. Developer remote layar PC klien, buka **PowerShell (Run as Administrator)**, lalu jalankan:
   ```powershell
   irm https://raw.githubusercontent.com/Shiro291/warnet/main/tools/remote-setup.ps1 -OutFile $env:TEMP\pg.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\pg.ps1 -LockIp
   ```

### 3c. Cara Kerja Login TV QR (Gaya Discord / Netflix / WhatsApp)

1. **Di layar Smart TV**: buka `https://premiumgaming.vercel.app/tv/<tv_token>` (ambil link dari dashboard kasir → klik unit → **Layar TV (QR Login)**).
2. **Yang tampil di TV**: QR Code besar sebagai identifier unit (pemain **tidak perlu** mengetik password di remote TV!).
3. **Pelanggan scan QR pakai HP**:
   - **Belum punya akun / belum login**: HP membuka form masuk atau **Daftar Gratis** (dan mengingatkan untuk **isi waktu / saldo di kasir** atau bayar QRIS dulu — member baru selalu mulai dari `0 menit` & `Rp 0`).
   - **Sudah login & sisa waktu `> 0`**: HP otomatis login ke akun member, langsung memotong/memakai sisa waktu tersimpan, dan **layar TV otomatis berubah** dalam ≤3 detik ke *"Selamat datang, <Nama>"* + timer live.
   - **Sudah login & sisa waktu `0`**: HP menampilkan sisa waktu `0 mnt`, saldo, tier, kode member, dan tombol bayar **Saldo / QRIS Dinamis** (atau isi di kasir).
4. **Selesai main**: tekan **Berhenti & Simpan Sisa Waktu** di HP → sisa menit otomatis kembali ke akun member dan TV kembali ke layar QR kosong.

*(Keamanan cloud dilindungi Row Level Security di seluruh 22 tabel Supabase, `SELECT ... FOR UPDATE` atomic RPC untuk cegah double-spend/double-refund, dan validasi integer ketat.)*

### 4. Cara Buka dari HP & Fungsi QR Code (Pemilik vs Pelanggan)

Klik tombol **HP** di pojok kanan atas dashboard untuk memunculkan **4 QR Code otomatis** (tidak perlu mengetik alamat IP di HP):

1. **QR Dashboard Kasir / Owner** (`http://<IP-SERVER>:8000`) — di-scan oleh **pemilik/kasir** untuk pantau omzet, mulai/pause sesi, dan jual F&B langsung dari HP.
2. **QR Billboard Status Unit** (`http://<IP-SERVER>:8000/billboard`) — dicetak/ditempel di meja atau dinding agar **pelanggan** bisa lihat unit mana yang kosong/sisa waktunya dari HP.
3. **QR Booking & Antrean** (`http://<IP-SERVER>:8000/booking`) — di-scan **pelanggan** untuk booking jam main atau masuk antrean lounge saat TV penuh.
4. **Halaman Kiosk TV** (`http://<IP-SERVER>:8000/tv`) — dibuka di browser Android TV lalu masukkan kode pairing 6 digit di dashboard kasir.

```mermaid
flowchart LR
  A["1. Klik warnet-launcher.exe"] --> B["2. Login admin & Wizard buat unit (mis. 6 PS)"]
  B --> C["3. TV buka /tv -> muncul kode 6 digit -> Kasir Pair"]
  B --> D["4. HP Kasir/Pelanggan scan QR di tombol HP"]
  C --> E["5. Kasir klik unit -> Mulai Sesi (Paket / Open Billing)"]
  E --> F["6. Timer jalan di TV & Alarm bunyi saat habis"]
```

- Tips HP: di Chrome Android pilih menu **⋮ → Add to Home screen** agar terbuka seperti aplikasi penuh.
- **Akses dari luar jaringan (internet)**: jalankan `cloudflared tunnel --url http://localhost:8000` (gratis, tanpa buka port router), lalu buka alamat `https://....trycloudflare.com` dari mana saja.

### Contoh Tampilan (Screenshot E2E Asli)

| Flow | Preview |
|---|---|
| **Dashboard Grid & Status Unit** | ![Dashboard](docs/screenshots/02-dashboard-grid.png) |
| **Kelola Sesi (Pause, Bonus, Kurangi, Simpan Waktu, Pindah Unit)** | ![Kelola Sesi](docs/screenshots/03-kelola-sesi.png) |
| **Modal QR Code HP (Owner, Billboard, Booking, TV)** | ![QR HP](docs/screenshots/04-qr-hp-modal.png) |
| **Order Mandiri & Toggle Auto-ACC QRIS** | ![Order Mandiri](docs/screenshots/07-order-mandiri-qris.png) |
| **Layar TV Kiosk (`/tv/{token}`)** | ![TV Kiosk](docs/screenshots/10-tv-kiosk.png) |
| **Order Mandiri dari HP Pelanggan (`/main/{token}`)** | ![Self Order HP](docs/screenshots/12-hp-self-order.png) |
| **Halaman Login (`Masuk` / `Daftar Member Gratis`)** | ![Login Unified](docs/screenshots/14-login-unified.png) |
| **Portal Member (QR Digital, Sisa Waktu & TV Live)** | ![Member Portal](docs/screenshots/16-member-portal.png) |
| **Pesan Makanan & Minuman dari Portal Member** | ![Member Order FnB](docs/screenshots/17-member-order-fnb.png) |
| **Kasir Scan QR Member & Mulai Sesi Sisa Waktu** | ![Cashier QR Scan](docs/screenshots/18-cashier-qr-scan.png) |
| **Owner Studio — Laporan Pemasukan Per Kasir** | ![Owner Cashier Report](docs/screenshots/19-owner-cashier-report.png) |
| **Owner Studio — Custom Brand, Logo & Tema** | ![Owner Brand Studio](docs/screenshots/20-owner-brand-studio.png) |
| **Panel Master Developer (Buka/Tutup Akses Owner)** | ![Developer Panel](docs/screenshots/21-developer-panel.png) |
| **Landing Page Bersih (Tanpa QRIS)** | ![Landing](docs/screenshots/25-redesign-landing.png) |
| **TV Kiosk QR Login (Gaya Discord/Netflix)** | ![TV QR Idle](docs/screenshots/31-tv-qr-login-idle.png) |
| **HP Scan QR TV — Belum Login / Daftar Dulu** | ![Phone Guest](docs/screenshots/35-phone-guest-daftar.png) |
| **HP Scan QR TV — Sisa Waktu 0 (Isi di Kasir / QRIS)** | ![Phone Zero](docs/screenshots/36-phone-needs-time-zero.png) |
| **HP Auto-Login & TV Menyala** | ![Phone Active](docs/screenshots/33-phone-auto-login-active.png) |
| **Layar TV Otomatis Aktif (Countdown + Mini QR)** | ![TV Playing](docs/screenshots/34-tv-qr-playing.png) |

### 5a. Login Terpadu, Portal Member (Vercel Tanpa Wi-Fi), Owner & Developer

- **Satu Halaman Login (`/login` atau `/member`)**: semua peran masuk lewat halaman yang sama; hak akses ditentukan penuh oleh backend (RBAC ketat):
  - **`member`**: daftar gratis dengan nomor WhatsApp valid (`08xxx` → `628xxx`). Mendapat kartu member + **QR Code (`MBR-XXXXXX`)**, cek sisa waktu tersimpan, saldo, poin, status **TV kosong & sisa waktu semua TV yang sedang main**, pesan waktu/extend & **F&B** (`QRIS kode unik` / `Saldo` / `Sisa Waktu` / `Tunai`). Tidak bisa mengakses endpoint kasir/owner/developer (`403`) maupun WebSocket admin.
  - **`cashier` / `supervisor` / `teknisi`**: operasional harian + tombol **Scan QR** di header (mendukung scanner USB, kamera HP/laptop, atau ketik `MBR-XXXXXX`/nomor WA) untuk langsung memakai sisa waktu atau saldo member.
  - **`owner` / `admin`**: semua fitur kasir + tab **Owner Studio**: **Laporan Pemasukan Per Kasir** (*kasir A/B masuk berapa*), kelola kasir/staf, kelola **cabang**, custom nama brand/logo/warna tema, dan **WhatsApp Fonnte** (token disimpan rahasia & disamarkan untuk staf).
  - **`developer`** (master): akun otomatis dibuat saat start pertama (password awal di `server/data/initial-dev-password.txt`, terhapus otomatis setelah login pertama). Bisa membuat akun **owner baru** dengan custom brand/logo serta **Buka / Tutup Akses Owner** (menutup akses owner langsung mengunci owner tersebut beserta seluruh kasir di bawahnya).
- **WhatsApp Fonnte (Struk & Welcome Member)**: buka **Owner Studio → WhatsApp Fonnte**, isi API Token dari `fonnte.com`, centang aktifkan, lalu gunakan tombol **Kirim Tes WA**.
- **Portal Pelanggan di Vercel + Supabase Cloud (Tanpa Wi-Fi)**: `https://premiumgaming.vercel.app` (landing page di `/`, login di `/login`, daftar member di `/daftar` atau `/member`) sudah terhubung otomatis ke backend **Supabase** (`premium-gaming`, region `ap-southeast-1`, Edge Function `portal-api`, 22 tabel Postgres + RLS penuh) — tidak perlu isi alamat server / tunnel / Wi-Fi pelanggan. Untuk mode lokal LAN PC kasir (SQLite + agent PC), buka dashboard langsung dari `http://localhost:8000` (atau tambahkan `?advanced=1` di URL login bila ingin ganti alamat server secara manual).

### 5b. Aplikasi Android Owner (`Warnet Owner`) & Auto-ACC QRIS Tanpa Gateway

- Project Android native tersedia di folder `mobile-admin/` (otomatis di-build menjadi APK lewat GitHub Actions `.github/workflows/build-android.yml`).
- Fitur keamanan & kontrol penuh dari mana saja (via URL Vercel / Cloudflare Tunnel):
  - **PIN Lock** lokal di aplikasi sebelum dashboard terbuka.
  - **Toggle `Auto QRIS`** di bar atas aplikasi Android **dan** di dashboard web (`Operasional → Order Mandiri & QRIS`):
    - **Mode Manual (Default)**: pelanggan order di `/main/{token}` dengan kode unik kecil (`Rp 100–999`), kasir/owner klik **ACC** atau **Tolak**.
    - **Mode Otomatis**: `QrisNotifListener` hanya membaca notifikasi dari package bank/e-wallet resmi (GoPay Merchant, DANA Bisnis, BCA, BRImo, OVO, Mandiri, BNI, Shopee) dengan `X-Webhook-Secret` dan menolak chat WhatsApp/Telegram atau notif transfer keluar/gagal.

### 5. Maintenance & Backup Harian

- **Backup Database 1-Klik**: buka tab **Setup → Unduh Backup Database (.zip)** untuk menyimpan seluruh data transaksi, member, dan pengaturan.
- **Sembunyikan Nominal**: klik ikon mata di header sebelum memfoto layar atau saat ada pelanggan di dekat meja kasir.
- **Lonceng Notifikasi**: mencatat booking baru, antrean baru, dan pembatalan transaksi.

### 6. Fallback & Troubleshooting (Termasuk Wireless Debugging TV)

- **HP / TV tidak bisa buka `http://<IP-SERVER>:8000`**:
  - Pastikan PC Server dan HP/TV ada di Wi-Fi yang sama (bukan *Guest Wi-Fi* yang memblokir antar-perangkat).
  - Klik kanan `warnet-launcher.exe` atau `START-HERE.bat` → **Run as administrator** sekali agar aturan Windows Firewall untuk port `8000` terbuka.
- **Fallback Android TV via Wireless Debugging (ADB)**:
  Jika browser TV sulit dibuka atau ingin mengatur izin TV Agent dari PC:
  1. Di Android TV: *Settings → Device Preferences → About → Build* (tekan 7x) → *Developer Options → Wireless debugging (ON)*.
  2. Jika PC belum pernah terhubung ke TV tersebut (Android 11+), lakukan *pairing* sekali:
     ```bat
     adb pair <IP-TV>:<PORT-PAIRING>
     ```
  3. Hubungkan ke port debugging aktif (contoh `192.168.1.99:43279`):
     ```bat
     adb connect 192.168.1.99:43279
     ```
  4. Untuk langsung membuka halaman TV kiosk di browser TV dari PC:
     ```bat
     adb shell am start -a android.intent.action.VIEW -d "http://<IP-SERVER>:8000/tv"
     ```
- **TV offline / putus Wi-Fi saat main**: timer tetap menghitung mundur di browser TV secara lokal dan otomatis sinkron kembali saat Wi-Fi tersambung. Jika perlu membuka paksa di layar TV, gunakan tombol **PIN Staf / Darurat** di pojok kanan bawah `/tv` (kode darurat 6 digit dapat dilihat di dialog unit pada dashboard kasir).

---

Repository: https://github.com/Shiro291/warnet — this folder is the master
copy. `SYNC-TO-GITHUB.bat` (Windows) or `./sync-to-github.sh` (Linux/macOS)
makes the GitHub repository an exact copy of it.

```
warnet-management-system/
  START-HERE.bat       one-click for the server machine (Windows)
  setup.sh             one-click for the server machine (Linux/macOS)
  SYNC-TO-GITHUB.bat   back this folder up to GitHub (Windows: double-click)
  sync-to-github.sh    the same for Linux/macOS
  launcher/            Rust one-click launcher (one program, no external crates)
  server/              FastAPI app (REST + WebSocket), SQLAlchemy models, 55 tests
  agent/               Python client agent (Tk lock screen), PyInstaller spec, install scripts
  tests/               browser and end-to-end checks of the whole system
  tools/make_icon.py   regenerates agent/warnet.ico + agent/warnet_agent/warnet.png
  tools/vercel-build.mjs + vercel.json   build the dashboard for Vercel
```

## Console seats: PlayStation & TV units (no agent)

Gaming PCs run `WarnetAgent.exe` (lock screen, remote control). PlayStation
and smart-TV seats are different — no agent can run there, so the server
itself is the source of truth:

- **Sell time on the unit card** like on a PC (same tiers, same ledger). The
  server counts down and the dashboard raises a red banner + beep when the
  time is up (there is no remote lock for a console).
- **TV kiosk page** (`/tv`): open it once in the TV's browser — it shows a
  6-digit code, the cashier types that code in the unit dialog, and from then
  on the TV shows a big countdown, "WAKTU HABIS" when the time is up and a
  **PANGGIL KASIR** button that beeps at the dashboard.
- **Smart plug (Sonoff/Tasmota)**: paste the plug's LAN URL into the unit
  dialog and the relay switches **ON when a session starts and OFF when the
  time runs out** — the console actually loses power instead of idling all
  night. Buttons for a manual on/off are next to it.
- **Parental control checklist** for PS units in the start-session dialog
  (play-time limit, chat restrictions, spending limit, age level, shop
  account) — the result is stamped into the session note.

## Kasir: shift (tutup kas), F&B counter sales & pengeluaran

The cashier's day, modelled on the Delta Billing HuB cash-closing flow:

- **Shift** — click the pill in the header, enter the opening cash (`kas
  awal`) and work. Every sale (time and F&B) is stamped with the shift, so a
  forgotten shift that crosses midnight still counts exactly its own rows
  (the report flags it *SHIFT LINTAS HARI*).
- **Tutup kas** — the dialog computes what the drawer *should* hold
  (`kas awal + cash rentals + cash F&B − drawer expenses`), you type what you
  counted, and the live selisih turns red/green as you type. A non-zero
  selisih requires a catatan, money can be left in the drawer for the next
  shift (`kas ditinggal` — the rest is the `setoran` deposit). The result is
  a printable struk plus a **WhatsApp-ready text** (one click copies it).
- **F&B POS** — the Kasir tab sells products (minuman, makanan, aksesoris)
  with product buttons, a cart, tunai/QRIS and an optional seat label.
  Stock-tracked products refuse to oversell ("Stok X tidak cukup (sisa N)")
  and decrement automatically; leave stock empty for unlimited items.
- **Pengeluaran** — money out during the shift (belanja, operasional,
  sparepart, utilitas, gaji, lainnya), from the drawer (`laci`) or by
  transfer (`rekening`). Drawer expenses lower kas_seharusnya; voids keep the
  reason and stay in the ledger.
- Sales can also be paid by **QRIS** (time and F&B) — QRIS money is reported
  separately and never counted into the drawer.

## Step by step — from zero to a running warnet

**A. The server (cashier) PC — one double-click, once**

1. Copy `warnet-management-system` to the PC and extract it.
2. Double-click `START-HERE.bat`. First run: it finds Python (installs it
   with winget when missing), creates the private environment, installs the
   dependencies, writes `server/.env` with a fresh enrollment secret,
   installs the **auto-start**, opens the firewall port (when run as
   administrator) and starts the server — then the dashboard opens.
   - Windows' firewall question: click **Allow access** and tick both network
     types, otherwise the gaming PCs cannot connect. Right-click → *Run as
     administrator* once and the rule is added for you.
   - On Linux/macOS: `./setup.sh` does the same (`--stop` / `--status` manage
     the background server; `./setup.sh --startup` adds the auto-start there).
3. Sign in as `admin` with the password from
   `server/data/initial-admin-password.txt` (also printed in the window; the
   file deletes itself after the first sign-in) and change the password in
   the dashboard.

That is everything this PC will ever need: after a reboot the auto-start
(started by the first run) brings the server back and opens the dashboard by
itself — see "After a reboot / after an update" below. `START-HERE.bat`
still works any time; with the server already up it just opens the dashboard.
Undo the auto-start with `START-HERE.bat /remove-startup`. The Rust launcher
(`cd launcher && cargo build --release`) behaves exactly like
`START-HERE.bat` but runs the server with no window at all; see
`launcher/README.md`.

**B. `WarnetAgent.exe` — built once, on any Windows PC with Python**

4. Open the `agent` folder on any Windows PC with Python and double-click
   `build.bat` (it installs PyInstaller and regenerates the icons by itself).
   Copy `agent\dist\WarnetAgent.exe` into the `agent` folder **on the server
   PC** — a USB stick is fine. An exe from an earlier build works too.

**C. Every gaming PC — extract + one double-click, once**

5. In the dashboard open the **Setup** tab and click **Download ready-made
   agent setup**. The zip contains the whole agent folder with this server's
   address and the enrollment secret already filled in (pick the address the
   gaming PCs should use; the LAN address is preselected) — and
   `WarnetAgent.exe` when it was found on the server.
6. On the gaming PC: extract the zip and double-click `SETUP-AGENT.bat`. The
   agent installs to `%LOCALAPPDATA%\WarnetAgent`, registers its own
   auto-start, enrols by itself and appears in the PC grid. No typing
   anywhere — and that is the last thing this PC will ever need: the agent
   starts with Windows by itself and reconnects after reboots and outages.

The Setup tab also shows the address and the enrollment secret for a manual
`agent\install.bat` (which asks for them) if you prefer. `WarnetAgent.exe`
and the two icon files are build artifacts: they are not uploaded to GitHub,
and `agent\build.bat` regenerates them when they are missing.

**D. Backups and the online dashboard — optional, once**

7. Back up: double-click `SYNC-TO-GITHUB.bat` (needs Git for Windows; the
   first run opens a browser to sign in to GitHub once).
8. Optional: dashboard on the internet — import the GitHub repo at
   [vercel.com/new](https://vercel.com/new) (see "Deploy on Vercel").

## After a reboot / after an update — nothing to redo

- **Server PC**: the auto-start installed on the first run starts
  `START-HERE.bat /boot` when Windows signs in; it re-checks the environment,
  starts the server and opens the dashboard. Everything the server remembers
  (PCs, sessions, the ledger, the users, the enrollment secret) lives in
  `server/data/` and `server/.env` and survives any reboot. For a fully
  hands-free boot, turn on automatic sign-in for the Windows account (the
  auto-start, like the agent's, starts at sign-in, not before).
- **Gaming PCs**: the agent starts with Windows by itself (Scheduled Task at
  logon), reconnects with its stored token, locks the PC and shows up in the
  grid. A paid session interrupted by a reboot resumes with its remaining
  time once the server is back.
- **Update to a new version**: extract the new zip over this folder (the
  database, `.env`, the environments and `WarnetAgent.exe` are never in the
  zip, so nothing of yours is overwritten), then run `START-HERE.bat` once —
  it refreshes the dependencies and starts the new code; PCs stay enrolled,
  the ledger stays. When the update also changed the agent, re-download the
  agent setup from the Setup tab and double-click `SETUP-AGENT.bat` on each
  gaming PC — it replaces the agent and keeps the enrolment.

## Dashboard (served by the server at `http://<server-ip>:8000`)

Single self-contained page (no internet needed on the LAN):
- **PC Grid** — live cards (Online/Offline, Available/In-Use, time remaining,
  active window, tier) over the admin WebSocket, with polling fallback.
- **Per PC**: start session (tier + minutes + payment method + live price
  quote), add time, end session, force lock, ping agent, remote screen view
  (a frame every 5 s), event history, remote shutdown/restart with a message.
- **Kasir** — the F&B buttons/cart, pengeluaran form, the running shift's live
  totals and the recent counter sales (see the section above).
- **Pricing** — tiers and hourly rates (VIP 10.000 / Standard 5.000 by default),
  changes are pushed to the dashboard live.
- **Ledger** — every transaction with filters, printable receipt
  (Date, Time, PC number, duration, price) and CSV export.
- **Reports** — daily income split sewa / F&B with a grand total, sessions,
  time sold, a 14-day bar chart, per-tier / per-PC / per-hour breakdowns and
  the shift history (tutup kas) with printable struk.
- **Setup** — the ready-made agent setup for gaming PCs (see above): a zip
  with the address and the enrollment secret already inside, and the address /
  secret spelled out for a manual install. Console/TV units are added here too
  (name + type), then paired with the TV kiosk page from their unit dialog.

## Dashboard: local and online (Vercel)

The dashboard is one static HTML page, so it is served two ways:

| Mode | Where the page comes from | Server address on the sign-in page |
| --- | --- | --- |
| Local | `http://<server-ip>:8000` — the FastAPI server serves the same page; no internet needed | leave it empty (same origin) |
| Online | `https://<project>.vercel.app` — Vercel serves the page built from GitHub | the server's `https://` address, or `http://127.0.0.1:8000` / `http://localhost:8000` when the browser runs on the server PC itself |

### Deploy on Vercel (once)

1. Run `SYNC-TO-GITHUB.bat` first: Vercel builds from GitHub, not from this PC.
2. Open [vercel.com/new](https://vercel.com/new), sign in, and under "Import Git
   Repository" choose `Shiro291/warnet` (Vercel asks once to connect the
   GitHub account).
3. `vercel.json` carries the build settings — framework preset *Other*, build
   command `node tools/vercel-build.mjs`, output directory `dist`. Leave the
   root directory empty and click **Deploy**.
4. Optional: Project → Settings → Environment Variables → `WARNET_API_BASE` =
   the server's `https://` address, then Redeploy. The hosted sign-in page then
   comes with that address filled in.
5. Every later `SYNC-TO-GITHUB.bat` run is deployed automatically.

`tools/vercel-build.mjs` copies `server/app/static/index.html` into `dist/` and
replaces its `BUILD_API_BASE` line with `WARNET_API_BASE` (nothing is replaced
when the variable is missing). The sign-in field and `?server=https://…` in the
address always win over that default, so one deployment can serve several
warnets.

### What the browser allows (Chromium 143, `tests/hosted_dashboard_check.py` and `tests/mixed_content_check.py`)

| Server address typed on an https-hosted page | Requests | Live link | Result |
| --- | --- | --- | --- |
| `http://127.0.0.1:8000` or `http://localhost:8000` | pass | works | real time |
| `https://…` (tested with TLS in front of the server) | pass | works (`wss://`) | real time |
| a private address such as `http://192.168.1.10:8000` | pass | refused | the dashboard refreshes every 10 s and says so |
| any other `http://…` | blocked | refused | the sign-in page explains it |

The private-address row was measured with a name ending in `.local`, which
Chrome lists in the same group as private IP literals in its "Local Network
Access" article (developer.chrome.com/blog/local-network-access). According to
that page, Chrome 142 and later ask first — "Look for and connect to any device
on your local network" — before a public site reaches a local address. The
headless test browser cannot show that prompt; allow it when it appears.

For real-time updates from anywhere, give the server an `https://` address. On
a home network a free Cloudflare quick tunnel does that without opening a port:

```
cloudflared tunnel --url http://localhost:8000
# prints a public address such as https://random-words.trycloudflare.com
```

Cloudflare documents that WebSocket connections pass their proxy without
extra configuration (developers.cloudflare.com/network/websockets); the tunnel
itself was not tested from here.

Cross-origin requests are allowed by default (`WARNET_CORS_ORIGINS=*`), which
is fine because the API is authenticated with bearer tokens, not cookies.
Restrict it if you prefer, for example
`WARNET_CORS_ORIGINS=https://your-dashboard.vercel.app` in `server/.env`.

Vercel serves the page only. The FastAPI server stays on the warnet PC or on a
VPS: its SQLite database needs a disk that keeps its data, and Vercel's does
not.

## Client agent behaviour

- Starts **locked** and unlocks only when the server confirms a session; a
  session saved by a previous run is resumed from disk, so a restart while the
  server is down does not lock out a paying customer.
- The countdown runs on the PC itself (monotonic clock, re-anchored by every
  heartbeat answer). At zero the PC locks immediately — also with no server —
  and a `session_expired` event is queued until the server acknowledges it.
- The server is the source of truth: on every connection (and whenever a
  heartbeat disagrees) it sends a `sync` with the session the agent must apply.
- Reconnects with exponential backoff (1–15 s). A refused agent (wrong name or
  secret) waits 60 s between attempts and shows the reason on the lock screen;
  a rejected token triggers a re-enrolment with the shared secret.
- Screenshots only on the dashboard's request: 1024 px wide, JPEG quality 40,
  at most one per second.
- Auto-start: a Scheduled Task at logon with a 5-minute watchdog (a Run key as
  fallback when task registration is refused). `doctor` diagnoses a PC that
  will not come online.

## HTTP API (under `/api`, bearer token from `POST /api/auth/login`)

| Method and path | Purpose |
| --- | --- |
| `POST /auth/login`, `GET /auth/me`, `POST /auth/change-password` | admin session |
| `GET /pcs`, `PATCH/DELETE /pcs/{id}`, `GET /pcs/{id}/events` | PC list, rename/order/archive, audit trail |
| `POST /pcs/{id}/sessions` `{tier_id, minutes, note, pay_method}` | sell time and unlock the PC |
| `POST /sessions/{id}/extend` `{minutes, tier_id?, pay_method}`, `POST /sessions/{id}/end` | add time, end early |
| `POST /pcs/{id}/lock`, `POST /pcs/{id}/shutdown`, `POST /pcs/{id}/ping` | remote actions |
| `GET /pcs/{id}/screen` | latest screenshot (image/jpeg) |
| `GET /agent-setup`, `GET /agent-setup/package` | the Setup tab: agent folder status, addresses, and the ready-made agent zip (admin only) |
| `GET/POST/PATCH/DELETE /pricing`, `GET /pricing/quote?minutes=&tier_id=` | prices |
| `POST /shifts` `{kas_awal}`, `GET /shifts/active`, `POST /shifts/{id}/tutup` `{kas_fisik, catatan?, kas_ditinggal?}`, `GET /shifts`, `GET /shifts/{id}/laporan`, `GET /shifts/{id}/struk` | shift lifecycle + tutup kas report |
| `POST /expenses` `{kategori, jumlah, keterangan?, sumber}`, `GET /expenses`, `POST /expenses/{id}/batal` `{alasan}` | pengeluaran |
| `GET/POST/PATCH/DELETE /products`, `POST /pos/sale` `{items, pay_method, seat?, note?}`, `GET /pos/sales` | F&B menu + counter sales |
| `GET /transactions` (filters: date, from_date, to_date, pc_id, kind, limit, offset) | ledger |
| `GET /transactions/export.csv`, `GET /transactions/{id}/receipt` | CSV, printable receipt |
| `GET /reports/daily`, `GET /reports/series?days=14` | daily income (sewa + F&B), chart series |

WebSockets: `/api/ws/admin?token=<jwt>` (dashboard live updates) and
`/api/ws/agent?name=PC-01&token=...` (agent link; `secret=...` to enrol).
Receipt and CSV links accept `?token=` because browsers cannot send headers.

## Tests

```
cd server && python -m pytest -q               # 55 unit tests, no browser, no network
python tests/dashboard_check.py                # 24 checks: real server + real agent, headless Chromium
python tests/hosted_dashboard_check.py         # 22 checks: local and hosted sign-in (needs dist/ and openssl)
python tests/mixed_content_check.py            # prints what the browser does with http servers from an https page
python tests/e2e_agent.py                      # 70 checks: the whole system with three agents, about 6 minutes
bash tests/launcher_smoke.sh                   # 27 checks: builds the Rust launcher and runs it on a fresh copy (Linux)
```

Run them with a Python that has `server/requirements.txt` installed. The
browser checks need `pip install playwright` and `playwright install chromium`;
the dashboard and end-to-end tests also need `pip install -r
agent/requirements.txt`, and on Linux an `Xvfb` binary for the screenshot
test. `node tools/vercel-build.mjs` creates the `dist/` that the hosted checks
read.

Verified on Linux: the unit suite (including the auto-start commands, with
the registry / cron calls stubbed), the 70-check end-to-end run (enrolment,
sessions, expiry, outage, refused agent, ledger/receipt/report CSV,
reconnects), the dashboard against the real server and agent including the
Setup tab and its zip download, the sign-in in local and hosted mode
including the table above, `setup.sh` first run / second run / `--status` /
`--stop`, the Tk lock screen under Xvfb, and the Rust launcher (compiled with
rustc 1.100.1; its Windows-only parts, the auto-start registration included,
were only type-checked for the Windows target).

**Not verified** — no Windows machine and no Vercel account were available for
this work: `START-HERE.bat`, `SYNC-TO-GITHUB.bat`, `agent\install.bat`,
`agent\build.bat`, the generated `SETUP-AGENT.bat`, the PyInstaller build, the
Windows-specific agent code (input hooks, always-on-top, Task Manager policy,
`shutdown.exe`), the launcher on Windows, the deployment on Vercel, a
Cloudflare tunnel and the browser's local-network permission prompt.

## Keeping GitHub in sync

| Machine | Run | Needs |
| --- | --- | --- |
| Windows | double-click `SYNC-TO-GITHUB.bat` | [Git for Windows](https://git-scm.com/downloads) |
| Linux/macOS | `./sync-to-github.sh` | `git` |

One run clones the repository into a private folder (`.github-sync/`, created
once), starts from what GitHub has now, copies this folder over it, deletes on
GitHub whatever was deleted here, commits and pushes to `main`. This folder
always wins, nothing is force-pushed and the history is kept. The first push
opens a GitHub sign-in window once. `--check` only reports whether GitHub
matches this folder and pushes nothing; `WARNET_GIT_URL` points the tool at a
different repository.

Uploaded: every text file of this folder, including the tests and the launcher
source. Not uploaded: `server/data/` (the database with the ledger),
`server/.env` (holds the enrollment secret), the two icon files and
`WarnetAgent.exe` (build artifacts — `agent\build.bat` regenerates them), the
Python environments, logs and a launcher you built yourself.

A fresh clone is a working copy: `git clone https://github.com/Shiro291/warnet.git`,
then `START-HERE.bat`, `setup.sh` or the launcher; `agent\build.bat` recreates
the icons when they are missing.

## Rust

`launcher/` is a Rust program (one file, no external crates) that gives the
same one-click start without a batch file: the first run sets everything up
and starts the server with no window, every later run only opens the
dashboard. Exit code 0 means the dashboard was opened, 1 means the setup
failed and the reason is in the window. Build and placement: `launcher/README.md`.

The server and the agent stay Python. A rewrite in Rust would mean rebuilding
the FastAPI routes, the SQLAlchemy models, the WebSocket protocol, the Tk lock
screen and the Windows-specific agent code, and then re-verifying everything
on Windows — a multi-week project for a system that does the same thing. Rust
is worth it only once a server PC without Python is really needed; until then
the launcher is the compiled entry point.


---

## Panduan Lengkap Integrasi (Gratis & Aman)

### A. Unduh APK Android (Owner App & TV Agent Kiosk)

Setiap push ke `mobile-admin/` atau `tv-agent/` otomatis membangun APK dan mempublikasikannya ke **GitHub Releases** (`v1.5.0`):
- **Owner/Kasir App**: `PremiumGaming-Owner-v1.5.0.apk` (default mengarah ke `https://premiumgaming.vercel.app/login`, dukung auto-baca notif QRIS kode unik + upload foto F&B).
- **TV Agent Kiosk & Lock Screen**: `PremiumGaming-TvAgent-v1.5.0.apk` (default mengarah ke `https://premiumgaming.vercel.app/tv`, mengunci layar QR saat waktu habis, memblokir tombol remote HOME/BACK/MENU/SETTINGS/HDMI, dan menarik layar lock kembali bila keluar aplikasi).

> Buka tab **Releases** di GitHub repo `Shiro291/warnet`, atau jalankan manual lewat tab **Actions → Build & Release Android APKs → Run workflow**.

#### Cara Aktifkan Kunci Remote Penuh di Android TV
1. Install `PremiumGaming-TvAgent-v1.5.0.apk` di Android TV / Google TV.
2. Buka aplikasi **Premium Gaming TV** dan izinkan **Draw over other apps (Overlay)**.
3. Masuk **Settings TV → Accessibility → Premium Gaming TV Kunci Remote → ON**.
   - Saat waktu habis, layar otomatis terkunci kembali ke layar **Scan QR to Play**, tombol HOME/BACK/MENU/HDMI diblokir, dan kalau ada yang mencoba keluar ke app lain langsung ditarik balik ke layar lock.
4. *(Opsional, paling kuat)* Jadikan **Device Owner** lewat ADB agar LockTask tidak bisa ditutup sama sekali:
   ```bash
   adb shell dpm set-device-owner id.warnet.tvagent/.AdminReceiver
   ```
5. *(Opsional)* Jadikan **Premium Gaming TV** sebagai **Home/Launcher default** supaya TV langsung masuk ke layar QR saat baru dinyalakan.

---

### B. WhatsApp Otomatis (Fonnte) - Struk, Welcome Member & 2FA OTP

1. Daftar di [https://fonnte.com](https://fonnte.com) (ada paket gratis / murah untuk kirim teks + link).
2. Hubungkan nomor WhatsApp rental di menu **Device → Scan QR** dari WA HP rental.
3. Salin **Token** dari menu **Device**.
4. Masuk dashboard sebagai **Owner** → tab **Owner → WhatsApp Fonnte**:
   - Centang **Aktifkan Pengiriman Otomatis WA (Fonnte)**.
   - Tempel **Fonnte API Token** → klik **Simpan Konfigurasi**.
   - Uji dengan **Tes Kirim Pesan WhatsApp**.
5. Setelah aktif:
   - Member baru otomatis menerima pesan welcome + kode member.
   - Transaksi bisa mengirim link download struk digital (`/invoice/<token>`).
   - User bisa mengaktifkan **2FA OTP via WhatsApp** di tombol **Akun**.

---

### C. Email Gratis (Brevo atau Resend) - OTP 2FA & Struk Invoice HTML

Template email siap pakai sudah tersedia di:
- `docs/email-templates/invoice.html` (struk / invoice + tombol unduh digital)
- `docs/email-templates/otp.html` (kode OTP 6 digit berlaku 10 menit)

#### Opsi 1 (Rekomendasi, tidak wajib punya domain sendiri): Brevo (300 email/hari gratis)
1. Daftar gratis di [https://www.brevo.com](https://www.brevo.com).
2. Verifikasi email pengirim di **Senders, Domains & IPs → Senders → Add a sender** (bisa pakai Gmail biasa).
3. Buka **SMTP & API → API Keys → Generate a new API key** → salin kuncinya (`xkeysib-...`).
4. Di dashboard, login **Owner / Developer** → klik tombol **Akun** di header kanan atas → bagian **Integrasi Gmail & Email Gratis**:
   - **Email Pengirim**: email yang sudah diverifikasi di Brevo.
   - **Brevo API Key**: tempel `xkeysib-...`.
   - Klik **Simpan Integrasi**.

#### Opsi 2 (3.000 email/bulan gratis): Resend
1. Daftar gratis di [https://resend.com](https://resend.com).
2. Buat API Key (`re_...`).
3. Di modal **Akun → Integrasi Gmail & Email Gratis**, isi **Resend API Key** dan **Email Pengirim** (mis. `onboarding@resend.dev` untuk tes, atau domain terverifikasi untuk kirim ke semua alamat).

---

### D. Login & Daftar dengan Google (`Continue with Google`)

1. Buka [https://console.cloud.google.com](https://console.cloud.google.com) → buat project baru (gratis).
2. Masuk **APIs & Services → OAuth consent screen** → pilih **External** → isi nama app `Premium Gaming` & email Anda → Save.
3. Masuk **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins**:
     - `https://premiumgaming.vercel.app`
     - *(tambahkan domain custom Anda jika ada)*
4. Salin **Client ID** (`xxxx.apps.googleusercontent.com`).
5. Di dashboard, klik **Akun → Integrasi Gmail & Email Gratis** → tempel **Google OAuth Client ID** → klik **Simpan Integrasi**.
6. Tombol **Continue with Google** otomatis muncul di halaman `/login`. Untuk akun baru via Google, sistem otomatis meminta nomor WhatsApp aktif agar database tetap punya WA + Gmail lengkap.

---

### E. Ganti Password Mandiri & 2FA Authenticator (Semua Role)

Berlaku untuk **Member**, **Kasir**, **Owner**, dan **Developer**:
1. Login ke dashboard.
2. Klik tombol **Akun** di header kanan atas (Member: **Akun & Password**).
3. Di bagian **Ganti Password**, isi **Password Lama** → **Password Baru** → klik **Simpan Password Baru**.
4. Di bagian **Verifikasi 2 Langkah (2FA)**, pilih salah satu:
   - **Authenticator App (Paling Aman & 100% Gratis Offline)**: klik **Aktifkan Authenticator (Gratis)** → scan QR dengan **Google Authenticator** atau **Authy** → masukkan 6 digit.
   - **OTP via WhatsApp (Fonnte)**: butuh token Fonnte aktif.
   - **OTP via Email (Brevo/Resend)**: butuh API key Brevo/Resend aktif.
