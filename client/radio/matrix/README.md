# Operations → Ship radio (development branch)

This is the first desktop integration, separate from `./ship-radio`. It needs the client **and** `server/livekit-auth` built from this branch. The normal Matrix login supplies identity. The auth service needs access to Synapse and must be available at `/lk-auth/station` on the homeserver origin. The public LiveKit URL must work from every client. Use HTTPS/WSS outside the isolated lab. Do not use confidential speech.

## Try a small operation

1. Start with a Matrix Space for your organization. The commander should administer it and create the operation in Operations. Invite the participants to both Spaces. Each person accepts the intended Matrix invitations in Operations. Verify room IDs, not just display names. Do not give everyone admin power.
2. Select the operation and **Ship radio**. One member of each ship chooses **Create a private circuit**, names it and invites exactly the rest of that crew. Create a separate orders circuit containing only the commander and designated listeners. The creator is automatically included and normally issues that circuit's media key. Send the returned room IDs to the commander. These are identifiers, not keys.
3. Accept circuit invitations. In **Assign crew**, the commander selects the organization and enters each ship name. Only tick **Orders** for listeners. Pick your own crew and orders rooms from the matching private rooms; check the full ID if names repeat. For another ship, enter the ID supplied by its lead and use the fill button for remaining seats. Do not join that ship just to find its room. Blank rows stay pending. **Activate roster** replaces the assignment snapshot. Use a single editor. If a write fails, check the roster before trying again.
4. **Check assignment**. Check the displayed audience. The designated lead of each circuit joins first. **Join muted** creates a key automatically only if the lead can establish that the current generation has no key in the available history. A roster change creates a new generation. It does not silently admit anyone or restore transmission. Use **Issue new … key** for deliberate manual replacement. Key events are encrypted timeline messages, not state events. Allow time to sync. If a device cannot decrypt the latest key, fix Matrix encryption first. The lead can issue a new one; everyone on that circuit must rejoin.
5. Leave other voice nets on this server. **Join muted** connects crew and the commander's outgoing orders route. Listeners can opt in or out of orders independently. **Use microphone → Unmute → hold to talk** with the mouse or Space on a focused talk button. Release or switch focus to stop local button transmission. **Leave** ends capture. Leaving the panel disconnects the station.

## Push-to-talk while playing

1. After **Join muted**, open **Set up global PTT**. Choose separate, unused controls for crew and orders. Only routes you can speak on appear. Set unwanted routes to **Off**. Select **Enable global PTT**. No game files or bindings are changed.
2. Check the displayed assignments. Before choosing a microphone, hold each key and look for **Held · muted** next to the correct audience. It must disappear when you let go. If not, disable global PTT and use the local buttons.
3. Release all keys. Select **Use microphone → Unmute**, then switch to the game. Global keys work outside Hailfreq, including other apps, unless restricted. Hold one at a time. Pressing a second key never transfers a live transmission; release and press again to switch. **Mute** stops transmission; **Disable global PTT** unregisters the controls. A 60-second global hold also disables the shortcuts as a stuck-key precaution. Enable them explicitly each time you rejoin.

Linux uses the desktop's GlobalShortcuts portal. It requires `/usr/bin/python3` with PyGObject/Gio and a supporting portal backend. On explicit enable, Hailfreq creates a hidden `org.hailfreq.client.desktop` entry in the user applications directory if none is installed. This identifies the portable app to the portal, does not enable autostart and never replaces an existing entry. Review the desktop prompt or previously assigned shortcuts. The desktop may reserve keys and may remember assignments. Hailfreq does not read raw Linux keyboard devices.

Windows offers F1–F24 and mouse side buttons 4/5. A local Windows PowerShell helper samples only assigned buttons using GetAsyncKeyState. Very short taps can be missed; hold to speak. Avoid controls already bound in other voice apps. If permissions are denied or the helper stops, the local talk buttons are still available.

