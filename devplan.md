# ArenaOS — Self-Service Multi-Tenant SaaS Expansion Plan (`devplan.md`)

> Status: **PLAN ONLY** (belum diimplementasikan — aplikasi aktif saat ini adalah tenant pertama: **Premium Gaming** di `https://premiumgaming.vercel.app`)
> Last updated: 2026-12-23
> Kontak Teknis / Sales: **WhatsApp `083874671027`** (`https://wa.me/6283874671027`)

---

## 1. Identitas Brand Platform (Penyedia Sistem)

**Premium Gaming** adalah *brand usaha klien* (penyewa sistem). Platform kita sendiri butuh brand terpisah yang bisa disewakan ke puluhan/ratusan pemilik rental PS, warnet, billiard, dan Playbox:

- **Rekomendasi Utama: `ArenaOS`**
  - Singkat, mudah diucapkan, B2B/modern (cocok untuk PS Rental, Warnet, Playbox, Lounge).
  - Jelas membedakan *"Powered by ArenaOS"* di footer vs nama usaha klien (`Premium Gaming`, `Galaxy PS`, `Bintang Net`, dll.).
- Alternatif bila ingin nuansa lebih lokal: **`MainKita`**, **`KasirMain`**, **`RentBox.id`**.
- **Aturan White-Label**:
  - Header, logo, warna, QRIS, tarif, dan layar TV 100% milik **klien**.
  - Footer publik (Landing, Login, Billboard, Phone TV Login) menampilkan atribusi ringkas + link promosi:
    `ArenaOS · Mau sistem rental seperti ini? Hubungi WA 083874671027`.
  - Paket *Enterprise / White-Label Penuh* boleh menyembunyikan atribusi footer sebagai upsell berbayar.

---

## 2. End Goal: 100% Self-Service (Tanpa Kita Datang Setup)

Target akhir meniru model SaaS terbaik seperti referensi (BillingPS Cloud), tapi **100% milik kita sendiri**:

```mermaid
flowchart LR
  A["Calon Owner buka arenaos.id / daftar"] --> B["Isi Form Onboarding Mandiri (3 Menit)"]
  B --> C["Auto-Provision Tenant + Trial 7 Hari"]
  C --> D["Wizard Setup: Cabang, Unit TV/PS, Tarif, QRIS, WA"]
  D --> E["Langsung Jalan! TV Buka /<slug>/tv/<token>"]
  E --> F{"Stuck / Butuh Bantuan?"}
  F -- "Tidak" --> G["Perpanjang Bulanan / Tahunan via QRIS"]
  F -- "Ya" --> H["Klik 'Panggil Teknisi WA 083874671027' (kirim konteks otomatis)"]
```

- **Zero visit, zero manual DB editing**: owner sendiri yang mendaftar, bikin cabang, tambah unit TV/PS, atur tarif, upload logo & QRIS, lalu cetak QR atau buka link TV.
- **Kita sebagai Developer** cukup memantau dari **Developer Command Center** (lihat siapa saja yang daftar, status langganan, pemasukan MRR/ARR, kode diskon, dan tombol bantuan/suspend).

---

## 3. Arsitektur Multi-Tenant (Database & URL)

### 3.1 Routing & URL per Usaha (Tenant)
- **Portal utama platform**: `arenaos.id` (marketing page, harga, demo, daftar usaha baru, tombol hubungi WA).
- **Portal tiap klien** (pilih salah satu atau dukung keduanya):
  - Path-based (paling cepat & gratis): `arenaos.id/<slug>` (mis. `arenaos.id/premium-gaming`), `/<slug>/tv/<token>`, `/<slug>/play/<token>`, `/<slug>/billboard`.
  - Subdomain (upsell Pro/Enterprise): `premiumgaming.arenaos.id` (atau custom domain `app.premiumgaming.id`).

