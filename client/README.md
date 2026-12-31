# Hailing Frequency desktop client

This is the Electron, React and TypeScript client for Windows and Linux. It uses Matrix for accounts and chat, and LiveKit for voice.

**First call in the Lounge?** Follow the [v0.4.0-alpha.3 guide](../docs/ALPHA.md) for **Talk** and **Listen**. To try Operations or ship radio, use the [tagged source](https://github.com/HailingFrequency/hailfreq/tree/v0.4.0-alpha.3) and [run the client](docs/development.md). The alpha downloads aren't public yet. For the new community features, use the matching [development bridge](../server/bridge/README.md), not the separately versioned `kit-v0.3.1` archive.

## Run the desktop checks

Use npm and Node.js 22.x (22.12.0 or newer) to match [CI](../.github/workflows/ci.yml). From the repository root:

```sh
cd client
npm ci --ignore-scripts
npm run lint
node --test scripts/release-policy.test.cjs
npm run test:unit
```

`lint` checks TypeScript for the renderer and shared code. The release-policy tests check the workflows and version rules. Vitest runs in Node. These checks need a full checkout, not a running desktop, account or server.

For a first change, compare [the push-to-talk focus rule](src/renderer/voice/focusGate.ts) with [its tests](tests/unit/focusGate.test.ts). Run just that file from `client/` with `npm run test:unit -- focusGate.test.ts`.

## Next steps

- [Make a theme](src/renderer/themes/README.md) with the built-in editor. Try the [example packs](../docs/community/themes/README.md) without publishing a community theme.
- [Run the app from source](docs/development.md), find the relevant code or add an IPC channel.
- Run `npm run build` from `client/` before submitting code. See [packaging and provenance](docs/build.md) or the [Windows installer guide](docs/windows-build.md) if you need a distributable.
- [Try the development Lounge and ship radio](radio/matrix/README.md). Ship radio needs a matching [authorization service](../server/livekit-auth/README.md). Read the [trust limits](radio/matrix/README.md#trust-boundaries) before testing and keep confidential conversations off the experimental radio.

The [Linux radio bench](radio/README.md) is a separate experiment with its own prerequisites. It doesn't launch the desktop client.