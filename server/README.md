# Host a Hailing Frequency server

## Which server do I need?

Hailing Frequency versions the desktop and the server kit separately. **v0.4.0-alpha.3 is a desktop preview, not a new server kit.** If you're joining someone else's community, ask them which [desktop build](../README.md#downloads) to use. You don't need to install a server.

| What you want to run | Where to start |
| --- | --- |
| The **Lounge** with role-based channel discovery, or **Operations** with ship radio | Use the [v0.4.0-alpha.3 source](https://github.com/HailingFrequency/hailfreq/tree/v0.4.0-alpha.3) for the desktop, [experimental bridge](bridge/README.md) and [voice authorization service](livekit-auth/README.md). Follow the bridge guide in a separate installation behind your existing proxy. |
| Standalone Matrix and LiveKit services | Follow the [quick start](#quick-start) for the [standalone server kit](#download-and-verify). This archive is separate from the alpha bridge. |

The released kit alone doesn't provide the new directory or ship radio. On a fresh bridge, [enable the approval module](bridge/README.md#optional-account-requests-single-process-bridge-only) before setting up community roles and listings. Don't install the bridge over a running kit.

Already hosting? For a kit, start with [backups](docs/backup.md) and [updates](docs/update.md). For an existing bridge, read its [recovery requirements](bridge/README.md#compatibility-and-recovery--read-before-upgrading) first.

## Quick start

These steps cover the **standalone server kit** on a Linux host. Ignore the single-file instructions inside the archive. The archive also omits a required `Caddyfile`. [Create and validate it](docs/deployment.md#supply-the-missing-caddyfile) before starting Compose.

1. Choose a permanent [Matrix identity domain](docs/dns-setup.md). For a first installation, use one dedicated hostname for both identity and service. Check the [host and firewall requirements](docs/deployment.md#requirements) before opening any ports.
2. Download and verify the **whole archive** below. Keep the scripts and templates next to `compose.yml`.
3. [Create `.env` and the missing `Caddyfile`](docs/deployment.md#configure-the-kit). Check the public routes before giving anyone an account. Give users the HTTPS **service URL**, even when their Matrix IDs use a different domain. Test room membership with two accounts before trying voice.

## Download and verify

Run in Bash on a fresh host with `curl`, `sha256sum` and `tar`. The GitHub asset ID and checksum below pin one specific archive. Don't substitute another release or reuse this checksum for an upgrade. The commands create a new directory under your home directory. Stop on any error, including an existing directory or a checksum mismatch.

```bash
mkdir -m 700 "$HOME/hailfreq-server-kit" &&
cd "$HOME/hailfreq-server-kit" &&
curl -q -fsSL --proto '=https' -H 'Accept: application/octet-stream' \
  -o hailfreq-server-kit.tar.gz \
  https://api.github.com/repos/HailingFrequency/hailfreq/releases/assets/433541679 &&
printf '%s  %s\n' '52c643f7e34aa2f79352b13e8d8da9dfb2f10835818473d548e2a142ecdde447' 'hailfreq-server-kit.tar.gz' | sha256sum -c - &&
tar -xzf hailfreq-server-kit.tar.gz &&
cd hailfreq-server
```

Look for `hailfreq-server-kit.tar.gz: OK`. Run the remaining commands from the extracted `hailfreq-server/` directory. **Do not run `up` yet.** Continue with [configuration and first start](docs/deployment.md#configure-the-kit).

## Create the first admin user

Only after the [startup checks](docs/deployment.md#check-the-server) pass, run this inside the kit directory. Skip this step if you already have a homeserver administrator.

```bash
docker compose exec synapse register_new_matrix_user -c /data/homeserver.yaml -a http://127.0.0.1:8008
```

Enter a local username and a unique password at the prompts. `-a` grants Synapse administration. Use [ordinary accounts](docs/deployment.md#add-members) for the first radio check. Keep the admin API private.

## What's in the kit

- `bootstrap` generates seven service secrets in the `hailfreq-secrets` volume on first start. It stays running and checks a completion marker on subsequent starts.
- `postgres` stores the Matrix database. `synapse` renders its configuration from `synapse/homeserver.yaml.template` and keeps the signing key and uploaded media under `/data`.
- `caddy` needs your HTTPS and routing configuration. `livekit` and `coturn` use host networking for voice and relay traffic. `livekit-auth` checks Matrix membership before issuing voice tokens.

## Release or source checkout?

Check which Compose file you're looking at before comparing versions or troubleshooting voice:

| Configuration | LiveKit image tag | What to watch for |
| --- | --- | --- |
| Standalone kit archive | `v1.7` | The voice authorizer defaults to a mutable image. [Choose an authorizer](docs/deployment.md#choose-the-voice-authorizer) and check [signaling compatibility](docs/troubleshooting.md#chat-works-but-voice-does-not). |
| [Kit source on master](compose.yml) | `v1.12.0` | The [local override](compose.override.yml) uses a development proxy and localhost voice URL. Don't copy it over a released kit. |
| [Experimental bridge](bridge/compose.yaml) | `v1.14.1` | Builds its own authorizer. Media ports, startup, account options and volumes differ from the kit. |

These are versions of the LiveKit dependency, not Hailing Frequency release numbers.

## Operator docs

- [DNS and discovery](docs/dns-setup.md) and [deployment](docs/deployment.md)
- [Backups and restore drills](docs/backup.md), [updates and rollback](docs/update.md), [troubleshooting](docs/troubleshooting.md)
- [Cloudflare and media traffic](docs/cloudflare.md), [rootless Podman networking](docs/pasta-networking.md), [custom CitizenID integration](docs/citizenid-setup.md)
