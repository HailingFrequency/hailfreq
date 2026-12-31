# Host a Hailing Frequency server

Use the [server kit `kit-v0.3.1`](https://github.com/HailingFrequency/hailfreq/releases/tag/kit-v0.3.1) to test one community on a Linux host. Members use the [desktop client v0.3.0](https://github.com/HailingFrequency/hailfreq/releases/tag/v0.3.0). The two downloads have separate release numbers.

**Before starting Compose:** the published archive needs a `Caddyfile` beside `compose.yml`, but does not include one. The [deployment guide](docs/deployment.md) includes a sample for review, validation steps and instructions for creating accounts. Follow that guide instead of the single-file instructions inside the archive. If you already run a server, start with [backups](docs/backup.md) and [updates](docs/update.md).

## Quick start

1. Choose a permanent [Matrix identity domain](docs/dns-setup.md). For a first installation, use one dedicated hostname for both identity and service. Check the [host and firewall requirements](docs/deployment.md#requirements) before opening any ports.
2. Download and verify the **whole archive** below. Keep the scripts and templates next to `compose.yml`.
3. [Create `.env` and the missing `Caddyfile`](docs/deployment.md#configure-the-kit). Check the public routes before giving anyone an account. Test room membership with two accounts before trying voice.

## Download and verify

Run in Bash on a fresh host with `curl`, `sha256sum` and `tar`. This creates a new directory under your home directory. Stop on any error, including an existing directory or a checksum mismatch.

```bash
mkdir -m 700 "$HOME/hailfreq-kit-v0.3.1" &&
cd "$HOME/hailfreq-kit-v0.3.1" &&
curl -fSL -o hailfreq-server-kit.tar.gz \
  https://github.com/HailingFrequency/hailfreq/releases/download/kit-v0.3.1/hailfreq-server-kit.tar.gz &&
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

The archive specifies LiveKit `v1.7` and defaults to a **mutable** `livekit-auth` image. The [Compose file on master](compose.yml) specifies LiveKit `v1.12.0`. A checkout also has a [local override](compose.override.yml) that selects a development proxy and a localhost voice URL. Do not copy these over a released kit. See [voice troubleshooting](docs/troubleshooting.md#chat-works-but-voice-does-not) for signaling compatibility.

The [experimental bridge](bridge/README.md) is a separate source deployment behind an existing Docker proxy. It needs the matching development client and [authorization service](livekit-auth/README.md). Its media ports, bootstrap behavior, account options and volume names differ from the release. It is not an upgrade for an existing kit.

## Operator docs

- [DNS and discovery](docs/dns-setup.md) and [deployment](docs/deployment.md)
- [Backups and restore drills](docs/backup.md), [updates and rollback](docs/update.md), [troubleshooting](docs/troubleshooting.md)
- [Cloudflare and media traffic](docs/cloudflare.md), [rootless Podman networking](docs/pasta-networking.md), [custom CitizenID integration](docs/citizenid-setup.md)
