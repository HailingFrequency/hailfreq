# Contributing to Hailing Frequency

If a setup step left you guessing, tell us where you got stuck or send a clearer version. You don't need to run a server to help with docs or desktop unit tests.

**Found a security issue?** Please use the [private reporting instructions](SECURITY.md) instead of opening a public issue or pull request.

## Where to start

- [Report a bug](https://github.com/HailingFrequency/hailfreq/issues/new?template=bug.yml). Include the download filename or source commit, your OS and version, what you did, what you expected and what happened. On Linux, mention X11 or Wayland, especially for shortcut problems.
- For a small docs fix, find the guide in [docs](docs/), edit the page, preview it and check its links. You can open a pull request directly.
- For non-trivial work, [open an issue](https://github.com/HailingFrequency/hailfreq/issues/new/choose) first. Describe who runs into the problem and how you'd like the app to behave. Translations are welcome, but we haven't set up a translation workflow yet.

Use made-up names and data in examples and screenshots. Keep raw logs, private server details, messages, invitations, registration receipts, tokens and recovery keys out of public posts and commits.

## Before you write code

Read the relevant [design specs](docs/superpowers/specs/) and [implementation plans](docs/superpowers/plans/). They explain earlier decisions. Check the current code and [security model](SECURITY.md#threat-model) before relying on them for behavior or setup.

For a significant feature, write a design doc under `docs/superpowers/specs/`. Discuss architecture changes before starting a rewrite. Voice messages, video calls, file sync, bots and a public room directory are [out of scope](docs/superpowers/specs/2026-05-26-hailfreq-design.md#10-out-of-scope-intentional). New dependencies on hosted services need a strong justification because communities should be able to run Hailfreq on infrastructure they control.

## Making a change

Fork the repository and create a branch from `master`. Keep each pull request to one logical change.

- **Desktop:** Follow the [client setup](client/README.md). For a bug fix, add a [Vitest test](client/tests/unit/) that fails before the fix and passes afterward. Run the type check, unit suite and build before submitting client code.
- **Server:** Use the [server kit guide](server/README.md) for the published kit. For community roles, enrollment and managed channels, use the [development bridge](server/bridge/README.md) and a matching desktop checkout. See the [voice authorization service](server/livekit-auth/README.md) for voice changes. Test on a disposable setup, never on a community's live server.

### Code and commits

- Use strict TypeScript. Don't use `any` or implicit casts. Explain unavoidable type workarounds inline.
- Update React state immutably and use helpers such as `patchServer` for engine state. Keep decisions in pure functions so you can test them separately.
- Aim for 200 to 400 lines per file, with a maximum of 800. Split new responsibilities into separate files.

Use Conventional Commits: `client(area): summary`, `server: summary`, `docs: summary` or `test: summary`. Explain why in the body. Leave out AI co-author trailers. Include emoji only if requested.

## Opening a pull request

Target `master`. Explain what changed and why, and link the issue (`Closes #123` if the change resolves it). Include a redacted screenshot for UI changes.

Make sure the relevant tests and build pass. List your results and anything you couldn't test. [CI](.github/workflows/ci.yml) checks desktop types, unit tests and workflow policy, then exercises the voice authorizer, LAN gateway, bridge setup and registration with disposable data. It doesn't build installers, start a production stack or connect to a community server. See [security checks](scripts/security/README.md) for local commands, scheduled scans and how to interpret failures.

For user-facing changes, add a short entry under [Unreleased](CHANGELOG.md#unreleased). Note whether it affects the desktop, server kit or both. Move entries to the appropriate release when the download is available.

One maintainer handles most reviews, so replies can take time. Keep criticism about the work and take heated disagreements off the thread. The maintainer may close issues or pull requests that don't meet that standard.
