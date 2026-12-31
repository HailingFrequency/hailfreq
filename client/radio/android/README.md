# Android Wi-Fi link for the radio test bench

This experimental helper connects a phone to the [Linux pilot station](../README.md#pixel-over-home-wi-fi-experimental-opt-in). It isn't a mobile Hailfreq client. For a wired test, follow the [USB instructions](../README.md#pixel-9-pro-xl-over-usb-experimental) instead.

For the normal build, run `./ship-radio --lan PRIVATE_IP --prepare` from the repository root with the desktop’s active private IPv4 in place of `PRIVATE_IP`. This creates or reuses the gateway certificate, builds the APK and verifies it.

To run the build and verification separately, start in `client/`. Set `DESKTOP_IP` to the desktop’s RFC 1918 IPv4 and `PUBLIC_PEM` to its **public self-signed server certificate** (matching IP SAN), not the private key. For a gateway prepared as above:

```sh
PUBLIC_PEM="$HOME/.local/share/hailfreq/lan/${DESKTOP_IP:?}/cert.pem"
radio/android/build.sh "$DESKTOP_IP" "$PUBLIC_PEM"
python3 radio/android/verify.py "$DESKTOP_IP" "$PUBLIC_PEM"
```

Build host: Linux, Bash, JDK (tested with 25), Python 3 with assertions enabled (no `-O` or `PYTHONOPTIMIZE`), OpenSSL, zip and Android SDK platform 34 / build-tools 34.0.0 at `$ANDROID_HOME` or `~/Android/Sdk`. The direct build uses the installed tools, not Gradle or downloads. The signed APK is `radio/build/android/HailingFrequency.apk`. Only the IP and parsed public leaf are packaged as assets. Rebuild and reinstall on IP or certificate change. Keep the APK private to your LAN users; it discloses the endpoint. Keep `${XDG_DATA_HOME:-$HOME/.local/share}/hailfreq/android-signing/` private and backed up for signing updates. This APK signing identity is unrelated to gateway TLS.

## Phone (Android 10+ for the TLS 1.3 gateway)

The [helper manifest](AndroidManifest.xml) specifies version 1.1, minimum API 28 and target API 34. Use Android 10 or newer for TLS 1.3. Install only your own verified build, join the desktop Wi-Fi (active network, no VPN), start the desktop LAN radio and tap **Connect**. After local bind and TLS verification, the app opens Chrome. If needed, open `http://127.0.0.1:18787/phone` manually in Chrome while the app reports an active link. Use **Stop** in the helper or foreground notification; removing the helper task also stops it. The service has a 30-minute timer (Android may defer it during deep sleep). Android 13+ may show the service only in Active apps, not the notification drawer. There is no notification permission prompt. No adb, JVM, client credentials, system CA changes, mic or camera permissions are needed by the helper.

After switching Wi-Fi off and on, wait until home Wi-Fi is active again. If the link is still running, use **Join** in the original paired Chrome tab, not **Open Chrome** or a refresh. On startup only, the helper retries missing routes for up to ten seconds. It does not use cellular, retry TLS failures, or re-enable transmission. If the desktop reports the exercise has ended, relaunch it and pair with a new code.

The loopback listener is not Chrome-exclusive: other apps on the same phone can reach it. Use only a trusted phone. Keep server-side pairing, Host/Origin and route checks enabled. The helper copies opaque bytes, including WebSocket upgrades, to **only** the configured Wi-Fi IP on TCP 9443 using private trust, HTTPS endpoint verification and exact leaf comparison. No HTTP parsing, proxy selection or LiveKit ICE relay. Losing Wi-Fi requires reconnecting; an active listener does not guarantee ongoing desktop reachability.

## Linux transport and integration tests

```sh
# Gateway stopped; active RFC 1918 IPv4; ports 18787 and 9443 free.
# Python 3.10+, iproute2, OpenSSL, JDK.
python3 radio/android/test.py
# Or test the exact class files left by build.sh:
LINK_CLASSES=radio/build/android/classes python3 radio/android/test.py

# With the real gateway running, after build.sh:
java -cp radio/build/android/classes radio.Link "$DESKTOP_IP" "$PUBLIC_PEM"
```

The tests briefly bind a TLS echo server to a local private address, reject nonlocal peers, and use temporary certificates. The desktop CLI prints `READY` after bind and a successful TLS probe, then forwards until Ctrl-C. It uses the host route instead of Android's Wi-Fi socket binding. It is a developer test entry point, not required for normal operation. `verify.py` checks APK signing, alignment, packaged assets, permission list and service declaration, not Android runtime behavior.
