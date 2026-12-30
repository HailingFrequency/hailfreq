import { VoiceJoinError, voiceJoinNotice } from "./voiceJoinError";
import { SpeechGate } from "./speechGate";
import type { TalkOptions } from "./voicePrefs";
import type { VoiceEngine } from "./VoiceEngine";

export interface LoungeState {
  primary: string | null;
  listeners: string[];
  muted: boolean;
  deafened?: boolean;
  busy: boolean;
  error: string | null;
}

type Engine = Pick<VoiceEngine, "monitorNet" | "unmonitorNet" | "startPtt" | "stopPtt"> &
  Partial<Pick<VoiceEngine, "setDeafened" | "getMicSource" | "releaseVoiceInput" | "subscribeMicLevel">>;

type Join = { id: string; net?: string };

export class LoungeRoutes {
  private primary: string | null = null;
  private readonly listeners = new Set<string>();
  private muted = true;
  private deafened = false;
  private automatic?: { mode: "open" | "voice"; unsubscribe?: () => void };
  private error: string | null = null;

  private disposed = false;
  private readonly joins = new Set<Join>();
  private readonly connected = new Map<string, Join>();
  private pending = 0;
  private tail = Promise.resolve();

  private starting = false;
  private held = false;
  private stopping?: Promise<void>;

  constructor(
    private readonly engine: Engine,
    private readonly onChange: (s: LoungeState) => void,
    private readonly authorized: (id: string) => boolean | { net: string },
  ) {}

