# Experimental bridge for an existing Docker proxy

This is a separate development stack in `server/bridge/`. For the published `kit-v0.3.1` archive, use the [server kit guide](../README.md). The bridge is neither a Compose override nor an upgrade for that kit. It also differs from the desktop feature that relays audio between nets.

Use a matching development client and source checkout. Keep the sibling [livekit-auth](../livekit-auth/README.md) directory: Compose builds it locally. A single Portainer YAML, a Swarm deployment or the release's `latest` image won't supply the matching services. Run the operator commands below from `server/bridge/` on Linux with Docker Engine and a current Compose v2 plugin. Use an isolated host for testing.

## Compatibility and recovery — read before upgrading

Back up and rehearse restoring the complete, stopped installation before upgrading. Keep a matching copy of the previous binaries, images, configuration, keys and all volumes, including external deployment-specific volumes. Never roll back just the Python modules, images or compose file against newer data. The old resolver does not understand compound requirements or self-service badges. Once the first typed role is saved (including through setup), the versioned `HF-POLICY/2` envelope makes the previous bridge reject the role policy instead of granting access under legacy rules. The marker is permanent even if the roles are later removed. Do not strip it or manually repair the database.

To roll back, take the service offline, preserve the failed state separately, and restore the **matched pre-upgrade data, configuration and application** together in an isolated environment. Changes after that backup will not be in the restored state. Recheck the owner, rank, denied and granted access, encryption and service health before opening traffic. If that restore cannot be verified, keep the service offline and repair forward. A layout v1 export is not a backup and cannot preserve typed roles or requirements. Older clients cannot safely administer these features. Update owner clients before using them.

## First start

1. Pick a **permanent** DNS hostname, e.g. `radio.example.org`. Use a dedicated hostname, not a subfolder. It is also the Matrix identity domain; do not change it after first start. Route it to a reverse proxy with a trusted HTTPS certificate on port 443. Use a dedicated user-defined Docker bridge shared with that proxy, not Docker's default `bridge`. Only attach trusted containers: proxy-to-gateway HTTP is plaintext. `docker network ls` lists existing networks.
2. On a fresh install only, run `cp -n example.env .env` and edit `.env` before proceeding. Keep any existing settings. Replace all sample values. `HAILFREQ_NETWORK` is the actual Docker network name (which may include a Compose prefix). `HAILFREQ_BIND_IP` is an address assigned to the Docker host, normally its LAN IP. `HAILFREQ_MEDIA_IP` is the IPv4 address clients reach, normally your public IP for outside players. These addresses can differ. For LAN-only service use the reachable LAN IP for both, local DNS and a trusted certificate. The sample addresses are reserved for documentation.
3. The gateway ignores incoming client IP claims by default, so users behind the same outer proxy share rate limits. If your proxy has a verified fixed address and sanitizes incoming X-Forwarded-For, set `HAILFREQ_TRUSTED_PROXY` to that single address with `/32`. Never trust arbitrary containers or the whole internet.
4. Confirm the network exists and the host can reach Docker Hub and npm. Validate before starting:

```sh
docker compose config --quiet &&
docker compose up -d --build --wait --wait-timeout 180 &&
docker compose ps -a
```

Five services should be healthy: `postgres`, `synapse`, `livekit`, `livekit-auth`, `hailfreq-gateway`. `bootstrap` should exit with code 0. It runs offline, generates service secrets on first launch, and persists them in named volumes. A domain or volume mismatch should be investigated, not fixed by deleting volumes. Never scale the authorization service beyond one instance. `python3 check-compose.py` optionally checks the Compose topology with example values, not your live DNS or network.

## Routing

Point the existing proxy at **`http://hailfreq-gateway:8080`** on the shared Docker network. Route the entire hostname, preserve URI escaping and query strings, allow WebSockets and long-poll requests, and do not cache responses. Keep access tokens, query strings, authorization headers and request bodies out of proxy logs. Do not put a browser challenge or a second web login in front of the Matrix API. For Nginx Proxy Manager choose HTTP, forward hostname `hailfreq-gateway`, port `8080`, Websockets Support on and a trusted certificate with Force SSL. For an existing Caddy container a minimal site is:

```caddyfile
radio.example.org {
    reverse_proxy hailfreq-gateway:8080
}
```

No new 80/443 host bindings. Never forward 5432, 8008, 8088, 8080 or 7880 to the internet. Only the gateway attaches to the external network. Matrix and voice authorization use internal service names. Administrative and federation paths are not routed. Calls to LiveKit RoomService use `LIVEKIT_API_URL=http://livekit:7880` inside Docker, while clients receive the public WSS address.

