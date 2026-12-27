# Building Hailfreq

## Prerequisites

- Node.js 22.12+ and npm
- For Linux builds: native build tools (`build-essential` on Debian/Ubuntu, `base-devel` on Arch)
- For Windows cross-builds from Linux: `wine` (best effort; native Windows is more reliable)

## Quick start

```bash
npm ci --ignore-scripts
npm run build
npm run dist:linux       # produces release/Hailfreq-*.AppImage
npm run dist:windows     # produces release/Hailfreq-*.exe (nsis)
```

The x64 packaging commands prepare the target helpers explicitly instead of rebuilding legacy native modules. For an offline Windows build, set `HAILFREQ_ACTIVE_WIN_ARCHIVE` to the pinned active-win 8.2.0 `napi-6-win32-unknown-x64.tar.gz`; both archive and binding hashes are checked. For local development install Electron with `node node_modules/electron/install.js` if required by the locked Electron package, then use `node scripts/prepare-native.mjs` for the host platform. Use a fresh installation for each target.

## Outputs

- **Linux:** `release/Hailfreq-<version>-x86_64.AppImage` — single-file portable executable
- **Windows:** `release/Hailfreq-<version>-x64.exe` — nsis installer

## Code signing

Not yet wired up. To sign Windows builds, set `CSC_LINK` and `CSC_KEY_PASSWORD` env vars per electron-builder docs.
Linux AppImages are not commonly signed; AppImageHub will SHA-256 manifest them on upload.
