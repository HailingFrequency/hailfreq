// Control signal only: never route this output to a speaker. Summed with
// the crew GainNode's unity gain via a separate reduction-depth control.
export {};
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: typeof Priority): void;

class Priority extends AudioWorkletProcessor {
  private readonly attack = 1 - Math.exp(-1 / (sampleRate * 0.008));
  private readonly release = 1 - Math.exp(-1 / (sampleRate * 0.09));
  private hold = 0;
  private envelope = 0;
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
    const x = inputs[0]?.[0],
      y = outputs[0]?.[0];
    if (!y) return true;
    if (x) {
      let energy = 0;
      for (let i = 0; i < x.length; i++) energy += x[i] * x[i];
      // Roughly -46 dBFS RMS. Bridge pauses between syllables.
      if (energy > x.length * 0.005 * 0.005)
        this.hold = Math.round(0.18 * sampleRate);
    }
    if (this.hold === 0 && this.envelope === 0) return true;
    for (let i = 0; i < y.length; i++) {
      if (this.hold > 0) {
        this.hold--;
        this.envelope += this.attack * (1 - this.envelope);
      } else this.envelope -= this.release * this.envelope;
      y[i] = -this.envelope;
    }
    if (!this.hold && this.envelope < 0.00001) this.envelope = 0;
    return true;
  }
}
registerProcessor("hf-orders-priority", Priority);
