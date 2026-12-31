# Desktop development

## Run the app from source

Start with the [desktop checks](../README.md#run-the-desktop-checks). Stay in `client/` for the commands below. Use an x64 Linux or Windows desktop with a separate OS account or disposable VM so you don't open your everyday profile. Run as a regular user with the Electron sandbox enabled.

The install step skips dependency scripts. After each clean install, fetch the pinned Electron runtime and prepare the native helpers for your OS:

```sh
node node_modules/electron/install.js
node scripts/prepare-native.mjs
npm run dev
```

Vite starts Electron and reloads the renderer as you edit. A fresh profile should show **Welcome to Hailfreq**. You can check that screen without signing in. Closing the window hides it in the tray. Choose **Quit** from the tray menu to exit.

For sign-in tests, use a disposable account on a test homeserver with HTTPS. On Linux, unlock the desktop keyring first. Keep `HAILFREQ_TEST` unset for development and packaging. Test mode can expose session data to the renderer and allow plaintext credentials in an unpackaged app.

## Find the code

- [AppState.tsx](../src/renderer/AppState.tsx) handles server selection and sign-in. [Home.tsx](../src/renderer/screens/Home.tsx) brings together the Lounge and Operations.
- [Matrix](../src/renderer/matrix/) handles rooms and encryption. For SDK changes, check [crypto.ts](../src/renderer/matrix/crypto.ts) against the types installed from [the lockfile](../package-lock.json).
- [Voice](../src/renderer/voice/) handles connections and push-to-talk.

On Linux, [Lounge and ship radio global shortcuts](../src/main/stationShortcuts.ts) use the desktop GlobalShortcuts portal, not the [legacy hold-key listener](../src/main/nativeKeyListener.ts). Wayland cannot verify the foreground app. With **PTT focus** restrictions enabled, use the on-screen talk buttons there: [Lounge talk shortcuts](../src/renderer/voice/loungeInput.ts) and [global ship radio PTT](../radio/matrix/README.md#push-to-talk-while-playing) require a verified match. The [legacy net controller](../src/renderer/voice/PttController.ts) instead allows a global toggle through when focus is unknown.

## Add an IPC channel

For an example, trace `focus:get` from [FocusedAppPttSettings.tsx](../src/renderer/screens/FocusedAppPttSettings.tsx) to the main process.

1. Define the argument tuple and result in `IpcChannels` in [shared/ipc.ts](../src/shared/ipc.ts).
2. Register a handler in [main/ipc.ts](../src/main/ipc.ts). Check the sender, input and required permissions at runtime. TypeScript types alone cannot validate incoming messages.
3. Call `window.hailfreq.invoke` from the renderer. The [preload bridge](../src/preload/index.ts) already handles typed requests. For a new event subscription, update the bridge and [window types](../src/shared/types.ts), and return a function that removes the listener.

Keep [context isolation and sandboxing](../src/main/window.ts) enabled. Test both accepted and rejected inputs. Main and preload code have a [separate TypeScript config](../tsconfig.node.json) that `npm run lint` does not use.

## Integration tests

For Linux, see the [packaged desktop tests](../radio/packaged/README.md) for first launch, saved sessions and radio. They use isolated profiles and test a packaged directory from a specified Git revision, not uncommitted edits or AppImage mounting. The [Matrix radio lab](../radio/matrix/README.md#reproduce-on-linux) exercises the radio in Chromium instead.

`npm run test:e2e` points to an older [Playwright suite](../tests/e2e/), not a CI check. Its [server helper](../tests/e2e/helpers/synapse.ts) uses HTTP on `localhost`, which the current [address parser](../src/renderer/matrix/inviteLinks.ts) rejects. The specs also disable the Electron sandbox and some scenarios can skip. Don't use this suite to verify a release.

If you're maintaining those fixtures, use a disposable Linux VM. They expect a built app, a graphical session, rootless Podman with `podman compose` and, for voice, the local image `localhost/hailfreq/livekit-auth:local`. The helper creates and removes containers and volumes with predictable names. Docker Compose alone won't work.
