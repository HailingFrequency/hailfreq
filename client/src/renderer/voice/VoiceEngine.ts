import { Transmission } from "./transmission";
import type { Assignment } from "./operationRadio";
import { StationMixer } from "../audio/StationMixer";
import { loadMix } from "../audio/stationMix";
import { NetConnection } from "./NetConnection";
import { fetchLiveKitToken, authBaseUrlFromHomeserver } from "./auth";
import { assertVoiceAccess } from "./loungeAccess";
import { VoiceJoinError } from "./voiceJoinError";
import { startKeyRotationCoordinator, type RotationHandle } from "./keyRotationCoordinator";
import { fetchSframeKey } from "./sframeKeys";
import { createLiveKitE2EEWorker } from "./e2eeWorker";
import { loadChirp, playChirp } from "./chirpPlayer";
import type { MatrixClient } from "matrix-js-sdk";
import type { Room, RemoteAudioTrack, RemoteParticipant } from "livekit-client";
import { getVoicePrefs, type Processing } from "./voicePrefs";
import { openProcessedMic } from "../audio/processedMic";
import { micConstraints } from "../audio/deviceConstraints";

/** True if this AudioContext implementation supports setSinkId (Chromium 110+). */
export function audioContextSupportsSinkId(ctor?: typeof AudioContext): boolean {
  return !!ctor && typeof ctor.prototype === "object" && "setSinkId" in ctor.prototype;
}

/** Inbound silence debounce: only play inbound chirp if participant has been silent ≥ this long. */
const INBOUND_CHIRP_DEBOUNCE_MS = 2000;

interface MonitorArgs {
  matrixRoomId: string;
  priority: number;
  parentNetId?: string;
  current?: () => boolean;
}

interface NetState {
  matrixRoomId: string;
  liveKitRoomName: string;
  priority: number;
  connection: NetConnection;
  check: () => void;
  worker: Worker;
  /** Per-net master gain (0.0–2.0+). User-controlled. */
  volumeGain: GainNode;
  /** Per-net duck gain (0.0–1.0). Auto-modulated by priority ducking. */
  duckGain: GainNode;
  /** Map track.sid → its source AudioNode (for cleanup on unsubscribe). Keyed by sid so multiple tracks per participant are handled correctly. */
  trackNodes: Map<string, () => void>;
  /** Set of identities currently active-speaking. */
  activeSpeakers: Set<string>;
  /**
   * Per-participant last-went-silent timestamp (ms). Used by inbound chirp debounce:
   * we only play the inbound chirp if the participant has been silent for ≥ INBOUND_CHIRP_DEBOUNCE_MS.
   * When a participant first appears they are absent from this map (treated as "long-silent").
   */
  participantLastSilentMs: Map<string, number>;
}

export interface VoiceEngineEvents {
  netStateChanged: (matrixRoomId: string, state: "connecting" | "connected" | "reconnecting" | "disconnected") => void;
  activeSpeakersChanged: (matrixRoomId: string, identities: string[]) => void;
  pttStateChanged: (matrixRoomId: string | null) => void;
}

const DUCK_ATTENUATION_DB = -35; // matches Star Comms default
const DUCK_HANGOVER_MS = 250;

/** Per-net chirp configuration (IDs may be "builtin:none" to disable). */
export interface NetChirps {
  inbound: string;
  outbound: string;
}

export class VoiceEngine {
  private readonly client: MatrixClient;
  private readonly authBaseUrl: string;
  private readonly nets = new Map<string, NetState>();
  private readonly catchingUp = new Map<string, { changed: boolean; check: () => void }>();
  private audioCtx: AudioContext | null = null;
  private deafened = false;
  private outputGain: GainNode | null = null;

  /** Gate the entire Lounge bus, including future joins and inbound chirps. */
  setDeafened(on: boolean): void {
    this.deafened = on;
    if (this.outputGain) this.outputGain.gain.value = on ? 0 : 1;
  }

  /**
   * Dedicated gain node for chirp playback. Connected directly to outputGain
   * (parallel to the volumeGain→duckGain chain) so chirps are never ducked by
   * priority logic — they always play at full presence.
   */
  private chirpGain: GainNode | null = null;
  private listeners: Partial<VoiceEngineEvents> = {};
  private meter?: Transmission;
  get transmission() { return this.meter ??= new Transmission(); }
  /** The Matrix room ID currently being PTT'd into, or null when not transmitting. */
  private activePttNet: string | null = null;
  private press?: { id: string; cancelled: boolean; track?: MediaStreamTrack };
  private stopping = false;
  // Voice activation needs the input between presses; listeners do not.
  private voiceActivationInput = false;
  private pendingMic?: Promise<MediaStreamAudioSourceNode>;

