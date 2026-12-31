import { afterEach, expect, it, vi } from "vitest";
import { DeviceBusyError } from "../../src/renderer/matrix/deviceStore";
import { AppState } from "../../src/renderer/AppState";
import type { StoredCredentials } from "@shared/ipc";
import type { ServerEntry } from "@shared/types";

// Shallow-render the root in Vitest's Node environment. Drive the boot effect
// and commit renders explicitly so IPC can finish before the next render.
const hooks = vi.hoisted(() => ({
  states: [] as unknown[],
  slot: 0,
  refs: [] as { current: unknown }[],
  index: 0,
  boot: undefined as undefined | (() => () => void),
  mounted: true,
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const slot = hooks.slot++;
    if (!(slot in hooks.states)) hooks.states[slot] = initial;
    return [hooks.states[slot], (update: unknown) => {
      if (hooks.mounted) hooks.states[slot] = typeof update === "function" ? update(hooks.states[slot]) : update;
    }];
  },
  useRef: (current: unknown) => hooks.refs[hooks.index++] ??= { current },
  useEffect: (effect: () => () => void) => { hooks.boot ??= effect; },
  useMemo: (compute: () => unknown) => compute(),
  useCallback: (fn: unknown) => fn,
}));
vi.mock("../../src/renderer/screens/Home", () => ({ Home: () => null }));
const stopped = vi.hoisted(() => ({
  busy: false, share: vi.fn(), voice: vi.fn(async () => {}), client: vi.fn(async () => {}),
}));
vi.mock("../../src/renderer/voice/VoiceEngine", () => ({
  VoiceEngine: class { async setAudioDevices() {} shutdown = stopped.voice; },
}));
vi.mock("../../src/renderer/share/ShareEngine", () => ({
  ShareEngine: class { on() {} shutdown = stopped.share; },
}));
vi.mock("../../src/renderer/matrix/client", () => ({
  startClient: async (record: StoredCredentials, save?: (record: StoredCredentials) => Promise<void>) => {
    if (stopped.busy) throw new DeviceBusyError();
    await save?.({ ...record, localDevice: { key: "", fingerprint: "" } });
    return { shutdown: stopped.client, client: { getUserId: () => record.userId, getDeviceId: () => record.deviceId } };
  },
}));

