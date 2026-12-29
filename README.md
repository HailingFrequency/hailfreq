# Hailing Frequency

Hailing Frequency (Hailfreq) is an open-source voice app for Windows and Linux. Your community can host its own server. You can talk to your crew over an encrypted channel and still hear what's happening across the fleet.

Say you're on a mining run in Star Citizen. You're talking your crew through a tricky rock when a scout spots incoming ships. Give the scouts' channel higher priority and Hailfreq turns down the crew chatter while the warning comes through. You stay on your crew's channel the whole time.

We call each radio channel a *net*. If your group just wants a place to hang out, one net is enough. You don't need to play Star Citizen to use Hailfreq.

[Join a server](#join-a-server) · [Host your own](#self-hosting) · [What we're building](#what-were-building)

## Downloads

We release the desktop app and server kit separately. Both are available for testing.

| If you want to... | Download |
| --- | --- |
| Join a community | [Desktop client v0.3.0](https://github.com/HailingFrequency/hailfreq/releases/tag/v0.3.0) for Windows or Linux |
| Run a server | [Server kit v0.3.1](https://github.com/HailingFrequency/hailfreq/releases/tag/kit-v0.3.1) (`hailfreq-server-kit.tar.gz`) |

The desktop download uses the original net panel. The [Lounge and ship radio](#what-were-building) are in development. See the [changelog](CHANGELOG.md) for details.

## Join a server

1. Ask your community for its server domain and sign-in method. If you'd like to help test Hailfreq, [request access](https://github.com/HailingFrequency/hailfreq/issues/new?template=access-request.yml). We share test server details privately.
2. Get the desktop client from [Downloads](#downloads). The builds are unsigned. Verify the source before running them.
   - **Windows:** Open `Hailfreq-0.3.0-x64.exe`. Windows SmartScreen may display a warning.
   - **Linux:** Download `Hailfreq-0.3.0-x86_64.AppImage` and run these commands in the download folder:

   ```bash
   chmod +x Hailfreq-*-x86_64.AppImage
   ./Hailfreq-*-x86_64.AppImage
   ```

3. Open Hailfreq, enter the server domain and sign in with a local account or CitizenID, depending on the server.
4. Save your **Recovery Key** somewhere safe. You'll need it to restore encrypted history on a new device. Each server has its own key.
5. Choose your microphone and speakers in the audio setup wizard. Select **Monitor** on a net you belong to, then try a short radio check with someone in your group.

## Using the desktop app

### Voice

You can listen to several nets at once. Set the volume and priority of each one, then choose how to transmit: hold a push-to-talk (PTT) key, tap to toggle, or use voice activation. You can also choose a radio chirp or supply your own sound file.

On Windows and Linux X11, you can limit a global PTT shortcut to specific apps so the same key still works normally when you switch to a browser or chat window.

### Community servers

Keep several servers in one sidebar, reorder them and see which have unread messages. Each server has separate encryption keys and notification settings. You can leave the app running in the system tray.

Squad leaders can invite members, manage the roster and set names, colors and priorities for their nets. The admin tools also support promotions, demotions, voice disconnects and server bans.

### Connecting two groups

A member of two nets can set up a *bridge* to relay audio between them, even across servers. Choose one direction or both, then decide when to relay audio: when someone speaks, continuously or by PTT. A chirp alerts the operator when the bridge is active. Listeners see `(via <bridge name>)` beside relayed audio.

### Star Citizen integration

If you enable the integration, Hailfreq reads `Game.log` on your computer. It can create a net when you board as pilot, detect crew boarding and let you invite them using their CitizenID-verified RSI handles. You can also have it close the net when it detects the ship's destruction.

## What we're building

### A community Lounge

We're bringing text chat and voice rooms together. In the [development client](client/radio/matrix/README.md#first-login-in-the-lounge), you can post meeting details in `#general` while staying on a crew call. Choose **Talk** for the room you want to speak in and **Listen** for any others you want to hear. Switching text channels leaves your voice connections alone.

### Operations and ship radio

Each ship needs a place for its crew to talk. A pilot may also need to hear fleet orders, while a turret gunner just needs the crew intercom. We're building those radio assignments into the same place where people sign up for an operation and choose their seats.

The [Operations and ship radio guide](client/radio/matrix/README.md) walks through a small operation with three accounts. You'll need a matching development client and [authorization service](server/livekit-auth/README.md). The desktop download above doesn't include this workflow. Read the [trust and access limits](client/radio/matrix/README.md#trust-boundaries) before testing, and keep confidential conversations off the experimental radio.

The separate [Linux test bench](client/radio/README.md) lets you hear crew chat and orders together. It assumes you trust the launcher. The [test report](client/radio/README.md#what-we-tested) covers automated audio checks and a phone listening test, not latency measurements.

### Screen sharing in the Lounge

We plan to put screen sharing beside the voice controls, with a preview of the window or screen you choose and a visible reminder while you're sharing. The older net panel has a **Share** button, but the Lounge doesn't have this workflow yet.

## Privacy and encryption

Hailfreq encrypts voice on your device with SFrame before LiveKit relays it. In the development Lounge, the lock icon identifies text rooms that use Matrix end-to-end encryption. You can verify devices by comparing emoji or scanning a QR code. Hailfreq supports cross-signing and encrypted key backup.

- **Server operators** can see room names, membership and connection times. Under the [security model](SECURITY.md#threat-model), the server stores or forwards encrypted content without the keys to read it. Federation is off by default.
- **Bridge operators** hold the keys to both nets so their clients can relay audio. Before you turn on a bridge, make sure both groups know which conversations it will relay.
- **Your device** stores your settings, bridge configuration and `Game.log` path locally. When an admin removes someone from a net, authorized clients monitoring it can rotate the voice key. A new key can't recall audio someone already received.

## Self-hosting

You'll need a server with a public IPv4 address, a domain and Docker Compose v2 or `podman-compose`. Allow about 30 minutes for a first installation. The [server kit](https://github.com/HailingFrequency/hailfreq/releases/tag/kit-v0.3.1) includes Synapse for Matrix, LiveKit for media, coturn for network relay, Caddy for HTTPS and `livekit-auth` to check room membership before issuing voice tokens.

Use the full `hailfreq-server-kit.tar.gz` archive for this version. The Compose file alone doesn't include everything you need. Replace the example domain, hostname and email below with your own values.

```bash
mkdir -p ~/hailfreq && cd ~/hailfreq

# 1. Download + extract the server kit
curl -L https://github.com/HailingFrequency/hailfreq/releases/download/kit-v0.3.1/hailfreq-server-kit.tar.gz | tar xz --strip-components=1

# 2. Point DNS A records for your domain + server hostname at the VPS, then:
cat > .env <<EOF
HAILFREQ_DOMAIN=your-domain.com
HAILFREQ_SERVER_HOSTNAME=server.your-domain.com
HAILFREQ_ADMIN_EMAIL=admin@your-domain.com
HAILFREQ_PUBLIC_IP=$(curl -s ifconfig.me)
EOF

# 3. Bring it up (secrets auto-generate on first start)
docker compose up -d          # or: podman-compose up -d
```

Next, [create the first admin account](server/README.md#create-the-first-admin-user). The [server guide](server/README.md#operator-docs) links to the DNS, deployment and backup instructions.

## Known limitations

- On Wayland, standard voice nets can't check which window has focus. A global PTT key can still transmit while you're in another app. Experimental [Ship radio shortcuts](client/radio/matrix/README.md#push-to-talk-while-playing) won't activate with focus restrictions enabled on Wayland.
- Ship destruction detection depends on the `<Vehicle Destruction>` and `<EntityDestroyed>` log entries. If the game omits or changes them, the net may stay open.
- Bridges don't automatically fail over or discard duplicate audio. Choose one operator per bridge so listeners hear each call once.
- The desktop app doesn't currently support macOS.

## Feedback and contributions

We'd like to hear how your group uses voice chat. Which conversations do you need to hear at the same time? Which ones get in the way? [Tell us in an issue](../../issues).

For bugs, include your operating system, Hailfreq version and the steps you took. Please keep private server details and recovery keys out of reports. For security issues, follow the [private reporting instructions](SECURITY.md).

We welcome bug fixes, documentation and ideas from people who run or use community servers. The [contributing guide](CONTRIBUTING.md) explains how to set up a development environment. You can also read the [design specs](docs/superpowers/specs/) and [implementation plans](docs/superpowers/plans/) behind the project.

## License

Hailing Frequency is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you modify the software and let people use your version over a network, you must offer those users the corresponding source code under the same license.
