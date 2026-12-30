import type { FocusedAppInfo, LoungeAction } from "@shared/ipc";
import { shouldGatePass } from "./focusGate";

export function verifiedFocus(focus: FocusedAppInfo, allowlist: string[]): boolean {
  return !focus.isWayland && !!(focus.processName || focus.title) &&
    allowlist.length > 0 && shouldGatePass({ focus, allowlist });
}

// OS callbacks and foreground shortcuts share one edge detector. Never replay
// a pending down event after a cancelled press or asynchronous focus check.
export class LoungeInput {
  private epoch = 0;
  private depressed = new Set<LoungeAction>();
  private owns = false;
  constructor(private mode: "hold" | "toggle",
    private actions: Record<LoungeAction | "release", () => void> & { active?: () => boolean },
    private allowed: () => Promise<boolean>) {}
  async down(action: LoungeAction) {
    if (this.depressed.has(action)) return;
    this.depressed.add(action);
    const ticket = ++this.epoch;
    if (action !== "talk") {
      this.actions[action]();
      return;
    }
    if (this.mode === "toggle" && this.actions.active?.()) {
      this.actions.release();
      this.owns = false;
      return;
    }
    if (!(await this.allowed()) || this.epoch !== ticket) return;
    this.owns = true;
    this.actions.talk();
  }
  up(action: LoungeAction) {
    this.depressed.delete(action);
    if (action === "talk" && this.mode === "hold") this.cancelTalk();
  }
  private cancelTalk() {
    ++this.epoch;
    if (this.owns) this.actions.release();
    this.owns = false;
  }
  cancel() { this.depressed.clear(); this.cancelTalk(); }
}