const entry: ServerEntry = {
  id: crypto.randomUUID(), label: "Station", serverUrl: "https://example.invalid",
  userId: "@old:example.invalid", lastLoginMethod: "local", lastSyncedMs: 0,
};
const replacement = {
  userId: "@new:example.invalid", deviceId: "NEW", homeserverUrl: entry.serverUrl, accessToken: "",
};
function render() {
  hooks.index = 0;
  hooks.slot = 0;
  const [application, sidebar, panel] = AppState().props.children;
  return { application: application?.props, sidebar: sidebar.props, view: panel.props.children.props };
}
type Args = { credentials: StoredCredentials; patch: Partial<ServerEntry> };
async function mount(invoke: (channel: string, args: Args) => unknown) {
  Object.assign(hooks, { states: [], slot: 0, refs: [], index: 0, boot: undefined, mounted: true });
  vi.stubGlobal("window", { hailfreq: { invoke: async (channel: string, args: Args) =>
    channel === "settings:get" ? { servers: [entry] } : invoke(channel, args) } });
  AppState();
  const cleanup = hooks.boot!();
  await new Promise(resolve => setImmediate(resolve));
  return { ...render(), unmount() { hooks.mounted = false; cleanup(); } };
}
afterEach(() => { stopped.busy = false; vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("keeps an application on its original server when the underlying router changes", async () => {
  const { view, sidebar } = await mount(() => undefined);
  const done = vi.fn();
  view.onRequest({ mode: "approval", days: 7, requireNote: false }, done);
  const application = render().application;
  expect(application.url).toBe(entry.serverUrl);
  sidebar.onAddClicked();
  expect(render().application.url).toBe(entry.serverUrl);
  expect(done).not.toHaveBeenCalled();
  application.back("bravo");
  expect(done).toHaveBeenCalledWith("bravo");
  expect(render().application).toBeUndefined();
});

it("does not change the saved identity when the keyring rejects a replacement", async () => {
  const writes: string[] = [];
  const { view } = await mount(channel => {
    if (channel === "tokens:load") throw Error("locked");
    writes.push(channel);
    if (channel === "tokens:save") throw Error("locked");
  });
  await view.onUnlock(true);
  await expect(render().view.onLoggedIn(replacement, null)).rejects.toThrow("locked");
  expect(writes).toEqual(["tokens:save"]);
});

it("keeps the new identity through setup and repairs failed metadata from the envelope on restart", async () => {
  let stored: StoredCredentials | undefined;
  let offline = true;
  const updates: Partial<ServerEntry>[] = [];
  const invoke = (channel: string, args: Args) => {
    if (channel === "tokens:load") return stored;
    if (channel === "tokens:save") stored = args.credentials;
    if (channel === "servers:update") {
      if (offline) throw Error("settings unavailable");
      updates.push(args.patch);
    }
  };
  const identity = { userId: replacement.userId, lastLoginMethod: "citizenid" };
  const { view } = await mount(invoke);
  await view.onLoggedIn(replacement, null);
  expect(stored?.setupPending).toBe(true);
  expect(render().view.instance.entry).toMatchObject(identity);
  await render().view.onEncryptionDone();
  expect(stored?.setupPending).toBe(false);

  offline = false;
  vi.stubGlobal("fetch", async () => Response.json({ user_id: replacement.userId, device_id: replacement.deviceId }));
  const restarted = await mount(invoke);
  expect(restarted.view.instance.screen.kind).toBe("home");
  expect(restarted.view.instance.entry).toMatchObject(identity);
  expect(updates).toEqual([identity]);
});

it.each(["removing", "removed", "unmounted"])("drops a late login when the server is %s", async phase => {
  const writes: string[] = [];
  const { view, sidebar, unmount } = await mount(channel => {
    if (channel !== "tokens:load") writes.push(channel);
  });
  if (phase === "unmounted") unmount();
  const removal = phase === "unmounted" ? undefined : sidebar.onRemoveServer(entry.id);
  if (phase === "removed") await removal;
  await view.onLoggedIn(replacement, null);
  await removal;
  expect(writes).toEqual(phase === "unmounted" ? [] : ["tokens:clear", "servers:remove"]);
});

it.each(["saving", "before React commits", "unmount", "save failure"])("owns a fresh login through teardown: %s", async phase => {
  const writes: string[] = [];
  const { view, sidebar, unmount } = await mount(channel => {
    if (channel !== "tokens:load") writes.push(channel);
    if (phase === "save failure" && channel === "tokens:save") throw Error("locked");
  });
  const login = view.onLoggedIn(replacement, "");
  if (phase === "before React commits") await login;
  if (phase === "unmount") {
    unmount();
    await login;
    await new Promise(resolve => setImmediate(resolve));
    expect(stopped.client).toHaveBeenCalledExactlyOnceWith();
    expect(writes).not.toContain("tokens:clear");
    return;
  }
  const removal = sidebar.onRemoveServer(entry.id);
  if (phase === "save failure") {
    await expect(login).rejects.toThrow("locked");
    await removal;
    expect(writes).toEqual(["tokens:save", "tokens:clear", "servers:remove"]);
    return;
  }
  await Promise.all([login, removal]);
  expect(stopped.client).toHaveBeenCalledExactlyOnceWith(true);
  expect(writes).toEqual(["tokens:save", "servers:update", "tokens:clear", "servers:remove"]);
});

async function lockedDevice() {
  let locked = true;
  vi.stubGlobal("fetch", async () => Response.json({ user_id: replacement.userId, device_id: replacement.deviceId }));
  const root = await mount(channel => {
    if (channel === "tokens:load") {
      if (locked) throw Error("locked");
      return { ...replacement, localDevice: { key: "", fingerprint: "" }, lastLoginMethod: "citizenid" };
    }
  });
  expect(root.view.instance.screen.kind).toBe("locked");
  locked = false;
  return root;
}

it("uses the envelope identity on keyring retry without dropping concurrent sidebar edits", async () => {
  const { view, sidebar } = await lockedDevice();
  const retry = view.onUnlock(false);
  await sidebar.onRenameServer(entry.id, "Renamed");
  await retry;
  expect(render().view.instance.entry).toMatchObject({
    userId: replacement.userId, lastLoginMethod: "citizenid", label: "Renamed",
  });
});

it.each(["during restore", "before React commits"])("removal owns the retry result %s", async phase => {
  const { view, sidebar } = await lockedDevice();
  const retry = view.onUnlock(false);
  if (phase === "before React commits") await retry;
  const remove = sidebar.onRemoveServer(entry.id);
  await Promise.all([retry, remove]);
  expect(stopped.share).toHaveBeenCalledOnce();
  expect(stopped.voice).toHaveBeenCalledOnce();
  expect(stopped.client).toHaveBeenCalledExactlyOnceWith(true);
});

it.each(["mounted", "retrying"])("unmount releases a %s device without logging out", async phase => {
  const { unmount, view } = await lockedDevice();
  const retry = view.onUnlock(false);
  if (phase === "mounted") {
    await retry;
    expect(render().view.instance.screen.kind).toBe("home");
  }
  unmount();
  await retry;
  await new Promise(resolve => setImmediate(resolve));
  expect(stopped.share).toHaveBeenCalledOnce();
  expect(stopped.voice).toHaveBeenCalledOnce();
  expect(stopped.client).toHaveBeenCalledExactlyOnceWith();
});

it("offers retry instead of replacing a busy saved device, then restores without writing", async () => {
  const stored = { ...replacement, userId: entry.userId, lastLoginMethod: entry.lastLoginMethod,
    localDevice: { key: "", fingerprint: "" } };
  const writes: string[] = [];
  vi.stubGlobal("fetch", async () => Response.json({ user_id: stored.userId, device_id: stored.deviceId }));
  stopped.busy = true;
  const { view } = await mount(channel => {
    if (channel === "tokens:load") return stored;
    writes.push(channel);
  });
  expect(view.instance.screen).toMatchObject({ kind: "locked", busy: true, message: expect.stringMatching(/tray/i) });
  await view.onUnlock(true);
  expect(render().view.instance.screen.kind).toBe("locked");
  stopped.busy = false;
  await view.onUnlock(false);
  expect(render().view.instance.screen.kind).toBe("home");
  expect(writes).toEqual([]);
});
