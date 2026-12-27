import { afterEach, expect, test, vi } from "vitest";
import { registerRadioHud } from "../../src/main/radioHud";

const { handle, decode, show, destroy } = vi.hoisted(() => ({
  handle: vi.fn(),
  decode: vi.fn(),
  show: vi.fn(),
  destroy: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { on: vi.fn() },
  powerMonitor: { on: vi.fn() },
  ipcMain: { handle },
  screen: {
    getPrimaryDisplay: () => ({
      workArea: { x: 0, y: 0, width: 800, height: 600 },
    }),
  },
  BrowserWindow: class {
    on = vi.fn();
    setIgnoreMouseEvents = vi.fn();
    setAlwaysOnTop = vi.fn();
    webContents = { on: vi.fn(), executeJavaScript: decode };
    isDestroyed = () => false;
    loadURL = async () => {};
    showInactive = show;
    destroy = destroy;
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

test.each(["resolve", "reject"] as const)(
  "desktop A → B → A ignores a stale first decode (%s)",
  async (outcome) => {
    vi.stubEnv("WAYLAND_DISPLAY", "");
    vi.stubEnv("XDG_SESSION_TYPE", "x11");
    const draws: { resolve: () => void; reject: () => void }[] = [];
    decode.mockImplementation(
      () => new Promise<void>((resolve, reject) => {
        draws.push({ resolve, reject });
      }),
    );
    const owner = {
      on: vi.fn(),
      mainFrame: {},
      isDestroyed: () => false,
      send: vi.fn(),
    };
    registerRadioHud({ on: vi.fn(), webContents: owner } as any);
    const handler = handle.mock.calls[0][1];
    const id = crypto.randomUUID();
    const draw = (action: string, crew: string) =>
      handler(
        { sender: owner, senderFrame: owner.mainFrame },
        {
          id,
          action,
          corner: "Top right",
          frame: { status: "READY", crew, orders: null },
        },
      );
    const opening = draw("open", "A");
    await Promise.resolve(); // loadURL completes, starting the first decode.
    expect(draw("update", "B")).toBe(true);
    expect(draw("update", "A")).toBe(true);
    expect(draws).toHaveLength(3);
    draws[0][outcome]();
    await Promise.resolve();
    expect(destroy).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    draws[2].resolve();
    expect(await opening).toBe(true);
    expect(show).toHaveBeenCalledOnce();
    expect(owner.send).not.toHaveBeenCalled();
    expect(draw("update", "B")).toBe(true);
    draws[3].reject();
    await Promise.resolve();
    expect(destroy).toHaveBeenCalledOnce();
    expect(owner.send).toHaveBeenCalledWith("station:hudClosed", id);
  },
);