### 3.2 Perubahan Skema Supabase Postgres (Saat Mulai Eksekusi Multi-Tenant)
Tambahkan 4 tabel platform baru di skema `public` (semua RLS aktif, default-deny untuk `anon`):

1. **`tenants`**
   - `id`, `slug` (UNIQUE), `business_name`, `owner_name`, `owner_whatsapp`, `owner_email`
   - `plan_id`, `status` (`pending_review` | `trial` | `active` | `grace_period` | `suspended` | `cancelled`)
   - `trial_ends_at`, `subscription_ends_at`, `grace_ends_at`
   - `max_branches`, `max_units`, `hide_branding` (boolean, upsell white-label)
   - `onboarding_step` (`profile` | `branch` | `units` | `pricing` | `qris` | `done`)
   - `created_at`, `notes`
2. **`plans`**
   - `id`, `code` (`starter` | `pro` | `enterprise`), `name`, `price_monthly`, `price_yearly`, `setup_fee`, `max_branches`, `max_units`, `features_json`, `is_active`
3. **`promo_codes`**
   - `id`, `code` (UNIQUE, mis. `LAUNCH20`, `YEARLYHEMAT`), `discount_type` (`percent` | `fixed`), `discount_value`, `max_uses`, `used_count`, `valid_until`, `applicable_plan_codes`, `is_active`
4. **`tenant_invoices`** & **`onboarding_submissions`**
   - `onboarding_submissions`: snapshot form yang di-submit calon klien (nama usaha, kota, jumlah cabang, jumlah TV/PS, paket pilihan, kode promo, bukti bayar opsional, status review, `handled_by`).
   - `tenant_invoices`: `invoice_no`, `tenant_id`, `plan_id`, `billing_cycle` (`monthly` | `yearly`), `base_amount`, `discount_amount`, `unique_code`, `total_amount`, `promo_code`, `status` (`unpaid` | `paid` | `expired` | `void`), `paid_at`, `payment_ref`.
5. **Isolasi Data Existing**: tambahkan kolom `tenant_id bigint NOT NULL REFERENCES tenants(id)` (dengan index!) ke: `branches`, `users`, `pcs`, `pricing`, `products`, `members`, `member_mutasi`, `sessions`, `transactions`, `pos_sales`, `pos_sale_items`, `shifts`, `expenses`, `self_orders`, `bookings`, `lounge_queues`, `tournaments`, `vouchers`, `notifications`, `audit_logs`, `app_settings`.
   - **Guard Wajib**: setiap JWT menyertakan `tenant_id`, dan Edge Function + atomic Postgres RPC **selalu memfilter `tenant_id = v_tenant_id`** (bahkan ketika request membawa ID milik tenant lain → wajib `404`/`403`).

---

## 4. Rencana Harga, Paket, Diskon & Siklus Langganan

Disusun kompetitif untuk pasar rental PS & warnet Indonesia (terjangkau untuk rental kecil 4–6 unit, tetap menguntungkan & scalable untuk multi-cabang):

| Paket | Cocok Untuk | Batas Cabang / Unit | Harga Bulanan | Harga Tahunan (Hemat ~20% / 2 Bulan Gratis) | Fitur Utama |
|---|---|---|---|---|---|
| **Starter** | Rental rumahan / baru buka | 1 cabang · maks. 6 unit | **Rp 79.000 / bln** | **Rp 790.000 / thn** *(~Rp 65.800/bln)* | Cloud portal, TV QR auto-login, Member QR, Kasir/POS, Shift, QRIS Dinamis, Laporan harian |
| **Pro** | Rental ramai / serius | 2 cabang · maks. 20 unit | **Rp 149.000 / bln** | **Rp 1.490.000 / thn** *(~Rp 124.200/bln)* | Semua Starter + **Laporan Per Kasir**, Analisa Pintar (Audit risiko), WhatsApp Fonnte otomatis, Booking & Antrean, Backup Google Drive, Turnamen |
| **Business / Franchise** | Multi-cabang | 5 cabang · maks. 60 unit | **Rp 299.000 / bln** | **Rp 2.990.000 / thn** *(~Rp 249.200/bln)* | Semua Pro + **White-label penuh** (hapus footer ArenaOS), Custom Subdomain, prioritas support WA, ekspor pajak SPTPD |
| **Setup Dibantu Teknisi (Opsional)** | Pemilik non-teknis | Sekali bayar | **Rp 250.000** *(one-time)* | — | Bantuan remote setup LAN/TV/Smart Plug/printer sampai beres via WA `083874671027` |

