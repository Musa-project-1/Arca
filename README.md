<p align="center">
  <img src="icons/icon-192.svg" width="64" height="64" alt="Arca" />
</p>

<h1 align="center">Arca</h1>

<p align="center">
  Offline-first community cash ledger and member dues manager for Web, Windows, Linux, and Android.
</p>

<p align="center">
  <a href="https://github.com/Musa-project-1/Arca/actions/workflows/ci.yml"><img src="https://github.com/Musa-project-1/Arca/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://github.com/Musa-project-1/Arca/releases/latest"><img src="https://img.shields.io/badge/release-v2.2.1-1d4ed8" alt="Release v2.2.1" /></a>
  <a href="https://finkas.vercel.app"><img src="https://img.shields.io/badge/web-live-0f172a" alt="Web App" /></a>
</p>

---

Arca *(formerly Finkas)* is a shared treasury app built for Indonesian communities, student organizations, and neighborhood groups. It ships as a **Web PWA** and a **pure Rust + Slint native app** sharing one serverless backend.

## Install

Download prebuilt packages and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/Musa-project-1/Arca/releases/latest), or open the web app at [finkas.vercel.app](https://finkas.vercel.app).

| Platform | Artifact | Notes |
| --- | --- | --- |
| **Windows (x64)** | `Arca_2.2.1_x64-setup.exe` | Per-user NSIS installer |
| **Linux (x64)** | `Arca_2.2.1_amd64.deb`, `.rpm`, `.tar.gz` | Native packages and portable archive |
| **Android (ARM64)** | `Arca_2.2.1_android-arm64.apk` | Recommended for phones (Android 8.0+ / API 26+) |
| **Android (x86_64)** | `Arca_2.2.1_android-x86_64.apk` | Emulators and x86_64 devices |
| **Android Bundle** | `Arca_2.2.1_android.aab` | Google Play distribution bundle |

> **Upgrading from Finkas `v2.1.4`–`v2.1.7`:** Install directly over the existing app without uninstalling. Package identity (`id.finkas.app`), signing key, local cache, offline queue, and saved sessions carry over automatically.

## Overview

- **Multi-group isolation:** Separate ledgers per group with 4-digit PIN access for members and role-based controls for treasurers and super admins.
- **12-month dues matrix:** Track monthly dues, custom group fees, partial installments, skipped periods, and member arrears on desktop and mobile.
- **Cash reports & exports:** Monthly WIB (`Asia/Jakarta`) cash-flow statements, printable recaps, formula-safe CSV exports, and receipt attachments.
- **Tiered audit log:** Server-filtered activity history with three visibility levels (member transparency, treasurer operations, and full owner security log) plus CSV export.
- **Offline-first sync:** Idempotent offline queues with conflict quarantine on both Web (IndexedDB) and Native (SQLite WAL).

## Architecture

| Layer | Stack |
| --- | --- |
| **Web PWA** | Svelte 5, TypeScript, Tailwind CSS v4, Vite 8 MPA, Service Worker, IndexedDB |
| **Native App** | Pure Rust, Slint 1.19 (`finkas-core`, `finkas-ui`, `finkas-app`), SQLite WAL, Software Renderer |
| **Backend** | Vercel Serverless Functions (TypeScript), Google Cloud Firestore via Service Account |
| **Security** | Clients never access Firestore directly (`firestore.rules` denies all). HMAC sessions with revocation, `scrypt` credentials, atomic Firestore rate limiting, Google OAuth super-admin verification, OS Keyring (Windows/Linux), and Android Keystore AES-256-GCM. |

## Development

### Web & API

```bash
npm install
npm run check   # build MPA + verify + tsc + svelte-check + node:test + Vitest
```

### Native (Rust + Slint)

```bash
cargo test --manifest-path native/Cargo.toml --workspace
cargo run --manifest-path native/Cargo.toml -p finkas-app --bin finkas
```

See [`native/README.md`](./native/README.md) for Linux dependencies, Windows/MSYS2 setup, `FINKAS_API_BASE_URL` overrides, and desktop/Android packaging instructions.

## Repository layout

- `api/` — Authenticated Vercel Serverless gateway for Firestore, auth, attachments, and snapshots
- `src/` — Svelte 5 web application, offline queue, styles, and auxiliary pages (`/native-auth`, `/offline`, `/404`)
- `native/` — Rust + Slint workspace, platform packaging (NSIS, `.deb`/`.rpm`, Android Gradle), and release notes
- `icons/`, `fonts/`, `assets/` — Self-hosted fonts and Arca brand icons
- `scripts/` — Build, shell rendering, Service Worker generation, and verification scripts
- `tests/` — API/Node tests, Vitest component suites, and Playwright browser smoke tests
