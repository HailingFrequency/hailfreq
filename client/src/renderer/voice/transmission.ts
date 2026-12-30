import { Track, type Room } from "livekit-client";

export interface TxReading {
  room: string;
  phase: "starting" | "sending" | "quiet" | "failed" | "unknown";
  level: number;
  signal: boolean;
  encrypted: boolean;
  packets: boolean;
}

// Each observer belongs to a single RTCRtpSender and PTT press. An old
// promise can only update its abandoned observer, never the new session.
class PacketWatch {
  private previous?: { ssrc: number; packets: number };
  private requested = -Infinity;
  private advanced = -Infinity;
  private received = -Infinity;
  private reading = false;
  private since = performance.now();

  constructor(readonly sender: RTCRtpSender) {}

  poll(now: number) {
    if (!this.reading && now - this.requested >= 200) {
      this.requested = now;
      void this.sample();
    }
    if (now - this.advanced < 750) return "sending";
    if (now - Math.max(this.since, this.advanced) < 1400) return "starting";
    return now - this.received < 750 ? "failed" : "unknown";
  }

  private async sample() {
    this.reading = true;
    try {
      const report = await this.sender.getStats();
      const now = performance.now();
      if (now - this.requested >= 750) return;
      report.forEach((row) => {
        if (
          row.type !== "outbound-rtp" ||
          row.kind !== "audio" ||
          !Number.isSafeInteger(row.ssrc) ||
          !Number.isSafeInteger(row.packetsSent)
        )
          return;
        const old = this.previous;
        if (
          !old ||
          old.ssrc !== row.ssrc ||
          row.packetsSent < old.packets ||
          now - this.received >= 750
        ) {
          this.advanced = -Infinity;
          this.since = now;
        } else if (row.packetsSent > old.packets) {
          this.advanced = now;
        }
        this.received = now;
        this.previous = { ssrc: row.ssrc, packets: row.packetsSent };
      });
    } catch {
      // Missing stats age out to unknown; they are not evidence of packet loss.
    } finally {
      this.reading = false;
    }
  }
}

export class Transmission {
  private timer?: ReturnType<typeof setInterval>;
  private value: TxReading | null = null;
  private readonly listeners = new Set<() => void>();
  snapshot = () => this.value;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };

  private show(value: TxReading | null) {
    const old = this.value;
    if (
      old &&
      value &&
      old.room === value.room &&
      old.phase === value.phase &&
      old.signal === value.signal &&
      old.level === value.level &&
      old.encrypted === value.encrypted &&
      old.packets === value.packets
    )
      return;
    this.value = value;
    for (const notify of this.listeners) {
      try {
        notify();
      } catch {
        /* A UI listener cannot prevent PTT teardown. */
      }
    }
  }

  reset(room?: string, phase: "starting" | "failed" = "starting") {
    clearInterval(this.timer);
    this.timer = undefined;
    this.show(
      room ? { room, phase, level: 0, signal: false, encrypted: false, packets: false } : null,
    );
  }

  // Observe only the clone already published by this PTT press. Never open
  // input, play it back, keep audio history, or inspect another route's stats.
  watch(room: string, live: Room, track: MediaStreamTrack, analyser: () => AnalyserNode | null) {
    const samples = new Float32Array(1024);
    let lastSignal = -Infinity;
    let counter: PacketWatch | undefined;
    const tick = () => {
      const now = performance.now();
      const pub = live.localParticipant.getTrackPublication(Track.Source.Microphone);
      const sender = pub?.track?.sender;
      const encrypted = !!(
        live.isE2EEEnabled &&
        live.localParticipant.isE2EEEnabled &&
        pub?.isEncrypted
      );
      if (
        !sender ||
        sender.track !== track ||
        pub.isMuted ||
        pub.isUpstreamPaused ||
        track.readyState !== "live" ||
        !track.enabled ||
        track.muted ||
        live.state !== "connected" ||
        !encrypted
      ) {
        counter = undefined;
        lastSignal = -Infinity;
        this.show({ room, phase: "failed", encrypted, level: 0, signal: false, packets: false });
        return;
      }
      if (counter?.sender !== sender) counter = new PacketWatch(sender);
      const transport = counter.poll(now);
      const node = analyser();
      const mic = node?.context.state === "running" ? node : null;
      let level = 0;
      if (mic) {
        mic.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        // Display -60..0 dBFS. Briefly hold signal through syllable gaps.
        const rms = Math.sqrt(sum / samples.length);
        level = Math.round(Math.min(1, Math.max(0, 1 + Math.log10(rms) / 3)) * 24);
        if (rms >= 0.004) lastSignal = now;
      } else {
        lastSignal = -Infinity;
      }
      const packets = transport === "sending";
      const signal = !!mic && now - lastSignal < 350;
      const phase = !packets ? transport : !mic ? "unknown" : signal ? "sending" : "quiet";
      this.show({ room, phase, encrypted, level, signal, packets });
    };
    this.timer = setInterval(() => {
      try {
        tick();
      } catch {
        // Diagnostic failure must never interrupt the audio path.
        counter = undefined;
        lastSignal = -Infinity;
        this.show({
          room,
          phase: "unknown",
          encrypted: false,
          level: 0,
          signal: false,
          packets: false,
        });
      }
    }, 60);
  }
}
