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

## Generated input tests

`npm run test:unit` includes fast-check properties for Discord layout permissions, invitation parsing, registration responses and channel rules. The tests generate only synthetic inputs and stub registration requests. Run the focused suite with `npm run test:unit -- community.fuzz.test.ts`. To replay a failure, set `HF_FUZZ_SEED` to the reported seed and rerun the failing test. The separate Synapse lab (`radio/matrix/layout.py`) also checks generated registration text and role combinations.

## Verifying build provenance

The GitHub `release-client.yml` workflow produces a signed SLSA provenance bundle beside each AppImage and Windows installer. A manual build on `master` creates workflow artifacts, not a tagged release. Before running a downloaded binary, use GitHub CLI to check its bundle against the expected repository, workflow, ref and independently reviewed commit. For example, in Bash set `file` to the binary path, `ref` to `refs/heads/master` for a manual build or the expected full tag ref for a release, and `commit` to the full commit SHA:

```bash
gh attestation verify "${file:?}" --bundle "$file.intoto.jsonl" \
  --repo HailingFrequency/hailfreq \
  --signer-workflow HailingFrequency/hailfreq/.github/workflows/release-client.yml \
  --source-ref "${ref:?}" --source-digest "${commit:?}" --deny-self-hosted-runners
```

This verifies the exact bytes named in the attestation. It does not sign repackaged ZIPs, authenticate earlier releases without bundles, or replace Windows Authenticode. A successful check is not a reason to override an operating-system warning.
