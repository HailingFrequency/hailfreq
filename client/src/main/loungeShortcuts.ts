import type { WebContents } from "electron";
import type { LoungeAction, LoungeBindings, LoungeKeyEvent } from "../shared/ipc";

type Start = (
  bindings: LoungeBindings,
  edge: (action: LoungeAction, down: boolean) => void,
  lost: () => void,
) => { ready: Promise<LoungeBindings>; stop: () => void };

export function validLoungeBindings(input: unknown): input is LoungeBindings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const entries = Object.entries(input);
  if (!entries.length || entries.some(([k]) => k !== "talk" && k !== "mute" && k !== "deafen")) return false;
  if (process.platform === "linux") {
    return entries.every(([, v]) => v === "Portal");
  }
  // The Windows helper maps each accelerator to a validated numeric VK before spawn.
  return process.platform === "win32" && entries.every(([, v]) => typeof v === "string");
}

export class LoungeShortcuts {
  private current?: { owner: WebContents; id: string; stop: () => void };

  cancel(owner?: WebContents, id?: string) {
    const active = this.current;
    if (active && (!owner || (active.owner === owner && active.id === id))) active.stop();
  }

  async arm(owner: WebContents, id: string, bindings: LoungeBindings, start: Start, allowed: () => boolean, toggle = false) {
    this.cancel();
    const held = new Set<LoungeAction>();
    const sent = new Set<LoungeAction>();
    let registered = false;
    let timer: ReturnType<typeof setTimeout>;
    let watch: ReturnType<typeof setInterval>;
    const send = (action: LoungeAction, direction: LoungeKeyEvent["direction"]) => {
      if (!owner.isDestroyed()) owner.send("lounge:key", { id, action, direction });
    };
    const release = (action: LoungeAction) => {
      if (action === "talk") {
        clearTimeout(timer);
        if (!toggle) clearInterval(watch);
      }
      if (sent.delete(action)) send(action, "up");
    };
    // The renderer owns the toggle latch. Key-up alone says nothing about
    // whether it is transmitting. Cancel also invalidates pending focus checks.
    const cancelTalk = () => {
      clearInterval(watch);
      release("talk");
      if (toggle) send("talk", "cancel");
    };
    const focusOK = () => {
      try { return allowed(); } catch { return false; }
    };
    const stop = () => {
      if (this.current?.stop !== stop) return;
      this.current = undefined;
      clearInterval(watch);
      clearTimeout(timer);
      owner.off("destroyed", stop);
      owner.off("render-process-gone", stop);
      owner.off("did-start-navigation", stop);
      backend.stop();
      for (const action of sent) release(action);
      // Loss invalidates the whole registration, including toggle-only sessions.
      send(bindings.talk ? "talk" : bindings.mute ? "mute" : "deafen", "lost");
    };
    const edge = (action: LoungeAction, down: boolean) => {
      if (this.current?.stop !== stop || !Object.hasOwn(bindings, action)) return;
      if (!down) {
        held.delete(action);
        release(action);
        return;
      }
      if (held.has(action)) return;
      held.add(action);
      if (!registered) return;
      if (action === "talk") {
        if (!focusOK()) return cancelTalk();
        clearInterval(watch);
        watch = setInterval(() => { if (!focusOK()) cancelTalk(); }, 250);
        timer = setTimeout(stop, 60_000);
      }
      sent.add(action);
      send(action, "down");
    };
    let backend: ReturnType<Start>;
    try {
      backend = start(bindings, edge, stop);
      this.current = { owner, id, stop };
      owner.once("destroyed", stop);
      owner.once("render-process-gone", stop);
      owner.once("did-start-navigation", stop);
      const labels = await backend.ready;
      if (this.current?.stop !== stop) return null;
      registered = true;
      return labels;
    } catch {
      stop();
      return null;
    }
  }
}