  private processing?: Processing;
  private inputFailures?: Set<(message: string) => void>;
  private micStream: MediaStream | null = null;
  private stopMic?: () => void;
  private capture?: AbortController;

  setProcessing(settings: Processing): void {
    this.processing = { ...settings };
  }

  onInputFailure(cb: (message: string) => void): () => void {
    (this.inputFailures ??= new Set()).add(cb);
    return () => { this.inputFailures?.delete(cb); };
  }

  releaseVoiceInput(): void {
    this.releaseInput();
    if (this.press || this.activePttNet) void this.stopPtt().catch(() => {});
  }

  private failInput(message: string): void {
    this.releaseVoiceInput();
    this.inputFailures?.forEach(cb => cb(message));
  }

  private releaseInput(): void {
    this.voiceActivationInput = false;
    this.capture?.abort();
    this.capture = undefined;
    this.pendingMic = undefined;
    this.stopMic?.();
    this.stopMic = undefined;
    this.micStream = null;
    this.micSourceNode?.disconnect();
    this.micSourceNode = null;
    this.localMicAnalyser?.disconnect();
    this.localMicAnalyser = null;
  }
  private inputDeviceId?: string;
  private outputDeviceId?: string;
  /** AudioContext source node wrapping the mic stream. Used by voice-activation analysis. */
  private micSourceNode: MediaStreamAudioSourceNode | null = null;
  /** AnalyserNode connected to the mic source. Created alongside micSourceNode. Used for RMS level metering. */
  private localMicAnalyser: AnalyserNode | null = null;
  /** Hangover timer for priority ducking. */
  private duckHangoverTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Handle to unsubscribe the SFrame key-rotation coordinator on shutdown. */
  private rotationHandle: RotationHandle | null = null;
  /** Per-net chirp ID configuration. Keys are Matrix room IDs. */
  private netChirps = new Map<string, NetChirps>();
  /** Master chirp volume (applied in addition to per-play local gain in chirpPlayer). */
  private chirpVolume = 0.7;
  /** Per-net local mic monitor gain nodes. Active while PTT is live and selfMonitor is enabled. */
  private localMonitorNodes = new Map<string, AudioNode>();
  /** Set of Matrix room IDs for which selfMonitor is currently enabled. */
  private selfMonitorNets = new Set<string>();

  constructor(client: MatrixClient) {
    this.client = client;
    this.authBaseUrl = authBaseUrlFromHomeserver(client.getHomeserverUrl());
    this.rotationHandle = startKeyRotationCoordinator(
      this.client,
      () => new Set([...this.nets.keys(), ...this.catchingUp.keys()]),
      {
        guard: roomId => this.nets.get(roomId)?.check ?? this.catchingUp.get(roomId)?.check,
        onNewKey: async (roomId, keyBytes) => {
          const pending = this.catchingUp.get(roomId);
          if (pending) { pending.changed = true; return; }
          const state = this.nets.get(roomId);
          if (!state) return;
          try {
            await state.connection.setKey(keyBytes);
          } catch {
            // A verified rotation cannot be skipped. Retire only the join that
            // failed, before notifying observers or awaiting relay teardown.
            if (this.disposed || this.nets.get(roomId) !== state) return;
            const closing = this.unmonitorNet(roomId).catch(() => {});
            if (!this.press || this.press.id === roomId) {
              this.failInput("Voice encryption update failed. Leave and rejoin the channel.");
            }
            this.listeners.netStateChanged?.(roomId, "disconnected");
            await closing;
          }
        },
      },
    );
  }

  on<E extends keyof VoiceEngineEvents>(event: E, handler: VoiceEngineEvents[E]): this {
    this.listeners[event] = handler;
    return this;
  }

  /**
   * Snapshot of the identities currently active-speaking in a monitored net.
   * Returns an empty array when the net is not monitored/connected. Used by
   * the RosterPanel to render per-member speaking indicators by polling,
   * since `on("activeSpeakersChanged")` is a single-handler subscription
   * already claimed by VoiceChannelView.
   */
  getActiveSpeakers(matrixRoomId: string): string[] {
    const net = this.nets.get(matrixRoomId);
    return net ? Array.from(net.activeSpeakers) : [];
  }

