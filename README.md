# Arca

[![CI](https://github.com/Musa-project-1/Arca/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Musa-project-1/Arca/actions/workflows/ci.yml)
[![Native Release](https://github.com/Musa-project-1/Arca/actions/workflows/native-release.yml/badge.svg)](https://github.com/Musa-project-1/Arca/actions/workflows/native-release.yml)
[![Latest Release](https://img.shields.io/badge/release-v2.2.0--native-1d4ed8)](https://github.com/Musa-project-1/Arca/releases/latest)
[![Live Web App](https://img.shields.io/badge/web-finkas.vercel.app-0f172a)](https://finkas.vercel.app)

**Arca** *(sebelumnya Finkas)* adalah aplikasi manajemen kas anggota dan kas operasional komunitas yang hadir dalam **dua edisi terpadu** di atas satu backend serverless yang sama:

1. **Arca Web (Offline-First PWA `v332`)** — dibangun dengan **Svelte 5 + TypeScript + Tailwind CSS v4 + Vite 8** di frontend dan **Vercel Serverless Functions + Google Cloud Firestore** di backend.
2. **Arca Native v2.2.0 (Windows, Linux, Android APK/AAB)** — **100% Pure Rust + Slint 1.19** (`finkas-core` + `finkas-ui` + `finkas-app`), tanpa runtime WebView/Chromium, antrean offline SQLite WAL, enkripsi sesi **OS Keyring / Android Keystore AES-256-GCM**, serta **Pure Software Renderer** hemat RAM (~12–38 MB RAM di desktop, 0% idle CPU).

> Lihat [`PRD.md`](./.github/PRD.md) untuk spesifikasi produk lengkap, [`DESIGN.md`](./.github/DESIGN.md) untuk token desain *Hybrid Kinetic*, dan [`native/README.md`](./native/README.md) untuk panduan build serta packaging aplikasi native.

---

## 📦 Download / Instalasi Cepat (Native v2.2.0)

Seluruh installer resmi tersedia di **[GitHub Releases (Latest)](https://github.com/Musa-project-1/Arca/releases/latest)**:

| Platform | Paket | Catatan |
|---|---|---|
| **Windows (x64)** | `Arca_2.2.0_x64-setup.exe` | Installer NSIS per-user Unicode (tanpa jendela konsol, jendela desktop *frameless*, otomatis membersihkan pintasan *Finkas* lama) |
| **Linux (x64)** | `Arca_2.2.0_amd64.deb` / `.rpm` / `.tar.gz` | Paket distro & arsip portabel dengan integrasi `.desktop` & migrasi OS Keyring |
| **Android (ARM64, disarankan)** | `Arca_2.2.0_android-arm64.apk` | Direkomendasikan untuk ponsel Android 8.0+ (API 26+), ABI-split terkompresi ~16 MB |
| **Android (x86_64)** | `Arca_2.2.0_android-x86_64.apk` | Untuk emulator / perangkat x86_64 (API 26+) |
| **Android App Bundle** | `Arca_2.2.0_android.aab` | Bundle untuk distribusi Google Play Store |
| **Integritas Berkas** | `SHA256SUMS.txt` | Daftar checksum SHA-256 resmi seluruh paket rilis |

> **Catatan upgrade Android:** Mulai `v2.1.4`, paket Android menggunakan `applicationId` **`id.finkas.app`** dan keystore rilis permanen yang sama — pengguna **`v2.1.4`–`v2.1.7` dapat langsung upgrade ke Arca `v2.2.0` tanpa uninstall** (seluruh sesi Android Keystore AES-256-GCM, cache, & antrean offline tetap aman). Pengguna build debug-signed lama (`v2.1.2`/`v2.1.3`) harus **menyinkronkan seluruh transaksi offline terlebih dahulu**, menghapus (*uninstall*) versi lama, lalu memasang `Arca_2.2.0_android-arm64.apk` (atau `x86_64`).
>
> **CI Signing Secrets:** Rilis bertag `v*-native` mewajibkan 4 GitHub Secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, dan `ANDROID_KEY_PASSWORD` (opsional: `ANDROID_EXPECTED_CERT_SHA256` untuk verifikasi fingerprint).

Atau buka langsung versi web PWA di **[finkas.vercel.app](https://finkas.vercel.app)**.

---

## ✨ Fitur Utama

- **Identitas Arca (Protective Arc) & Multi-Grup Terisolasi** — Simbol vektor murni *Protective Arc* yang adaptif terhadap seluruh tema (*Cobalt Anchor*, *Warm Emerald*, *Obsidian Card*, *Indigo Pulse* — Terang/Gelap/Otomatis), portal onboarding (`onboarding.html`), pemilih grup instan, transisi arah *View Transitions*, serta isolasi data dan sesi per grup via PIN 4 digit.
- **Dashboard, Bento KPI & Skala Miliar** — Ringkasan saldo total, pemasukan/pengeluaran, tingkat kepatuhan iuran, pengeluaran terbesar, *sparkline* saldo bergulir 12 bulan (`Asia/Jakarta`, WIB) dengan dukungan satuan **Miliar (`M`)**, **Mode Ringkas** merata di seluruh tampilan, serta **Auto-Privacy Blur** (termasuk lifecycle *Recents* Android).
- **Matriks Iuran 12 Bulan & Aturan Nominal Kas** — Grid 12 bulan per anggota (desktop dengan *column crosshair*) dan card adaptif (mobile) dengan **aturan nominal uang kas per grup (`monthlyFee`)**, cicilan (`Sebagian`), `Kas Start` grup, bulan libur (`Libur`), animasi centang lunas langsung di sel, pagination, serta seleksi massal.
- **Member Spotlight & Self-Pay** — Sematkan nama anggota untuk pantauan pribadi 12 bulan, buka struk bulan lunas, atau panduan bayar mandiri dengan pratinjau pesan WhatsApp bendahara.
- **Wizard Transaksi 3 Langkah, QuickPay, Hapus Massal Atomik & Bukti Lampiran** — Input iuran massal 3 langkah, pencatatan operasional, *QuickPay* rapel adaptif, pratinjau selisih saldo saat edit, **hapus transaksi massal atomik (`hapusTransaksiMassal`)**, dan lampiran bukti tervalidasi (JPEG/PNG/WebP/PDF `<= 512 KiB`, dengan batas dimensi/memori decode & filter konten aktif PDF *fail-closed*).
- **Jejak Transparansi Kas 3-Level (Audit Log) & Pembersihan Super Admin** — Akses audit bertingkat langsung di server: **Anggota** (*Transparansi* mutasi kas & aturan iuran, tanpa IP/email), **Bendahara** (*Aktivitas Kas & Data Master*, tanpa log keamanan/IP), dan **Super Admin** (penuh termasuk keamanan & IP). Mencatat **Pelaku (`Actor`)** & **diff Sebelum → Sesudah**, *PII scrubbing*, klik baris langsung ke **Inspektor/Struk**, paginasi kursor (*Muat Lebih Banyak*), **Ekspor CSV Audit** untuk lampiran LPJ, serta **Hapus Satuan & Bersihkan Log (`> 30 Hari` / `Semua Log`)** khusus Super Admin dengan *Hold-to-Confirm* dan catatan transparan `BERSIHKAN_AUDIT`.
- **Laporan Kas Bulanan (WIB) & Ekspor** — Kalkulasi Saldo Awal → Masuk/Keluar → Saldo Akhir WIB (agregasi `i128` di Native) dengan **7 invarian integritas** (ekspor PDF/CSV otomatis diblokir jika ada baris invalid), sanitasi *formula injection* CSV + proteksi BOM, cetak rekap tahunan, dan teks pengingat WhatsApp.
- **Master Data, Super Admin & Snapshot Backup** — CRUD anggota/kategori/bulan libur/rekening kas, **Login Google Super Admin 1-Klik** (via loopback bridge `/native-auth` yang tahan pembatasan jaringan *background* Android 12+/HyperOS), Tab Grup & Super Admin, serta snapshot JSON v2 / Auto-Backup Lokal dengan proteksi `restoreInProgress` HTTP `503`.
- **Offline-First, Karantina Antrean & UI Tactile Native** — Transaksi offline disimpan per `groupId` dengan `operationId` idempoten (IndexedDB `finkas-offline-db` dengan karantina item ditolak di Web, SQLite WAL `busy_timeout` di Native), jendela desktop *frameless* dengan ikon Lucide, *snapshot wipe* tema & pindah halaman (`180ms`), 7 *micro-animation* 0% idle CPU, dan 4-tier Android Haptics (`SelectionTick`).

---

## 🔐 Model Keamanan

Browser dan aplikasi native **tidak pernah** mengakses Firestore secara langsung; seluruh akses ditolak oleh `.github/firestore.rules`:

```
match /{document=**} { allow read, write: if false; }
```

Seluruh operasi membaca dan menulis melewati Vercel Serverless Functions di `api/`:

| Aspek | Implementasi |
|---|---|
| Sesi & Token | Token HMAC bertanda tangan dengan TTL, `jti`, dan pencabutan sisi server (`revokedAfter`) lewat `api/_session.ts` |
| Kredensial | Password pengurus, password master, dan PIN grup di-hash dengan `scrypt` (`groups/{gid}/private/config`, `settings/app_config`) |
| Google Super Admin | Verifikasi token Google OAuth terhadap whitelist email server-only (`api/login-google.ts`); loopback native menunggu *foreground* & mengulang lewat koneksi segar (`post_fresh`) bila jaringan latar belakang diblokir OS |
| Pembatasan Percobaan | Rate limiter atomik sisi server di Firestore per grup & per IP (`_ratelimit`) dengan perilaku fail-closed; lockout global master terpisah dari gagal login grup (`SEC-01`) |
| Idempotensi & Integritas | Entropi ID `>= 64-bit`, `fsCreateIfAbsent` untuk cegah duplikat iuran, receipt atomik per `operationId` (`api/_transaction-idempotency.ts`), dan guard HTTP `503` saat `restoreSnapshot` multi-batch berlangsung |
| Audit 3-Level & Lampiran | Penyaringan peran & *PII scrubbing* audit di server (`api/_group-read.ts`), penghapusan audit khusus Super Admin (`SUPERADMIN_WRITE_ACTIONS`), serta filter konten aktif PDF *fail-closed* (`api/_attachments.ts`) & batas memori decode di Native |
| Proteksi Klien & HTTP | Sanitasi formula CSV (`=`, `+`, `-`, `@`, `\t`, `\r`, BOM), zero `.innerHTML` di handler/renderer/form, plus CSP, HSTS, dan `X-Frame-Options: DENY` di `vercel.json` |
| Aplikasi Native & Supply Chain | Brankas sesi **Windows Credential Manager**, **Linux Secret Service** (migrasi non-sticky dari berkas lama), dan **Android Keystore AES-256-GCM (`FKV1`)** via JNI; isolasi CSP loopback `/native-auth`; seluruh GitHub Actions dipin ke commit SHA penuh, `cargo audit` di CI, dan checksum **`SHA256SUMS.txt`** pada rilis |

---

## 🛠️ Teknologi

| Layer | Teknologi |
|---|---|
| **Web Frontend** | Svelte 5 (`^5.59.1`, `48` komponen `.svelte` & `97` modul `.ts`), TypeScript strict (`tsc --noEmit` + `svelte-check --tsgo`), Vite 8 MPA (`^8.3.8`), Tailwind CSS v4 (`31` file CSS / `29` partial), Service Worker (`sw.js` `v332` → `dist/sw.js`), IndexedDB |
| **Native Desktop & Android** | Pure Rust + Slint `1.19` (`finkas-core` + `finkas-ui` + `finkas-app` v2.2.0), SQLite WAL offline queue, OS Keyring & Android Keystore AES-256-GCM, `tokio`, `tray-icon`, `rfd`, NSIS (Windows), `.deb`/`.rpm`/`.tar.gz` (Linux), Gradle + `NativeActivity` (Android API 26+) |
| **Backend & Database** | Vercel Serverless Functions TypeScript (`18` modul ESM di `api/`), Google Cloud Firestore REST via Service Account |
| **Testing & Verifikasi** | `node --test` (`262` uji: `261` lulus, `1` dilewati tanpa `CHROME_BIN`) + **Vitest** (`349` uji di `44` file) + **`cargo test`** (`151` uji: `92` `finkas-app`, `55` `finkas-core`, `4` integrasi akuntansi) + `slint-viewer --check` + `scripts/verify.mjs` |

---

## 📁 Struktur Direktori

```
├── .github/                      # Workflow CI & native-release, PRD.md, DESIGN.md, & firestore.rules
├── api/                          # Vercel serverless functions TypeScript (18 modul gateway Firestore)
│   ├── data.ts                   # Gateway data terautentikasi (baca/tulis per grup & audit 3-level)
│   ├── login.ts, login-google.ts # Autentikasi pengurus, master admin & Google Super Admin
│   ├── create-group.ts           # Manajemen grup (khusus Super Admin)
│   ├── verify-group-pin.ts       # Verifikasi PIN 4 digit per grup
│   └── _*.ts                     # Modul internal: sa, http, session, store, read, write-*, idempotency, attachments
├── assets/                       # Aset visual aplikasi web & onboarding
├── fonts/                        # Font lokal self-hosted (Plus Jakarta Sans, JetBrains Mono, Phosphor)
├── icons/                        # Ikon vektor Protective Arc & PWA manifest
├── native/                       # Workspace Pure Rust + Slint v2.2.0 (tanpa WebView/Chromium)
│   ├── crates/finkas-core/       # Logika domain murni, API proxy, SQLite WAL queue, vault FKV1, ekspor, updater
│   ├── crates/finkas-ui/         # Crate UI Slint 1.19 terkompilasi terpisah untuk build inkremental cepat
│   ├── crates/finkas-app/        # Aplikasi GUI Slint 1.19 (desktop binary + Android cdylib + JNI Keystore/haptics)
│   ├── packaging/                # Konfigurasi NSIS (Windows), .deb/.rpm/.tar.gz (Linux), & Gradle (Android)
│   ├── releases/                 # Catatan rilis untuk tag `v*-native`
│   └── README.md                 # Panduan build, konfigurasi, & packaging native
├── scripts/                      # render-shells.mjs, generate-dist-sw.mjs, bump.mjs, verify.mjs
├── src/
│   ├── entries/                  # Vite MPA entrypoints (workspace.ts, onboarding.ts, privacy.ts)
│   ├── styles/                   # Tailwind v4 + partial CSS modular (app.css, onboarding.css, app/, onboarding/)
│   ├── svelte/                   # Sumber Svelte 5 & TypeScript (48 .svelte + 97 .ts)
│   │   ├── components/           # Komponen reusable inti
│   │   ├── core/                 # Logika murni & sinkronisasi TS (config, state, dues, cash-report, offline*, native-bridge)
│   │   ├── dashboard/            # 8 komponen utama workspace (Overview, Bento, Spotlight, Matriks, Riwayat, Statistik)
│   │   ├── modals/               # 15 komponen isi modal (GroupPicker/Admin, Queue, Profil, Struk, SelfPay, Master, Audit, Laporan Kas)
│   │   ├── forms/                # 5 komponen kontrol interaktif (Checklist Iuran, Review Chips, QuickPay, YearGlider, StampPreview)
│   │   ├── shell/                # WorkspaceShell.svelte & komponen modal dengan handler Svelte native
│   │   ├── pages/                # Live root OnboardingShell.svelte, PrivacyShell.svelte, & kontroler pages (.ts)
│   │   ├── handlers/             # Kontroler fitur & form TypeScript
│   │   ├── stores/               # Store runes Svelte 5, workspace-sync, & view-model murni
│   │   └── ui/                   # Modul UI TypeScript (dropdown, picker, gestures, i18n, theme, kasi*, workspace)
│   ├── pages/                    # Template statis 404.html, offline.html, native-auth.html & boot-theme scripts
│   ├── types/                    # Tipe domain global (finkas.d.ts)
│   └── sw-register.js            # Registrasi Service Worker
├── tests/                        # Suite node:test (262 uji) + Vitest Svelte (tests/svelte/, 349 uji) + Playwright smoke
└── sw.js                         # Template Service Worker (v332 — precache & lifecycle offline)
```

---

## 🧑‍💻 Perintah Pengembangan

### Web (PWA & Serverless API)

```bash
npm run check                  # 1 perintah lengkap: build MPA + verify + typecheck (tsc strict & svelte-check) + uji Node & Vitest
npm run typecheck              # Jalankan `tsc --noEmit` (strict) + `svelte-check --tsgo`
npm run build                  # Build Vite MPA ke `dist/` + generate `dist/sw.js` precache manifest
npm test                       # Jalankan `npm run test:node` (262 uji) + `npm run test:vitest` (349 uji)
npm run release                # Naikkan versi cache/aset & sw.js (bump.mjs), lalu jalankan `npm run check`
python3 tests/browser/smoke.py # Jalankan smoke test Playwright terhadap `dist/` (Desktop & Mobile)
```

### Native (Pure Rust + Slint v2.2.0)

```bash
cargo test --manifest-path native/Cargo.toml --workspace
cargo run --manifest-path native/Cargo.toml -p finkas-app --bin finkas
```

Lihat **[`native/README.md`](./native/README.md)** untuk detail dependensi Linux, toolchain Windows/MSYS2, konfigurasi `FINKAS_API_BASE_URL`, serta perintah packaging `.exe`, `.deb`/`.rpm`/`.tar.gz`, dan `.apk`/`.aab`.

> Catatan: `dist/`, `index.html`, `onboarding.html`, `privacy.html`, `404.html`, `offline.html`, `native-auth.html`, `style.css`, dan `css/` adalah output hasil build yang di-gitignore agar root repo tetap rapi (selalu dihasilkan ulang saat `npm run build` / deploy Vercel).
