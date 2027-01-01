# Matched bridge releases (Linux/amd64, local preview)

The release unit is one versioned Compose file for one community. It selects two Hailing Frequency images from the same source revision: `hailfreq/bridge` (bootstrap and the Synapse service) and `hailfreq/lk-auth`. It also pins PostgreSQL, LiveKit and the internal Caddy gateway. The gateway rules and the first-install SQL travel inside the Compose file. No host Python files, local builds, npm or Git checkout are required on the server. Keep the administrator's `.env`, TLS proxy, credentials and persistent volumes separate from the release.

This is a packaging preview, not a published server release. The [development Compose file](compose.yaml) still mounts source for local editing. Never layer it over a release: those mounts hide the code in the image. This does not upgrade the standalone server kit, a cluster or a custom edge installation.

## What the administrator selects

Use a recent Docker Compose plugin supporting inline `configs.content` (v2.23.1 or later). For a new test instance, copy the supplied `example.env` to `.env` only if no file exists. Set a unique `COMPOSE_PROJECT_NAME`, the permanent Matrix identity, existing dedicated proxy network, verified proxy address and media addresses as in [First start](README.md#first-start). Leave registration disabled until you have a working homeserver administrator. Preserve the project's name and volume names across upgrades. Check for environment overrides in the shell.

The one version selector in `.env` is `COMPOSE_FILE=compose-<version>.yaml`. Keep each release file intact. The registry edition pins both application images by digest, even if a tag changes later. Do not edit two image pins by hand or switch to `latest`.

For a **registry** edition, verify the trusted release checksums, place the selected file alongside the previous one and check the plan with `docker compose config --images`. With the intended file selected, prefetch with `docker compose pull`. Stop if any image is unavailable. For a local **offline pair**, import and verify the two exact lab tags instead. They use `pull_policy: never`; the three pinned third-party images must already be present or separately pulled. A lab archive is not a production release.

Keep ingress closed during maintenance. For upgrades, drain calls, stop the old stack using its own file, take a complete encrypted cold backup and rehearse a matched restore **before** starting the new version. Use `docker compose up -d --no-build --pull never --wait --wait-timeout 180` with the selected file. Confirm bootstrap exited zero and the five services are healthy. Check [routing and access](README.md#routing), owner and member sessions, both allowed and denied channels, registration policy and voice before reopening. Pull and restart do **not** create backups, fence traffic, confirm schema compatibility or provide automatic rollback.

For the first transition from source mounts, compare both rendered models offline. Retain exact volume names and any external-volume declarations; a missing production volume is a stop condition. Do not reuse custom overrides that mount `/init.py`, `/opt/hail` or old gateway and SQL files. Do not initialize a second community, run a new owner setup, or run `down -v`. Custom deployments need a separately reviewed one-time migration. After a schema or role-format change, switching `COMPOSE_FILE` back alone is unsafe. Follow [matched recovery](README.md#compatibility-and-recovery--read-before-upgrading).

## Release workflow

[Matched server release](../../.github/workflows/publish-livekit-auth.yml) replaces the automatic voice-only publisher. Pull requests and merges affecting the server paths, weekly runs and default manual runs have no publication step. The existing standalone kit and desktop release have their own workflows. Neither a desktop nor a kit tag publishes the pair. Existing `latest` references are not moved.

For a local rehearsal, start at the root of a clean trusted checkout on Linux/amd64 with Git, Python 3.12, PyYAML, Docker Compose, an OCI-capable Buildx builder, skopeo, curl, tar and sha256sum. Use a disposable host. This downloads a scanner and database and runs an ephemeral registry on loopback, not Docker Hub login or public publication.

```bash
set -euo pipefail
export RUNNER_TEMP=$(mktemp -d)
bash scripts/security/scan.sh install-trivy
export PATH="$RUNNER_TEMP/hf-tools:$PATH"
args=("$RUNNER_TEMP/pair" 0.0.0-rc.1 "$(git rev-parse HEAD)")
for stage in build verify check rehearse; do
  python3 -B server/bridge/pipeline.py "$stage" "${args[@]}"
done
(cd "$RUNNER_TEMP/lab-kit" && sha256sum --strict -c SHA256SUMS)
```

The lab kit is evidence only: its references expire with the registry. Do not deploy it. Keep the evidence as needed, then remove only this temporary directory. The verified pair contains the two OCI layouts, CycloneDX inventories and a report binding manifest, config, layer identities, scanner database date and findings to this revision and version. This checks packaging and runtime contracts, not a production migration.

Before authorizing a real release:

An isolated job checks for a matching release before promotion and the draft job repeats that check. GitHub requires push access to list drafts, so the first check has `contents: write` but only requests release metadata: no checkout, registry login or repository writes. The registry job keeps `contents: read`. The tag check compares full refs: a release candidate or a longer patch number does not reserve the stable version.

1. Require review for the `server-release` GitHub environment, restrict deployments to protected `master`, and scope `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` to that environment and these image repositories. Configure GitHub Packages write access and verify repository visibility. Reserve immutable version tags and a single publisher. Set `SERVER_RELEASE_ENABLED=true` **only in the protected environment**, never as a repository default. An environment name alone does not enforce review. No job configures these settings.
2. Review corresponding-source and license obligations for Synapse and dependencies before registry publication. The included Git source archive covers this repository, not every upstream source. Review the remaining advisories and perform the migration and restore tests below. Wait for successful CI on the exact master commit. Run **Matched server release** on `master` with an unused `X.Y.Z` or numbered `-alpha.N`, `-beta.N` or `-rc.N`. The default is a dry run. Select **publish** only with release approval.
3. Review the actual run and digests before approving the environment. The job verifies the same-run archive against a SHA-256 from the test job, checks the current master CI run, then promotes without rebuilding. Publication makes version tags available immediately in `docker.io/hailfreq/{bridge,lk-auth}` and `ghcr.io/hailingfrequency/{bridge,livekit-auth}`. It does **not** wait for publication of the separate `server-v<version>` GitHub draft. Check digest readback, draft assets, checksums and source revision before a separate decision on publishing the draft. Never deploy from the test artifact.
4. Registry operations are not atomic. If any copy, draft creation or readback fails, stop and inspect all four references and any draft. Do not rely on a failed job having written nothing. Never overwrite a different digest or assume a rebuild produces identical bytes. Reuse the original tested artifact only while valid and with explicit approval; otherwise choose a fresh version. Repository tag immutability is needed against concurrent writers. Do not roll back by moving tags.

## Maintainer path

Use a clean source export of the release revision with Python 3.12+, PyYAML, Docker and Compose. Run `python3 -B test_release.py` in `server/bridge`. Build from this directory with a pinned `VERSION` and full `REVISION`:

```sh
set -eu
docker build --platform linux/amd64 \
  --build-arg VERSION="$VERSION" --build-arg REVISION="$REVISION" \
  -t "hailfreq/bridge:$VERSION" .
image=$(docker image inspect --format '{{.Id}}' "hailfreq/bridge:$VERSION")
python3 -B test_runtime.py "$image"
```

The allowlisted context contains seven Python files and two dependency locks. The release image uses Synapse 1.167.1 with PostgreSQL on pinned CPython 3.13 / Alpine 3.25, not the upstream all-extras image used for source development. Optional drivers, integrations and launchers are not interchangeable. This packaging targets the single-process bridge only. Do not deploy it over a custom Synapse installation.

The build needs the Alpine package repositories and PyPI during package acquisition. Python downloads are hash-locked for Linux/amd64 musl. A separate builder compiles psycopg2 against the system libpq and builds zope.interface, then installs from local wheels with networking disabled. The runtime does not ship pip, its bundled installer, compiler, gosu or libxml2. Keep Python package metadata for scanning. When refreshing the locks, resolve `matrix-synapse[postgres]==1.167.1` and PyYAML in the same CPython/musl environment, review the complete dependency and license delta, and record one SHA-256 per selected PyPI artifact. Review builder tooling separately. The signed Alpine repositories are live, not a snapshot: update exact APK pins deliberately if they expire. Never remove hash checks to make a rebuild pass.

The release Compose configuration runs the homeserver as 991:991 with no capabilities, no new privileges, a read-only root, a 256-process limit and 128 MiB of noexec temporary storage. Persistent state stays in `/data`. Only the offline, one-shot bootstrap overrides to root. It drops all capabilities and adds back CHOWN, DAC_OVERRIDE and FOWNER to initialize and verify private volumes. Test both fresh and existing data before changing these limits. Scan the actual final image (OS and Python packages), record the scanner database date and verify the runtime inventory with the command above; a base-only scan is not sufficient. Do not put account or deployment data into either image. Build or select the matching voice authorizer from the same revision and verify the actual image contents, provenance and runtime tests. A revision label alone is not provenance.

For local lab tags containing `-lab.`, run `python3 -B package_release.py --offline --version "$VERSION" --revision "$REVISION" --output "$NEW_DIRECTORY"`. For already released matching tags, omit `--offline` to pull and resolve both references from Docker Hub; `--registry 127.0.0.1:PORT` exercises a disposable local registry instead. Use a clean, trusted builder. The tool writes into a new directory only. It does not publish images, run a service or change live configuration. It deliberately does not use or modify the desktop tag workflow.

Before distribution: review upstream image findings and license obligations, supply the corresponding source, verify immutable digests and secure release provenance, and test the exact package in an isolated environment. Check a fresh install, a previous packaged version, a source-mounted transition, and restoration with the matching prior data. Keep the release files and previous rollback set available independently of the registry.
