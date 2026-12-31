# Hailing Frequency guides

**First call in the Lounge?** [Start with v0.4.0-alpha.3](ALPHA.md). Ask your organizer which desktop build to use if your screen looks different. You don't need Docker or a game account to sign in with a local account.

**Hosting a community?** [Choose a server setup](../server/README.md#which-server-do-i-need) before installing anything. The desktop and server kit use separate version numbers.

## Pick the guide that matches your screen

| What you see | Where to start |
| --- | --- |
| **Talk** and **Listen** in the Lounge | [Desktop v0.4.0-alpha.3: install and make a first call](ALPHA.md) · [Rooms and invitations](../client/radio/matrix/README.md#first-login-in-the-lounge) |
| A server address or invitation, but no account yet | [Get started with Hailing Frequency](GETTING_STARTED.md) |
| An operation with a roster and crew assignments | [Desktop v0.4.0-alpha.3: try a small operation](../client/radio/matrix/README.md#try-a-small-operation) |
| **Run flight check** in a browser | [Linux radio test bench](../client/radio/README.md), a separate experiment with sample crews |

## Run a community

- [Install the published server kit v0.3.1](../server/README.md#quick-start). The archive leaves out a required `Caddyfile`. [Create and validate it](../server/docs/deployment.md#supply-the-missing-caddyfile) before starting Compose.
- [Test the experimental bridge behind an existing proxy](../server/bridge/README.md). Use a separate installation and matching client. This is not an upgrade procedure for the released kit.
- [Set up room access, roles and themes](community/README.md) on a compatible bridge.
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
