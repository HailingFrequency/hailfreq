# Update a server kit safely

A kit release includes Compose, scripts and templates. Pulling images alone leaves the old files in place. A checkout of `master` can also introduce development overrides. Use a versioned **server kit** release, not the desktop tag or the [experimental bridge](../bridge/README.md).

## Before downtime

1. From your active installation, record `docker compose ps -a` and `docker compose images` privately. Save the project name, volume mappings, current files and exact rollback images. Check free space for backups and both image sets.
2. Download the target archive into a new private directory and verify it against **that release's** checksum. The [first-install commands](../README.md#download-and-verify) pin a specific archive. Use them only if it is your target. Never extract over a working installation.
3. Compare the Compose file, image references, entrypoints, templates, mounts and ports. Review [Synapse upgrade notes](https://element-hq.github.io/synapse/latest/upgrade.html) for each intervening version. Plan PostgreSQL major-version migrations separately. Stop if the target requires a migration you haven't rehearsed.
4. Merge local configuration into the staged files. Preserve the original identity, actual project name, volume mappings, `.env`, proxy routes and private credentials. The archive in the first-install guide requires a separate `Caddyfile` that it does not include. Check for overrides and confirm `LIVEKIT_AUTH_IMAGE` selects the intended image. Validate the configuration with `docker compose config --quiet`.
5. Rehearse the change and rollback on an isolated host. The kit uses fixed container and network names and host networking. **Never start the staged copy beside the live stack.** Review changes in access rules before applying them. For the standalone kit, verify Debian package access during rehearsal and maintenance: `--pull never` stops image pulls, not the Synapse entrypoint’s `apt-get` on every start.

## During the maintenance window

Notify members that voice and chat may disconnect. Drain calls, block new traffic and take a [consistent backup](backup.md#make-a-consistent-recovery-set). Leave the old stack stopped instead of restarting it at the end of that backup step. Do not proceed without a verified recovery path.

Activate the reviewed files at the intended install path with the same project and volumes. Use only the reviewed images. The released kit uses floating tags, including `latest` for its default authorizer, so a blanket pull can change more than you intended. Recreate containers to pick up changed bind mounts and environment values. For current Docker Compose v2, once all target images are available locally:

```bash
docker compose config --quiet &&
docker compose up -d --force-recreate --pull never &&
docker compose ps -a
```

Synapse can migrate its schema on startup. Check [service health and discovery](deployment.md#check-the-server), existing account sign-in, room access, media, two-way chat and voice before reopening to members. A running container alone doesn't establish a successful upgrade.

## If an upgrade fails

Keep traffic closed. Record which containers started and whether migrations ran. Preserve the failed state for diagnosis. Don't retry blindly or point an older image at a migrated database. Restore the matching pre-upgrade files, images and volume set on an isolated host, verify them and plan the cutover. Changes made since the backup can be lost. Never use `docker compose down -v` or prune volumes to fix an upgrade.
