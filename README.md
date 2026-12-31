# Hailing Frequency

Hailing Frequency (Hailfreq) is an open-source voice and text chat app for Windows and Linux. Your community can host its own server. Talk to your crew on one channel while you listen to another. We call these radio channels *nets*.

[First call in the Lounge](docs/ALPHA.md) · [Downloads](#downloads) · [Host a server](#self-hosting) · [All guides](docs/README.md) · [Changelog](CHANGELOG.md)

![Hailing Frequency v0.4.0-alpha.3 Lounge. The mining crew is chatting in #general, with General Voice set to push-to-talk and Scout radio set to listen only.](docs/images/lounge-v0.4.0-alpha.3.png)

*The Lounge in v0.4.0-alpha.3, shown with an example crew. Alpha can speak in General Voice while listening to Scout radio and reading `#general`.*

## Downloads

| Version | Where to start |
| --- | --- |
| **Desktop v0.4.0-alpha.3** · preview shown here | [Tagged source](https://github.com/HailingFrequency/hailfreq/tree/v0.4.0-alpha.3) · [Build for Windows or Linux](client/docs/build.md) · [First call checklist](docs/ALPHA.md) |
| **Desktop v0.3.0** · original net panel | [Windows installer and Linux AppImage](https://github.com/HailingFrequency/hailfreq/releases/tag/v0.3.0) · [Guide for the Monitor button](docs/GETTING_STARTED.md) |
| **Server kit v0.3.1** | [Download the server kit](https://github.com/HailingFrequency/hailfreq/releases/tag/kit-v0.3.1) · [Installation guide](server/README.md) |

**The v0.4.0-alpha.3 downloads aren't public yet.** Ask your organizer which build to use. Check the file's SHA-256 before running it. The Windows installers are unsigned. [Build provenance](client/docs/build.md#verifying-build-provenance) lets you check where a build came from, but it doesn't replace code signing.

## Join a server

You don't need Star Citizen or a server of your own. Ask your organizer for a private invitation and the channel to meet in. In the v0.4.0 Lounge:

1. Paste the invitation into the server field and check the domain. Sign in or request an account. The login ID is lowercase; your display name can keep its capitalization. Store your recovery key somewhere private.
2. Open **Browse channels** on a supported community server, or accept a direct room invitation under **Invitations**. Joining a room doesn't turn on your microphone.
3. Choose **Talk** beside your voice room. You start muted. Unmute, then use **Hold to talk**. Release the button to stop transmitting.
4. Choose **Listen** on another room to hear both conversations. Switching text channels leaves your calls alone. Check the bottom-left panel to see where your microphone goes.

On a mining run in Star Citizen, for example, give the scouts higher priority. When they call out incoming ships, Hailfreq turns down crew chatter until the warning ends. Your microphone stays with your crew.

### Voice and audio

Open the gear in the bottom-left corner. Pick your microphone and headphones under **Audio devices**, then open **Voice & Audio**. Choose **Hold to talk**, **Toggle to talk**, **Voice activation** or **Open mic**. To use a different key in one room, select **Talk** there, then check **Override defaults** and save your voice settings.

![Voice & Audio in Personal settings, with the Lounge microphone modes and a separate override for General Voice.](docs/images/voice-settings-v0.4.0-alpha.3.png)

With headphones on, use **Test microphone** to hear the processed signal locally. If a fan comes through, compare Standard with Enhanced (RNNoise). During a call, a green meter means the app detected microphone input and sent encrypted packets. Ask someone in the room to confirm they heard you.

[Voice setup and shortcuts](docs/ALPHA.md#set-up-voice) · [Private messages](client/radio/matrix/README.md#private-messages) · [Customize the Lounge](docs/community/themes/README.md)

## Set up a community

Start with a shared **General** area for text and voice. On a server with the [matching bridge](#self-hosting), owners can open **Server settings** to choose a community template, review roles and decide which channels new members can find. If your group doesn't use the fleet tools, hide the hangar and fleet shortcuts.

Use **New member preview** to check what a newcomer can see. One community invitation lets members browse the rooms you list for them. Listing a room doesn't change permissions, send invitations or connect anyone to voice. Imported rooms stay unlisted until you choose to list them.

[Set up a community](docs/community/README.md) · [Preview channel access](docs/community/README.md#welcome-members-without-a-five-room-limit) · [Import a Discord layout](server/bridge/README.md#managed-channels-and-discord-migration)

## Operations and ship radio

For a fleet event, schedule an operation and open **Roll call**. People can RSVP, offer a ship from **My hangar** and volunteer for a role. The commander assigns seats and can see who has checked in.

![Fleet roll call for an example operation. Two ships have three assigned crew members. The Escort lead has checked in and the gunner has replied Maybe.](docs/images/roll-call-v0.4.0-alpha.3.png)

An RSVP doesn't put you on the radio. Leave Lounge voice, choose **Check assignment** and review the audience on the **Radio desk** before you **Join muted**. A pilot can hear fleet orders while talking to a gunner on the crew intercom. The gunner doesn't need access to orders.

![Radio desk detail. Bravo can talk to Charlie on the crew circuit and listen to orders from Alpha. Both peers are connected.](docs/images/radio-desk-v0.4.0-alpha.3.png)

Ship radio is experimental and requires a matching [authorization service](server/livekit-auth/README.md). Keep confidential conversations off it. [Try a small operation](client/radio/matrix/README.md#try-a-small-operation) or read the [trust and access limits](client/radio/matrix/README.md#trust-boundaries).

## Privacy and encryption

Hailfreq encrypts voice on your device with SFrame before LiveKit relays it. Look for the lock icon in text rooms that use Matrix end-to-end encryption. You can verify devices by comparing emoji or scanning a QR code.

- Server operators can see room names, membership, connection times and IP addresses. Operation details, RSVPs and crew assignments are visible to the server.
- A radio bridge can relay audio between two nets, even across servers. Its operator holds the keys to both. Tell both groups before relaying a conversation.
- Removing a member and changing the voice key can't take back audio they've already received. See the [security model](SECURITY.md#threat-model).

## Self-hosting

For the released [server kit](server/README.md), you'll need a domain and a Linux host with a public IPv4 address. The guide covers Docker Compose v2 and [rootless Podman](server/docs/pasta-networking.md). The v0.3.1 archive omits a required `Caddyfile`. **[Create and validate it](server/docs/deployment.md#supply-the-missing-caddyfile) before starting the server.**

For v0.4.0 community features, use the [matching development bridge](server/bridge/README.md). The released kit alone doesn't provide role-based channel discovery or ship radio. Back up and rehearse a full restore before upgrading. Once you save typed roles, older bridges can't read the new policy format.

## Known limitations

- On Wayland, Hailfreq can't verify which app has focus. If a shortcut should work only in a particular game, use the on-screen button instead. [Background shortcut requirements](docs/ALPHA.md#using-shortcuts-outside-hailfreq)
- The optional Star Citizen integration reads your local `Game.log`. If the game omits a ship destruction event, the ship's net may stay open.
- The Lounge doesn't have screen sharing beside its voice controls. The older net panel has a separate **Share** button.
- Bridges don't automatically fail over or discard duplicate audio. Choose one operator per bridge.
- The desktop app doesn't currently support macOS.

## Feedback and contributions

Want to help test? [Request access](https://github.com/HailingFrequency/hailfreq/issues/new?template=access-request.yml) without posting personal information. The form is public.

Which conversations do you need to hear at the same time? Which ones get in the way? [Tell us how you use it](https://github.com/HailingFrequency/hailfreq/issues/new?template=feedback.yml).

For [bug reports](https://github.com/HailingFrequency/hailfreq/issues/new?template=bug.yml), include your operating system, Hailfreq version and the steps you took. Please keep private server details and recovery keys out of reports. For security issues, follow the [private reporting instructions](SECURITY.md).

We welcome bug fixes, documentation and ideas from people who run or use community servers. The [contributing guide](CONTRIBUTING.md) explains how to set up a development environment. The [design archive](docs/superpowers/README.md) explains earlier decisions.

## License

Hailing Frequency is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you modify the software and let people use your version over a network, you must offer those users the corresponding source code under the same license.