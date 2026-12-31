# BOAI Absensi

Sistem absensi karyawan berbasis web dengan autentikasi Supabase, verifikasi wajah, sinkronisasi Realtime, dan dashboard administrasi.

## Fitur

### Karyawan
- Registrasi dan login melalui Supabase Auth.
- Registrasi wajah menggunakan kamera browser.
- Absensi masuk dan pulang dengan verifikasi wajah.
- Status terlambat, durasi kerja, riwayat, dan ekspor CSV.

### Administrator
- Ringkasan karyawan, kedatangan, dan kepulangan harian.
- Filter tanggal, status, dan pencarian karyawan.
- Sinkronisasi Realtime dengan data Supabase.
- Reset biometrik wajah karyawan melalui RPC berizin.
- Ekspor data absensi ke CSV.

## Teknologi

- HTML, CSS, dan JavaScript tanpa build step.
- Supabase Auth, PostgreSQL, Row Level Security, RPC, dan Realtime.
- GitHub Pages melalui GitHub Actions.

## Menjalankan Lokal

1. Salin `config.example.js` menjadi `config.js`.
2. Isi Project URL dan anon/publishable key Supabase.
3. Jalankan `supabase_schema.sql` melalui Supabase SQL Editor.
4. Jalankan `npx serve . -l 3000`.
5. Buka `http://localhost:3000` untuk karyawan atau `http://localhost:3000/admin.html` untuk admin.

Kamera memerlukan `localhost` atau HTTPS.

## Deployment GitHub Pages

1. Aktifkan Settings > Pages > Build and deployment > GitHub Actions.
2. Tambahkan repository variable `SUPABASE_URL`.
3. Tambahkan repository secret `SUPABASE_ANON_KEY`.
4. Push ke branch `main`.

Anon/publishable key merupakan konfigurasi frontend dan harus dilindungi oleh Row Level Security. Jangan pernah menaruh `service_role` key pada frontend.

## Keamanan

- Jalankan schema Supabase sebelum aplikasi digunakan.
- Aktifkan dan verifikasi Row Level Security.
- Batasi akses admin melalui role dan RPC berizin.
- Jangan commit kredensial atau `config.js`.
- Gunakan HTTPS pada produksi.
- Tinjau persetujuan penggunaan data biometrik sesuai regulasi yang berlaku.

## Struktur

- `app.html` / `app.js`: aplikasi karyawan.
- `admin.html` / `admin.js`: dashboard administrasi.
- `supabase_schema.sql`: tabel, RLS, trigger, fungsi admin, dan Realtime.
- `.github/workflows/pages.yml`: deployment GitHub Pages.
