# DNS and Matrix discovery

Choose `HAILFREQ_DOMAIN` before creating the first account. Synapse uses it as `server_name`, the part after the colon in every Matrix ID. Changing DNS can move traffic to another machine. Changing `server_name` does not rename existing users or rooms.

## One hostname

For a new server, give the kit a dedicated hostname. In the `example.org` zone, create one DNS-only `A` record named `radio` pointing to your server's static public IPv4 address. Set both `HAILFREQ_DOMAIN` and `HAILFREQ_SERVER_HOSTNAME` to `radio.example.org`. A member's ID would look like `@member:radio.example.org`.

This keeps your existing website at the zone apex. The [single-host Caddy example](deployment.md#supply-the-missing-caddyfile) serves both discovery and client traffic on the dedicated hostname.

## Two hostnames with delegation

If you want `@member:example.org`, use `HAILFREQ_DOMAIN=example.org` and `HAILFREQ_SERVER_HOSTNAME=radio.example.org`. For the kit to serve **both** names, point both records to the same host. Substitute your own address for the documentation address below.

| Name | Type | Value | Example TTL |
|---|---|---|---|
| `@` (zone apex) | A | `192.0.2.10` | 300 |
| `radio` | A | `192.0.2.10` | 300 |

Append this second site to the example `Caddyfile` **only if the two names differ**:

```caddyfile
{$HAILFREQ_DOMAIN} {
    handle /.well-known/matrix/client {
        header Content-Type application/json
        header Access-Control-Allow-Origin *
        respond `{"m.homeserver":{"base_url":"https://{$HAILFREQ_SERVER_HOSTNAME}"}}` 200
    }
    handle {
        respond 404
    }
}
```

If the apex already hosts a website, **leave its DNS in place**. Instead of adding that site block, have the existing HTTPS site serve `/.well-known/matrix/client` with `Content-Type: application/json`, `Access-Control-Allow-Origin: *` and the following body, using your actual service hostname:

```json
{"m.homeserver":{"base_url":"https://radio.example.org"}}
```

Give desktop users **`https://radio.example.org`** as the **Server URL** in this example. The desktop checks `/_matrix/client/versions` on the entered host before login discovery. The identity site above serves discovery only, so entering `example.org` fails that check.

Protect the identity site as carefully as the server: its discovery document tells clients where to sign in. This is client discovery. The kit does not need federation SRV records or a public federation endpoint.

## Verify the records

In Bash with `dig` installed, enter the bare names without `https://` or a path. For one hostname, enter it twice.

```bash
(
  read -r -p 'Identity domain: ' identity
  read -r -p 'Service hostname: ' service
  for name in "$identity" "$service"; do
    dig +short A "$name"
    dig +short AAAA "$name"
  done
)
```

Check the results from outside the server's network. Each name should resolve to the host serving it. Publish an `AAAA` record only if IPv6 works through to that host, including its firewall. On Cloudflare choose **DNS only** for the kit records. See [proxy limitations](cloudflare.md) before changing this.

Once Caddy is up, [check discovery over HTTPS](deployment.md#check-the-server). DNS alone doesn't tell you whether the client will reach the right homeserver.