Voice media **does not travel through an HTTP proxy**. For remote players, allow and forward **7882/UDP** (multiplexed media) and **7881/TCP** (fallback) unchanged to the Docker host’s bind IP. Restrict firewall sources where possible. With port forwarding behind NAT, local clients may require NAT loopback. A web tunnel alone or CGNAT without inbound routing is not sufficient. This lightweight kit does not include a TURN relay; restrictive networks may need one. Recreate LiveKit after changing the public media IP. No host networking, privileged containers or Docker socket mounts are needed.

## Verify and invite

```sh
(
  printf 'Bridge hostname without scheme: '
  read -r bridge_host
  curl -fsS "https://$bridge_host/.well-known/matrix/client"
  curl -fsS "https://$bridge_host/_matrix/client/versions"
  curl -fsS "https://$bridge_host/lk-auth/health"
)
```

Expect your HTTPS base URL, Matrix versions and `{"ok":true}`. These checks do not establish audio reachability. Public registration is off. From this directory create a normal user per tester (the password is prompted interactively):

```sh
docker compose exec synapse register_new_matrix_user -c /data/homeserver.yaml --no-admin http://127.0.0.1:8008
```

Use a separate admin account only if needed (`-a` instead of `--no-admin`). Guild commanders do not need homeserver admin. Sign in with the matching development client using your HTTPS URL. Test with two accounts on different networks, join muted, check audience and then test both directions. Use non-sensitive test speech. No real user accounts, credentials or certificates ship with the kit.

## Optional account requests (single-process bridge only)

Default `HAILFREQ_REGISTRATION=disabled`. To offer administrator review, first ensure you have a separate, working Synapse administrator identity. Set `HAILFREQ_REGISTRATION=approval`, `HAILFREQ_REQUEST_DAYS=7` (1–30), and optionally `HAILFREQ_REQUIRE_NOTE=true` in the bridge environment. Use the matching gateway, Synapse module and desktop client. Back up the entire stack and review access rules before changing modes. Recreate the matched services together, including bootstrap, Synapse, the gateway and livekit-auth. This does not enable Matrix public registration. Never expose `/_synapse/admin` or forward a shared secret. Protect `POST /_hailfreq/registration` like login: TLS, no body logging, no caching, correct client IP forwarding, and edge abuse controls. The module uses per-process rate limits and a 250-request cap, not evidence of identity or protection against distributed spam. The module uses Synapse internals; re-test before updating the pinned version. Do not install it as-is on worker clusters or alongside custom modules.

- Applicant: **Request an account** → submit a username and optional display name and message. Keep the private code in a password manager. Return to the same server → **Request an account → I have a request code**. A request is not a user. No password is submitted while waiting. If the code is lost the administrator cannot recover it; deny a pending request or wait for it to expire before reapplying.
- Administrator: the **Requests** badge in Home is separate from community administration. Verify the displayed reference with the person through a known channel, not the claimed display name. Never ask for the private code. Review and confirm **Approve** or **Deny**. Only pending applications can be decided. Approval allows one account activation until the original expiry, not access to rooms, roles or voice. Denial creates no account and is not a permanent ban.
- Approved applicants set a password and sign in normally. If activation was interrupted, try signing in before requesting help. A failed or ambiguous creation never resets an existing password. Disabling the feature blocks new and pending requests without removing users; re-enabling it before expiry can restore outstanding requests.
- Requests and notes are visible to the server. Only a digest of the private code is stored. Notes clear on decision or expiry cleanup. Old records are pruned on subsequent queue, submission or status activity (request rows 7 days after expiry, history 90 days). History shows the latest 100 events. This log is not tamper-proof. Backup retention is separate.

After first opt-in, bootstrap persists community access enforcement in both the Matrix and authorization volumes. `HAILFREQ_REGISTRATION=disabled` then pauses requests, claims and invitations, **not** room ACLs, ownership, mission checks or voice revalidation. Never remove policy markers. Before the first opt-in a disabled bridge retains native Matrix behavior.

## Community invite links (approval module)

Use the matching desktop build with the opt-in approval service above, including `hail_links.py`. Sign in as a homeserver administrator, open **Requests → Invite links**, and review the expiry, use limit, starting role and optional rooms. The default is one use, 24 hours, approval required. Unchecking approval permits anyone holding the invitation to claim a use without an administrator decision. Never-expiring, unlimited or preapproved links require additional confirmation. An administrator can revoke a link, including any pending or approved but unactivated requests. This does not remove existing members, undo role labels or recall delivered room invitations. Link history and claim records live in the homeserver database. Keep backups protected.

