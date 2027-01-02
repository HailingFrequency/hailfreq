# Security checks

Use a clean, trusted Linux x86-64 checkout with Node 22, npm, Python 3.12 (including pip and venv), Git, OpenSSL, libseccomp, Docker Compose v2 (configuration only), curl, jq and GNU tar/coreutils. The commands below start in the repository root. Never run code from an unreviewed PR on a machine that holds production credentials.

## Required CI

[CI](../../.github/workflows/ci.yml) keeps the `lint` and `test` names required on `master`. There are no new branch rules to configure. Both jobs use read-only repository access. Dependabot and the separate Snyk integration continue to run independently.

- `lint`: TypeScript, Gitleaks (redacted current files, not history), zizmor (offline Actions rules) and Bandit (high severity Python findings and scan errors).
- `test`: release and security workflow policy, desktop unit tests including community property tests, voice authorization, bridge configuration, LAN restrictions and registration with a disposable Synapse instance. Use test accounts only. No live server address, app credentials or microphone are needed.

```bash
set -e
python3 -m venv ../hf-ci-venv
source ../hf-ci-venv/bin/activate
python -m pip install -r scripts/security/requirements.txt
npm --prefix client ci --ignore-scripts
npm --prefix client run lint
bash scripts/security/scan.sh fast
node --test client/scripts/release-policy.test.cjs client/scripts/security-policy.test.cjs
bash scripts/security/regressions.sh
npm --prefix client run test:unit
```

## Weekly and manual review

Run [Security review](../../.github/workflows/security.yml) from Actions on `master` or use the commands below. It also runs Tuesdays at 08:23 UTC. Jobs run independently. A failed job needs review but does not block a PR. A failed download, an incomplete scan or an unavailable service is not a clean result.

```bash
bash scripts/security/scan.sh semgrep
bash scripts/security/scan.sh checkov
bash scripts/security/scan.sh osv
bash scripts/security/scan.sh trivy
bash scripts/security/scan.sh trivy-image
bash scripts/security/scan.sh scorecard
```

`scan.sh` copies the Git index into a temporary directory. Stage files you want scanned first. This excludes untracked files and unstaged edits. Tests run on the working tree instead. Run the scanners individually to reproduce failures. They use temporary Python environments with pinned tool versions (transitive dependencies resolve at install time) and checksum-verified native releases. Network access is needed for packages, scanner downloads and advisory data. OSV receives public package identifiers and versions. No Intercept account or scanner API key is required.

- Semgrep enforces [local rules](semgrep.yml) for renderer isolation and TLS verification. Checkov checks GitHub Actions and Dockerfiles. Neither is a general penetration test.
- OSV checks both npm lockfiles and the Python test requirements. It does not resolve every transitive Python dependency. Trivy checks the source tree for high and critical dependency and configuration findings.
- `trivy-image` checks the pinned Node Alpine toolchain remotely, without building, running or publishing an image. Its findings describe the builder, not the final or deployed service. Trivy exits 10 on high or critical findings. Review build-time exposure separately from runtime exposure.
- OpenSSF Scorecard reports six file-based checks. Low scores are advisory; a missing or unevaluated check fails the job. This does not inspect GitHub branch protection or release signatures.

## Local voice authorizer release check

Run this only in a trusted, clean checkout with Docker. The final stage uses Alpine, the Node binary and production dependencies. It does not copy the compiler or npm. Keep the Node and Alpine image digests updated together and verify their musl compatibility. Rebuild without cache to pick up newer Alpine packages. The temporary tests run with networking disabled except for loopback.

```bash
set -eu
umask 077
review=$(mktemp -d)
git archive "$(git write-tree)" server/livekit-auth | tar -xC "$review"
docker build --no-cache --iidfile "$review/id" "$review/server/livekit-auth"
image=$(cat "$review/id")
bash scripts/security/test-runtime.sh "$image"
docker save -o "$review/runtime.tar" "$image"
bash scripts/security/scan.sh trivy-runtime "$review/runtime.tar"
```

The local runtime check does not replace the weekly builder scan. Review the results before publishing. Remove the temporary review directory and local image when you no longer need them.

If a check fails, inspect the job log. Do not post credentials or sensitive evidence to a public issue. Use the [private reporting process](../../SECURITY.md). Keep fixes in separate reviewed PRs. Merging no longer publishes an authorizer or moves `latest`.

## Matched runtime gate

The [server pipeline](../../server/bridge/RELEASE.md#release-workflow) builds the bridge and authorizer at one revision and version. It uses the checksum-verified Trivy binary from `scan.sh install-trivy` and a fresh isolated database for both OCI layouts. Missing OS or language coverage, stale data (over 72 hours), scan errors, changed identities and any High or Critical finding, including unfixed findings, block promotion. Review lower severities and unknowns in `verified.json`. This is separate from the scheduled toolchain scan. The scheduled OSV check includes both bridge lockfiles. The protected `test` job runs the offline release and gate tests; the heavier image builds are separate read-only checks. No workflow edits branch protection. A draft is not a deployment.
