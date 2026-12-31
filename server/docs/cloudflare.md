# Cloudflare DNS and voice traffic

For a first installation, set the kit's `A` records to **DNS only** (grey cloud). Follow the [DNS guide](dns-setup.md) and test both chat and voice before changing the network path.

## What an HTTP proxy can carry

| Traffic | Ordinary HTTPS reverse proxy |
|---|---|
| Matrix client requests, discovery and voice authorization | Yes, if the proxy permits the required request sizes, timeouts and paths |
| LiveKit signaling | Yes, with WebSocket upgrades and long-lived connections |
| LiveKit media | No. The kit needs direct UDP and TCP media paths |
| coturn listeners and relay traffic | No. Clients must reach the advertised TURN address and relay ports |

The kit uses `HAILFREQ_SERVER_HOSTNAME` for both HTTPS and TURN. Turning on the orange cloud for this name changes where Matrix clients using Synapse’s TURN settings send relay traffic. [The desktop client does not pass those settings to LiveKit](deployment.md#firewall). A working login or WebSocket doesn't show that a call can connect. A web tunnel alone won't carry the kit's media.

If your existing apex website already uses a proxy, you can leave it there, serve [client discovery](dns-setup.md#two-hostnames-with-delegation) on that site and keep the dedicated service hostname DNS-only.

## If you design a separate proxied edge

- Plan DNS, certificates and direct media addresses separately. Verify both directions of a call from another network, including a relay-dependent client if you have configured a LiveKit relay. Don't assume HTTP protection covers the media host.
- Use authenticated HTTPS to the origin. Keep API responses out of caches. Browser challenges and extra web logins can block native clients.
- Synapse has `x_forwarded: true`. Only trust client-address headers from a verified proxy that strips untrusted incoming values. Restrict origin access accordingly. Avoid recording `CF-Connecting-IP`, authorization headers, query strings, paths containing identifiers and request bodies.

## What members should know

A TLS-terminating proxy can see HTTP headers and any payload not separately encrypted by the client. It can forward member addresses to the origin. Direct voice and relay services can see the address connecting to them even if chat is proxied. A VPN can change the address those services see when it carries **all** relevant traffic, but it shifts trust to the VPN provider.