**Aturan Trial, Diskon & Jatuh Tempo:**
- **Trial Gratis 7 Hari** (tanpa kartu kredit): langsung aktif setelah submit form; data mulai dari kosong (atau 1 klik *“Isi Contoh Data”* yang bisa dihapus 1 klik).
- **Promo / Diskon Fleksibel**: diatur langsung dari **Developer Dashboard** (`%` atau nominal tetap `Rp`), contoh `LAUNCH30` (diskon 30% bulan pertama untuk 20 klien pertama), `REFERRAL` (bonus 1 bulan gratis jika ajak sesama pemilik rental).
- **Siklus Tagihan & Grace Period (Ramah Pemilik)**:
  - **H-7, H-3, H-1**: pengingat otomatis di dashboard owner + WhatsApp Fonnte.
  - **H+0 s.d. H+7 (Grace Period)**: operasional kasir masih jalan, banner peringatan tipis tampil di atas.
  - **H+8 (Suspended / Read-Only)**: tidak bisa mulai sesi baru, tapi **data tetap aman & owner tetap bisa export laporan + bayar perpanjang**. Tidak pernah menghapus data klien secara sepihak.

---

## 5. Wizard Setup Mandiri (Supaya Pemilik Non-Teknis Bisa Sendiri)

Di login pertama tenant baru, muncul **Wizard 5 Langkah (progress bar, bisa di-skip & lanjut nanti)**:

1. **Usaha & Cabang**: nama usaha, kota, nomor WA usaha, tambah cabang (bisa 1 cabang dulu, tambah lagi kapan saja).
2. **Tambah Unit Sekaligus**: pilih preset (`PS5`, `PS4`, `TV VIP`, `PC Gaming`), isi jumlah (mis. `6`), otomatis membuat `PS5 01` … `PS5 06` lengkap dengan `tv_token` unik.
3. **Atur Tarif**: isi harga per jam (`Standard`, `VIP`, opsional `Weekend/Malam`).
4. **Pembayaran & Brand**: upload logo usaha, pilih warna aksen, tempel QRIS statis (otomatis dikonversi ke EMVCo dinamis + tombol tes preview).
5. **Buka Layar TV & Selesai**: muncul daftar link TV per unit + tombol **Salin Link**, **Cetak QR Meja**, dan **Download Panduan 1 Lembar (PDF)**.

- **Tombol Bantuan Permanen**: di pojok Wizard & tab Setup ada tombol **`Butuh Bantuan? Panggil Teknisi (WA)`** yang otomatis membuka `wa.me/6283874671027` dengan teks terisi:
  `Halo Teknisi ArenaOS, saya <Nama> dari <Nama Usaha> (slug: <slug>, step: <step>). Mohon bantuan setup.`

---

## 6. Developer Command Center (Yang Kita Lihat Sebagai Pemilik Platform)

Menu khusus role **`developer`** (sudah ada fondasinya di dashboard sekarang, akan diperluas):

