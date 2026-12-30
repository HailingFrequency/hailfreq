# Independent community hosting: offline preflight

Each community needs a separate installation, permanent Matrix domain, database, storage, identity keys, voice services and routing. This is not a hosted sign-up portal or shared-database multi-tenancy. Never repoint a running installation or reuse its data directory. Prefer a separate machine or isolated VM per deployment. The same host requires distinct bind addresses, voice port mapping and dedicated proxy networks.

From `server/bridge` on a new host with Python 3 and Docker Compose, validate an example without creating containers or writing configuration:

```sh
python3 -B prepare_instance.py --project film-club --domain chat.example.com --network club-edge --bind 192.0.2.10 --media 192.0.2.11
```

These are documentation addresses. Choose real values before use. `--bind` is the host IPv4 interface; `--media` is the unicast IPv4 clients reach. The external proxy network must be unique to this instance. The tool renders Compose offline with explicit inputs, checks scoped volumes, private database and published media ports, and leaves registration disabled. It does not verify ownership of a domain, existing volumes, reachability, TLS, firewall rules, host capacity or backups.

Use `--output club.env` to create a new owner-only file. The tool refuses to overwrite an existing file. Use the same unique project name for every command, including backup and restore. Check `docker compose --env-file club.env -p film-club config --quiet` in a clean shell without inherited overrides. Never copy production secrets to a test machine. Have the operator review [the full server instructions](../../server/bridge/README.md) before any first start. An upgrade to an existing deployment requires its own reviewed backup and rollback procedure, not this new-installation helper.
