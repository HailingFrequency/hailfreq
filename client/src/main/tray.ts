import { Tray, Menu, BrowserWindow, nativeImage, app } from "electron";
import path from "node:path";

let tray: Tray | null = null;
let isQuitting = false;

export function markQuitting(): void {
  isQuitting = true;
}

export function shouldQuitOnClose(): boolean {
  return isQuitting;
}

export function createTray(getMainWindow: () => BrowserWindow | null): void {
  const iconPath = path.join(app.getAppPath(), "assets", "icon.png");
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip("Hailfreq");

  const visible = (win: BrowserWindow) => win.isVisible() && !win.isMinimized();
  const toggle = () => {
    const win = getMainWindow();
    if (!win || win.isDestroyed() || isQuitting) return;
    if (visible(win)) win.hide();
    else showWindow(win);
  };
  const refresh = () => {
    const win = getMainWindow();
    if (!win || win.isDestroyed() || isQuitting) return;
    tray?.setContextMenu(Menu.buildFromTemplate([
      { label: visible(win) ? "Hide Hailfreq" : "Show Hailfreq", click: toggle },
      { type: "separator" },
      { label: "Quit", click: () => { markQuitting(); app.quit(); } },
    ]));
  };
  // Native close and shortcut launches also change visibility outside the tray.
  const win = getMainWindow();
  win?.on("show", refresh);
  win?.on("hide", refresh);
  win?.on("minimize", refresh);
  win?.on("restore", refresh);
  refresh();
  tray.on("click", toggle);
}

export function showWindow(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

export function destroyTray(): void {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}
