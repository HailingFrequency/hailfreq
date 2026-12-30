import { app, dialog } from "electron";

// Importing the store can migrate and write settings. Only the profile owner
// may load it, even when two shortcuts launch during cold startup.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Listen synchronously. The first window opens visible if startup is pending.
  const primary = import("./primary").then(async ({ started, showMainWindow }) => {
    await started;
    return showMainWindow;
  });
  app.on("second-instance", () => {
    // A shortcut is only a request to show the app; ignore argv, URLs and cwd.
    void primary.then(show => show(), () => {});
  });
  void primary.catch(() => {
    dialog.showErrorBox("Hailfreq", "Could not start Hailfreq. Check access to your profile and reopen the app.");
    app.quit();
  });
}
