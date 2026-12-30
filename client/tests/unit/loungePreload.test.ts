import { expect, test, vi } from "vitest";

const expose = vi.hoisted(() => vi.fn());
vi.mock("electron", async () => ({
  contextBridge: { exposeInMainWorld: expose },
  ipcRenderer: new (await import("node:events")).EventEmitter(),
}));

test("Lounge and suspend subscriptions omit Electron events and dispose exactly their listeners", async () => {
  const { ipcRenderer } = await import("electron");
  await import("../../src/preload/index");
  const api = expose.mock.calls[0][1] as Window["hailfreq"];
  const suspend = vi.fn(), key = vi.fn();
  expect(api.onVoiceSuspend).toBeTypeOf("function");
  const stop = api.onVoiceSuspend(suspend), off = api.onLoungeKey(key);
  const message = { id: "test", action: "mute", direction: "down" };
  for (let i = 0; i < 2; i++) {
    ipcRenderer.emit("voice:suspend", {});
    ipcRenderer.emit("lounge:key", {}, message);
    stop();
    off();
  }
  expect(suspend.mock.calls).toEqual([[]]);
  expect(key.mock.calls).toEqual([[message]]);
});
