# Hailing Frequency

Hailing Frequency (Hailfreq) is an open-source voice app for Windows and Linux. Your community can host its own server. You can talk to your crew over an encrypted channel and still hear what's happening across the fleet.

Say you're on a mining run in Star Citizen. You're talking your crew through a tricky rock when a scout spots incoming ships. Give the scouts' channel higher priority and Hailfreq turns down the crew chatter while the warning comes through. You stay on your crew's channel the whole time.

We call each radio channel a *net*. If your group just wants a place to hang out, one net is enough. You don't need to play Star Citizen to use Hailfreq.

[First radio check](docs/GETTING_STARTED.md) · [Host a server](#self-hosting) · [What we're building](#what-were-building) · [All guides](docs/README.md)

## Testing the next desktop build

**v0.4.0-alpha.3 is a release candidate, not the download below.** If you have a test build, start with the [first call checklist](docs/ALPHA.md). In the Lounge, choose **Talk** to join a group call. You start muted. Everyone with listening permission in that call can hear you when you transmit. Choose **Listen** on another room to hear it without sending your mic there.

**Organizing a community?** On a compatible server, [preview what new members can find](docs/community/README.md#welcome-members-without-a-five-room-limit), then list the channels you want them to see. One community invitation lets them browse eligible channels and choose which to join. Imported rooms stay unlisted until you review them.

## Downloads

We release the desktop app and server kit separately. Both are available for testing.

| If you want to... | Download |
| --- | --- |
| Join a community | [Desktop client v0.3.0](https://github.com/HailingFrequency/hailfreq/releases/tag/v0.3.0) for Windows or Linux |
| Run a server | [Server kit v0.3.1](https://github.com/HailingFrequency/hailfreq/releases/tag/kit-v0.3.1) (`hailfreq-server-kit.tar.gz`) |

**Hosting?** The archive omits a required `Caddyfile`. [Create and validate it](server/docs/deployment.md#supply-the-missing-caddyfile) before starting the server.

The desktop download uses the original net panel. The [Lounge and ship radio](#what-were-building) are in development. See [unreleased changes](CHANGELOG.md#unreleased) for what you can try from source.

## Join a server

1. Ask your organizer for the server domain, sign-in method and name of your net. If you'd like to help test Hailfreq, [request access](https://github.com/HailingFrequency/hailfreq/issues/new?template=access-request.yml). That form is public. Keep private details out of it.
2. Install the [desktop app](#downloads). The builds are unsigned. The [first radio check guide](docs/GETTING_STARTED.md) explains how to verify the file on Windows or Linux.
3. Enter the domain, sign in with a local account or CitizenID, and save your **Recovery Key** somewhere private. Each server has its own key.
4. Check your audio, choose **Hold** and set a key for your net. Click **Monitor**, then hold the key while you speak. Release it and listen for a reply.

![Desktop radio panel with the Scouts and Mining crew nets monitored and Haulers available to join.](docs/images/desktop-nets-v0.3.0.png)

*Desktop v0.3.0 controls with example data. Here F9 talks to the mining crew while you listen for the scouts on a higher priority net.*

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

For a new community, start with the [server kit guide](server/README.md). You'll need a domain and a Linux host with a public IPv4 address. The guide uses Docker Compose v2 and covers [rootless Podman](server/docs/pasta-networking.md) separately.

The kit runs Synapse for Matrix and LiveKit for audio. Caddy handles HTTPS, coturn relays traffic when a direct connection isn't possible, and `livekit-auth` checks room membership before issuing voice tokens.

If you're testing the development client behind an existing proxy, follow the separate [development server guide](server/bridge/README.md). Installing the release kit alone won't give you ship radio.

## Known limitations

- On Wayland, standard voice nets can't check which window has focus. A global PTT key can still transmit while you're in another app. Experimental [Ship radio shortcuts](client/radio/matrix/README.md#push-to-talk-while-playing) won't activate with focus restrictions enabled on Wayland.
- Ship destruction detection depends on the `<Vehicle Destruction>` and `<EntityDestroyed>` log entries. If the game omits or changes them, the net may stay open.
- Bridges don't automatically fail over or discard duplicate audio. Choose one operator per bridge so listeners hear each call once.
- The desktop app doesn't currently support macOS.

## Feedback and contributions

We'd like to hear how your group uses voice chat. Which conversations do you need to hear at the same time? Which ones get in the way? [Tell us how you use it](https://github.com/HailingFrequency/hailfreq/issues/new?template=feedback.yml).

For [bug reports](https://github.com/HailingFrequency/hailfreq/issues/new?template=bug.yml), include your operating system, Hailfreq version and the steps you took. Please keep private server details and recovery keys out of reports. For security issues, follow the [private reporting instructions](SECURITY.md).

We welcome bug fixes, documentation and ideas from people who run or use community servers. The [contributing guide](CONTRIBUTING.md) explains how to set up a development environment. The [design archive](docs/superpowers/README.md) explains earlier decisions.

## License

Hailing Frequency is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you modify the software and let people use your version over a network, you must offer those users the corresponding source code under the same license.