Focused-app restrictions use the existing sampled window title/process check, not a game integration or security boundary. With that option enabled, Ship radio blocks global PTT without a matching focus result. Wayland cannot provide the required foreground information; use local buttons if you require focus restrictions.

## Radio overlay

After **Join muted**, choose a corner and enable **Show radio overlay**. It is off on every new station session. The read-only panel sits over the desktop, not just the game, and may be visible on a stream or screen share. It never reads game state. Leave the station or uncheck the option to remove it.

- **MIC OFF** means no capture device is selected. **MUTED** means a mic is selected but PTT is blocked. **READY** means PTT is available, not that anyone can hear you.
- **KEYING** is local setup. **TX CREW** or **TX ORDERS** means the local track has been published, not that anyone received it.
- **RX** shows a received PTT track, even during silence. Names are shortened Matrix localparts, not verified in-game handles. A count indicates additional concurrent transmitters. Orders show **Off** when not monitored and **Transmit only** for the commander.

Wayland needs a compositor with layer-shell support and `/usr/bin/python3` with PySide6 (Qt Quick, QML, SVG) and the LayerShellQt QML module. Windows and X11 use a separate non-focusable Electron window. Exclusive fullscreen or compositor policy may hide overlays; try borderless windowed mode. Overlay failure does not stop or mute the radio.

## Radio mix

After **Join muted**, expand **Radio mix**. These controls change only your playback. They do not change the microphone, who may listen or speak, which circuits you join, or anyone else's audio. A locally silenced transmission can still show up on the HUD.

- **Radio master** controls the station, not regular voice nets. Use the crew and orders sliders for independent volume and stereo balance. Center is the default. For headphones, try crew slightly left and orders slightly right. Keep both centered for mono playback.
- Orders controls are available only to assigned listeners. Select **Listen to orders** to actually receive that circuit. **Orders priority** lowers the crew signal by 60% by default during audible orders. Adjust **Crew reduction** from 0 to 100% or disable priority. This responds to audio level, not speech recognition: background noise can trigger it and very quiet audio may not. It holds for 180 ms through short gaps and fades back to your chosen level. A muted commander, silent track or zero orders volume won't keep crew ducked. If the detector fails, the mix still plays without automatic reduction.
- Adjust or locally mute individual speakers by full Matrix ID. This follows the person across circuits and operations. **Reset radio mix** restores centered, full-volume defaults and clears all of your local speaker overrides, including mutes for people outside this roster.

This device stores the mix per Matrix user in local browser storage, including IDs of speakers with overrides. Settings survive a normal restart; explicit sign-out clears them. Blocked storage limits changes to the current station session. No audio samples, credentials or room keys are saved by the mixer.

## Fan noise

Ship radio already requests browser noise suppression with automatic gain off. If fans are still audible, select **Extra fan suppression** after **Join muted** and before **Use microphone**. This adds a local RNNoise filter on outgoing crew and orders speech during push-to-talk. A gentle volume reduction between words softens residual noise without cutting the signal to silence. It does not affect incoming audio, other apps or ordinary voice nets. The filter is off by default and the choice is saved in this profile. Selecting it does not open the microphone.

Leave and rejoin to change the filter. Compare with it off if quiet words sound softer or the extra processing adds noticeable delay. A new filter starts with each press so previously buffered audio cannot follow you to another circuit. If setup fails, rejoin and turn the option off to use the standard microphone path.

## Trust boundaries

Run **one** [station authorization service](../../../server/livekit-auth/README.md) per LiveKit namespace. It retains Matrix credentials in process memory for short-lived authorization leases, checks membership every 5 seconds and sweeps station participants every 3 seconds. These are polling intervals, not guaranteed removal times. Existing or refreshed tokens can still connect between sweeps. The lab checks that an idle LiveKit participant without a client-side leave handler receives `PARTICIPANT_REMOVED` after leaving the organization.

