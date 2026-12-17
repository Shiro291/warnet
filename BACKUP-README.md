# Backup warnet-management-system

Repo ini adalah salinan **plain source tree** dari folder
`warnet-management-system` (server FastAPI + dashboard kasir + agent PC +
launcher + tes). Setiap file source ada utuh sebagai file biasa — bukan lagi
arsip b64 seperti dulu. Metode arsip lama (`warnet-backup/*.b64`,
`restore.py`, `restore-from-github.sh`, `RESTORE-FROM-GITHUB.bat`) sudah
dihapus dari repo ini.

## Kalau file lokal hilang — cara pulihkan

1. Ambil repo ini: `git clone https://github.com/Shiro291/warnet.git`, atau
   **Code → Download ZIP** lalu ekstrak.
2. `tar`/unzip menghasilkan folder `warnet` yang berisi seluruh source.
   Ganti namanya jadi `warnet-management-system` (atau apa pun) — tidak wajib.
3. Di PC kasir: jalankan `START-HERE.bat` (Windows) atau `./setup.sh`
   (Linux/macOS). Script itu memasang dependensi, membuat `server/.env`
   baru (dengan enrollment secret baru), dan menyalakan server.
4. Agent di PC game tidak perlu dipasang ulang: token tiap PC masih ada di
   `server/data/warnet.db`. Kalau database juga hilang, daftar ulang agent
   dari tab **Setup** dashboard (unduh paket agent siap pakai).

Yang **tidak** ikut backup (disengaja):

- `server/data/` — database asli (transaksi, daftar PC, sesi). Aman kan
  salinannya secara manual! Lihat catatan di bawah.
- `server/.env` dan `agent/agent.cfg` — rahasia; dibuat ulang otomatis oleh
  setup, agent cukup di-enroll ulang lewat tab Setup.
- `agent/warnet.ico`, `agent/warnet_agent/warnet.png` — file biner; dibuat
  ulang dengan `tools/make_icon.py`.
- `agent/dist/WarnetAgent.exe` — hasil build; bangun ulang dengan
  `agent/build.bat`.

## Menjaga backup tetap baru

Setiap kali ada perubahan di folder `warnet-management-system`, jalankan dari
dalam folder itu:

- Windows: dobel-klik `SYNC-TO-GITHUB.bat`
- Linux/macOS: `./sync-to-github.sh` (mode cek saja: `./sync-to-github.sh --check`)

Script itu membuat repo GitHub **persis sama** dengan folder lokal: file
berubah ditimpa, file yang dihapus lokal ikut terhapus di GitHub. Login
GitHub diminta sekali oleh git (atau pakai token:
https://github.com/settings/tokens, lalu taruh di
`WARNET_GIT_URL=https://<token>@github.com/Shiro291/warnet.git`).

## Penting: database transaksi tidak ada di sini

`server/data/warnet.db` (semua transaksi, harga, unit, sesi) **tidak** ikut
backup GitHub karena berisi data operasional. Salin file itu ke flashdisk /
cloud secara rutin — cukup copy satu file saat server mati (atau pakai
`sqlite3 .backup` saat server jalan).
