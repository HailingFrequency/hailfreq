import type { TalkOptions } from "./voicePrefs";

/** Sample the processed analyser (~33 ms). Two loud frames start a phrase;
 * keep the tail for ~430 ms. No delayed timer is allowed to key a room. */
export class SpeechGate {
  private floor = -42;
  private loud = 0;
  private quiet = 0;
  constructor(private readonly settings: TalkOptions) {}
  update(rms: number, sending: boolean): "start" | "stop" | undefined {
    const db = Number.isFinite(rms) && rms > 0 ? 20 * Math.log10(rms) : -100;
    const limit = this.settings.automatic
      ? Math.max(-55, Math.min(-24, this.floor + 10)) : this.settings.threshold;
    if (db >= limit - (sending ? 4 : 0)) {
      this.quiet = 0;
      if (++this.loud >= 2 && !sending) return "start";
    } else {
      this.loud = 0;
      if (!sending) {
        // Adapt only during pauses. Avoid dragging the floor down to digital zero.
        this.floor += (Math.max(-65, db) - this.floor) * (db > this.floor ? 0.12 : 0.04);
      }
      if (++this.quiet >= 13 && sending) return "stop";
    }
  }
}
