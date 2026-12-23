# Local ship radio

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

`./ship-radio --stations --test` runs the four-process routing check with fake input and muted output. `./ship-radio --stations --audio-test` uses fake input and separate temporary virtual outputs to check Chromium's actual speaker mix without a hardware microphone. `--stations --smoke` shows the muted check. From `client/`, `python -m unittest radio/test_stations.py` checks the launcher split.

## Pixel 9 Pro XL over USB (experimental)

`./ship-radio --phone` puts the Hammerhead pilot on the phone, the gunner and Idris captain on the desktop. This is a private bench test, not Wi-Fi, a native client or production device enrollment. Use a trusted PC and phone, headphones, and non-confidential speech. USB debugging authorizes much more than audio.

1. Install `adb` (Android platform-tools) and `socat` on the PC. On the Pixel, tap Settings → About phone → Build number seven times if Developer options is hidden. Enable Settings → System → Developer options → USB debugging. Use a data cable, unlock and authorize only your own PC. Wireless debugging is not needed.
2. Run `./ship-radio --phone`. It selects exactly one authorized USB `Pixel_9_Pro_XL` by ADB transport ID, not a default device. In Chrome on the Pixel open `http://127.0.0.1:8787/phone` and enter the eight digits from the gunner window. Tap **Pair station**, then **Join**. Use Leave/Join, not refresh. The code works once, for five minutes with five attempts. If it expires, the cable disconnects or the page reloads, close the gunner and relaunch.
3. Start the gunner's crew tone. The phone should hear it. Start the captain's orders tone and tap **Listen to captain** on the phone to add it, then stop listening to hear just the gunner. Stop both tones. On the phone try **Crew** tone in return; it should reach the gunner, not the captain.
4. Stop tones before selecting **Use microphone…**, granting permission and tapping **Unmute** on the transmitting station. Hold the phone's crew button, or hold V on the focused gunner window. Keep Chrome in front with the screen unlocked. Use **Stop all** to release microphones. Close the gunner to end the session and remove the temporary mappings. Close the phone tab, clear its site permissions and turn off USB debugging when finished.

The isolated server uses three private Unix sockets with `adb reverse --no-rebind`: phone loopback TCP 8787 (page), 7880 (signaling), 7881 (ICE-TCP media). No LAN service, certificate installation, or router rules. The local HTTP handoff relies on trusted devices and USB, not TLS. The launcher knows the keys. Chrome must support secure-context microphone capture and LiveKit encrypted frames. No unencrypted fallback.

`./ship-radio --phone --test` substitutes another network namespace and touch-enabled desktop Chromium for Android/ADB. It tests the socket bridge, one-time pairing, encrypted tones in both directions, orders monitoring, synthetic microphone, touch release and muted rejoin without touching a device or a physical microphone. From `client/`, `python -m unittest radio/test_usb.py` checks device selection and partial setup cleanup.

## Development

`./ship-radio --audio-test` exercises the actual Chromium output through a temporary PipeWire/PulseAudio virtual sink with `pactl` and `parec` (Linux desktop). It measures only this sink’s monitor, never a physical input or the desktop mix, and removes the sink afterward. Standard tests below deliberately mute the browser and alone cannot establish audible playback.

The renderer uses `src/renderer/voice/ShipRadio.ts` and the client’s `NetConnection`. `fleet.ts` compiles the same fixed exercise manifest for both grant issuance and routing. One browser controls all stations, generates a key per room in memory, and has access to all test credentials. These are separate WebRTC connections, not separate security domains. The relay sees the room IDs and identities. Monitoring changes delivery, not cryptographic membership. No Matrix login, cross-device enrollment, secure rekey, host-exclusion proof or integration into the main Electron navigation yet.

Tests: `./ship-radio --test` (headless) or `./ship-radio --smoke` (visible). Both force Chromium's synthetic input device and mute speaker output. They check server membership, direction grants, GCM metadata, decoded tone frequencies, bytes received, drop/rejoin, PTT, release, blur, input and teardown. Screenshot: `client/radio/build/routing.png`. Client checks from `client/`: `npm run test:unit`, `npm run lint`, `npm run lint -- -p radio/tsconfig.json`.

For a fresh checkout use Node 24+ with native TypeScript stripping, `npm ci --ignore-scripts` in `client/`, uv, iproute2, user/network namespaces, a Playwright Chromium installation (`uvx --from playwright==1.66.1 playwright install chromium`) and the official Linux AMD64 LiveKit Server 1.14.1 executable at `client/radio/build/livekit-server`. The executable and generated files are deliberately ignored. Run as an ordinary user, not with sudo. The launcher builds before entering the isolated network namespace. No external voice service or hosting account is needed. If grants expire, close and relaunch the window.
