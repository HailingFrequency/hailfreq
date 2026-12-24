/// <reference types="vite/client" />
import { app, type BrowserWindow, ipcMain, powerMonitor } from "electron";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { StationBindings, StationRoute } from "../shared/ipc";
import { shouldGatePass } from "../renderer/voice/focusGate";
import { settings } from "./store";
import { getFocusedApp } from "./windowFocus";
import {
  StationKeys,
  validBindings,
  type Backend,
  type Edge,
} from "./stationKeys";
import { startWindows } from "./stationWindows";
import portal from "./stationPortal.py?raw";

// Only validated route names reach argv. No shell or renderer-provided code.
function startPortal(
  bindings: StationBindings,
  edge: Edge,
  lost: () => void,
): Backend {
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
  let labels: StationBindings | undefined;
  let stop: () => void;
  const ready = new Promise<StationBindings>((resolve, reject) => {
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
    lines.once("close", fail);
    lines.on("line", (line) => {
      if (stopped) return;
      try {
        const event = JSON.parse(line);
        if (!labels) {
          const entries = Object.entries(event.ready);
          if (
            !entries.length ||
            entries.some(
              ([k, v]) =>
                !Object.hasOwn(bindings, k) ||
                typeof v !== "string" ||
                !v.trim() ||
                v.length > 120,
            ) ||
            new Set(Object.values(event.ready)).size !== entries.length
          )
            return fail();
          labels = event.ready as StationBindings;
          clearTimeout(timeout);
          resolve(labels);
          return;
        }
        if (
          !Object.hasOwn(labels, event.route) ||
          typeof event.down !== "boolean"
        )
          return fail();
        edge(event.route as StationRoute, event.down);
      } catch {
        fail();
      }
    });
  });
  return { ready, stop: () => stop() };
}

export function registerStationKeys(window: () => BrowserWindow | null) {
  const keys = new StationKeys();
  const reset = () => keys.cancel();
  powerMonitor.on("suspend", reset);
  powerMonitor.on("lock-screen", reset);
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
    const start = process.platform === "linux" ? startPortal : startWindows;
    return keys.arm(
      e.sender,
      id,
      (edge, lost) => start(bindings, edge, lost),
      allowed,
    );
  });
}
