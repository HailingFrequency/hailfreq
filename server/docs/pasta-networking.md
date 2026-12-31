# Rootless Podman and pasta networking

The [published kit](../README.md) mounts real configuration files. Rootless Podman still has different networking and user mappings from Docker. Check your Podman version, Compose provider and distribution defaults before changing them. Some versions already use `pasta`.

## Choosing the rootless network backend

If your installation supports `pasta` and currently uses `slirp4netns`, you can select `pasta` in the user's `~/.config/containers/containers.conf`. Merge the setting into the existing section:

```toml
[network]
default_rootless_network_cmd = "pasta"
```

This affects other rootless workloads for that user. Test on an isolated host first. Plan a maintenance window and [back up the installation](backup.md) before recreating any containers or networks. Don't remove a shared network or assume switching backends will fix port forwarding.

## Check the kit's network paths separately

- **HTTPS:** Caddy publishes TCP 80 and 443. Verify the rootless account can bind these ports and your Compose provider supports the configured host gateway. Don't weaken system-wide port restrictions just to make the example work.
- **Signaling and media:** LiveKit and coturn use host networking in this kit. Confirm Caddy can reach LiveKit on the host gateway, block public access to 7880 and test the [direct media ports](deployment.md#firewall) independently.
- **Client addresses:** a userspace port forwarder can replace the source address with a private gateway address before Caddy sees it. The choice of rootless backend alone doesn't tell you whether this happens.

## Check source addresses and rate limits

On an isolated test setup, compare requests from two known networks using temporary diagnostics that record only the client address. The [sample Caddyfile](deployment.md#supply-the-missing-caddyfile) does not enable access logs. Don't turn on full request logging to collect IPs. Remove diagnostics and discard test addresses afterward.

If both requests arrive as the same gateway address, Caddy cannot recover the original address from the connection. Synapse and the voice authorizer may group unrelated users under one IP rate limit. Per-user limits are separate. IP-based geographic rules and analytics will also see the gateway.

## Options for operators

- Accept the shared address only if normal concurrent sign-ins and token requests work under your limits.
- Consider a proxy with a verified source-preserving network path. Host networking changes which upstream names resolve and which services are reachable. If the proxy needs host bindings for Synapse or voice authorization, keep them private and restrict access. Never trust arbitrary forwarded headers.
- A rootful runtime changes the privilege boundary and may use kernel port forwarding instead. Verify the observed addresses again. Rootless and rootful storage are separate: switching runtimes is a migration, not a restart.
