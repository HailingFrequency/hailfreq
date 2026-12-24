// Mono, 48 kHz. Ease down residual fan noise between words without a hard
// cutoff. Use the current render quantum only: no look-ahead or extra queue.
export {};
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: typeof FanTail): void;

class FanTail extends AudioWorkletProcessor {
  private gain = 0.25;
  private hold = 0;
  private stopped = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data !== "stop") return;
      this.stopped = true;
      this.port.close();
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.stopped) return false;
    const x = inputs[0]?.[0];
    const y = outputs[0]?.[0];
    // A running context can render before connect(). Leave the output silent.
    if (!x || !y) return true;
    let energy = 0;
    for (let i = 0; i < x.length; i++) energy += x[i] * x[i];
    // Unity above about -46 dBFS, at most 12 dB reduction below -60 dBFS.
    const rms = Math.sqrt(energy / x.length);
    const fraction = Math.max(0, Math.min(1, (rms - 0.001) / 0.004));
    const target = 0.25 + 0.75 * fraction;
    const start = this.gain;
    if (target >= start) {
      this.gain = target;
      this.hold = 4800; // retain quiet consonants for 100 ms after a peak
    } else if (this.hold > 0) {
      this.hold -= x.length;
    } else {
      this.gain += (target - start) * (1 - Math.exp(-x.length / 4800));
    }
    const step = (this.gain - start) / x.length;
    for (let i = 0; i < x.length; i++) y[i] = x[i] * (start + (i + 1) * step);
    return true;
  }
}
registerProcessor("hf-fan-tail", FanTail);