- The auth service sees the Matrix bearer credential, room state and roster. It checks current joined rooms, authorized organization link, active operation, commander-authored roster and exact private circuit membership. Role labels and game handles grant nothing. The station namespace is separate from legacy voice rooms. The LiveKit grants allow microphone publishing on crew and commander-only publishing on orders, not data messages. The service does not receive the plaintext radio key through the station endpoint.
- The room name changes with operation, roster, organization link and pertinent membership events. Clients stop on relevant state changes and recheck authorization and current key IDs every 15 seconds. Join tokens last 60 seconds at issuance. Token expiry is **not** server-side eviction of established sessions. This is not instant revocation against an uncooperative client. Remove departed members from the underlying encrypted rooms, update the roster and issue fresh keys before resuming. Old keys cannot be recalled. A changed crew can use a fresh room.
- The test assumes trusted services, device enrollment and circuit leads. It does not prove independent device verification, recovery after disk loss, malicious-server resistance or security at scale. Matrix state (including assignments) is not secret. Key discovery searches the live timeline and up to three additional pages of 50 events per attempt. Incomplete history without a matching key, or an unreadable newer event from the lead, blocks automatic rotation. Use dedicated rooms and a single active lead device. No media keys or bearer tokens belong in reports.

## Restarting the desktop app

After reopening, **Check assignment** waits for the active operation and for each local circuit to include the latest event reported by the homeserver. If the check times out, leave the microphone off and check again once sync catches up. Before automatic issuance, a lead with no matching key checks the latest event again and rescans the timeline. A temporarily empty local room is not evidence that the crew needs a replacement key.

- Complete Matrix encryption setup before quitting. Each homeserver, account and device has its own encrypted Matrix Rust SDK store in the desktop profile. The random store key and expected device fingerprint travel with the saved login inside Electron safeStorage, not app settings. Linux needs an unlocked keyring; the packaged app refuses basic_text and unknown backends. The development-only plaintext test switch is for disposable accounts only.
- Reopening checks the saved identity against the homeserver and the local fingerprint before starting sync. A network error, missing database, interrupted setup or locked keyring does not automatically erase the login. Retry after resolving a temporary problem. A legacy in-memory device cannot be reconstructed; sign in as a new device and use your existing recovery key. Signing in again replaces the stored login. Failure to recover an old device is not remote revocation: review old devices in your Matrix account.
- Quitting is not signing out. Explicit sign-out attempts Matrix logout and clears the local SDK store and saved login. Keep the separate Matrix recovery key safe. Do not copy a live profile between computers or assume local persistence replaces account backup. No radio auto-join or microphone activation on startup.

## Reproduce on Linux

Install the [bench prerequisites](../README.md#development), libseccomp, and dependencies with `npm ci` in `client` and `server/livekit-auth`. From the repository root:

```sh
npm --prefix server/livekit-auth test
npm --prefix client run test:unit
sh client/radio/matrix/run.sh
```

The [packaged Linux tests](../packaged/README.md) separately check first-run isolation and the keyring, real Matrix login and restart (`--login`), and the three-station exercise with measured virtual audio output and logout (`--radio`).

The last command builds a test-only Vite entry, resolves Python dependencies with uv, then launches disposable Synapse, livekit-auth, LiveKit and three separate Chromium contexts in a Linux network namespace without a default route. It uses temporary users, the real Matrix SDK and station component, fake microphones and muted output. The harness routes `/lk-auth/station` directly to the local service instead of running Caddy. It checks scoped key decryption, simultaneous decoded crew and orders tracks at the pilot, no orders at the gunner, dropping orders without losing crew, and leaving the organization during held PTT (capture stops and the next authorization returns 403). The pilot uses a disposable persistent Chromium profile. Its browser process is closed and relaunched; the runner retains only its test credentials in memory and checks the fingerprint, both decrypted circuits and muted entry. After a roster reduction, the test requires old keys to be rejected and new keys to arrive through muted join. It also checks duplicate-writer exclusion and SDK database removal on logout. This lab does not test the OS keyring, packaged Electron shell, physical audio output, WAN conditions or speech latency.