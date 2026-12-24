/// <reference types="vite/client" />
import { app, BrowserWindow, ipcMain, screen, powerMonitor } from "electron";
import { spawn } from "node:child_process";
import {
  corners,
  validFrame,
  hudSvg,
  width,
  height,
  type Corner,
  type HudCommand,
} from "../shared/radioHud";
import waylandSource from "./radioHud.py?raw";

type Surface = { draw: (image: string) => void; close: () => void };
type Signal = () => void;

function wayland(corner: Corner, ready: Signal, lost: Signal): Surface {
  const child = spawn(
    "/usr/bin/python3",
    ["-IBu", "-c", waylandSource, String(corners.indexOf(corner))],
    {
      env: {
        ...process.env,
        QT_QPA_PLATFORM: "wayland",
        QT_WAYLAND_SHELL_INTEGRATION: "layer-shell",
      },
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  child.once("error", lost);
  child.once("exit", lost);
  child.stdin.on("error", lost);
  child.stdout.on("error", lost);
  child.stdout.once("data", (data) => {
    if (data.toString().trim() === "ready") ready();
    else lost();
  });
  return {
    draw(image) {
      child.stdin.write(image + "\n");
    },
    close() {
      child.stdin.end();
      child.kill();
    },
  };
}

function desktop(corner: Corner, ready: Signal, lost: Signal): Surface {
  const area = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    width,
    height,
    x: area.x + (corner.endsWith("right") ? area.width - width - 16 : 16),
    y: area.y + (corner.startsWith("Bottom") ? area.height - height - 16 : 16),
    title: "Hailfreq radio",
    frame: false,
    transparent: true,
    show: false,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      partition: "radio-hud",
    },
  });
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, "screen-saver");
  win.on("closed", lost);
  win.webContents.on("render-process-gone", lost);
  let latest = "",
    generation = 0,
    loaded = false,
    shown = false;
  async function paint() {
    if (!loaded || win.isDestroyed()) return;
    const draw = ++generation;
    // Only main-generated base64 crosses this boundary. No preload or remote content.
    try {
      await win.webContents.executeJavaScript(
        `document.images[0].src='data:image/svg+xml;base64,${latest}'; document.images[0].decode()`,
      );
      if (draw === generation && !shown && !win.isDestroyed()) {
        win.showInactive();
        shown = true;
        ready();
      }
    } catch {
      if (draw === generation) lost();
    }
  }
  const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><body style="margin:0;overflow:hidden"><img>`;
  void win
    .loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
    .then(() => {
      loaded = true;
      void paint();
    })
    .catch(lost);
  return {
    draw(image) {
      latest = image;
      void paint();
    },
    close() {
      if (!win.isDestroyed()) win.destroy();
    },
  };
}

export function registerRadioHud(main: BrowserWindow) {
  const owner = main.webContents;
  let current:
    { id: string; surface: Surface; stop: Signal; image: string } | undefined;
  const reset = () => current?.stop();
  owner.on("destroyed", reset);
  owner.on("render-process-gone", reset);
  owner.on("did-start-navigation", reset);
  main.on("unresponsive", reset);
  main.on("close", reset);
  powerMonitor.on("suspend", reset);
  powerMonitor.on("lock-screen", reset);
  app.on("before-quit", reset);
  ipcMain.handle("station:hud", (event, command: HudCommand) => {
    if (
      event.sender !== owner ||
      event.senderFrame !== owner.mainFrame ||
      typeof command?.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(command.id)
    )
      return false;
    const { id, action } = command;
    if (action === "close") {
      if (current?.id === id) reset();
      return true;
    }
    if (!validFrame(command.frame) || !corners.includes(command.corner))
      return false;
    const image = Buffer.from(hudSvg(command.frame)).toString("base64");
    if (action === "update") {
      if (current?.id !== id) return false;
      if (image !== current.image) {
        current.image = image;
        current.surface.draw(image);
      }
      return true;
    }
    if (action !== "open") return false;
    reset();
    return new Promise<boolean>((resolve) => {
      const stop = () => {
        if (current?.stop !== stop) return;
        const { surface } = current;
        current = undefined;
        clearTimeout(timer);
        resolve(false);
        surface.close();
        if (!owner.isDestroyed()) owner.send("station:hudClosed", id);
      };
      const timer = setTimeout(stop, 5000);
      const ready = () => {
        clearTimeout(timer);
        resolve(current?.stop === stop);
      };
      const linux =
        process.platform === "linux" &&
        (process.env.WAYLAND_DISPLAY ||
          process.env.XDG_SESSION_TYPE === "wayland");
      try {
        const surface = (linux ? wayland : desktop)(
          command.corner,
          ready,
          stop,
        );
        current = { id, surface, stop, image };
        surface.draw(image);
      } catch {
        clearTimeout(timer);
        stop();
        resolve(false);
      }
    });
  });
}