  /**
   * Snapshot of ALL participant identities (Matrix user IDs) currently
   * connected to the LiveKit room for the given net. Includes the local user
   * (when monitoring) and all remote participants. Safe to call on an interval
   * for reactive sidebar rendering without requiring an event subscription.
   */
  getConnectedParticipantIds(matrixRoomId: string): string[] {
    const net = this.nets.get(matrixRoomId);
    if (!net) return [];
    const ids: string[] = [this.client.getSafeUserId()];
    for (const [identity] of net.connection.rawRoom.remoteParticipants) {
      ids.push(identity);
    }
    return ids;
  }

  /** Returns the Matrix room ID of the net currently being transmitted on, or null. */
  getActivePttNet(): string | null {
    return this.station?.tx ?? this.activePttNet;
  }

  /**
   * Get the live LiveKit Room for a monitored net, or null if not currently
   * connected. ShareEngine and any future media layer uses this to publish/
   * subscribe additional tracks without duplicating the connection.
   */
  getLiveKitRoom(matrixRoomId: string): Room | null {
    const net = this.nets.get(matrixRoomId);
    return net?.connection.rawRoom ?? null;
  }

  /** Lazily initialize the AudioContext. Must be called from a user gesture (e.g., first net monitor) in some browsers. */
  ensureAudio(): void {
    if (this.audioCtx) return;
    this.audioCtx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    this.outputGain = this.audioCtx.createGain();
    this.outputGain.gain.value = this.deafened ? 0 : 1;
    this.outputGain.connect(this.audioCtx.destination);
    // chirpGain is wired directly to outputGain, bypassing the per-net
    // volumeGain → duckGain chain. This means chirps are audible regardless
    // of ducking state — a deliberate UX decision: PTT start/stop tones and
    // inbound-keyed tones should always be clearly perceptible.
    this.chirpGain = this.audioCtx.createGain();
    this.chirpGain.gain.value = 1.0;
    this.chirpGain.connect(this.outputGain);
    void this.applyOutputDevice();
  }

  /**
   * Set the chirp IDs for a net. Call this after fetching user prefs, before
   * monitoring or after updating the selection in the UI.
   */
  setChirps(matrixRoomId: string, chirps: NetChirps): void {
    this.netChirps.set(matrixRoomId, { ...chirps });
  }

  /** Adjust the master chirp output volume (0.0–1.0). */
  setChirpVolume(volume: number): void {
    this.chirpVolume = Math.max(0, Math.min(1, volume));
  }

  /**
   * Enable or disable local mic monitoring for a net.
   * When enabled, the user hears their own mic while PTT is active (bypasses
   * the LiveKit round-trip — safe with headphones, may feedback with speakers).
   */
  setSelfMonitor(matrixRoomId: string, enabled: boolean): void {
    if (enabled) {
      this.selfMonitorNets.add(matrixRoomId);
    } else {
      this.selfMonitorNets.delete(matrixRoomId);
      // If currently transmitting on this net, stop the monitor immediately
      if (this.activePttNet === matrixRoomId) {
        this.stopLocalMicMonitor(matrixRoomId);
      }
    }
  }

  private station?: { stop: () => void; tx: string | null };
  private joining = 0;
  private disposed = false;
  private nativeConnectedAt?: number;
  private policyRelay = false;

  // Only a completed connection can establish native mode. A network failure
  // (including an opaque CORS failure) says nothing about the server's policy.
  legacyVoiceVerified(): boolean {
    const elapsed = Date.now() - (this.nativeConnectedAt ?? NaN);
    return !this.disposed && !this.policyRelay && elapsed >= 0 && elapsed < 300_000;
  }

  /** Live check at send time, including joins or a Station lease not yet reflected in React. */
  idleForVoiceSetup(): boolean {
    return !this.disposed && !this.station && !this.joining && !this.nets.size &&
      !this.activePttNet && !this.pendingMic && !this.press;
  }

