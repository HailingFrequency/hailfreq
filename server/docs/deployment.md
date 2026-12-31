# First install: standalone server kit

Use this guide for a new, isolated test installation of the [published multi-file kit](../README.md#download-and-verify). The archive omits the `Caddyfile` required by `compose.yml`. The single-host and delegated examples passed `caddy validate` with Caddy 2.11.9. That checks the configuration, not a live deployment, voice connectivity or certificate issuance. For an existing server, follow the [update guide](update.md) instead.

## Requirements

- A Linux host with a static public IPv4 address. Budget 4 vCPU and 8 GB RAM as a starting point. Use a host without another `hailfreq` project: the kit sets fixed container and network names.
- Docker Engine 24+ with the Compose v2 plugin, Bash, `curl`, `sha256sum` and `tar`. The examples use Docker. [Rootless Podman](pasta-networking.md) has different port and address handling.
- Outbound access for container images, Alpine and Debian packages, and certificate issuance. Bootstrap installs OpenSSL when generating secrets. The Synapse entrypoint runs `apt-get` for `gettext-base` on **every start**, including restarts.
- Control of [DNS](dns-setup.md), an email address for certificate notices and access to both host and provider firewalls.

### Firewall

Keep your management access intact. Configure both firewalls **before** starting containers. Docker port publication and host networking can behave differently from ordinary host services. Verify the effective rules from outside the host.

| Inbound port | Protocol | Purpose |
|---|---|---|
| 80, 443 | TCP | Caddy certificate validation, HTTPS and WebSockets |
| 7881 | TCP | LiveKit media fallback |
| 50000-50100 | UDP | LiveKit media |
| 3478 | UDP and TCP | coturn |
| 49152-49999 | UDP | coturn relay range |
| 5349 | TCP for TURN over TLS, UDP for DTLS | Only after configuring and testing coturn certificates and the relevant transport |

The Synapse template advertises `turns:` on TCP 5349, but the kit does not mount a certificate and private key into coturn. Caddy's HTTPS certificate does not enable TURN over TLS.

Synapse advertises coturn to Matrix clients. That does **not** configure a relay for Hailing Frequency voice: the kit disables LiveKit’s built-in TURN server, and the desktop client does not supply Synapse’s TURN settings to LiveKit. Test direct media first.

**Block public TCP 7880.** LiveKit uses host networking and listens on all interfaces. Allow the local Caddy container to reach the host gateway on that port. Never forward PostgreSQL (5432), Synapse (8008) or `livekit-auth` (8088) to the internet. Keep Synapse administration, federation and LiveKit RoomService off the public proxy.

## Configure the kit

[Download, checksum and extract the archive](../README.md#download-and-verify) if you haven't already. Work in `hailfreq-server/`, beside `compose.yml`. Keep this guide open: the copy inside the tarball describes an older installation method.

Check the [firewall rules](#firewall) now. For a first test without TURN over TLS, leave 5349 closed and remove the `turns:` entry from `turn_uris` in `synapse/homeserver.yaml.template`. Leave the two `turn:` entries for 3478.

### Set the four required values

Create a private `.env` file in a text editor. Replace **all** sample values. Use bare DNS names, not URLs. For [delegation](dns-setup.md#two-hostnames-with-delegation), set the first line to the identity domain and the second to the service hostname.

```dotenv
HAILFREQ_DOMAIN=radio.example.org
HAILFREQ_SERVER_HOSTNAME=radio.example.org
HAILFREQ_ADMIN_EMAIL=admin@example.org
HAILFREQ_PUBLIC_IP=192.0.2.10
```

Use the address clients can reach for media, not an address inferred from an outbound web request. Check that your shell doesn't override the file with stale values. Compose reads `.env` automatically. Do not put service keys in it or run it as a shell script.

### Supply the missing Caddyfile

Save this example as a plain file named `Caddyfile` next to `.env`. Leave the `{$...}` references intact. Caddy expands them from the environment passed by Compose. For two hostnames, also [configure the identity site](dns-setup.md#two-hostnames-with-delegation). Do not use the checkout's HTTP-only `Caddyfile.local` for a public host.

```caddyfile
{
    email {$HAILFREQ_ADMIN_EMAIL}
    log {
        exclude http.log.access http.log.error
    }
}

{$HAILFREQ_SERVER_HOSTNAME} {
    handle /.well-known/matrix/client {
        header Content-Type application/json
        header Access-Control-Allow-Origin *
        respond `{"m.homeserver":{"base_url":"https://{$HAILFREQ_SERVER_HOSTNAME}"}}` 200
    }
    @matrix path /_matrix/client/* /_matrix/media/*
    handle @matrix {
        reverse_proxy synapse:8008
    }
    @auth path /lk-auth/health /lk-auth/token /lk-auth/kick
    handle @auth {
        uri strip_prefix /lk-auth
        reverse_proxy livekit-auth:8088
    }
    @signal path /livekit/rtc /livekit/rtc/*
    handle @signal {
        uri strip_prefix /livekit
        reverse_proxy host.docker.internal:7880
    }
    handle {
        respond 404
    }
}
```

Only client signaling goes through `/livekit/rtc`. The bundled auth source uses the public LiveKit URL for RoomService too, so do **not** rely on voice kicks with this route set. Do not expose the admin API to work around it. Keep tokens, headers, query strings and request bodies out of logs.

### Choose the voice authorizer

Compose defaults to `docker.io/hailfreq/lk-auth:latest`. That tag can change independently of the archive. For this first test, build the bundled source locally from the kit directory. The local tag below uses the first 12 characters of the [archive checksum](../README.md#download-and-verify) so you can identify the source. The build needs Docker Hub and npm:

```bash
docker build -t hailfreq/livekit-auth:kit-52c643f7e34a ./livekit-auth
```

Add `LIVEKIT_AUTH_IMAGE=hailfreq/livekit-auth:kit-52c643f7e34a` to `.env` before validation. Keep the image for rollback. If you use a registry instead, pin a reviewed compatible digest in that setting. Do not substitute the development bridge authorizer.

The bundled authorizer checks Matrix room membership state when issuing a one-hour token and grants both publish and subscribe. It does not continuously recheck members or enforce the experimental bridge’s channel rules. Removing a Matrix member is not an immediate voice disconnect.

## Validate and start

Check that `Caddyfile` is a nonempty regular file. A missing bind source can become a directory on startup. Check every command's result before continuing:

```bash
chmod 600 .env &&
test -f Caddyfile && test -s Caddyfile &&
docker compose config --quiet &&
docker compose run --rm --no-deps --entrypoint caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
```

If any check fails, stop and [diagnose it](troubleshooting.md). Validation does not test DNS, certificate issuance or upstream connectivity. After it succeeds:

```bash
docker compose up -d && docker compose ps -a
```

## Check the server

Repeat `docker compose ps -a` while services initialize. Expect `bootstrap`, `postgres`, `synapse`, `livekit`, `coturn` and `livekit-auth` to become healthy. `bootstrap` stays running. `caddy` has no Compose health check, so verify HTTPS separately. The bundled `scripts/healthcheck.sh` assumes host access to Synapse on 8008, which Compose doesn't publish. Leave it private.

From another network, use Bash and enter the same bare names as in `.env` (twice for a single hostname):

```bash
(
  read -r -p 'Identity domain: ' identity
  read -r -p 'Service hostname: ' service
  curl -fsS "https://$identity/.well-known/matrix/client"
  curl -fsS "https://$service/_matrix/client/versions"
  curl -fsS "https://$service/lk-auth/health"
)
```

Check each response. Discovery should return JSON with `m.homeserver.base_url` pointing to the HTTPS service hostname. The next two responses should contain a Matrix `versions` array and `{"ok":true}`, respectively. A landing page, redirect or certificate warning needs investigation. These checks don't test membership, voice or media routing.

## Add members

[Create the first administrator](../README.md#create-the-first-admin-user) if needed. For each ordinary account, run the following in the kit directory. Enter the local username and a unique password at the prompts:

```bash
docker compose exec synapse register_new_matrix_user -c /data/homeserver.yaml --no-admin http://127.0.0.1:8008
```

Give each person their own sign-in details privately. The template disables public registration. Issuing a registration token alone won't enable it. [CitizenID](citizenid-setup.md) requires custom configuration.

### Try a first net

1. Have two ordinary users sign in with the HTTPS **service URL** (e.g. `https://radio.example.org`). Even with [delegation](dns-setup.md#two-hostnames-with-delegation), use `HAILFREQ_SERVER_HOSTNAME` here. Each person should save their own recovery key privately.
2. If you're testing with the Lounge, start with an invitation-only room. One organizer can use **Channel guide → Set up General** on a fresh server. Use **Invite to net**, verify the recipient and rooms, and have the other person accept each invitation. [Check membership and encrypted voice setup](../../client/radio/matrix/README.md#community-setup) before testing sound.
3. Exchange a text message and confirm each person receives a reply. The kit doesn't provide the development bridge's community directory. Check [which server you need](../README.md#which-server-do-i-need) if you're testing managed channels or ship radio.
4. Test a [Lounge call in both directions](../../docs/ALPHA.md#test-both-directions) across different networks. This kit uses an older LiveKit image. If a call fails, check [signaling compatibility and media](troubleshooting.md#chat-works-but-voice-does-not) before inviting more people.
5. Make a [complete backup](backup.md) and test its restore before relying on the server.
