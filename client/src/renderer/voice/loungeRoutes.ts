import { voiceJoinNotice } from "./voiceJoinError";
import type { VoiceEngine } from "./VoiceEngine";

export interface LoungeState {
  primary: string | null;
  listeners: string[];
  muted: boolean;
  busy: boolean;
  error: string | null;
}

type Engine = Pick<VoiceEngine, "monitorNet" | "unmonitorNet" | "startPtt" | "stopPtt">;

const ACCESS_ERROR = "Check your invitation and wait for voice access to sync.";

export class LoungeRoutes {
  private primary: string | null = null;
  private readonly listeners = new Set<string>();
  private muted = true;
  private error: string | null = null;

  private disposed = false;
  private readonly joins = new Set<{ id: string }>();
  private pending = 0;
  private tail = Promise.resolve();

  private starting = false;
  private held = false;
  private stopping?: Promise<void>;

  constructor(
    private readonly engine: Engine,
    private readonly onChange: (s: LoungeState) => void,
    private readonly authorized: (id: string) => boolean,
  ) {}

  private emit() {
    if (this.disposed) return;
    try {
      this.onChange({
        primary: this.primary, listeners: [...this.listeners], muted: this.muted,
        busy: this.pending > 0, error: this.error,
      });
    } catch { /* An observer must never prevent engine teardown. */ }
  }

  // Serialize monitor/unmonitor work. Never make a key-up wait on this queue.
  private enqueue(change: () => Promise<void>) {
    if (this.disposed) return this.tail;
    if (!this.pending) this.error = null;
    this.pending++;
    this.tail = this.tail.then(async () => {
      if (this.disposed) return;
      try { await change(); } catch (error) {
        this.error = voiceJoinNotice(error);
      }
    }).finally(() => {
      this.pending--;
      this.emit();
    });
    this.emit();
    return this.tail;
  }

  async press() {
    // VoiceEngine ignores starts until the previous press has fully unwound.
    // Drop the gesture rather than queueing a transmission after key-up.
    if (this.disposed || !this.primary || this.muted || this.pending) return;
    if (!this.allowed(this.primary)) return this.reconcile();
    if (this.starting || this.stopping || this.held) return;
    this.starting = true;
    this.held = true;
    this.error = null;
    try {
      await this.engine.startPtt(this.primary);
      if (!this.held) return;
      if (!this.allowed(this.primary)) return this.reconcile();
    } catch {
      if (!this.held) return;
      this.held = false;
      this.error = "Check your microphone permissions and try again.";
    } finally {
      this.starting = false;
    }
    this.emit();
  }

  private async stop() {
    try { await this.engine.stopPtt(); } catch {
      this.muted = true;
      this.error = "Could not stop voice. Disconnect and restart the app.";
      this.emit();
    }
  }

  async release() {
    if (!this.held) return this.stopping;
    this.held = false;
    this.stopping = this.stop().finally(() => { this.stopping = undefined; });
    return this.stopping;
  }

  async toggleMute() {
    if (this.disposed || !this.primary || (this.muted && this.pending)) return;
    this.muted = !this.muted;
    const stopping = this.muted ? this.release() : undefined;
    this.emit();
    return stopping;
  }

  private async drop(id: string) {
    if (this.primary === id) {
      await this.stopping;
      this.primary = null;
      this.muted = true;
    } else if (!this.listeners.delete(id)) return;
    try { await this.engine.unmonitorNet(id); } catch {
      this.error = "Voice disconnect failed. Restart the app before rejoining.";
    }
  }

  private allowed(id: string) {
    try { return this.authorized(id); } catch { return false; }
  }

  // A leave/revocation invalidates only requests already issued, not a later
  // explicit rejoin. monitorNet cannot be aborted; unwind it before publishing.
  private join(id: string, priority: number, talk: boolean) {
    if (this.disposed) return this.tail;
    const request = { id };
    this.joins.add(request);
    const valid = () => {
      if (!this.joins.has(request)) return false;
      if (this.allowed(id)) return true;
      this.error = ACCESS_ERROR;
      return false;
    };
    return this.enqueue(async () => {
      if (!valid()) return;
      this.error = null;
      if (this.primary === id) return;
      if (talk && this.primary) {
        await this.drop(this.primary);
        if (!valid()) return;
      }
      if (!this.listeners.has(id)) {
        try { await this.engine.monitorNet({ matrixRoomId: id, priority }); } catch (error) {
          if (valid()) throw error;
          return;
        }
        this.listeners.add(id);
      }
      if (!valid()) {
        await this.drop(id);
      } else if (talk) {
        this.listeners.delete(id);
        this.primary = id;
      }
    }).finally(() => { this.joins.delete(request); });
  }

  talk(id: string, priority: number) {
    if (id !== this.primary) void this.release();
    return this.join(id, priority, true);
  }

  listen(id: string, priority: number) {
    return this.join(id, priority, false);
  }

  reconcile() {
    if (this.disposed) return this.tail;
    for (const request of this.joins) {
      if (!this.allowed(request.id)) this.joins.delete(request);
    }
    const revoked = [...this.listeners].filter(id => !this.allowed(id));
    if (this.primary && !this.allowed(this.primary)) {
      void this.release();
      revoked.unshift(this.primary);
    }
    if (!revoked.length) return this.tail;
    return this.enqueue(async () => {
      for (const id of revoked) await this.drop(id);
      this.error ??= ACCESS_ERROR;
    });
  }

  leave(id: string) {
    for (const request of this.joins) if (request.id === id) this.joins.delete(request);
    if (id === this.primary) void this.release();
    return this.enqueue(() => this.drop(id));
  }

  private async dropAll() {
    if (this.primary) await this.drop(this.primary);
    for (const id of this.listeners) await this.drop(id);
  }

  leaveAll() {
    this.joins.clear();
    void this.release();
    return this.enqueue(() => this.dropAll());
  }

  dispose() {
    if (!this.disposed) {
      this.disposed = true;
      this.joins.clear();
      void this.release();
      this.tail = this.tail.then(() => this.dropAll());
    }
    return this.tail;
  }
}