1. **Ringkasan Platform**: total tenant aktif, trial, jatuh tempo minggu ini, **MRR** (pendapatan bulanan), **ARR** (tahunan), jumlah cabang & unit seluruh klien.
2. **Inbox Form Pendaftaran (`onboarding_submissions`)**: daftar semua form yang masuk dari website — nama usaha, WA, paket pilihan, kode promo, status — dengan tombol 1-klik **Approve & Kirim Link via WA**, **Hubungi WA**, atau **Arsipkan**.
3. **Manajemen Tenant & Langganan**: perpanjang manual (`+30 hari` / `+365 hari`), ganti paket, ubah kuota cabang/unit, toggle **Hide Footer ArenaOS**, **Suspend / Aktifkan** (langsung cascading ke semua kasir tenant tersebut), dan lihat riwayat invoice.
4. **Pengaturan Paket & Kode Promo**: edit harga bulanan/tahunan & buat/nonaktifkan kode diskon tanpa menyentuh kode program.
5. **Log Keamanan & Audit Lintas Tenant**: pantau percobaan login gagal, anomali order, status Edge Functions, dan status backup harian.

---

## 7. Standar Keamanan & Integritas Data (Wajib Sebelum Multi-Tenant Live)

- **Isolasi Tenant Berlapis**: `tenant_id` wajib berasal dari JWT terverifikasi server (tidak pernah dipercaya dari body request!).
- **RLS Default-Deny**: semua tabel Postgres tetap RLS ON tanpa policy `anon` (hanya `service_role` di Edge Function & RPC yang `REVOKE` dari `PUBLIC/anon/authenticated`).
- **Atomic Transactions (`SELECT ... FOR UPDATE`)**: sudah aktif untuk TV QR checkin/checkout; perlu diterapkan sama untuk `member/order`, `topup`, dan `invoice_confirm`.
- **Rate Limiting & Brute-Force Protection**: batasi percobaan login & register per IP/WA (mis. 5 gagal / 15 menit).
- **Enkripsi Secret Per Tenant**: token Fonnte, webhook secret QRIS, dan kredensial Google Drive tiap owner disimpan terenkripsi dan selalu dimasking (`********`) di UI staf.
- **Backup & Restore**: automated daily Postgres backup + export per-tenant JSON/CSV untuk owner sebelum hapus/migrasi.

---

## 8. Roadmap Eksekusi (Bertahap & Terukur)

| Fase | Estimasi | Fokus Utama | Output / Done Criteria |
|---|---|---|---|
| **Fase 0 — Stabilisasi Single-Tenant (SELESAI)** | Done | Premium Gaming live (Vercel + Supabase), TV QR auto-login, atomic RPC, UI anti-slop, footer promo ArenaOS `083874671027` | Live di `https://premiumgaming.vercel.app`, 0 console error, E2E + race test lulus |
| **Fase 1 — Landing Platform & Form Pendaftaran** | 3–5 hari | Halaman `arenaos.id` (harga, demo, FAQ), form onboarding publik + simpan ke `onboarding_submissions` + notif WA ke `083874671027` + inbox di Developer Dashboard | Calon klien bisa submit form mandiri, langsung muncul di dashboard developer |
| **Fase 2 — Multi-Tenant Database & Isolasi** | 1–2 minggu | Migrasi `tenants`, `plans`, `promo_codes`, `tenant_invoices`, kolom `tenant_id` di semua tabel, scope semua endpoint `portal-api` + test isolasi lintas tenant (tenant A tidak pernah bisa baca/tulis tenant B) | 100% tes penetrasi cross-tenant ditolak `403`/`404` |
| **Fase 3 — Wizard Mandiri & Tagihan Otomatis** | 1–2 minggu | Wizard 5 langkah untuk tenant baru, invoice QRIS kode unik otomatis + promo code + pengingat WA H-7/H-3/H-1 + grace period & auto-suspend | Owner baru dari nol → TV QR jalan dalam <5 menit tanpa campur tangan kita |
| **Fase 4 — Scale & White-Label** | Berkelanjutan | Subdomain / custom domain otomatis, paket Enterprise (hide footer), auto-backup per tenant, integrasi optional payment gateway (Tripay/Midtrans/Duitku) untuk auto-ACC langganan SaaS | Siap onboarding 50+ rental secara paralel |
