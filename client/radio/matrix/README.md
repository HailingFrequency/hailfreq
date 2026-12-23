# Operations → Ship radio (development branch)

This is the first desktop integration, separate from `./ship-radio`. It needs the client **and** `server/livekit-auth` built from this branch. The normal Matrix login supplies identity. The auth service needs access to Synapse and must be available at `/lk-auth/station` on the homeserver origin. The public LiveKit URL must work from every client. Use HTTPS/WSS outside the isolated lab. Do not use confidential speech.

## Try a small operation

1. Start with a Matrix Space for your organization. The commander should administer it and create the operation in Operations. Invite the participants to both Spaces. Each person accepts the intended Matrix invitations in Operations. Verify room IDs, not just display names. Do not give everyone admin power.
2. Select the operation and **Ship radio**. One member of each ship chooses **Create a private circuit**, names it and invites exactly the rest of that crew. Create a separate orders circuit containing only the commander and designated listeners. The creator is automatically included and normally issues that circuit's media key. Send the returned room IDs to the commander. These are identifiers, not keys.
3. Accept circuit invitations. In **Assign crew**, the commander selects the organization, enters a ship name and the same crew room ID for everyone aboard that ship, including themselves on their ship. Use distinct names and IDs for other ships. Only tick **Orders** for listeners. Supply the orders room ID if used. Blank rows stay pending. **Activate roster** writes Matrix state and replaces the assignment snapshot. Use a single editor. If a write fails, check the roster before trying again.
4. **Check assignment**. Check the displayed audience. The designated lead of each circuit chooses **Issue new … key** once per deployment. Key events are encrypted timeline messages, not state events. Allow time to sync. If a device cannot decrypt the latest key, fix Matrix encryption first. The lead can issue a new one; everyone on that circuit must rejoin.
5. Leave other voice nets on this server. **Join muted** connects crew and the commander's outgoing orders route. Listeners can opt in or out of orders independently. **Use microphone → Unmute → hold to talk** with the mouse or Space on a focused talk button. Release or switch focus to stop transmission. Leave to end capture. Leaving the panel disconnects the station. No voice activation, toggle or global hotkeys on this path yet.

## Trust boundaries

- The auth service sees the Matrix bearer credential, room state and roster. It checks current joined rooms, authorized organization link, active operation, commander-authored roster and exact private circuit membership. Role labels and game handles grant nothing. The station namespace is separate from legacy voice rooms. The LiveKit grants allow microphone publishing on crew and commander-only publishing on orders, not data messages. The service does not receive the plaintext radio key through the station endpoint.
- The room name changes with operation, roster, organization link and pertinent membership events. Clients stop on relevant state changes and recheck authorization and current key IDs every 15 seconds. Join tokens last 60 seconds at issuance. Token expiry is **not** server-side eviction of established sessions. This is not instant revocation against an uncooperative client. Remove departed members from the underlying encrypted rooms, update the roster and issue fresh keys before resuming. Old keys cannot be recalled. A changed crew can use a fresh room.
- The test assumes trusted services, device enrollment and circuit leads. It does not prove device verification, durable key recovery, malicious-server resistance or security at scale. Matrix state (including assignments) is not secret. The current client uses in-memory Matrix crypto and the loaded timeline, so a restart may require fresh key distribution. No media keys or bearer tokens belong in reports.

## Reproduce on Linux

Install the [bench prerequisites](../README.md#development), libseccomp, and dependencies with `npm ci` in `client` and `server/livekit-auth`. From the repository root:

```sh
npm --prefix server/livekit-auth test
npm --prefix client run test:unit
sh client/radio/matrix/run.sh
```

The last command builds a test-only Vite entry, resolves Python dependencies with uv, then launches disposable Synapse, livekit-auth, LiveKit and three separate Chromium contexts in a Linux network namespace without a default route. It uses temporary users, the real Matrix SDK and station component, fake microphones and muted output. The harness routes `/lk-auth/station` directly to the local service instead of running Caddy. It checks scoped key decryption, simultaneous decoded crew and orders tracks at the pilot, no orders at the gunner, dropping orders without losing crew, and leaving the organization during held PTT (capture stops and the next authorization returns 403). This does not test the packaged Electron shell, physical audio output, WAN conditions or speech latency.
