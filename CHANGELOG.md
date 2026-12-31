# Changelog

The desktop and server kit have separate release schedules. [Choose the right server setup](server/README.md#which-server-do-i-need) before installing the [standalone kit](server/README.md#download-and-verify).

## Unreleased

### Desktop v0.4.0-alpha.3 candidate

The [alpha source](https://github.com/HailingFrequency/hailfreq/tree/v0.4.0-alpha.3) is tagged. Its downloads aren't public yet. Follow the [first call checklist](docs/ALPHA.md) if you have a test build.

- Preview the lowercase login ID and display name before requesting an account. Previously issued IDs and saved requests are unchanged.
- [Preview channel listings](docs/community/README.md#welcome-members-without-a-five-room-limit) as a newcomer or a role, draft eligible channels in one category, and review before publishing. A community invitation can lead to more than five channels without sending a batch of room invitations.
- See joined, pending and unconfirmed invitations separately. A cooldown shows the time remaining. Stopping and restarting an invitation batch respects the server's retry time, even if the original request returns late.
- Under **Role assignments**, identify members without a channel role and review which rooms a proposed change would affect. Starter labels still confer no private access.
- The owner's idle Lounge can prepare encrypted voice on a verified new join. Voice errors distinguish pending invitations, membership, access policy, encryption and connection problems. Manual setup remains available.
- Fixed a volume problem when a higher-priority call disconnected mid-sentence. The other calls now recover without waiting for someone else to speak.
- If the client can't apply a new encryption key, it leaves the affected call instead of continuing with the old key.

### Desktop v0.4.0-alpha.2 candidate

- [Voice & Audio](docs/ALPHA.md#set-up-voice) adds hold, toggle, voice activation and open mic to the Lounge. Set a default shortcut, override a room, or enable background shortcuts for this session. New Talk rooms start muted. First-run setup now saves the selected mode and key.
- Test the processed microphone locally, compare Standard with Enhanced (RNNoise), and set echo cancellation and automatic gain separately. Ship radio keeps its own radio shortcuts.

- New managed voice rooms prepare encryption when created. Existing rooms and people joining later still have separate setup checks. A transmission meter now distinguishes microphone signal from outgoing packet activity.
- Resize the Lounge, respond to private message requests and return to an existing session from the tray. Customize the client in [Theme Studio](docs/community/themes/README.md). Saved red palette preferences carry over as Carbon red.
- On the matching bridge, [set up a community](docs/community/README.md), review membership changes, and choose which eligible channels appear in the sidebar. Check the [server compatibility and recovery instructions](server/bridge/README.md) before using the new role format. The original server kit does not include these controls.

### Lounge and community management

The June Lounge work is part of the desktop preview, not a separate desktop download.

- Read and search loaded messages in a text room while staying on a voice call. Choose **Talk** for your microphone destination and **Listen** for other rooms. A new Talk selection starts muted.
- Set up a shared General area, invite people to specific rooms and refresh voice access after they join. [First login and invitations](client/radio/matrix/README.md#first-login-in-the-lounge)
- Choose audio devices, test your sound, configure Star Citizen log monitoring and change a local account password in the app.
- On a matching development server, review account requests and community invitations, assign roles and manage channel permissions. Owners can preview supported roles and channels from a Discord server template before creating private rooms. The import does not move accounts or message history. [Server requirements](server/bridge/README.md)

### Operations and ship radio

- Schedule an operation, collect availability, offer a ship from a personal hangar and assign crew to seats. Save a fleet layout to reuse at the next event.
- Give each crew a separate encrypted intercom and choose who can hear orders. Check the assignment and join muted before enabling the microphone. [Try a small operation](client/radio/matrix/README.md#try-a-small-operation)
- Set separate push-to-talk shortcuts for crew and orders, adjust the mix and enable an optional radio overlay. The desktop can restore an encrypted session after restart. Rejoining a station is still an explicit step.
- Try the [Linux radio test bench](client/radio/README.md) with synthetic audio or an optional phone station. This experiment runs separately from the desktop app.

### Server and development changes

- The development [authorization service](server/livekit-auth/README.md) checks membership and permissions when issuing voice access and periodically rechecks active sessions. Removal is not instantaneous. Ship radio requires the matching development client and service.
- The kit's [source Compose file](server/compose.yml) specifies LiveKit `v1.12.0`. The separate [experimental bridge](server/bridge/compose.yaml) specifies `v1.14.1`. The published kit still specifies `v1.7`. The desktop source updates the Matrix SDK, React, Electron tooling and test dependencies. These changes don't update existing installations.
- Added tests for invitations, imports, registration and permissions, plus [packaged desktop checks](client/radio/packaged/README.md) for login, restart and encrypted voice. Pull requests to `master` run type checks and unit tests.
- Added build provenance steps to the desktop release workflow. Check the assets for the specific release you're installing; this change does not sign older installers.

[Changes since the desktop alpha tag](https://github.com/HailingFrequency/hailfreq/compare/v0.4.0-alpha.3...master) · [Changes since the standalone server kit](https://github.com/HailingFrequency/hailfreq/compare/1a64dbd3a1681ab09b738daf03ba2a546e0a165f...master)

## Release history

These entries describe each version at the time it shipped. For setup, choose the [desktop guide](docs/GETTING_STARTED.md) or the [server guide](server/README.md). Earlier notes use the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format and [semantic versioning](https://semver.org/spec/v2.0.0.html).

## [Server kit: multi-file archive] - 2026-05-30

The kit fixes a startup problem with LiveKit and coturn credentials (C2). If you use the single-file kit, read the [update and rollback guide](server/docs/update.md) before replacing any files.

### Packaging and a missing file

The kit switched from inline Compose configuration to files mounted from the installation directory for compatibility with `podman-compose`. The archive includes `compose.yml`, service scripts and templates, but **omits the required `Caddyfile`**. [Supply and validate it](server/docs/deployment.md#supply-the-missing-caddyfile) before starting the kit.

- `bootstrap` now stays running + healthy and dependents use `service_healthy` (podman rejects `service_completed_successfully` on an Exited one-shot).
- Generated secrets are `chmod 644` (coturn runs as `nobody`, synapse as uid 991 — couldn't read 600).
- The synapse entrypoint chowns `/data` to uid 991 on first start (fresh rootless volumes are root-owned → `signing.key` write failed). Replaces the old `setup.sh` chown step.
- The original changelog reported a local `podman-compose` test of the backend services. That test did not establish that the published archive included everything needed for HTTPS.

### Security — server kit

- **C2 (CRITICAL) — livekit & coturn started with empty secrets.** Their inline configs referenced `${LIVEKIT_API_KEY}` / `${TURN_SHARED_SECRET}`, which Compose interpolated from the *host env* — but those secrets live in the bootstrap-generated `hailfreq-secrets` volume, so on a fresh deploy they rendered empty (LiveKit signed against an empty key → all voice tokens rejected; coturn accepted any TURN credential). Both services now have a `sed`-based entrypoint that renders their config from `/run/secrets/` at start (mirroring Synapse); the secret vars are placeholder tokens so Compose leaves them untouched.
- **H5 and L3 — proxy restrictions.** The original notes describe blocking the Synapse admin and federation endpoints. The proxy configuration is not in the archive. The [example configuration](server/docs/deployment.md#supply-the-missing-caddyfile) leaves those endpoints off the public routes.
- **L2 — coturn `verbose` removed** (it logged per-session peer/client IPs — call metadata at odds with the privacy model).
- **livekit-auth image hardened** (`docker.io/hailfreq/lk-auth:latest`): per-IP rate limiting on `/token` (20/min) and `/kick` (10/min), configurable CORS (`LK_AUTH_CORS_ORIGIN`), JWT TTL 6h → 1h, and Matrix-user-ID validation on `/kick`.

### Docs

- Firewall table documents that `tcp/7880` must stay closed (LiveKit signaling is reached only via Caddy on 443).
- Integration-test docs note the Synapse shared secret must be a throwaway, never a production secret.

[Server kit: multi-file archive]: https://github.com/HailingFrequency/hailfreq/tree/1a64dbd3a1681ab09b738daf03ba2a546e0a165f/server

## [Server kit: single-file deployment] - 2026-05-29

Turnkey single-file server kit. Operator now downloads one `compose.yml` and creates a 4-line `.env` to deploy the full stack — no `git clone`, no `setup.sh`, no template files. Secrets auto-generate on first run into a managed Docker volume.

### Server kit — single-file model

- **All service configs inlined into `compose.yml`** via Compose v2 `configs:` blocks. The Caddyfile, livekit.yaml, turnserver.conf, synapse/homeserver.yaml, synapse/log.config, postgres init-db.sh no longer exist as separate template files. Compose substitutes `${VAR}` at parse time, so the rendered configs are operator-specific without per-deployment files.
- **`bootstrap` container** runs once on first start, generates 7 cryptographic secrets (postgres password, Synapse macaroon/registration/form, LiveKit API key/secret, TURN shared secret) into a `hailfreq-secrets` Docker volume. Subsequent runs detect the `.bootstrap-complete` sentinel and exit immediately.
- **Synapse custom inline entrypoint** reads the 5 Synapse-relevant secrets from `/run/secrets/`, runs `envsubst` over the inline homeserver.yaml template, then exec's the original `/start.py`. Installs `gettext-base` on demand (matrixdotorg/synapse ships without it).
- **Postgres** uses standard `POSTGRES_PASSWORD_FILE` env convention pointing at the secrets volume — no custom entrypoint needed.
- **livekit-auth** now reads `LIVEKIT_API_KEY` + `LIVEKIT_API_SECRET` from `/run/secrets/livekit_api_*` files with env-var fallback for backwards compat. New image published.
- **Caddy, livekit, coturn** consume their inline configs directly via the `configs:` mount mechanism — no entrypoint changes needed.

### Server kit — registry distribution

- **livekit-auth published to Docker Hub** as `docker.io/hailfreq/lk-auth:latest` alongside the GHCR `ghcr.io/hailingfrequency/livekit-auth:latest`. Both registries receive the same image (identical config SHA) on every push.
- **`compose.yml` defaults the livekit-auth image to Docker Hub** (`docker.io/hailfreq/lk-auth:latest`). Override via `LIVEKIT_AUTH_IMAGE` env var to use GHCR or a local build.
- This release attached `compose.yml` as a single file. The multi-file archive superseded that format.

### Server kit — removed (replaced by inline configs)

- `server/Caddyfile.template`, `server/livekit/livekit.yaml.template`, `server/coturn/turnserver.conf.template`, `server/synapse/homeserver.yaml.template`, `server/synapse/log.config`, `server/synapse/init-db.sh`, `server/synapse/oidc-citizenid.yaml.snippet`
- `server/scripts/setup.sh`, `server/scripts/generate-secrets.sh`
- `server/.env.example`
- Empty `server/livekit/`, `server/coturn/`, `server/synapse/` directories

`server/scripts/healthcheck.sh` and `server/scripts/create-admin.sh` remain (they still serve operators on a running deployment).

### Server kit — docs

- `server/README.md` rewritten for the single-file deploy model
- `server/docs/deployment.md` updated for download-compose flow
- `server/docs/update.md` updated for `docker compose pull && up -d`
- `server/docs/backup.md` adds the `hailfreq-secrets` volume to the backup table
- `server/docs/troubleshooting.md` + `server/docs/citizenid-setup.md` updated to reference the inline model

### Migration

The single-file kit targeted fresh installations. It did not provide an automatic migration from v0.2.

### Known limitations of the single-file kit

- CitizenID OIDC is currently a literal `oidc_providers: []` in the inline template. Operators who need OIDC can override via `compose.override.yml`. A future kit release will reintroduce conditional OIDC inline.
- Bootstrap generates secrets ONCE. To rotate, an operator must delete `hailfreq-secrets` and `synapse_data` volumes (the macaroon secret derives session keys).
- Smoke-tested via dry-run + partial bring-up on the dev machine; full end-to-end happens on a fresh VPS deploy.

[Server kit: single-file deployment]: https://github.com/HailingFrequency/hailfreq/tree/9494b8e93c847075f44c40039039431ffdd2498f/server

## [Desktop: security hardening] - 2026-05-30

Security-hardening release. Remediates the findings from an internal multi-agent security review (complementing Intercept + Snyk). The headline fix is **C1**, a voice-E2EE bypass.

### Security — client

- **C1 (CRITICAL) — SFrame voice-key authorization.** The SFrame media-key *receive* path trusted any room member's key event, so a PL-0 member could publish an attacker-chosen key that every client would adopt — defeating voice end-to-end encryption. The receive path now ignores key events from senders below PL 50 (matching the rotation gate), skips Megolm decryption-failure events, and refuses to join a net rather than silently downgrading to unencrypted voice.
- **Electron hardening:** `sandbox: true` re-enabled (preload rebuilt as CJS) + `@electron/fuses` (RunAsNode off, cookie encryption on, NODE_OPTIONS/inspect off, asar-only); a production Content-Security-Policy; `shell.openExternal` scheme validation; UUID validation on the token IPC (path-traversal fix); `will-navigate` restricted to the app bundle.
- **No test backdoor in prod:** `HAILFREQ_TEST` is compiled out of production builds (it had exposed `window.__matrixHandle`/`__voiceEngine`).
- **Recovery key:** `restoreFromRecoveryKey` selects the validating SSSS key instead of blindly the first.
- **Input hardening:** parsed Game.log fields clamped; log-line length capped; `rsiVerified` documented + de-claimed in the UI as self-reported (not server-verified).

### Dependencies

- **matrix-js-sdk 35 → 38.4.0**, **tar pinned to ^7.5.11** (resolves 6 HIGH path-traversal CVEs), pytest/requests test deps bumped. `npm audit` production-clean.

### Build

- Fixed a packaging bug where the CJS empty-stub leaked into the ESM main bundle (`ReferenceError: module is not defined`) — the app now launches with `sandbox: true`.

[Desktop: security hardening]: https://github.com/HailingFrequency/hailfreq/tree/457d89790674360c728434d732ea319d37931d09/client

## [0.2.0] - 2026-05-29

First polish pass after initial deployment. Closes the gaps that prevented a fresh tester from getting end-to-end in a net without finding a second person.

### Client

- **AutoDiscovery** via matrix-js-sdk's `findClientConfig` — clients now consult `.well-known/matrix/client` before connecting (the server-side `/_matrix` proxy at apex stays as defense-in-depth)
- **Admin button** reappears immediately when a user creates a net that promotes them to admin (was: only after app restart)
- **Recovery Key "Copy to Clipboard"** shows "Copied ✓" confirmation for 2 seconds + a success-variant button style, so the user knows the copy landed
- Removed the `localhost:8080` dev default from the initial server list (was a leftover from dev that confused first-run users)
- **Mic input RMS level meter** on each monitored NetRow next to the In control — confirms the mic is being captured before speaking into silence
- **Visible "🔴 LIVE" indicator** with rose-pulse on the NetRow when actively transmitting + rose-border row accent so the PTT key detection is unambiguous
- **Per-net self-monitor toggle** ("Hear yourself when transmitting") — routes mic locally via Web Audio so a single user can verify the full mic→encode→publish→play loop without a second tester
- **First-run audio setup wizard** — 3-step flow (input device + mic level + output device + test tone + PTT mode + key capture) that runs on first sign-in and persists `audioSetupComplete` so it doesn't reappear
- Cleaned up redundant `vite.config.ts` aliases and `src/main/_stubs/` after the npm stub-package approach (in `stubs/empty-package`) proved sufficient for the mock-aws-s3 issue

### Server kit

- `healthcheck.sh` and `create-admin.sh` now dispatch between `docker compose` and `podman compose` automatically — rootless podman supported out of the box, including handling podman's different `ps --format json` shape and lack of a `Health` field (parsed from the `Status` string instead)
- `setup.sh` auto-applies the `podman unshare chown -R 991:991` fix to the synapse_data volume when rootless podman is detected — no manual intervention needed on first run anymore
- New `server/docs/pasta-networking.md` documents the switch to pasta as the default rootless network backend, what it does and does not fix, and the honest limitations around source-IP preservation through port-publishing in rootless podman

### Deployment milestone

The first public Hailfreq server ran this version when it launched.

[0.2.0]: https://github.com/HailingFrequency/hailfreq/releases/tag/v0.2.0

## [0.1.0] - 2026-05-29

First public release. Ships the complete planned feature set for v1.5 from the Hailfreq design spec.

### Added — Server kit (Plan 1)
- Docker Compose stack: Synapse + LiveKit + coturn + Caddy + livekit-auth
- `livekit-auth` service mints LiveKit JWTs against Synapse `whoami` + room membership, exposes `/token` and `/kick` (admin) endpoints
- Federation disabled by default (island server posture)

### Added — Client foundation (Plan 2)
- Electron + React + TypeScript desktop app
- First-run server URL configuration
- Login via CitizenID OIDC or local Synapse accounts
- Full Matrix end-to-end encryption setup: cross-signing + key backup + Recovery Key
- SAS device verification (emoji)
- Auto-resume on relaunch via `safeStorage`

### Added — Multi-server sidebar (Plan 3)
- Multi-server sidebar for joining several communities at once
- Per-server encryption isolation (each server has its own Recovery Key)
- In-app unread badges from inactive servers
- Per-server logout flow

### Added — Voice engine (Plan 4)
- Multi-net simultaneous voice monitor (LiveKit-backed) with SFrame E2EE
- Three PTT modes per net: tap-to-toggle, press-and-hold, voice activation
- Priority ducking (configurable per-net priority levels)
- Active SFrame key rotation on net-level kicks (forward secrecy)
- Per-net volume controls

### Added — Admin / squad-leader board (Plan 5)
- Three-pane layout: nets, roster, detail
- Create / rename / recolor / delete nets
- Invite + remove members; promote to squad leader / demote
- Disconnect operators from voice; ban accounts from the server
- Full roster view across all visible nets with online-status indicators and RSI-verified badges
- Net properties editor (priority, color, name)

### Added — Polish bundle (Plan 6)
- Radio chirps on PTT (built-in tones + custom files from `userData/chirps/`)
- QR code device verification (alongside SAS emoji)
- Drag-to-reorder server sidebar
- System tray with minimize-to-tray
- OS-level desktop notifications (per-server toggle)

### Added — Star Citizen integration (Plan 7)
- Auto-create ship-nets when you board your ship as pilot via Game.log
- Detect crew boarding your ship; one-click invite with CitizenID-verified RSI handle lookup
- Auto-close ship-net on ship destruction
- Per-server settings for log path + allowlist + auto-close

### Added — Focused-app PTT (Plan 8a)
- OS-level focus gate on the global PTT key; passes through to chat/browser/terminal when the game isn't focused
- Cross-platform via `active-win` (Windows + Linux X11)
- Wayland fail-open (no portable focused-window API on Wayland) with visible warning
- Allowlist editor with case-insensitive substring matching + whitespace normalization

### Added — Screen sharing (Plan 8b)
- Share a screen or window to one net at a time, SFrame E2EE same as voice
- Optional system audio capture
- Source picker modal with thumbnails (screens + windows)
- Receiver pane with track attach/detach + Esc/click-outside to close
- Persistent "Sharing to <net>" status bar across Home
- Per-net 📺 indicator for active remote shares

### Added — Net Bridges (Plan 8c)
- Cross-server audio relay between two nets you're a member of
- Three modes: smart (VAD-driven, default), always-on, ptt-relay
- Bidirectional support with separate forward + reverse runners per bridge
- Bridge-active chirp on operator's local output + `(via <bridge name>)` identity suffix in target net
- Bridges admin tab with status indicators + Enable/Disable/Edit/Delete
- Bridge editor wizard with server + net pickers + mode + smart threshold slider
- Per-net 🌉 indicator for nets that are part of active bridges

### Known limitations
- macOS not supported
- Wayland focused-app PTT fails open
- Windows installers are unsigned (SmartScreen warns)
- Star Citizen destruction parser is best-effort, regex unverified against real crash logs
- Net bridges have no auto-failover, no sequence-number dedup, no cross-machine config sync
- Screen sharing system audio is entire-screen-only (Chromium limitation)
- Bridge chirp plays on operator's local output, not injected into the relayed audio

### Security

The full threat model is documented in [`docs/superpowers/specs/2026-05-26-hailfreq-design.md`](docs/superpowers/specs/2026-05-26-hailfreq-design.md), §3. See [`SECURITY.md`](SECURITY.md) for the private vulnerability disclosure channel.

[0.1.0]: https://github.com/HailingFrequency/hailfreq/releases/tag/v0.1.0
