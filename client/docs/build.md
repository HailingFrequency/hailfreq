# Building the desktop client

Use Node.js 22.x (at least 22.12.0) and npm. Build on Linux x64 for the AppImage or Windows x64 for the NSIS installer, as in the [release workflow](../../.github/workflows/release-client.yml). Use a fresh install for each target and leave `HAILFREQ_TEST` unset.

From the repository root:

```sh
cd client
npm ci --ignore-scripts
npm run build
```

If you just ran the [desktop checks](../README.md#run-the-desktop-checks), run only `npm run build` from `client/`. TypeScript runs first, then [Vite](../vite.config.ts) writes the renderer to `dist/` and the main process and preload to `dist-electron/`. TypeScript can also leave generated `.js` files under `src/`. Edit the TypeScript sources, not those copies.

## Package one target

Run the command for your platform from `client/` **after** the build. The packaging scripts use the existing bundles.

**Linux:** In a fresh, disposable install, run `CI=true node scripts/prepare-appimage.cjs` once before `npm run dist:linux`, as in the release workflow. This [preparation step](../scripts/prepare-appimage.cjs) checks and edits the installed builder templates to use the [sandboxed launcher](../scripts/AppRun). Stop if the checksums differ. The upstream launcher can silently disable sandboxing.

| Platform | Command | Output |
| --- | --- | --- |
| Linux x64 | `npm run dist:linux` | `release/Hailfreq-<version>-x86_64.AppImage` |
| [Windows x64](windows-build.md) | `npm run dist:windows` | `release/Hailfreq-<version>-x64.exe` |

Both scripts run [prepare-native.mjs](../scripts/prepare-native.mjs) for the target and skip electron-builder's native dependency rebuild. On Linux the script makes `X11KeyServer` executable. Packaging may download Electron and build tools.

The [afterPack hook](../scripts/afterPack.cjs) sets Electron's security fuses before the installer or AppImage is assembled.

Both commands disable electron-builder publication. The filename uses the version in [package.json](../package.json). For `v0.4.0-alpha.3`, the source tag is public, but the AppImage, NSIS installer, matching `.intoto.jsonl` bundles and `SHA256SUMS.txt` are in an unpublished draft. Local packaging does not produce GitHub attestations.

## Generated input tests

`npm run test:unit` includes [fast-check tests](../tests/unit/community.fuzz.test.ts) for Discord permissions, invitations, registration replies and channel rules. They generate inputs locally and stub registration requests. Run them alone with `npm run test:unit -- community.fuzz.test.ts`. To replay a failure, set `HF_FUZZ_SEED` to the reported seed and rerun the failing test.

The separate [Synapse lab](../radio/matrix/layout.py) checks generated registration text and role combinations.

## Verifying build provenance

The [release workflow](../../.github/workflows/release-client.yml) pairs each binary with a signed SLSA provenance bundle. A manual run uploads the binaries and bundles as workflow artifacts without creating a release, even if you select a tag. A pushed desktop tag must exactly match `v` plus the client version, including any numbered `alpha`, `beta` or `rc` suffix. The workflow creates a **draft**, with SHA-256 checksums. Preview drafts are marked as pre-releases, not latest. It does not update an existing release. Review the files, attestations, native test results and release notes before publishing separately. Desktop tags do not publish the server image or attach Compose.

Run `node --test client/scripts/release-policy.test.cjs` from a full checkout after installing client dependencies to check the trigger rules, version policy and Windows metadata handling.

For a download with a matching `.intoto.jsonl` bundle, save both files together. In Bash, set `file` to the binary path, `ref` to the full source ref (for example, `refs/tags/v0.4.0-alpha.3` or `refs/heads/master` for a manual run on `master`), and `commit` to the full SHA you independently reviewed. Verify with GitHub CLI before running the binary:

```bash
gh attestation verify "${file:?}" --bundle "$file.intoto.jsonl" \
  --repo HailingFrequency/hailfreq \
  --signer-workflow HailingFrequency/hailfreq/.github/workflows/release-client.yml \
  --source-ref "${ref:?}" --source-digest "${commit:?}" --deny-self-hosted-runners
```

This checks the exact bytes named in the attestation. It doesn't cover repackaged ZIPs or earlier downloads without bundles, and it doesn't replace Windows Authenticode. Don't bypass operating system warnings.