  private emit() {
    if (this.disposed) return;
    try {
      this.onChange({
        primary: this.primary, listeners: [...this.listeners], muted: this.muted,
        busy: this.pending > 0, error: this.error,
        ...(this.deafened ? { deafened: true } : {}),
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

  get isPressed() { return this.held; }

  async togglePress() {
    return this.held ? this.release() : this.press();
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
      if (this.automatic) this.cutInput();
      this.error = "Voice stopped. Check the connection, microphone permissions and input filter.";
    } finally {
      this.starting = false;
    }
    this.emit();
  }

  private async stop() {
    try { await this.engine.stopPtt(); } catch {
      this.cutInput();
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

  private cutInput() {
    this.muted = true;
    const previous = this.automatic;
    this.automatic = undefined;
    previous?.unsubscribe?.();
    const stopping = this.release();
    if (previous?.mode === "voice") this.engine.releaseVoiceInput?.();
    return stopping;
  }

  // Closing a dialog must never start a new press or reopen an automatic mic.
  suspend(forceMute = false) {
    if (this.automatic || forceMute) {
      void this.cutInput();
      this.emit();
    } else void this.release();
  }

  inputFailed(message: string) {
    if (this.disposed || !this.primary) return;
    this.error = message;
    this.suspend(true);
  }

  deafen() {
    if (this.disposed || (!this.primary && !this.listeners.size)) return;
    this.deafened = !this.deafened;
    this.engine.setDeafened?.(this.deafened);
    if (this.deafened) void this.cutInput();
    this.emit();
  }

  async toggleMute(options?: TalkOptions) {
    if (this.disposed || !this.primary || this.deafened || (this.muted && this.pending)) return;
    if (!this.muted) {
      const stopped = this.cutInput();
      this.emit();
      return stopped;
    }
    const room = this.primary;
    if (!this.allowed(room)) return this.reconcile();
    if (this.stopping || this.starting) return;
    this.error = null;
    this.muted = false;
    if (!options || (options.mode !== "open" && options.mode !== "voice")) {
      this.emit();
      return;
    }
    const session: NonNullable<typeof this.automatic> = { mode: options.mode };
    this.automatic = session;
    this.emit();
    if (session.mode === "open") return this.press();
    const current = () => this.automatic === session && this.primary === room && !this.disposed;
    try {
      if (!this.engine.getMicSource || !this.engine.subscribeMicLevel || !this.engine.releaseVoiceInput) throw Error();
      await this.engine.getMicSource("voice");
      if (!current()) return;
      if (!this.allowed(room)) return this.reconcile();
      const gate = new SpeechGate(options);
      session.unsubscribe = this.engine.subscribeMicLevel(rms => {
        if (!current()) return;
        const edge = gate.update(rms, this.held);
        if (edge === "start") void this.press();
        if (edge === "stop") void this.release();
      });
    } catch {
      if (current()) this.inputFailed("Voice activation stopped. Check microphone access and processing.");
    }
  }

  private async drop(id: string) {
    if (this.primary === id) {
      await this.stopping;
      this.primary = null;
      this.muted = true;
    } else if (!this.listeners.delete(id)) return;
    if (!this.primary && !this.listeners.size && this.deafened) {
      this.deafened = false;
      this.engine.setDeafened?.(false);
    }
    this.connected.delete(id);
    try { await this.engine.unmonitorNet(id); } catch {
      this.error = "Voice disconnect failed. Restart the app before rejoining.";
    }
  }

  private allowed(id: string, request = this.connected.get(id)) {
    try {
      const access = this.authorized(id);
      if (!access) throw new VoiceJoinError("route");
      if (request && typeof access !== "boolean") {
        request.net ??= access.net;
        if (request.net !== access.net) throw new VoiceJoinError("route");
      }
      return true;
    } catch (error) {
      this.error = voiceJoinNotice(error);
      return false;
    }
  }

  // A leave/revocation invalidates only requests already issued, not a later
  // explicit rejoin. monitorNet cannot be aborted; unwind it before publishing.
  private join(id: string, priority: number, talk: boolean) {
    if (this.disposed) return this.tail;
    const request: Join = { id, net: this.connected.get(id)?.net };
    // Pin the selected parent before this gesture can wait behind another
    // join. A later invitation acceptance needs a fresh Talk/Listen action.
    if (!this.allowed(id, request)) {
      this.emit();
      return this.tail;
    }
    this.joins.add(request);
    const valid = () => this.joins.has(request) && this.allowed(id, request);
    const current = () => !this.disposed && (this.joins.has(request) || this.connected.get(id) === request)
      && this.allowed(id, request);
    return this.enqueue(async () => {
      if (!valid()) return;
      this.error = null;
      if (this.primary === id) return;
      if (talk && this.primary) {
        await this.drop(this.primary);
        if (!valid()) return;
      }
      if (!this.listeners.has(id)) {
        try {
          await this.engine.monitorNet({
            matrixRoomId: id, priority, parentNetId: request.net, current,
          });
        } catch (error) {
          if (valid()) throw error;
          return;
        }
        this.connected.set(id, request);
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
    if (id !== this.primary) void this.cutInput();
    return this.join(id, priority, true);
  }

  listen(id: string, priority: number) {
    return this.join(id, priority, false);
  }

  reconcile() {
    if (this.disposed) return this.tail;
    for (const request of this.joins) {
      if (!this.allowed(request.id, request)) this.joins.delete(request);
    }
    const revoked = [...this.listeners].filter(id => !this.allowed(id));
    if (this.primary && !this.allowed(this.primary)) {
      void this.cutInput();
      revoked.unshift(this.primary);
    }
    if (!revoked.length) return this.tail;
    const notice = this.error;
    return this.enqueue(async () => {
      for (const id of revoked) await this.drop(id);
      this.error ??= notice;
    });
  }

  leave(id: string) {
    for (const request of this.joins) if (request.id === id) this.joins.delete(request);
    if (id === this.primary) void this.cutInput();
    return this.enqueue(() => this.drop(id));
  }

  private async dropAll() {
    if (this.primary) await this.drop(this.primary);
    for (const id of this.listeners) await this.drop(id);
  }

  leaveAll() {
    this.joins.clear();
    void this.cutInput();
    return this.enqueue(() => this.dropAll());
  }

  dispose() {
    if (!this.disposed) {
      this.disposed = true;
      this.joins.clear();
      void this.cutInput();
      this.tail = this.tail.then(() => this.dropAll());
    }
    return this.tail;
  }
}
