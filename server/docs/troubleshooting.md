# Troubleshoot the published server kit

Work from the extracted `hailfreq-server/` directory. Keep logs private: they can include account IDs, addresses, tokens or request URLs. Share only the relevant error after redaction. Do not post `.env`, rendered configuration or full Compose output.

## Stack won't start

```bash
docker compose config --quiet
docker compose ps -a
docker compose logs --tail=50 bootstrap postgres synapse
```

- Missing files: use the [full archive](../README.md#download-and-verify). Check that `Caddyfile` is a nonempty file, not a directory created by a failed bind mount. The archive omits it. See [configuration](deployment.md#configure-the-kit).
- Missing settings: check all four `HAILFREQ_*` values and any shell overrides. Look for conflicting container names, networks and [host ports](deployment.md#firewall). Never remove an unfamiliar project or volume to resolve a collision.
- Bootstrap or `envsubst` failure: check outbound package access from containers. In this kit `bootstrap` should stay running. An exited bootstrap is expected only in the separate bridge deployment.

## Synapse fails its health check

Check PostgreSQL health first. The password comes from the generated secrets volume, not `.env`. If a working installation reports authentication errors or a missing signing key, stop and check the project and [volume set](backup.md#what-to-keep-together). Do not delete the bootstrap marker or create new credentials.

The Synapse entrypoint already sets `/data` ownership to UID and GID 991 inside the container. For permission errors, check volume mounts, rootless user mappings and host security labels. Don't recursively change ownership of a guessed host path. The bundled health script probes host port 8008, which isn't published. Use the [HTTPS checks](deployment.md#check-the-server) instead.

## Caddy fails or clients reach the wrong server

```bash
docker compose logs --tail=50 caddy
```

Check [A and AAAA records](dns-setup.md#verify-the-records), certificate names and external reachability on TCP 80 and 443. If certificate issuance is rate-limited, respect the retry time. For delegation, inspect the identity site's discovery JSON and the service hostname's Matrix versions response separately. Enter the HTTPS **service** URL in the desktop app: it probes the entered host directly before login. The sample proxy returns 404 at `/` by design.

## Chat works but voice does not

1. Check `/lk-auth/health` on the service hostname, then confirm the account **joined** the Matrix room. A pending invitation isn't membership. A healthy authorizer can still deny a token. If a token was issued but the call won't connect, [check encrypted voice setup](../../client/radio/matrix/README.md#community-setup) separately. The client needs an authorized voice key.
2. Check WebSocket routing. The sample strips `/livekit` before forwarding `/rtc` paths. The local Caddy container must reach the host gateway on TCP 7880. Keep that port closed to the internet.
3. If signaling returns 404 on `/rtc/v1` or listeners connect but a microphone won't publish, check client and LiveKit versions. The [standalone kit](../README.md#download-and-verify) specifies LiveKit `v1.7`, which predates that signaling route. The `master` Compose file specifies `v1.12.0`. Review and [test an upgrade](update.md) separately instead of replacing the entire deployment with the checkout.
4. If signaling works but audio fails, confirm `HAILFREQ_PUBLIC_IP` and the [direct LiveKit media ports](deployment.md#firewall) through both provider and host firewalls. Test with two accounts on different networks. HTTPS, a port checker or a running coturn process doesn't establish a working media path. Synapse’s coturn settings do not provide a fallback for LiveKit calls in the desktop app.

## Login or recovery fails

Use local accounts on the stock kit. See [CitizenID](citizenid-setup.md) for custom OIDC deployments. For unreadable encrypted history on a new device, keep the old device signed in. Use device verification and key sharing where available, or restore a member's encrypted key backup with their own recovery material. An administrator cannot decrypt that history from the server backup.
