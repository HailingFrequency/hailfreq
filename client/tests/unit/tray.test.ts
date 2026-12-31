import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { createTray } from "../../src/main/tray";

const menu = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({
  app: { getAppPath: () => "/lab" },
  Tray: class extends EventEmitter { setToolTip() {} setContextMenu = menu; },
  Menu: { buildFromTemplate: (rows: unknown[]) => rows },
  nativeImage: { createFromPath: () => ({ resize() {} }) },
}));

it("keeps the tray action current after X, shortcut reopen and minimize", () => {
  let hidden = false;
  let minimized = false;
  const events = new EventEmitter();
  const win = Object.assign(events, {
    isVisible: () => !hidden, isDestroyed: () => false,
    isMinimized: () => minimized,
    show: () => { hidden = false; events.emit("show"); },
    hide: () => { hidden = true; events.emit("hide"); },
    restore: () => { minimized = false; events.emit("restore"); },
    focus: vi.fn(),
  });
  createTray(() => win as never);
  const action = () => menu.mock.lastCall![0][0];
  expect(action().label).toBe("Hide Hailfreq");
  win.hide();
  expect(action().label).toBe("Show Hailfreq");
  win.show();
  expect(action().label).toBe("Hide Hailfreq");
  minimized = true;
  win.emit("minimize");
  expect(action().label).toBe("Show Hailfreq");
  action().click();
  expect(minimized).toBe(false);
  expect(win.focus).toHaveBeenCalledOnce();
});
