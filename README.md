---
title: Timeline SCELE Auth
emoji: 📚
colorFrom: blue
colorTo: green
sdk: docker
app_port: 7860
---

# Scheduler Backend

Layanan backend untuk [**Scheduler**](https://github.com/HanifMahendra/timelineScraper) — aplikasi web yang merangkum tugas, kuis, dan forum dari SCELE ke dalam satu timeline, serta membantu memantau nilai dan merencanakan target IP.

🔗 **Website:** [timeline-automated-scraper.web.app](https://timeline-automated-scraper.web.app)

---

## Peran Server

- **Autentikasi & Sesi Aman** — Memproses login pengguna dan menyimpan sesi secara terenkripsi tanpa pernah menyimpan password.
- **Sinkronisasi Jadwal** — Mengambil daftar tugas, kuis, forum, dan status pengumpulan dari mata kuliah semester aktif secara otomatis.
- **Nilai & Rencana Belajar** — Menyinkronkan nilai yang sudah dirilis, menghitung target huruf mutu/IP, serta menyusun rencana belajar.
- **Pengingat Discord** — Menjalankan bot Discord untuk pengecekan deadline cepat dan pengingat harian per pengguna.

---

## Prinsip Keamanan

- **Hanya membaca (*read-only*)** — Tidak pernah mengklik, mengirim jawaban, atau membuka attempt kuis di akun pengguna.
- **Data aman saat gangguan** — Jika sinkronisasi terputus di tengah jalan, data timeline terakhir yang utuh tetap dipertahankan.
- **Privasi tiap pengguna** — Setiap pengguna hanya bisa mengakses data miliknya sendiri.

---

## Teknologi

Dibangun dengan **Node.js**, **Express**, **Playwright**, **Firebase**, dan **Docker**.

---

> *Proyek ini dibuat secara independen dan tidak berafiliasi dengan Fakultas Ilmu Komputer UI maupun pengelola SCELE.*