- Copy either the invitation link or the HF2 code. Only the digest is stored. Share with intended recipients: the preview reveals the issuer and selected rooms. Generated links use `/invite#` so the credential is not in a browser's HTTP path. The optional `/invite` landing page gives instructions, not a browser signup. The recipient pastes the entire link in **Server URL or invitation link** or enters the server and code separately. A preview doesn't spend a use; submitting does, including if the request is denied. The private receipt for resuming an application is different and must never be shared. Claim before the earlier of the invitation and request deadlines.
- For an existing local account, sign in and open **Community invitations** (or **Review invitation**). Paste the code there if needed and confirm the account-specific request. The administrator can review existing-account claims in the same queue. Existing accounts never have their passwords replaced. One claim per link per account. Invites are not portable account credentials.
- Guest, Recruit and Member are server-scoped, non-privileged starter labels. They do not change Matrix power levels, grant operation authority or override a ban. Room delivery requires the issuer to also manage the selected private encrypted net and its selected direct channels. Recipients must accept each invitation; no one joins a call automatically. If delivery is incomplete, confirm the remaining invitations manually. Finish voice access in Channel guide after acceptance as usual.
- For development tests, run `python -IB client/radio/matrix/invitations.py` from the repository root in an isolated, pinned Synapse environment.

## Community roles (approval module)

With the matching desktop and single-process Synapse service, open **Community roles**. A homeserver administrator must select and confirm an active local owner once. Verify the full Matrix ID carefully. Ownership does not grant homeserver administration. Ship `hail_roles.py`, `hail_layout.py` and `hail_policy.py` with the registration and invitation modules on upgrades. Keep the client, bootstrap, Synapse and voice authorizer on the same release.

**Ownership** lets the current owner nominate an active directory member. The recipient must accept within 24 hours. A homeserver administrator can propose recovery only for a confirmed deactivated owner. Ownership is separate from @everyone and never transfers Matrix membership, room power or mission command. Before handoff, arrange independent invite and kick power and explicit membership in each managed room for the recipient. The former owner needs View from their own rules or must leave first. Review this before deactivating any account.

- **Roles** lists the highest role first. Drag or use arrows to reorder custom roles. Only the owner can delegate permissions. The fixed Member, Recruit and Guest invitation labels and the implicit @everyone baseline carry no permissions. A role may be displayed as a separate member group.
- **Members** lists the owner, accepted invitation members and accounts added by the owner, not every Matrix account. Add other existing users by local username or full ID. Multiple assignments combine permissions. Assign roles includes viewing the directory. Delegates can only assign non-privileged lower roles to unprivileged lower members; no self-promotion or owner edits. Review changes before confirming.
- **History** displays the most recent 100 role events to authorized users. The database retains account IDs and role history; protect backups. Edits require the current revision. If another user saves first, review your draft, cancel, then refresh before trying again.

**Server members** in the community sidebar shows the highest assigned rank, independently of any mission seat. The community owner sees active local player accounts, including unranked players who were not invited. With **View member list** or **Assign roles**, other users see active directory members. Everyone else sees only their own rank. Search by display name, Matrix ID or rank. The list refreshes on opening, on demand and every 30 seconds while visible. No online-status inference is made.

**Create missions** and **Create organizations** are independent owner-delegated permissions. On a matching approval-enabled standalone bridge, Synapse checks new operations and fleet organizations both during room creation and when writing their Matrix markers. Set up the community owner before planning; a homeserver admin is not an automatic mission planner. Revoking creation rights blocks new missions, but does not prevent the original commander from updating an existing mission’s status. Ordinary room creation, joining, account approval, crew assignments, command of others’ missions and radio access are separate. These rules are not installed on standalone Matrix servers without this module or old bridges; upgrade the bridge and desktop together. Run `client/radio/matrix/roles.py` in the same disposable Synapse environment as invitation tests.

## Managed channels and Discord migration

Open **Channel settings** as community owner. **Channels** creates private categories and text or independent voice rooms, or adopts existing eligible private nets. Use **Permissions** to arrange them and inspect saved rights. A synced room follows the category. An independent room uses its own complete rule set. For each permission, @everyone is followed by role denies, then role allows, then individual exceptions. Denying View can withdraw invitations or remove members. Restoring a permission never joins a room, shares history or opens a microphone. Channel rights restrict native Matrix rights, not the reverse. Membership removal cannot erase an existing copy of a message or key. **Moderation** offers invitations, message removal and membership actions subject to native permissions; a suggested move is an invitation, never a forced join.

