/// <reference types="vite/client" />
import { app, type BrowserWindow, type IpcMainInvokeEvent, ipcMain, powerMonitor } from "electron";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { LoungeAction, StationRoute } from "../shared/ipc";
import { shouldGatePass } from "../renderer/voice/focusGate";
import { settings } from "./store";
import { getFocusedApp } from "./windowFocus";
import { StationKeys, validBindings } from "./stationKeys";
import { LoungeShortcuts, validLoungeBindings } from "./loungeShortcuts";
import { startLoungeWindows, startWindows } from "./stationWindows";
import portal from "./stationPortal.py?raw";

// Only validated route names reach argv. No shell or renderer-provided code.
function startPortal<R extends StationRoute | LoungeAction>(
  bindings: Partial<Record<R, string>>,
  edge: (route: R, down: boolean) => void,
  lost: () => void,
) {
  type Labels = Partial<Record<R, string>>;
  const lounge = Object.values(bindings).includes("Portal");
  const child = spawn(
    "/usr/bin/python3",
    ["-IBu", "-c", portal, ...Object.keys(bindings)],
    {
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        ...process.env,
        HF_STATION_EXECUTABLE: process.env.APPIMAGE || process.execPath,
      },
    },
  );
  let labels: Labels | undefined;
  let stop: () => void;
  const ready = new Promise<Labels>((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    let stopped = false;
    const timeout = setTimeout(() => fail(), 120000);
    stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timeout);
      lines.close();
      child.stdin.end();
      child.kill();
      reject(Error("Global shortcuts unavailable"));
    };
    function fail() {
      if (!stopped) {
        stop();
        lost();
      }
    }
    child.once("error", fail);
    child.once("exit", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    lines.on("error", fail);
    lines.once("close", fail);
    lines.on("line", (line) => {
      if (stopped) return;
      try {
        const event = JSON.parse(line);
        if (!labels) {
          const entries = Object.entries(event.ready);
          if (
            !entries.length ||
            (lounge && entries.length !== Object.keys(bindings).length) ||
            entries.some(
              ([k, v]) =>
                !Object.hasOwn(bindings, k) ||
                typeof v !== "string" ||
                !v.trim() ||
                (lounge && (v !== v.trim() || /\p{Cc}/u.test(v))) ||
                v.length > 120,
            ) ||
            new Set(Object.values(event.ready)).size !== entries.length
          )
            return fail();
          labels = event.ready as Labels;
          clearTimeout(timeout);
          resolve(labels);
          return;
        }
        if (
          typeof event.route !== "string" ||
          !Object.hasOwn(labels, event.route) ||
          typeof event.down !== "boolean"
        )
          return fail();
        edge(event.route as R, event.down);
      } catch {
        fail();
      }
    });
  });
  return { ready, stop: () => stop() };
}

export function registerStationKeys(window: () => BrowserWindow | null) {
  const keys = new StationKeys();
  let stationActive = false;
  const lounge = new LoungeShortcuts();
  const reset = () => {
    lounge.cancel();
    keys.cancel();
  };
  const allowed = () => {
    const gate = settings.get("focusedAppPtt");
    if (!gate?.enabled) return true;
    const focus = getFocusedApp();
    return (
      !focus.isWayland &&
      !!(focus.processName || focus.title) &&
      gate.allowlistEntries.length > 0 &&
      shouldGatePass({ focus, allowlist: gate.allowlistEntries })
    );
  };
  const trusted = (e: IpcMainInvokeEvent) => e.sender === window()?.webContents &&
    !!e.senderFrame && e.senderFrame === e.sender.mainFrame && !e.sender.isDestroyed();
  ipcMain.handle("lounge:disarm", (e, request) => {
    if (trusted(e)) lounge.cancel(e.sender, request?.id);
  });
  ipcMain.handle("lounge:arm", (e, request) => {
    if (
      stationActive || !trusted(e) || typeof request?.id !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request.id) ||
      !validLoungeBindings(request.bindings)
    ) return null;
    const { id, bindings } = request;
    // Wayland also covers environments with only WAYLAND_DISPLAY set.
    const wayland = process.platform === "linux" &&
      (getFocusedApp().isWayland || !!process.env.WAYLAND_DISPLAY);
    const loungeAllowed = () => wayland ? !settings.get("focusedAppPtt")?.enabled : allowed();
    if (bindings.talk && wayland && !loungeAllowed()) return null;
    const start = process.platform === "linux" ? startPortal<LoungeAction> : startLoungeWindows;
    return lounge.arm(e.sender, id, bindings, start, loungeAllowed, request.toggle === true);
  });
  const suspend = () => {
    reset();
    const owner = window()?.webContents;
    if (owner && !owner.isDestroyed()) owner.send("voice:suspend");
  };
  powerMonitor.on("suspend", suspend);
  powerMonitor.on("lock-screen", suspend);
  app.on("before-quit", reset);
  window()?.on("close", reset);
  ipcMain.handle("station:disarm", (e, id) => keys.cancel(e.sender, id));
  ipcMain.handle("station:arm", (e, request) => {
    if (
      e.sender !== window()?.webContents ||
      e.senderFrame !== e.sender.mainFrame ||
      typeof request?.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(request.id) ||
      !validBindings(process.platform, request.bindings)
    )
      return null;
    const { id, bindings } = request;
    // Never silently turn a configured focus restriction into an everywhere key.
    if (settings.get("focusedAppPtt")?.enabled && getFocusedApp().isWayland)
      return null;
    const start = process.platform === "linux" ? startPortal<StationRoute> : startWindows;
    // Station retains priority, including while the desktop dialog is pending.
    lounge.cancel();
    return keys.arm(
      e.sender,
      id,
      (edge, lost) => {
        const backend = start(bindings, edge, lost);
        stationActive = true;
        return {
          ready: backend.ready,
          stop() {
            stationActive = false;
            backend.stop();
          },
        };
      },
      allowed,
    );
  });
}