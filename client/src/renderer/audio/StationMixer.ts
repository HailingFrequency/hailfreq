/// <reference types="vite/client" />
import priorityUrl from "./priority.worklet.ts?worker&url";
import { speakerMix, type Mix } from "./stationMix";

function bus(ctx: AudioContext, destination: AudioNode) {
  const volume = ctx.createGain(),
    pan = ctx.createStereoPanner();
  volume.connect(pan).connect(destination);
  return { volume, pan };
}

// All nodes belong to one receive lease. No microphone, publication, HUD or
// conventional voice-net nodes pass through this graph.
export class StationMixer {
  private readonly master: GainNode;
  private readonly crew: ReturnType<typeof bus>;
  private readonly orders: ReturnType<typeof bus>;
  private readonly duck: GainNode;
  private readonly depth: GainNode;
  private readonly tracks = new Set<{
    id: string;
    gain: GainNode;
    remove: () => void;
  }>();
  private detector?: AudioWorkletNode;
  private closed = false;
  private settings: Mix;
  get value() {
    return this.settings;
  }

  constructor(
    private ctx: AudioContext,
    output: AudioNode,
    initial: Mix,
  ) {
    this.master = ctx.createGain();
    this.master.connect(output);
    this.duck = ctx.createGain();
    this.duck.connect(this.master);
    this.crew = bus(ctx, this.duck);
    this.orders = bus(ctx, this.master);
    this.depth = ctx.createGain();
    this.depth.connect(this.duck.gain);
    this.settings = initial;
    this.tune(initial, true);
  }

  private adjust(param: AudioParam, target: number, initial = false) {
    if (initial) param.value = target;
    else param.setTargetAtTime(target, this.ctx.currentTime, 0.008);
  }
  private tune(m: Mix, initial: boolean) {
    this.adjust(this.master.gain, m.master / 100, initial);
    this.adjust(this.crew.volume.gain, m.crew / 100, initial);
    this.adjust(this.orders.volume.gain, m.orders / 100, initial);
    this.adjust(this.crew.pan.pan, m.crewPan / 100, initial);
    this.adjust(this.orders.pan.pan, m.ordersPan / 100, initial);
    this.adjust(
      this.depth.gain,
      m.priority && m.orders ? m.reduction / 100 : 0,
      initial,
    );
  }
  apply(next: Mix) {
    if (this.closed) return;
    this.settings = next;
    this.tune(next, false);
    for (const { id, gain } of this.tracks) {
      const s = speakerMix(next, id);
      this.adjust(gain.gain, s.muted ? 0 : s.level / 100);
    }
  }
  attach(input: AudioNode, kind: "crew" | "orders", id: string) {
    if (this.closed) throw Error("Closed mixer");
    const gain = this.ctx.createGain();
    const s = speakerMix(this.settings, id);
    gain.gain.value = s.muted ? 0 : s.level / 100;
    gain.connect(this[kind].volume);
    input.connect(gain);
    const track = {
      id,
      gain,
      remove: () => {
        if (!this.tracks.delete(track)) return;
        input.disconnect();
        gain.disconnect();
      },
    };
    this.tracks.add(track);
    return track.remove;
  }

  // The detector is a side chain. A missing or failed processor cannot
  // break either voice path: no modulation means unity crew gain.
  async enablePriority(onFailure: () => void) {
    try {
      await this.ctx.audioWorklet.addModule(priorityUrl);
      if (this.closed) return;
      const node = (this.detector = new AudioWorkletNode(
        this.ctx,
        "hf-orders-priority",
        {
          channelCount: 1,
          channelCountMode: "explicit",
          outputChannelCount: [1],
        },
      ));
      node.onprocessorerror = () => {
        if (!this.closed) this.disablePriority(onFailure);
      };
      this.orders.volume.connect(node);
      node.connect(this.depth);
    } catch {
      if (!this.closed) this.disablePriority(onFailure);
    }
  }
  private disablePriority(onFailure?: () => void) {
    if (this.detector) {
      this.detector.onprocessorerror = null;
      try {
        this.orders.volume.disconnect(this.detector);
      } catch {
        // The initial connection itself may have failed.
      }
      this.detector.port.postMessage("stop");
      this.detector.disconnect();
      this.detector = undefined;
    }
    onFailure?.();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const track of this.tracks) track.remove();
    this.disablePriority();
    for (const bus of [this.crew, this.orders]) {
      bus.volume.disconnect();
      bus.pan.disconnect();
    }
    this.depth.disconnect();
    this.duck.disconnect();
    this.master.disconnect();
  }
}