  /** Exclusive ownership: no second PTT controller, voice activation or lounge join. */
  claimStation(stop: () => void) {
    if (this.disposed || this.station || this.nets.size || this.joining || this.activePttNet) {
      throw Error("Leave other voice channels first");
    }
    this.ensureAudio();
    const owner: { stop: () => void; tx: string | null } = { stop, tx: null };
    this.station = owner;
    void this.audioCtx?.resume();
    this.releaseInput();
    // Freeze one input policy for this lease. Ship owns its per-press worklets.
    const processing = this.processing ?? getVoicePrefs().processing;
    let mixer: StationMixer | undefined;
    const routes = new Map<string, "crew" | "orders">();
    return {
      enhanced: processing.suppression === "enhanced",
      get mixer() { return mixer; },
      configureMix: (plan: Assignment, unavailable: () => void) => {
        if (this.station !== owner || mixer) throw Error("Station unavailable");
        mixer = new StationMixer(this.audioCtx!, this.audioCtx!.destination, loadMix(plan.identity));
        for (const route of plan.routes) routes.set(route.net, route.kind);
        if (plan.routes.some(r => r.kind === "orders" && !r.publish)) {
          void mixer.enablePriority(unavailable);
        }
      },
      capture: () => {
        if (this.station !== owner) throw Error("Station closed");
        return navigator.mediaDevices.getUserMedia(micConstraints(this.inputDeviceId, processing));
      },
      transmitting: (id: string | null) => { owner.tx = id; },
      receive: (net: string, from: string, track: RemoteAudioTrack) => {
        const kind = routes.get(net);
        if (this.station !== owner || !mixer || !kind) return () => {};
        const sink = new Audio();
        sink.muted = true;
        sink.volume = 0;
        track.attach(sink);
        const node = this.audioCtx!.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
        const remove = mixer.attach(node, kind, from);
        return () => { remove(); track.detach(sink); };
      },
      release: () => {
        if (this.station !== owner) return;
        this.station = undefined;
        mixer?.close();
      },
    };
  }

  /** Subscribe to a net's voice. Connects to LiveKit + sets up audio routing. */
  async monitorNet(args: MonitorArgs): Promise<void> {
    if (this.station) throw new VoiceJoinError("station");
    if (this.disposed) throw Error("Voice engine unavailable");
    this.joining++;
    try { await this.joinNet(args); } finally { this.joining--; }
  }

  private async joinNet(args: MonitorArgs): Promise<void> {
    const accessToken = this.client.getAccessToken();
    if (!accessToken) throw new VoiceJoinError("session");
    let disconnected = false;
    const check = () => {
      if (this.disposed || this.client.getAccessToken() !== accessToken)
        throw new VoiceJoinError("session");
      if (disconnected) throw new VoiceJoinError("connection");
      assertVoiceAccess(this.client, args.matrixRoomId, args.parentNetId);
      if (args.current && !args.current()) throw new VoiceJoinError("route");
    };
    check();
    if (this.nets.has(args.matrixRoomId)) return;
    this.ensureAudio();
    void this.audioCtx?.resume();

    const { token, url } = await fetchLiveKitToken({
      hailfreqAuthBaseUrl: this.authBaseUrl,
      matrixAccessToken: accessToken,
      matrixRoomId: args.matrixRoomId,
    }).catch(error => { check(); throw error; });
    check();

    // Never downgrade to clear audio while the authorized room key is missing.
    const readKey = () => fetchSframeKey(this.client, args.matrixRoomId, check).catch(() => {
      check();
      throw new VoiceJoinError("keySync");
    });
    const keyBytes = await readKey();
    check();
    if (!keyBytes) {
      const independent = args.parentNetId && args.parentNetId !== args.matrixRoomId;
      throw new VoiceJoinError(independent ? "channelKey" : "key");
    }
    if (keyBytes.byteLength !== 32) throw new VoiceJoinError("keySync");
    let worker: Worker | undefined;
    let connection: NetConnection;
    try {
      worker = createLiveKitE2EEWorker();
      connection = new NetConnection({ e2ee: { keyBytes, worker } });
    } catch {
      worker?.terminate();
      throw new VoiceJoinError("encryption");
    }
    const liveKitRoomName = url.split("/").pop() || ""; // best-effort; not load-bearing
    const volumeGain = this.audioCtx!.createGain();
    volumeGain.gain.value = 1.0;
    const duckGain = this.audioCtx!.createGain();
    duckGain.gain.value = 1.0;
    volumeGain.connect(duckGain);

    const state: NetState = {
      matrixRoomId: args.matrixRoomId,
      liveKitRoomName,
      priority: args.priority,
      connection,
      check,
      worker,
      volumeGain,
      duckGain,
      trackNodes: new Map(),
      activeSpeakers: new Set(),
      participantLastSilentMs: new Map(),
    };

    // LiveKit can emit events before the final key scan, or after teardown.
    let settingUp = true;
    const current = () => !this.disposed && !disconnected &&
      (settingUp || this.nets.get(args.matrixRoomId) === state);
    connection
      .on("trackSubscribed", (track, participant) => {
        if (current()) this.handleTrackSubscribed(state, track, participant);
      })
      .on("trackUnsubscribed", (track, participant) => {
        if (current()) this.handleTrackUnsubscribed(state, track, participant);
      })
      .on("activeSpeakersChanged", (identities) => {
        if (current()) this.handleActiveSpeakersChanged(state, identities);
      })
      .on("connectionStateChanged", (s) => {
        if (!current()) return;
        if (s === "disconnected") disconnected = true;
        this.listeners.netStateChanged?.(args.matrixRoomId, s);
        // Best-effort JWT-expiry recovery: if the connection drops unexpectedly,
        // attempt to re-monitor once. LiveKit JWTs expire after 6 h; a quiet
        // disconnect is the most common symptom. We only retry once to avoid
        // a loop when the net was intentionally unmonitored.
        if (s === "disconnected" && this.nets.get(args.matrixRoomId) === state) {
          // An idle VAD capture has no bound press yet. Fail closed rather than
          // silently carrying it across an unexpected reconnect.
          if (this.press?.id === args.matrixRoomId || (this.voiceActivationInput && !this.press)) {
            this.failInput("Voice disconnected. Check the connection and unmute to retry.");
          }
          void this.unmonitorNet(args.matrixRoomId)
            .then(() => this.monitorNet(args)).catch(() => {});
        }
      });

    try {
      await connection.connect(url, token, check);
      check();
      // Close the gap between the first key read and LiveKit readiness. Watch
      // for more changes during the rescan/import without publishing a route.
      const pending = { changed: false, check };
      let installed = keyBytes;
      this.catchingUp.set(args.matrixRoomId, pending);
      try {
        do {
          pending.changed = false;
          const latest = await readKey();
          check();
          if (!latest) throw new VoiceJoinError("keySync");
          if (latest.some((byte, i) => byte !== installed[i])) {
            await connection.setKey(latest);
            check();
            installed = latest;
            pending.changed = true; // Recheck sender authority after import too.
          }
        } while (pending.changed);
      } finally {
        this.catchingUp.delete(args.matrixRoomId);
      }
      duckGain.connect(this.outputGain!);
    } catch (error) {
      settingUp = false;
      await connection.disconnect().catch(() => {});
      worker.terminate();
      for (const release of state.trackNodes.values()) release();
      duckGain.disconnect(); volumeGain.disconnect();
      check();
      throw error instanceof VoiceJoinError ? error : new VoiceJoinError("connection");
    }
    // Mirror livekit-auth/voice.ts. Approval deployments namespace even
    // unmanaged rooms. Never switch back to native on this client session.
    const relay = connection.rawRoom?.name;
    if (relay?.startsWith("hf/")) this.policyRelay = true;
    const localpart = args.matrixRoomId.match(/^!([^:/]+)(?::.+)?$/)?.[1];
    this.nativeConnectedAt = localpart && relay === localpart ? Date.now() : undefined;
    this.nets.set(args.matrixRoomId, state);
    settingUp = false;
  }

