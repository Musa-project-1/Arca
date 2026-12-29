# Arca Native

Pure Rust + Slint desktop and Android client for Arca (formerly Finkas). Runs as a single native binary with no WebView/Chromium runtime and a lightweight software renderer on desktop.

> **Compatibility:** Internal crate names (`finkas-core`, `finkas-ui`, `finkas-app`), binary name (`finkas`), Android `applicationId` (`id.finkas.app`), Android Keystore alias (`id.finkas.app.vault.v1`), and local data directories remain unchanged so existing `v2.1.x` users upgrade in-place with zero data loss.

## Workspace layout

| Path | Description |
| --- | --- |
| `crates/finkas-core` | Domain logic, HTTPS API proxy, SQLite WAL offline queue, credential vault, exports, attachments, auto-backup, and GitHub updater |
| `crates/finkas-ui` | Precompiled Slint 1.19 UI crate separated from `finkas-app` for fast Rust-only incremental builds |
| `crates/finkas-app` | Desktop binary (`finkas`), Android `cdylib` (`finkas_app`), Slint views, motion engine, and OS/JNI integrations |
| `packaging/windows` | Per-user Unicode NSIS installer (`finkas.nsi`) |
| `packaging/linux` | Freedesktop `.desktop` entry and `package-linux.sh` (`.deb`, `.rpm`, `.tar.gz`) |
| `packaging/android` | Gradle + `NativeActivity` project (AGP 8.7.3, API 26+, ABI-split release signing) |
| `releases/` | Release notes published for `v*-native` tags |
| `dev.ps1` | Windows PowerShell helper (`ui`, `ui-check`, `check`, `test`, `run`, `android-dev`) |

## Security & storage

- **Network boundary:** API calls are restricted to the configured HTTPS origin with redirects disabled (`Policy::none()`). External links are validated against an explicit allowlist.
- **App data directory:** Shared across versions under `id.finkas.app` (`%LOCALAPPDATA%\id.finkas.app` on Windows, `${XDG_DATA_HOME:-~/.local/share}/id.finkas.app` on Linux, and Android `internal_data_path()`).
- **Session vault:** Windows uses Credential Manager; Linux uses Secret Service via pure-Rust `keyring 4` (`zbus`) with automatic migration from legacy plaintext fallback files; Android encrypts vault entries at rest using Android Keystore AES-256-GCM (`FKV1`) via JNI.
- **Privacy & attachments:** Auto-privacy blur hooks into desktop focus loss and Android lifecycle events (`Pause`, `Stop`, `LostFocus`). Image compression and attachment previews enforce dimension and memory limits (`8192×8192`, `64 MiB`).

## Build & test

### Windows (MSVC)

Requires stable Rust MSVC and Visual Studio Build Tools (C++ workload + Windows SDK).

```powershell
cargo run --manifest-path native/Cargo.toml -p finkas-app --bin finkas
cargo build --manifest-path native/Cargo.toml -p finkas-app --bin finkas --release
```

### Windows (GNU / MSYS2)

```powershell
$env:Path = "C:\PROGRA~2\msys64\ucrt64\bin;$HOME\.rustup\toolchains\stable-x86_64-pc-windows-gnu\bin;$env:Path"
cargo check --manifest-path native/Cargo.toml --workspace
cargo test --manifest-path native/Cargo.toml --workspace
```

### Linux (Ubuntu 24.04)

```sh
sudo apt-get update
sudo apt-get install -y libxkbcommon-dev libwayland-dev libx11-dev libgl1-mesa-dev \
  libfontconfig1-dev libgtk-3-dev libayatana-appindicator3-dev \
  libssl-dev libsecret-1-dev libdbus-1-dev rpm
cargo build --manifest-path native/Cargo.toml -p finkas-app --bin finkas --release
```

### API origin override

Defaults to `https://finkas.vercel.app`. Override with a bare HTTPS origin via `FINKAS_API_BASE_URL` at build time or runtime (`http://localhost` and `http://127.0.0.1` are also permitted in debug builds).

## Packaging

### Windows (NSIS)

```powershell
makensis `
  "-DVERSION=2.2.1" `
  "-DBINARY=$PWD\native\target\release\finkas.exe" `
  "-DICON=$PWD\native\crates\finkas-app\assets\finkas.ico" `
  "-DOUTFILE=$PWD\native\target\release\bundle\Arca_2.2.1_x64-setup.exe" `
  native\packaging\windows\finkas.nsi
```

### Linux (`.deb`, `.rpm`, `.tar.gz`)

```sh
native/packaging/linux/package-linux.sh \
  native/target/release/finkas \
  2.2.1 \
  native/target/release/bundle
```

### Android (`.apk`, `.aab`)

Requires JDK 21, Gradle 8.11.1, Android SDK (`platforms;android-35`, `build-tools;36.0.0`, `ndk;30.0.16248370`), `cargo-ndk`, and targets `aarch64-linux-android` + `x86_64-linux-android`:

```sh
(cd native && cargo ndk --platform 26 -t arm64-v8a -t x86_64 \
  -o packaging/android/app/src/main/jniLibs \
  build -p finkas-app --lib --release)
gradle --project-dir native/packaging/android --no-daemon -PfinkasVersion=2.2.1 assembleRelease bundleRelease
```

## CI releases

Push a tag matching `v*-native` or trigger **Actions → Native release** manually. Tagged releases require four repository secrets:

- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`
- `ANDROID_EXPECTED_CERT_SHA256` *(optional fingerprint verification)*
