# Packaged Linux first-run, Matrix login and ship radio tests

From the repository root on Nobara x86-64:

```sh
bash client/radio/packaged/run.sh HEAD
```

Omit the revision for `HEAD`. Use a trusted commit or reviewed `git write-tree` ID and a matching installed `client/node_modules` directory (Node 22.12+ with npm). Requires Git, Bash, GNU coreutils, tar, curl, unzip, Bubblewrap with user namespaces, and `kwin_wayland` with `--virtual`. No running graphical session or Xvfb is required.

The script exports the committed client, copies dependencies into scratch and runs `npm run build` and `electron-builder --linux dir --publish never`. It downloads the locked Electron ZIP from GitHub and checks it against the installed Electron package's SHA-256 list. To reuse a local archive instead, set `ELECTRON_ZIP` to its **absolute** path. No installed Electron binary or Playwright browser download is necessary. The scratch build is removed on exit.

The test checks the five `afterPack` fuses, then runs two copies of `release/linux-unpacked/hailfreq-client` in one private virtual Wayland session. Bubblewrap isolates the network (loopback only), PID tree, devices, runtime directory and homes. Each process has its own temporary user-data directory. Playwright connects to the renderers via private CDP, not the disabled Node inspector. The test checks the ASAR URL, preload version IPC, empty settings, profile-specific storage across reloads and independent first-run form state. It never submits the form. A successful run ends with `PASS: two packaged clients, isolated profiles, preload IPC and first-run UI`.

The sandbox also needs `dbus-run-session`, `dbus-uuidgen`, GNOME Keyring and libsecret. It uses a private session bus and temporary login keyring, **not the user's wallet**. With the libsecret backend selected, it saves a randomly generated test envelope through the real preload IPC, verifies no plaintext fallback file, checks profile separation, restarts the first process, loads the envelope and clears it. No Matrix credentials from a real account are used.

## Real login and process restart

Run `bash client/radio/packaged/run.sh HEAD --login` for the separate login test. This replaces the synthetic keyring check with two real logins on a disposable Synapse. It requires `certutil` (NSS), `ip`, `unshare`, libseccomp and the offline `uv` environment used by `sh client/radio/matrix/run.sh` (Python 3.12, matrix-synapse 1.167.1 and Playwright 1.66.1). Run the Matrix lab first to populate that cache.

The packaged clients share a private loopback network with Synapse. Each profile trusts a temporary CA only in its own NSS store. Separate HTTPS listeners count requests to the same homeserver without recording payloads. The test registers users without logging in, signs in via the ordinary forms, checks cross-signing upload, secret storage, key backup creation and sync, acknowledges the disposable recovery screen without recording the key, and skips audio setup.

One client restarts while the other stays open. The test requires the same saved device, fingerprint and credentials, both SDK stores, a fresh identity check and sync, and no new login or setup. Success ends with `PASS: two packaged clients, real Matrix sessions and encrypted restart`.

## Three stations on two ships

Run `bash client/radio/packaged/run.sh HEAD --radio` after the [Matrix lab](../matrix/README.md#reproduce-on-linux). In addition to the login prerequisites, install the matching `server/livekit-auth/node_modules`, build `client/radio/build/livekit-server` as for the bench, and provide `pipewire`, `wireplumber`, `pipewire-pulse`, `pactl` and `parec`. The launcher builds the authorization service from the same revision. It adds a dummy network interface for WebRTC in the private namespace, with no default route. Synapse, the station endpoint and LiveKit use disposable credentials. Only the sandbox's own PipeWire server and virtual sink are available.

The test signs in a commander, pilot and gunner. It creates an organization as a fixture, then uses the desktop controls for invitations, private circuits, assignments, muted entry and push-to-talk. The commander and gunner transmit different synthetic tones. The test checks remote tracks at the mixer and measures both frequencies at the pilot's virtual output, including crew alone after dropping orders and silence on release. The gunner must not receive orders.

Global PTT requires `/usr/bin/python3` with PyGObject/Gio. Only inside the radio sandbox, the launcher masks portal auto-activation and the driver supplies a private GlobalShortcuts service. The actual packaged helper registers its identity, binds only publishable routes and reports a held key while muted without capture. The driver verifies the commander window is not focused, sends shortcut signals, and checks decoded orders, competing key suppression and silence on release or portal session loss. The gunner's global crew key remains held during revocation. The fixture does not test physical keys, the desktop consent dialog or a running game. Run `/usr/bin/python3 -IB client/radio/packaged/test_station_portal.py` for the independent private-bus lifecycle tests.

The pilot process exits and reopens on the same device. Explicit muted rejoin must recover both talkers without another login or encrypted key send. Removing the gunner from the organization during transmission must stop capture, yield HTTP 403 on recheck and disconnect the pilot without interrupting the commander. A smaller roster uses a new private crew room, three fresh encrypted sends and audible orders at the virtual output. Finally the pilot logs out; the test checks the homeserver response, saved credential removal and deletion of both SDK databases. Success ends with `PASS: three packaged clients, encrypted crew and orders`.

The pilot opts into extra fan suppression without opening the microphone. The choice must survive a process restart without changing the commander's setting. After rotation, the commander enables it and switches from crew to orders twice. On the first orders press, the harness holds the connection between the two worklets for at least 50 ms of audio clock time. The downstream processor must survive this initial gap and deliver the tone once connected. The test checks actual WebRTC sender tracks, a fresh processed output for the next audience, ended input clones and output tracks on release, and silence at the pilot. During another held transmission it injects a worklet error notification, requiring immediate capture and sender shutdown, a visible failure message and silence at the pilot. This exercises the error handler, not a real processor crash, speech quality or fan attenuation.

The pilot's **Radio mix** test measures each tone separately in both channels of the virtual sink. It checks priority reduction and recovery, command silence and mute, per-speaker gain and mute, circuit and master levels, opposite hard pans and reset. It also injects a detector error notification and checks that both circuits remain audible at normal levels. Balance, volume and mute overrides must survive pilot restart and be removable, with local mix storage cleared at sign-out. This does not test headphone fit, speech intelligibility, or physical channel mapping.

The radio exercise also requires PySide6 (Qt Quick, QML, SVG) and the LayerShellQt Wayland plugin and QML module. It enables the native overlay on two stations and waits for a rendered frame before checking the matching in-panel preview. It exercises changing corners, mic states, crew and orders TX, concurrent RX, monitor drop, disabling during a live transmission and an unchecked option after restart. This is a virtual desktop, not a test over a running game.

All modes use the packaged directory, not AppImage mounting. They do not test OS reboot, lost-device recovery, KWallet, SSO, WAN behavior or physical audio. Virtual KWin with native Wayland keeps the Electron sandbox intact.
