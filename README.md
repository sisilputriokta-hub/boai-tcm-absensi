# BOAI Absensi Web

Website absensi karyawan dan dashboard administrasi tanpa proses build.

Peta area absensi menampilkan lokasi BOAI TCM Health dan radius 10 meter. GPS diperlukan untuk absen masuk maupun pulang; peta menggunakan Leaflet dan OpenStreetMap.

## Halaman

| Halaman | URL lokal | Fungsi |
| --- | --- | --- |
| Absensi karyawan | `/` atau `/app.html` | Login, masuk/pulang berbasis GPS, riwayat |
| Dashboard admin | `/admin.html` | Ringkasan, filter, realtime attendance, profil, reset wajah, CSV |

## Konfigurasi

Salin `config.example.js` menjadi `config.js`, kemudian isi:

```js
window.HADIRFACE_CONFIG = {
  SUPABASE_URL: "https://PROJECT.supabase.co",
  SUPABASE_ANON_KEY: "ANON_OR_PUBLISHABLE_KEY",
};
```

`config.js` diabaikan oleh Git. Jangan gunakan service-role key.

## Menjalankan

```bash
npx serve web -l 3000
```

Buka:

- Karyawan: `http://localhost:3000`
- Admin: `http://localhost:3000/admin.html`

## Database dan Akses

Jalankan `supabase_schema.sql` pada proyek Supabase. Skema mencakup:

- Profil karyawan.
- Catatan absensi harian.
- Trigger waktu server.
- Penguncian catatan selesai.
- Row Level Security.
- Fungsi admin dan RPC berizin.
- Publikasi Realtime.

Pengguna admin harus memiliki hak yang sesuai pada skema Supabase agar `is_app_admin`, `get_admin_profiles`, `get_admin_attendance`, dan `admin_reset_face` dapat dijalankan.

## Produksi

Gunakan HTTPS dan aktifkan izin kamera pada domain produksi. GitHub Pages dapat digunakan melalui workflow root proyek; buat repository variable `SUPABASE_URL` dan repository secret `SUPABASE_ANON_KEY` pada GitHub.