  /** Stop subscribing to a net. Tears down LiveKit + audio routing. */
  async unmonitorNet(matrixRoomId: string): Promise<void> {
    const state = this.nets.get(matrixRoomId);
    if (!state) return;
    // Delete BEFORE disconnect so the disconnected event handler doesn't try to reconnect
    this.nets.delete(matrixRoomId);
    if (this.meter?.snapshot()?.room === matrixRoomId) this.meter.reset();
    const transmitting = this.press?.id === matrixRoomId || this.activePttNet === matrixRoomId;
    if (transmitting || !this.nets.size) this.releaseInput();
    const timer = this.duckHangoverTimers.get(matrixRoomId);
    if (timer !== undefined) clearTimeout(timer);
    this.duckHangoverTimers.delete(matrixRoomId);
    // Retired connections no longer report silence. Re-evaluate the remaining
    // speakers before waiting for a relay that may never finish disconnecting.
    if (!this.disposed && state.activeSpeakers.size) this.recomputeDucking();
    if (transmitting) await this.stopPtt();
    try {
      await state.connection.disconnect();
    } finally {
      state.worker?.terminate();
      state.duckGain.disconnect();
      state.volumeGain.disconnect();
      for (const release of state.trackNodes.values()) release();
      state.trackNodes.clear();
    }
  }

  /** Update a net's user-controlled volume (0.0–2.0). */
  setNetVolume(matrixRoomId: string, volume: number): void {
    const state = this.nets.get(matrixRoomId);
    if (!state) return;
    state.volumeGain.gain.setTargetAtTime(volume, this.audioCtx!.currentTime, 0.05);
  }

