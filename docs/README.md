# Hailing Frequency guides

**Joining someone else's server?** You only need the [desktop app and first radio check](GETTING_STARTED.md). Ask your organizer which net to use. You don't need Docker or a game account to run the desktop app with a local login.

**Trying v0.4.0-alpha.3?** Use the [alpha checklist](ALPHA.md) for a two-person call. Community owners can start with [room access, roles and themes](community/README.md).

## Pick the guide that matches your screen

| What you see | Where to start |
| --- | --- |
| **Monitor** or **Monitoring** beside each net | [Desktop v0.3.0: sign in and check voice](GETTING_STARTED.md#talk-to-your-group) |
| **Talk** and **Listen** in the Lounge | [Development client: set up a room or accept an invitation](../client/radio/matrix/README.md#first-login-in-the-lounge) |
| An operation with a roster and crew assignments | [Development client: try a small operation](../client/radio/matrix/README.md#try-a-small-operation) |
| **Run flight check** in a browser | [Linux radio test bench](../client/radio/README.md), a separate experiment with sample crews |

## Run a community

- [Install the released server kit](../server/README.md). The archive leaves out a required `Caddyfile`. [Create and validate it](../server/docs/deployment.md#supply-the-missing-caddyfile) before starting Compose.
- [Test the development server behind an existing proxy](../server/bridge/README.md). Use a separate installation and matching development client. This is not an upgrade procedure for the released kit.
- [Understand the voice authorization service](../server/livekit-auth/README.md), including when membership changes take effect.
- [Read the privacy model](../SECURITY.md#threat-model) before choosing what to share. Your server operator can see room membership and connection metadata.

## Build or help test

[Start contributing](../CONTRIBUTING.md) or go directly to the [desktop source](../client/README.md). The [changelog](../CHANGELOG.md) separates the public development branch from published releases.

| Task | Guide |
| --- | --- |
| Plan an operation and check who can hear orders | [Operations and ship radio](../client/radio/matrix/README.md) |
| Test an isolated Linux desktop package | [First run, encrypted login and radio checks](../client/radio/packaged/README.md) |
| Try a phone as a pilot station | [USB and Wi-Fi experiments](../client/radio/README.md#pixel-9-pro-xl-over-usb-experimental) and [Android build notes](../client/radio/android/README.md) |
| Understand an earlier design decision | [Design history](superpowers/README.md) |

## Get help

For an account or invitation problem, contact the server organizer privately. For a problem with the software, [report a bug](https://github.com/HailingFrequency/hailfreq/issues/new?template=bug.yml) or [send feedback](https://github.com/HailingFrequency/hailfreq/issues/new?template=feedback.yml). If the issue could expose someone's data, [report it privately](../SECURITY.md).
