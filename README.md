# ⚡ Wahid-Berbagi & Multi-PC Remote Hub

Aplikasi all-in-one berbasis web untuk **Berbagi File & Folder Jaringan Lokal** serta **Remote Desktop Multi-PC (CCTV / Lab / Office Monitoring)** yang super responsif, cepat, mulus, dan tanpa lag langsung lewat browser tanpa perlu instalasi rumit.

---

## 🌟 Fitur Utama

### 1. 🖥️ Multi-PC Remote Desktop (Cepat, Responsif, Zero-Lag)
- **Monitoring Banyak PC (Grid CCTV Mode)**:
  - Tampilan grid dashboard real-time dari seluruh PC yang terhubung dalam satu layar browser.
  - Snapshot thumbnail layar yang terus ter-update, lengkap dengan status online/offline, nama PC, alamat IP, OS, dan resolusi layar.
- **Kontrol Penuh Interaktif (Remote Control Session)**:
  - Streaming layar menggunakan binary WebSocket hardware-accelerated (`createImageBitmap`) hingga **60 FPS** dengan latensi sangat rendah (<15 ms di LAN).
  - **Kontrol Mouse Lengkap**: Gerakan kursor mulus, klik kiri, klik kanan (menu konteks browser otomatis dinonaktifkan sehingga klik kanan langsung masuk ke Windows PC remote), klik tengah, drag & drop, dan scroll wheel.
  - **Kontrol Keyboard Penuh**: Mengetik, navigasi tombol panah, Enter, Backspace, Delete, Tab, Esc, dan tombol fungsi F1-F12.
  - **Tombol Pintas Virtual (Hotkeys)**:
    - ⊞ **Win Key** (Buka Start Menu)
    - 🗔 **Desktop (Win+D)** (Minimize semua jendela)
    - ⇄ **Alt+Tab** (Pindah aplikasi)
    - ⚙️ **Task Manager** (Buka Taskmgr)
    - 🔒 **Kunci Layar (Lock Workstation)**
    - ⚠️ **Ctrl+Alt+Del**
  - **Kirim Teks Clipboard**: Ketik atau paste teks panjang, URL, maupun password langsung ke PC remote.
  - **Pilihan Profil Performa**:
    - ⚡ *Ultra (60 FPS)* - Sangat mulus untuk koneksi LAN kabel / Wi-Fi 5G.
    - ⚖️ *Seimbang (30 FPS)* - Default yang stabil dan jernih.
    - 📉 *Hemat (15 FPS)* - Optimal untuk jaringan Wi-Fi dengan sinyal lemah.
- **Agent Klien Mandiri & Portabel (WahidAgent.exe)**:
  - Berukuran hanya **~17 KB**, native C# .NET tanpa instalasi pihak ketiga.
  - Cukup unduh paket `Wahid-Remote-Agent.zip` dari browser dan klik ganda `Hubungkan-ke-Server.bat` di PC manapun.

---

### 2. 📂 Berbagi File & Folder (File Sharing LAN / Wi-Fi)
- **Akses Seluruh Drive Windows**: Jelajahi drive `C:`, `D:`, `E:` dan folder manapun secara instan.
- **Koneksi Cepat via Browser**: Masukkan alamat IP komputer server (misal: `http://192.168.1.50:8080`) atau scan **QR Code** langsung dari HP / Tablet.
- **Download Satuan & Download ZIP Multi-File / Folder**.
- **Upload File & Folder**: Drag & drop file ke browser dilengkapi progress bar persentase & kecepatan.
- **Streaming Media Langsung**: Putar video (MP4/MKV/WebM) dan musik (MP3/WAV/FLAC) tanpa perlu download.
- **Preview & Editor Teks**: Buka gambar, dokumen PDF, dan edit file teks/kode langsung di browser.

---

## 🚀 Cara Menjalankan

### Cara Termudah (1-Klik di Windows):
Klik ganda file **`start.bat`**.
Server akan otomatis berjalan dan membuka browser ke alamat `http://localhost:8080`.

### Lewat Terminal / PowerShell:
```powershell
cd d:\FLASHING\Wahid-Berbagi
npm install
npm start
```

---

## 🖥️ Cara Menghubungkan Banyak PC untuk Remote

1. **Remote PC Server ini**:
   - Di dashboard browser, klik tab **"🖥️ Remote PC"**.
   - Klik tombol **"⚡ Remote PC Ini"**. PC server akan langsung terdaftar dan dapat dikontrol.
2. **Remote PC Lain di Jaringan (PC Kasir / Lab / Karyawan / Laptop lain)**:
   - Di tab **"Remote PC"**, klik tombol **"📥 Hubungkan PC Lain"**.
   - Klik **"Download Paket Wahid-Remote-Agent.zip"**.
   - Salin dan ekstrak file ZIP tersebut di PC target.
   - Klik ganda **`Hubungkan-ke-Server.bat`**.
   - Komputer target akan otomatis muncul di browser Master Server Anda dan siap dipantau serta dikontrol!
