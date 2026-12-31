# Building the Windows installer

Use Windows x64 with Node.js 22.x (at least 22.12.0) and npm. From the repository root in PowerShell or Command Prompt, with `HAILFREQ_TEST` unset:

```powershell
cd client
npm ci --ignore-scripts
npm run build
npm run dist:windows
```

Look for `release\Hailfreq-<version>-x64.exe`. The NSIS installer defaults to a per-user install and lets you choose the installation directory. The [packaging settings](../electron-builder.yml) control the filename and installer options.

After packaging, the build checks the x64 application and installer version resources against `package.json`. The file version includes the preview suffix. Windows can also display numeric version fields without that suffix. A stale executable or installer fails the build; renaming the file is not a fix. For a standalone test, keep the entire `release\win-unpacked` folder and start `Hailfreq.exe` inside it.

The `v0.4.0-alpha.3` source tag is public, but the workflow’s `Hailfreq-0.4.0-alpha.3-x64.exe` installer is in an unpublished draft. The workflow does not publish a portable ZIP. If an organizer separately supplied a previous build as a Windows folder ZIP, extract the whole folder before launching `Hailfreq.exe`; don’t run the executable alone.

## If the Windows helper download fails

[prepare-native.mjs](../scripts/prepare-native.mjs) downloads the `active-win` 8.2.0 binding. If you already have `napi-6-win32-unknown-x64.tar.gz` from that release, set `HAILFREQ_ACTIVE_WIN_ARCHIVE` to its local path and retry `npm run dist:windows`. The script verifies the SHA-256 hashes of both the archive and the extracted binding. Stop on a mismatch. Other packaging steps may still need network access.

## Testing and signing

The [release workflow](../../.github/workflows/release-client.yml) uses a native Windows runner. Cross-building from Linux with Wine is best effort. Check installation and launch on Windows before reporting them as tested.

You don't need signing credentials to contribute. Keep certificates and passwords out of the checkout, shell history and logs. [Build provenance](build.md#verifying-build-provenance) and Windows code signing are separate checks.