  /** Push-to-talk: begin transmitting on the named net. */
  async startPtt(matrixRoomId: string): Promise<void> {
    if (this.station || this.disposed) throw Error("Station owns push-to-talk");
    if (this.press || this.activePttNet || this.stopping) return;
    const state = this.nets.get(matrixRoomId);
    if (!state) {
      this.transmission.reset(matrixRoomId, "failed");
      throw new Error(`Cannot PTT — not monitoring net ${matrixRoomId}`);
    }

    const press: NonNullable<VoiceEngine["press"]> = { id: matrixRoomId, cancelled: false };
    this.press = press;
    this.transmission.reset(matrixRoomId);
    try {
      await this.getMicSource("ptt");
      if (press.cancelled || this.nets.get(matrixRoomId) !== state) return;
      press.track = this.micStream!.getAudioTracks()[0].clone();
      await state.connection.startMicPublishing(press.track);
      if (press.cancelled || this.nets.get(matrixRoomId) !== state) {
        press.track.stop();
        await state.connection.stopMicPublishing();
        return;
      }
      this.activePttNet = matrixRoomId;
      const input = this.localMicAnalyser;
      this.transmission.watch(matrixRoomId, state.connection.rawRoom, press.track,
        () => input === this.localMicAnalyser ? input : null);
    } catch (error) {
      press.track?.stop();
      if (press.cancelled) return;
      this.transmission.reset(matrixRoomId, "failed");
      throw error;
    } finally {
      // Permission may have completed after stopPtt ran, or publishing failed.
      if (!this.activePttNet) {
        this.press = undefined;
        if (!this.voiceActivationInput) this.releaseInput();
      }
    }
    this.listeners.pttStateChanged?.(matrixRoomId);

    // Start local mic monitor if selfMonitor is enabled for this net
    const net = this.nets.get(matrixRoomId);
    if (net) {
      // selfMonitor flag is carried in the Matrix room properties — fetch from the
      // cached NetSummary that NetListPanel pushed via setNetSelfMonitor, or check
      // the engine's own record if available. Since VoiceEngine doesn't hold a
      // reference to NetSummary, the flag is injected via setSelfMonitor().
      if (this.selfMonitorNets.has(matrixRoomId)) {
        this.startLocalMicMonitor(matrixRoomId);
      }
    }

    // Play outbound chirp locally (not transmitted — we publish only the mic track)
    const outboundId = this.netChirps.get(matrixRoomId)?.outbound ?? "builtin:click";
    void this.playNetChirp(outboundId);
  }

  /** Release PTT — stop transmitting. */
  async stopPtt(): Promise<void> {
    this.meter?.reset();
    if (this.press) {
      this.press.cancelled = true;
      this.press.track?.stop();
      if (!this.voiceActivationInput) this.releaseInput();
    }
    if (!this.activePttNet || this.stopping) return;
    this.stopping = true;
    this.press = undefined;
    const net = this.activePttNet;
    const state = this.nets.get(net);
    try {
      if (state) await state.connection.stopMicPublishing();
    } finally {
      this.stopping = false;
      this.activePttNet = null;
      this.stopLocalMicMonitor(net);
      this.listeners.pttStateChanged?.(null);
    }

    // Play end-of-transmission click (always the built-in click, regardless of outbound selection)
    void this.playNetChirp("builtin:click");
  }

  /**
   * Pipe the user's mic to the local audio output for the duration of a PTT.
   * This lets solo testers hear themselves and confirm the system is functional.
   * Safe to call even when micSourceNode already feeds other nodes — Web Audio
   * supports fan-out, so no existing connections are disturbed.
   */
  private startLocalMicMonitor(matrixRoomId: string): void {
    if (this.localMonitorNodes.has(matrixRoomId)) return;
    const micSource = this.micSourceNode;
    if (!micSource) return;
    const ctx = this.audioCtx;
    if (!ctx) return;
    const gain = ctx.createGain();
    gain.gain.value = 0.6;
    micSource.connect(gain);
    gain.connect(ctx.destination);
    this.localMonitorNodes.set(matrixRoomId, gain);
  }

  private stopLocalMicMonitor(matrixRoomId: string): void {
    const node = this.localMonitorNodes.get(matrixRoomId);
    if (node) {
      try { node.disconnect(); } catch { /* ignore if already disconnected */ }
      this.localMonitorNodes.delete(matrixRoomId);
    }
  }

  /** Load and play a chirp ID through the dedicated chirp gain node. Errors are swallowed — chirp failures must not interrupt voice. */
  private async playNetChirp(id: string): Promise<void> {
    if (!this.audioCtx || !this.chirpGain) return;
    try {
      const buffer = await loadChirp(this.audioCtx, id);
      if (buffer) playChirp(this.audioCtx, buffer, this.chirpGain, this.chirpVolume);
    } catch (err) {
      console.error("[VoiceEngine] chirp playback error:", err);
    }
  }

