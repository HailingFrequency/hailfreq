# Ship radio test bench for Linux

[First call in the Lounge](../../docs/ALPHA.md) · [Operations](matrix/README.md#operations-desk) · [All guides](../../docs/README.md)

This is an experimental test bench, not a release of the Electron client. See [Development](#development) for prerequisites. From the repository root on Linux, run `./ship-radio`. Choose **Run flight check** to start four local stations with real WebRTC tracks over LiveKit and low-volume test tones. **Connect fleet** starts silently. Close the window to stop the relay.

The **Tactical skin** checkbox switches styles without reconnecting. The default artwork is CSS. If you supply all four local images (`mark.webp`, `hull.webp`, `rail.webp`, `bezel.webp`) in `client/radio/rpk/`, the launcher bundles them instead. These images and the generated builds are ignored by Git. Don't redistribute a local build containing private artwork. Both styles use bundled Latin variable fonts (Fontsource Orbitron 5.3.1 and Inter 5.3.2, SIL OFL notices alongside the fonts). No font or image requests leave the local bench.

## What we tested

| Test | Result | Limits |
| --- | --- | --- |
| Four desktop Chromium processes | Automated checks verified separate intercoms, encrypted tracks, selective orders, and push-to-talk release. | One Linux host. The audio check measures virtual outputs, not physical microphones. |
| Linux desktop ↔ Pixel 9 Pro XL over USB, Chrome | The tester heard crew and orders together, dropped orders without losing crew, and reported clear speech in both directions. | One device pair. No measured latency, loss rate, or wireless result. |
| Same phone, Firefox Klar | The tester reported “Radio interrupted.” Chrome subsequently worked. | Cause unresolved. This does not establish that Firefox is incompatible. |

The trusted launcher generates and knows every room key. Encryption of the media does **not** protect this exercise from a malicious launcher. This test does not establish production identity, key rotation, internet reliability or fleet capacity. Please report reproduction steps, browser and OS, and the status text, not pairing codes, tokens, keys or private audio. Use the [private reporting channel](../../SECURITY.md) for security issues.

## Single-window desk

Playback defaults to **Auto**, following the receiving headset for the most recently started active test tone that has a listener. It does not create subscriptions or auto-monitor your microphone. To lock the local mix to one station, select that headset. The selected station hears incoming audio, not its own transmission. **Stop all** stops tones and releases the mic; it doesn't change the headset. **Playback off** stays off until you switch it back or relaunch.

| To hear | Select this headset |
| --- | --- |
| Hammerhead gunner | Hammerhead pilot |
| Hammerhead pilot | Hammerhead gunner |
| Idris engineer | Idris captain |
| Captain on Idris intercom | Idris engineer |
| Captain broadcast | Hammerhead pilot, with Listen to captain enabled |

- The Hammerhead pilot monitors the Idris captain and the Hammerhead gunner. The gunner gets only the pilot. Stop listening on the pilot to drop the captain's track without interrupting the intercom.
- Select **Stop all**. Switch the captain to Idris intercom and send a tone; only the Idris engineer gets it. **Connect fleet** instead of the automated check starts idle without a command monitor.
- Unmute and hold V (window focused) to send the pilot's test signal to the gunner. Optionally choose the microphone explicitly, allow access, unmute and hold V. Use headphones; select the gunner’s headset to hear the return path. Stop all releases the input. No recording feature. Do not use confidential speech.

## Separate station windows

`./ship-radio --stations` opens four independent Chromium processes against one local relay. Each starts connected to its assigned intercom, PTT muted, with no microphone open. Only the pilot's speaker starts on. Windows may overlap; switch by the role in the window title. **Speaker** affects that window only, not subscriptions. If you enable several speakers, your computer mixes their outputs. Use headphones. Close all four windows to exit; use Leave and Join rather than refreshing a page.

1. In the captain window, start **Orders · 660 Hz**. In the gunner window start **Crew · 1100 Hz**. These diagnostic signals continue across focus changes without opening a microphone. You should initially hear only the gunner.
2. On the pilot, click **Listen to captain** to hear both. Stop listening to hear just the gunner again. To hear only what the gunner receives, turn the pilot speaker off, turn the gunner speaker on and send a pilot crew tone. Orders are not forwarded.
3. **Stop all** ends that station's transmission and releases its input. For PTT use **Unmute**, then hold **V** for crew; the captain can instead hold **B** for orders. Unmuting alone uses a test tone. For speech choose **Use microphone…** first, then unmute. Switching windows releases PTT and mutes it. A selected microphone remains open until released, stopped or disconnected. Never use confidential speech.

Each station receives only its own tokens and authorized route keys from a trusted local launcher. This is not independent device enrollment: the launcher knows all keys, the pilot has the orders key even when not monitoring, and leave/rejoin does not rotate keys. No remote clients or public listeners. The original single-window bench remains the default.

`./ship-radio --stations --test` runs the four-process routing check with fake input and muted output. `./ship-radio --stations --audio-test` uses fake input and separate temporary virtual outputs to check Chromium's actual speaker mix without a hardware microphone. `./ship-radio --stations --smoke` shows the muted check. From `client/`, `python -m unittest radio/test_stations.py` checks the launcher split.

## Pixel 9 Pro XL over USB (experimental)

`./ship-radio --phone` puts the Hammerhead pilot on the phone, the gunner and Idris captain on the desktop. This is a private bench test, not Wi-Fi, a native client or production device enrollment. Use a trusted PC and phone, headphones, and non-confidential speech. USB debugging authorizes much more than audio.

1. Install `adb` (Android platform-tools) and `socat` on the PC. On the Pixel, tap Settings → About phone → Build number seven times if Developer options is hidden. Enable Settings → System → Developer options → USB debugging. Use a data cable, unlock and authorize only your own PC. Wireless debugging is not needed.
2. Run `./ship-radio --phone`. It selects exactly one authorized USB `Pixel_9_Pro_XL` by ADB transport ID, not a default device. In Chrome on the Pixel open `http://127.0.0.1:8787/phone` and enter the eight digits from the gunner window. Tap **Pair station**, then **Join**. Use Leave/Join, not refresh. The code works once, for five minutes with five attempts. If it expires, the cable disconnects or the page reloads, close the gunner and relaunch.
3. Start the gunner's crew tone. The phone should hear it. Start the captain's orders tone and tap **Listen to captain** on the phone to add it, then stop listening to hear just the gunner. Stop both tones. On the phone try **Crew** tone in return; it should reach the gunner, not the captain.
4. Stop tones before selecting **Use microphone…**, granting permission and tapping **Unmute** on the transmitting station. Hold the phone's crew button, or hold V on the focused gunner window. Keep Chrome in front with the screen unlocked. Use **Stop all** to release microphones. Close the gunner to end the session and remove the temporary mappings. Close the phone tab, clear its site permissions and turn off USB debugging when finished.

The isolated server uses three private Unix sockets with `adb reverse --no-rebind`: phone loopback TCP 8787 (page), 7880 (signaling), 7881 (ICE-TCP media). No LAN service, certificate installation, or router rules. The local HTTP handoff relies on trusted devices and USB, not TLS. The launcher knows the keys. Chrome must support secure-context microphone capture and LiveKit encrypted frames. No unencrypted fallback.

`./ship-radio --phone --test` needs `socat` but not `adb`. It substitutes another network namespace and touch-enabled desktop Chromium for Android/ADB. It tests the socket bridge, one-time pairing, encrypted tones in both directions, orders monitoring, synthetic microphone, touch release and muted rejoin without touching a device or a physical microphone. From `client/`, `python -m unittest radio/test_usb.py` checks device selection and partial setup cleanup.

## Pixel over home Wi-Fi (experimental, opt-in)

Use a trusted private LAN and trusted devices. This is a pilot-only exercise, not a public service. No router, firewall, system trust store or debugging changes are required by the launcher. Never forward these ports. Use headphones and non-confidential speech.

1. Check the Linux prerequisites below plus OpenSSL, `socat`, JDK and the [Android build requirements](android/README.md). Select the desktop's **active private IPv4** on the phone's subnet. Run `./ship-radio --lan PRIVATE_IP --prepare`, substituting that IP. This builds and checks `client/radio/build/android/HailingFrequency.apk` without starting listeners. Transfer that file directly to your own phone and install it. Keep it private: it includes the LAN IP and the public server certificate, not the key or artwork. Rebuild and reinstall if the address or certificate changes. The per-IP certificate lasts 30 days; after expiry move the corresponding private `~/.local/share/hailfreq/lan/PRIVATE_IP` directory aside before preparing again.
2. Disconnect USB. Use home Wi-Fi as the phone's active connection, not a VPN or guest network. Run `./ship-radio --lan PRIVATE_IP` on the desktop. In Hailing Frequency on Android, tap **Connect**. The helper checks the server certificate and opens Chrome. If needed use the gunner's QR after Connect. It encodes only the phone-local page address, never the one-use code. Enter the gunner's code on the phone within five minutes, then **Pair station → Join**. Keep that tab in front. Don't refresh.
   On Android 17, Chrome may need **Settings → Apps → Chrome → Permissions → Nearby devices** for local network access. The helper loads the page, but Chrome opens the voice connection separately. You can revoke this permission after testing.
3. Repeat the USB tone and microphone sequence above. Expand **Connection quality** while receiving. Jitter and server RTT are in milliseconds; loss is the change between inbound samples. Missing statistics show a dash. These are local diagnostics, not mouth-to-ear latency. No speech is recorded by this check.
4. Stop tones and try a brief Wi-Fi interruption. On detected loss the station stops the outgoing track, closes the input and mutes. After Wi-Fi returns, use **Join** in the same tab. If the companion or desktop isn't reachable yet, Join stays muted and asks you to check the link. Wait for home Wi-Fi and the active companion, then tap **Join** again. The gateway check runs before Chrome downloads the encryption worker; an actual encryption failure still stops the radio. Check that you hear crew but are muted, with microphone off and command monitoring off. The displayed rejoin time starts at Join, not at network loss. If the phone changes IP, credentials expire or the tab reloads, restart the exercise and pair again. End with **Stop all**, close the tab, tap **Stop** in the helper and close the gunner. The helper also has a 30-minute timer.

The only host listeners are on the selected address: TCP 9443 for TLS 1.3 page, pairing and WebSocket traffic; TCP 7881 for ICE-TCP. The helper pins a locally generated leaf, forwarding Chrome's loopback traffic; other phone apps can also reach this loopback port. The server allows the station page and one pilot claim on the selected subnet, limits media/signaling to the claiming IP and keeps LiveKit administration inside the isolated namespace. The phone always gets the built-in style. An IP check is not user authentication. The launcher still knows all exercise keys. The link check watches transport availability while the microphone is selected or a tone is transmitting; it cannot detect every stall or guarantee a release deadline on Android.

`./ship-radio --lan --test` needs a JDK, OpenSSL, `socat` and `nsenter`, but no Android SDK, phone, ADB or real LAN listener. It uses an isolated virtual Ethernet pair, the Java link transport, touch Chromium and synthetic input. It tests encrypted tones, opt-in diagnostics, a browser offline notification, independent media and signaling socket cuts during PTT, and deliberate muted rejoins. A reset message from the socket bridge at the cut is expected. This is not evidence of actual Wi-Fi, Android service behavior, or physical microphone performance.

### Physical Wi-Fi check (2026-12-23)

A Pixel 9 Pro XL running Android Chrome and a Linux desktop exchanged speech over home Wi-Fi. With USB unplugged, the pilot heard crew and orders together and could drop orders without losing crew. In a separate recovery test with companion 1.1, USB was connected for diagnostics only, with no radio port forwarding. The tester switched Wi-Fi off, tried to transmit, restored Wi-Fi and rejoined in the same tab. Voice worked again only after **Join → Use microphone → Unmute → hold Crew PTT**. Rejoining did not arm the microphone or resume transmission.

The station measured **495 ms from tapping Join to ready** on that one recovery. This excludes time waiting for Wi-Fi, microphone selection and the next PTT press. It is not a measurement of speech latency or a guarantee for other networks. The automated tests separately cover losing the link *during* a held PTT press.

## Development

`./ship-radio --audio-test` exercises the actual Chromium output through a temporary PipeWire/PulseAudio virtual sink with `pactl` and `parec` (Linux desktop). It measures only this sink’s monitor, never a physical input or the desktop mix, and removes the sink afterward. Standard tests below deliberately mute the browser and alone cannot establish audible playback.

The bench uses the desktop’s [ShipRadio](../src/renderer/voice/ShipRadio.ts) and [NetConnection](../src/renderer/voice/NetConnection.ts). [fleet.ts](../src/renderer/voice/fleet.ts) compiles the same [fixed exercise manifest](flight.json) for both grant issuance and routing. In the default single-window mode, one browser controls all stations, generates a key per room in memory, and has access to all test credentials. These are separate WebRTC connections, not separate security domains. The relay sees the room IDs and identities. Monitoring changes delivery, not cryptographic membership. This bench has no Matrix login, cross-device enrollment, secure rekey or host-exclusion proof. For Matrix accounts and assignments in the alpha desktop, use [Operations → Radio desk](matrix/README.md#try-a-small-operation) instead.

Tests: `./ship-radio --test` (headless) or `./ship-radio --smoke` (visible). Both force Chromium's synthetic input device and mute speaker output. They check server membership, direction grants, GCM metadata, decoded tone frequencies, bytes received, drop/rejoin, PTT, release, blur, input and teardown. Screenshot: `client/radio/build/routing.png`. Client checks from `client/`: `npm run test:unit`, `npm run lint`, `npm run lint -- -p radio/tsconfig.json`.

For a fresh checkout use Node 24+ with native TypeScript stripping, `npm ci --ignore-scripts` in `client/`, uv with Python 3.12, iproute2, `unshare` with unprivileged user and network namespaces, a Playwright Chromium installation (`uvx --from playwright==1.66.1 playwright install chromium`) and the official Linux AMD64 LiveKit Server 1.14.1 executable at `client/radio/build/livekit-server`. The executable and generated files are deliberately ignored. Use a graphical session for interactive, smoke and audio runs. Keep Python assertions enabled (`PYTHONOPTIMIZE` unset). Run as an ordinary user, not with sudo. The launcher builds before entering the isolated network namespace. No external voice service or hosting account is needed. If grants expire, close and relaunch the window.
