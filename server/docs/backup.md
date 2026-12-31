# Back up and restore the server kit

A database dump and `.env` alone cannot restore a community. You also need the server signing key, uploaded media, generated credentials and the configuration that tied them together. This guide covers the [standalone server kit](../README.md#download-and-verify). The [experimental bridge](../bridge/README.md#maintenance) uses different volumes.

## What to keep together

Record the active Compose project name, exact volume names and image IDs. Compare `docker compose config --volumes` with `docker volume ls` and the mounts of your running containers. These are logical names, not necessarily the names on disk:

| Volume | Contents |
|---|---|
| `postgres_data` | PostgreSQL cluster, including the `synapse` database with accounts, rooms and events |
| `synapse_data` | `/data/signing.key`, `/data/media_store`, rendered configuration and other homeserver state |
| `hailfreq-secrets` | Database, Synapse, LiveKit and TURN credentials, plus the hidden `.bootstrap-complete` marker |
| `caddy_data` | TLS keys, certificates and certificate authority account state |
| `caddy_config` | Persisted Caddy configuration |

Save the complete installation directory, including `.env`, your `Caddyfile`, Compose files, scripts, templates and local overrides. Keep the original archive, checksums and copies of the exact images needed to start this version. A mutable tag may refer to a different image by the time you need it.

## Make a consistent recovery set

1. Schedule a maintenance window. Stop new connections and drain calls. In the active kit directory run `docker compose stop`, then `docker compose ps -a`. Confirm that every service stopped and PostgreSQL shut down cleanly. Check for any other writers before copying data.
2. While services are stopped, snapshot or archive **all five volumes** and the installation files together. Use your storage or backup system's volume-aware procedure. Preserve numeric ownership, permissions and hidden files. Do not copy a running PostgreSQL data directory as an ordinary file backup.
3. Label the set with its time, server identity, project, image versions and PostgreSQL major version. Check the backup completed successfully. Restart the unchanged containers with `docker compose start` and [check the server](deployment.md#check-the-server).
4. Encrypt backups, keep a copy off the host and store the recovery key separately. Restrict access as tightly as access to the live server. Set retention and test restores on a schedule. Take a fresh set before each upgrade or configuration change.

## Supplemental daily database dump

For a smaller interval between database backups, run this in Bash from the active kit directory while PostgreSQL is running. It creates a private directory outside the installation, writes a custom-format dump and checks that `pg_restore` can read the table of contents. Only a successful check produces `synapse.dump`.

```bash
(
  set -eu
  umask 077
  backup=$(mktemp -d "$HOME/hailfreq-db.XXXXXXXX")
  docker compose exec -T postgres pg_dump -U synapse -d synapse -Fc > "$backup/synapse.partial"
  docker compose exec -T postgres pg_restore --list < "$backup/synapse.partial" > /dev/null
  mv "$backup/synapse.partial" "$backup/synapse.dump"
  printf 'Database dump: %s\n' "$backup/synapse.dump"
)
```

Protect partial files too. For scheduled runs, check the exit status, alert on failure and encrypt the completed dump before off-host transfer. A readable table of contents is not a restore test. A later dump may reference media missing from an older snapshot.

## Restore without risking the original

Use a separate, isolated host with no public DNS cutover, no public listeners and no access to live services. The kit uses fixed container and network names plus host networking. A different working directory on the production host does not isolate it.

1. Verify backup integrity and make a working copy. Restore the matching installation files and images. Keep the original Matrix identity. Use the same PostgreSQL major version for a physical restore.
2. Restore the volume set into empty volumes mapped to the intended project **before starting bootstrap or PostgreSQL**. Check ownership, the completion marker, the signing key and the media directory without displaying their contents. Stop if anything is missing. Do not generate replacement secrets.
3. For a logical restore drill instead, use an empty, isolated `synapse` database owned by `synapse`, with UTF-8 encoding and `C` collation and character classification as in `postgres/init-synapse.sh`. Keep Synapse stopped. Restore the custom dump with `pg_restore --exit-on-error` and check the result. Never import it over a populated database or mix it with unrelated credentials.
4. Test database access, the expected server identity, an existing test account, room history and a known media file in isolation. The Synapse entrypoint runs `apt-get` on every start. Arrange an isolated package source or controlled package access before the drill. Restoring the images alone does not guarantee an offline start. Record what you recovered and how long it took. Do not replace the original until you have verified the recovery and planned the cutover.

Server backups preserve encrypted messages as ciphertext. They cannot substitute for members' device keys or their own encrypted key backups and recovery material.