  /**
   * Allocate the mic stream and return an AudioContext source node suitable for
   * analysis (e.g., voice-activation). Safe to call multiple times — returns the
   * cached node on subsequent calls. Calling this also pre-warms the mic so the
   * first PTT is instant.
   */
  async getMicSource(consumer: "voice" | "ptt" = "voice"): Promise<MediaStreamAudioSourceNode> {
    if (this.station || this.disposed) throw Error("Station owns microphone");
    if (consumer === "voice") this.voiceActivationInput = true;
    if (this.micSourceNode) return this.micSourceNode;
    if (this.pendingMic) return this.pendingMic;
    const request = new AbortController();
    this.capture = request;
    this.joining++;
    try {
      // Don't block a later gesture or station claim on an unanswered OS prompt.
      const cancelled = new Promise<never>((_, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
      });
      this.pendingMic = Promise.race([this.prepareMic(request.signal), cancelled]);
      return await this.pendingMic;
    } catch (error) {
      if (this.capture === request) this.releaseInput();
      throw error;
    } finally {
      if (this.capture === request) this.pendingMic = undefined;
      this.joining--;
    }
  }

  private async prepareMic(signal: AbortSignal): Promise<MediaStreamAudioSourceNode> {
    this.ensureAudio();
    const settings = this.processing ?? getVoicePrefs().processing;
    const open = (id?: string) => openProcessedMic(id, settings, () => {
      if (signal.aborted) return;
      this.failInput("Microphone or audio processing stopped. Check your input and unmute to retry.");
    }, signal);
    let mic;
    try {
      mic = await open(this.inputDeviceId);
    } catch (error) {
      // Preserve the default-device retry, never downgrade processing.
      if (signal.aborted || !this.inputDeviceId || !(error instanceof Error) || error.name !== "OverconstrainedError") throw error;
      mic = await open();
    }
    if (signal.aborted) {
      mic.stop();
      throw signal.reason;
    }
    this.stopMic = mic.stop;
    this.micStream = mic.stream;
    this.micSourceNode = this.audioCtx!.createMediaStreamSource(mic.stream);
    this.localMicAnalyser = this.audioCtx!.createAnalyser();
    this.localMicAnalyser.fftSize = 1024;
    this.micSourceNode.connect(this.localMicAnalyser);
    return this.micSourceNode;
  }

  /** Set persisted audio devices and apply them live. Call after construction and on settings change. */
  async setAudioDevices(opts: { inputDeviceId?: string; outputDeviceId?: string }): Promise<void> {
    const inputChanged = opts.inputDeviceId !== this.inputDeviceId;
    if (inputChanged) this.station?.stop();
    this.inputDeviceId = opts.inputDeviceId;
    this.outputDeviceId = opts.outputDeviceId;
    if (inputChanged && this.capture) this.releaseVoiceInput();
    await this.applyOutputDevice();
  }

