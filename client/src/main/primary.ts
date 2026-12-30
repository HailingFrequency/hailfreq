import { app, BrowserWindow } from "electron";
import { pathToFileURL } from "node:url";
import { createMainWindow } from "./window";
import { registerIpcHandlers } from "./ipc";
import { registerStationKeys } from "./stationShortcuts";
import { registerRadioHud } from "./radioHud";
import { settings } from "./store";
import { migrateLegacyCredentials } from "./tokens";
import { unregisterAllHolds } from "./nativeKeyListener";
import { showWindow, createTray, markQuitting, shouldQuitOnClose } from "./tray";
import { startFocusProbe, stopFocusProbe } from "./windowFocus";

let mainWindow: BrowserWindow | null = null;

export function showMainWindow(): void {
  if (shouldQuitOnClose() || !mainWindow || mainWindow.isDestroyed()) return;
  showWindow(mainWindow);
}

export const started = app.whenReady().then(async () => {
  registerIpcHandlers();
  startFocusProbe();
  // If migration just ran (single server with no token file yet), move the legacy token
  const servers = settings.get("servers");
  if (servers.length === 1) {
    await migrateLegacyCredentials(servers[0].id);
  }
  mainWindow = createMainWindow();

  registerStationKeys(() => mainWindow);
  registerRadioHud(mainWindow);
  // System tray: create after window is ready
  createTray(() => mainWindow);

  // Hide to tray on close instead of quitting (except when user explicitly quits)
  mainWindow.on("close", (event) => {
    if (!shouldQuitOnClose()) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  // A destroyed window (unlike a hidden one) cannot be restored. Release
  // the profile instead of leaving an owner that swallows future launches.
  mainWindow.once("closed", () => {
    mainWindow = null;
    if (!shouldQuitOnClose()) app.quit();
  });
  app.on("activate", showMainWindow);
});

// Mark quitting before the app exits so the close handler allows it
app.on("before-quit", () => {
  markQuitting();
});

app.on("will-quit", () => {
  unregisterAllHolds();
  stopFocusProbe();
});

// Prevent navigation to arbitrary URLs (defense in depth)
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-navigate", (event, url) => {
    const isDev = !app.isPackaged;
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    // M3: only allow navigation to the dev server (in dev) or within the app's
    // own bundle directory. The previous `file://` allowance let an XSS payload
    // navigate to e.g. file:///etc/passwd and exfiltrate it.
    const appBase = pathToFileURL(app.getAppPath() + "/").href;
    const allowed =
      (isDev && !!devUrl && url.startsWith(devUrl)) || url.startsWith(appBase);
    if (!allowed) event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
});
