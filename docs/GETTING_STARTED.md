# Get started with Hailing Frequency v0.4.0-alpha.3

Joining a community? Ask your organizer for a private invitation or the HTTPS service address and the name of a room. You need the desktop app, not a server installation. You can use the Lounge without a game account.

## Install the desktop app

The [v0.4.0-alpha.3 source](https://github.com/HailingFrequency/hailfreq/tree/v0.4.0-alpha.3) is public. The alpha downloads aren't public yet. Use a verified test build from your organizer or [build the client](../client/docs/build.md).

Check your file against its matching SHA-256 before running it. The Windows installer and a portable test ZIP are different packages. [Choose the right steps for your file](ALPHA.md#start-the-build-you-have).

## Sign in and save your key

1. Check the server address. For example, if the service runs at `https://radio.example.org`, enter that address even if your account ID ends in `:example.org`.
2. Sign in with your existing account. If the server accepts requests, you can request a new account instead. Keep your receipt private while you wait for approval.
3. Save any new recovery key somewhere private. A recovery key helps restore encrypted history, not your password. Keep your old device signed in until you've checked access on the new one.

## Talk to your group

Open **Browse channels** on a supported server or accept your room invitations. In the Lounge, choose **Talk** for the room you want to speak in. You start muted. Unmute and use **Hold to talk**. Choose **Listen** on a second room to hear it without moving your microphone.

![The Lounge with a crew call in General Voice and a separate listen-only connection to Scout radio.](images/lounge-v0.4.0-alpha.3.png)

[First call in the Lounge](ALPHA.md) · [Voice settings](ALPHA.md#set-up-voice) · [Room invitations and voice setup](../client/radio/matrix/README.md#community-setup)

## If something doesn't work

- **Missing channel:** Ask the organizer to check your [enrollment, access and channel listings](community/README.md#welcome-members-without-a-five-room-limit). Creating another room won't connect you to theirs.
- **No sound:** Check your devices, mute state and Talk destination. [Test both directions](ALPHA.md#test-both-directions) with someone in the same room. A moving meter doesn't prove the other person heard you.
- **Running the server?** [Choose the right server setup](../server/README.md#which-server-do-i-need). The server kit is versioned separately from the desktop app.

## Send feedback

[Report a bug](https://github.com/HailingFrequency/hailfreq/issues/new?template=bug.yml) with your version, OS and steps to reproduce it. Keep account details, server addresses, invitations, logs and recovery keys out of public posts. [Report security issues privately](../SECURITY.md).