  private async applyOutputDevice(): Promise<void> {
    if (!this.audioCtx || !this.outputDeviceId) return;
    if (!audioContextSupportsSinkId(AudioContext)) return;
    try {
      await (this.audioCtx as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(
        this.outputDeviceId,
      );
    } catch (err) {
      console.error("[VoiceEngine] setSinkId failed; using default output:", err);
    }
  }

  /**
   * Subscribe to the local mic's RMS level (0..1).
   * Polls at ~30 Hz while a mic analyser is available (i.e., after the first
   * PTT or voice-activation mode starts the mic). Returns 0 when the mic has
   * not been captured yet — the meter is "live" once the user engages PTT or
   * enables voice-activation mode.
   */
  subscribeMicLevel(cb: (rms: number) => void): () => void {
    const buf = new Float32Array(1024);
    const timer = setInterval(() => {
      if (!this.localMicAnalyser) {
        cb(0);
        return;
      }
      this.localMicAnalyser.getFloatTimeDomainData(buf);
      let sumSquares = 0;
      for (let i = 0; i < buf.length; i++) sumSquares += buf[i] * buf[i];
      cb(Math.sqrt(sumSquares / buf.length));
    }, 33);
    return () => clearInterval(timer);
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    this.releaseInput();
    this.inputFailures?.clear();
    this.station?.stop();
    this.rotationHandle?.unsubscribe();
    this.rotationHandle = null;
    await this.stopPtt();
    // Disconnect any remaining local monitor nodes (stopPtt covers active PTT net,
    // but clean up any lingering nodes defensively)
    for (const node of this.localMonitorNodes.values()) {
      try { node.disconnect(); } catch { /* ignore */ }
    }
    this.localMonitorNodes.clear();
    this.selfMonitorNets.clear();
    // A relay failure must not strand the other rooms or the shared audio bus.
    await Promise.allSettled([...this.nets.keys()].map(id => this.unmonitorNet(id)));
    if (this.chirpGain) {
      this.chirpGain.disconnect();
      this.chirpGain = null;
    }
    if (this.audioCtx) {
      await this.audioCtx.close();
      this.audioCtx = null;
      this.outputGain = null;
    }
    for (const t of this.duckHangoverTimers.values()) clearTimeout(t);
    this.duckHangoverTimers.clear();
  }

  // --- Internals ---

  private handleTrackSubscribed(state: NetState, track: RemoteAudioTrack, participant: RemoteParticipant): void {
    if (!this.audioCtx) return;
    if (!track.sid) return; // sid is undefined for unpublished tracks; skip
    // Chromium requires a playing element for remote WebRTC audio to
    // flow into Web Audio. Keep it silent: only the mixer should be heard.
    state.trackNodes.get(track.sid)?.();
    const sink = new Audio();
    sink.muted = true;
    sink.volume = 0;
    track.attach(sink);
    const stream = new MediaStream([track.mediaStreamTrack]);
    const source = this.audioCtx.createMediaStreamSource(stream);
    source.connect(state.volumeGain);
    state.trackNodes.set(track.sid, () => { source.disconnect(); track.detach(sink); });

    // Inbound chirp debounce: only play the inbound tone if this participant has
    // been silent for at least INBOUND_CHIRP_DEBOUNCE_MS. New participants (not yet
    // in the map) are treated as "long-silent" so their first transmission triggers
    // the chirp. This prevents spamming the tone on brief reconnects.
    const identity = participant.identity;
    const lastSilentMs = state.participantLastSilentMs.get(identity);
    const silentDurationMs =
      lastSilentMs !== undefined ? Date.now() - lastSilentMs : Infinity;
    if (silentDurationMs >= INBOUND_CHIRP_DEBOUNCE_MS) {
      const inboundId = this.netChirps.get(state.matrixRoomId)?.inbound ?? "builtin:classic-two-tone";
      void this.playNetChirp(inboundId);
    }
  }

  private handleTrackUnsubscribed(state: NetState, track: RemoteAudioTrack, _participant: RemoteParticipant): void {
    if (!track.sid) return;
    const release = state.trackNodes.get(track.sid);
    if (release) {
      release();
      state.trackNodes.delete(track.sid);
    }
  }

  private handleActiveSpeakersChanged(state: NetState, identities: string[]): void {
    const newActive = new Set(identities);
    // Record silence timestamp for any participant that just stopped speaking
    for (const identity of state.activeSpeakers) {
      if (!newActive.has(identity)) {
        state.participantLastSilentMs.set(identity, Date.now());
      }
    }
    state.activeSpeakers = newActive;
    this.listeners.activeSpeakersChanged?.(state.matrixRoomId, identities);
    this.recomputeDucking();
  }

  /**
   * Priority ducking: if any net with higher priority has an active speaker,
   * attenuate ALL lower-priority nets by DUCK_ATTENUATION_DB. Use exponential
   * ramps for smooth audio.
   */
  private recomputeDucking(): void {
    if (!this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    // Find the highest priority with active speakers
    let maxActivePriority = -Infinity;
    for (const state of this.nets.values()) {
      if (state.activeSpeakers.size > 0 && state.priority > maxActivePriority) {
        maxActivePriority = state.priority;
      }
    }

    for (const state of this.nets.values()) {
      // Cancel any pending hangover timer for this net
      const pending = this.duckHangoverTimers.get(state.matrixRoomId);
      if (pending) {
        clearTimeout(pending);
        this.duckHangoverTimers.delete(state.matrixRoomId);
      }

      const shouldDuck = state.priority < maxActivePriority;
      if (shouldDuck) {
        // dB to linear: 10^(dB/20)
        const target = Math.pow(10, DUCK_ATTENUATION_DB / 20);
        state.duckGain.gain.setTargetAtTime(target, now, 0.04);
      } else {
        // Schedule un-duck with hangover delay
        const timer = setTimeout(() => {
          state.duckGain.gain.setTargetAtTime(1.0, this.audioCtx!.currentTime, 0.08);
          this.duckHangoverTimers.delete(state.matrixRoomId);
        }, DUCK_HANGOVER_MS);
        this.duckHangoverTimers.set(state.matrixRoomId, timer);
      }
    }
  }
}