1. In Discord, open Server Settings → Server Template. Sync it and copy the template link, not a normal invitation. Do not paste account credentials or personal tokens.
2. Under **Import & export**, fetch by code or official template link, or open template JSON locally. Fetch contacts Discord directly. Check every warning, role and permission override before confirming. Only supported text and voice channels transfer; age-restricted or unsupported channel types are skipped. Ambiguous personal overrides block migration. The importer never transfers members, messages, admin privileges, account credentials, or role assignments.
3. Confirm to append new private rooms. Resolve name conflicts by reviewing a merge or separate copies. Matching clients use the owner-only `layoutCreate` action when the server advertises `importRooms`. This operation has its own pacing and quota, creates a private encrypted room, and links a channel only to a validated net. It does not change the regular Matrix rate limits. Older clients or servers use the slower Matrix creation path. Matrix creates rooms individually; an interrupted import can leave previously created private rooms and unassigned roles. Review the progress report before retrying. Confirm saved permissions, invite members explicitly and finish voice setup in the channel guide.
4. **Export layout** produces a portable JSON template for the same preview and import workflow. This is a sanitized structure, not a database backup. It excludes privileged grants and cannot transfer member-specific or starter-role overrides. Preserve templates privately: room names and access rules may be sensitive. Use volume backups for complete disaster recovery.

**Channel access.** The matching bridge stores listings and reversible channel archives separately from room bindings. Existing channels are not listed for self-service by default. The owner reviews room IDs and View rules before listing them. Community members request access only for themselves after an explicit choice. The server rechecks membership and authorization before inviting; the client still joins through Matrix. Never automatically join accounts or assume channel membership grants a voice connection. Unlisting alone does not revoke membership. Archive is not a history purge. Older clients do not expose these controls; older servers support order edits but not these actions. Run `client/radio/matrix/channelAccess.py` with the pinned disposable Synapse environment.

**Role-based sidebar.** Matching servers advertise `roleSidebar: true` in `info`. The authenticated `layoutSidebar` read returns the signed-in account’s joined layout and permission-filtered listings together. Only IDs already available to the actor are ordered. A policy revision probe normally runs every eight seconds; membership events trigger full refreshes independently. The sidebar offers **Join both** (category and this one child) or **Join** without starting audio. Unlisted rooms remain invitation-only. A server without this capability retains its existing navigation. Test with `client/radio/matrix/roleSidebar.py` and the packaged `--login` exercise.

For shared channels, review the category and room View rules, then use **Channel settings → List by permissions**. For restricted groups use **Community roles** to create a custom role with no administrative permissions and assign it in **Role assignments**. Guest, Member and Recruit are starter labels, not access grants. In **Permissions**, select the category or independent channel, select the custom role and choose **Restrict View to role**. This drafts a denial for @everyone and an allow for the role; other role and individual overrides remain. Check the member preview, review and save permissions before listing anything. A category denial also blocks independent children, including already joined rooms. Review existing exceptions before upgrading: startup reconciliation can remove members and outstanding invitations. Restoring View never silently rejoins anyone or recovers previously downloaded history.

Keep the archive in effect until non-owner memberships and invitations have been removed. Restore archived channels before ownership transfer: the successor must join every managed room and have the required Matrix powers. Unlisting withdraws outstanding directory invitations, not separate manual invitations or completed joins.

The gateway allows `/_hailfreq/registration` but never `/_hailfreq/voice-check`. An independent service credential is provisioned into both private volumes by bootstrap. Stop active calls before upgrading: existing unmanaged sessions are not migrated. See [revocation timing](../livekit-auth/README.md#timing-and-failure-modes). Exercise `client/radio/matrix/layout.py` and `layoutIntegration.py` with the pinned disposable Synapse environment.

## Maintenance

`docker compose stop` pauses services. `docker compose down` removes containers, **not** named volumes. Never use `down -v` for an installation you want to keep. Preserve the project name. Before upgrades, stop the stack, back up all five project volumes (`database`, `matrix`, `pgsecret`, `authkeys`, `mediaconfig`) as a consistent set and protect `.env`. Keep backups private; these volumes include keys and user data. Check your proxy's IP trust and certificate on restart. For a media address change, update `.env` and use `docker compose up -d --build --force-recreate --wait --wait-timeout 180` in a maintenance window. This interrupts voice. Keep the matching source, image versions, external proxy configuration and certificate state with the recovery set. Rehearse restoration on an isolated host before upgrading.

The operator controls the server and can see event metadata. Local checks do not verify WAN connectivity or production readiness.
