# Independent community hosting: offline preflight

This checks a **new development bridge** from the source tree, not the [published server kit](../../server/README.md). It is not an upgrade tool.

Each community needs a separate installation, permanent Matrix domain, database, storage, identity keys, voice services and routing. Never repoint a running installation or reuse its data directory. Prefer a separate machine or isolated VM per deployment. On a shared host, each instance needs its own bind address and proxy network. The bridge publishes TCP 7881 and UDP 7882 on that address.

From `server/bridge` on Linux with Python 3 and Docker Compose v2, validate an example without creating containers or writing configuration:

```sh
python3 -B prepare_instance.py --project film-club --domain chat.example.com --network club-edge --bind 192.0.2.10 --media 192.0.2.11
```

These are documentation addresses. Choose real values before use. `--bind` is the host IPv4 interface; `--media` is the unicast IPv4 clients reach. The external proxy network must be unique to this instance. The tool renders Compose offline with explicit inputs, checks scoped volumes, private database and published media ports, and leaves registration disabled. It does not verify ownership of a domain, existing volumes, reachability, TLS, firewall rules, host capacity or backups.

With real values, append `--output club.env` to create a new owner-only file. The tool refuses to overwrite an existing file. In a clean shell without inherited overrides, check `docker compose --env-file club.env -p film-club config --quiet`.

**Compose does not load `club.env` automatically.** If you keep that filename, use `--env-file club.env -p film-club` with every Compose command for this instance, including backup and restore. Substitute your actual project name. The [full bridge instructions](../../server/bridge/README.md) assume `.env`; review them before any first start. Never copy production secrets to a test machine.
