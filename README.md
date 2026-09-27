---
title: Timeline SCELE Auth
emoji: 📚
colorFrom: blue
colorTo: green
sdk: docker
app_port: 7860
---

# Scheduler Backend

Backend untuk [Scheduler](https://github.com/HanifMahendra/timelineScraper),
website yang merangkum tugas, kuis, dan forum dari SCELE Fasilkom UI ke dalam
satu timeline, sekaligus membantu memantau nilai dan merencanakan target IP.

Website: <https://timeline-automated-scraper.web.app>

## Peran backend

Dashboard Scheduler adalah situs statis, jadi semua pekerjaan yang butuh
server ditangani di sini:

- **Login SCELE.** Menerima username dan password, login ke SCELE memakai
  browser headless, lalu menyimpan sesi login dalam keadaan terenkripsi.
  Password tidak pernah disimpan. Pengguna kemudian mendapat akun Firebase
  sendiri.
- **Sinkronisasi timeline.** Membuka setiap mata kuliah semester aktif secara
  berurutan, mengekstrak tugas, kuis, worksheet, dan forum beserta
  deadline-nya, lalu menyimpan hasilnya per pengguna di Firestore.
- **Nilai.** Mengambil nilai yang sudah dirilis di SCELE, menyimpan buku
  nilai per mata kuliah, menghitung target huruf mutu, dan merencanakan
  IP/IPK semester.
- **Rencana belajar.** Menyusun jadwal belajar dan rekomendasi sumber belajar
  dari daftar mata kuliah dan topik.

## Prinsip

- **Hanya membaca.** Backend tidak mengklik, mengirim, atau membuka attempt
  kuis apa pun di SCELE.
- **Sopan ke SCELE.** Halaman dibuka satu per satu, dengan jeda antar
  sinkronisasi.
- **Data tetap aman saat gagal.** Jika sinkronisasi hanya berhasil sebagian,
  timeline terakhir yang lengkap tetap dipertahankan.
- **Data milik masing-masing pengguna.** Setiap permintaan diverifikasi dengan
  token Firebase, dan pengguna hanya bisa mengakses datanya sendiri.

## Teknologi

Node.js, Express, dan Playwright, berjalan sebagai Docker Space di Hugging
Face. Data disimpan di Cloud Firestore, dan autentikasi memakai Firebase.

Dokumentasi teknis (konfigurasi, skema data, perhitungan nilai, dan deploy)
ada di folder [`docs/`](https://github.com/HanifMahendra/timelineScraper/tree/main/docs)
repository utama. Contoh konfigurasi environment ada di `.env.example`.
