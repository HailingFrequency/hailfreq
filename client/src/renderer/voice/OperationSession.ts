import type { MatrixClient } from "matrix-js-sdk";
import type { VoiceEngine } from "./VoiceEngine";
import type { ShipRadio } from "./ShipRadio";
import {
  type Assignment,
  type Circuit,
  loadCircuitKey,
} from "./operationRadio";

type Lease = ReturnType<VoiceEngine["claimStation"]>;
export class OperationSession {
  muted = true;
  ready = false;
  closed = false;
  mic?: MediaStreamTrack;
  private request = 0;
  private readonly keys = new Map<string, string>();
  constructor(
    private client: MatrixClient,
    readonly plan: Assignment,
    private lease: Lease,
    private radio: ShipRadio,
  ) {}

  get tx() {
    return this.radio.tx;
  }
  get monitoring() {
    return (
      this.plan.routes[1] && this.radio.nets.includes(this.plan.routes[1].net)
    );
  }
  private async connect(route: Circuit) {
    const key = await loadCircuitKey(this.client, route);
    if (!key) throw Error("Key not ready");
    try {
      if (this.closed) throw Error("Station closed");
      this.keys.set(route.net, key.id);
      await this.radio.join(route, key.bytes);
    } finally {
      key.bytes.fill(0);
    }
  }
  async join() {
    for (const route of this.plan.routes)
      if (route.publish) await this.connect(route);
    this.ready = !this.closed;
  }
  async monitor() {
    const route = this.plan.routes[1];
    if (!route || route.publish || !this.ready) return;
    if (this.monitoring) {
      this.keys.delete(route.net);
      await this.radio.leave(route.net);
    } else await this.connect(route);
  }
  async verify(next: Assignment) {
    if (
      next.identity !== this.plan.identity ||
      next.url !== this.plan.url ||
      next.routes.map((r) => r.net).join() !==
        this.plan.routes.map((r) => r.net).join()
    )
      throw Error("Assignment changed");
    for (const [index, route] of next.routes.entries()) {
      this.plan.routes[index].token = route.token;
      if (!this.keys.has(route.net)) continue;
      const key = await loadCircuitKey(this.client, route);
      key?.bytes.fill(0);
      if (!key || this.keys.get(route.net) !== key.id)
        throw Error("Key changed");
    }
  }
  async selectMic() {
    if (!this.ready || this.mic) return;
    const generation = ++this.request;
    const [input] = (await this.lease.capture()).getAudioTracks();
    if (!input) throw Error("No microphone");
    input.enabled = false;
    if (
      !this.ready ||
      generation !== this.request ||
      input.readyState !== "live"
    ) {
      input.stop();
      return;
    }
    this.mic = input;
    this.muted = true;
    input.onended = () => this.close();
  }
  toggleMute() {
    if (!this.mic || !this.ready) return;
    this.muted = !this.muted;
    if (this.muted) this.release();
  }
  async press(route: Circuit) {
    if (
      !this.ready ||
      this.muted ||
      !this.mic ||
      this.tx ||
      !route.publish ||
      !this.plan.routes.includes(route)
    )
      return;
    const track = this.mic.clone();
    track.enabled = true;
    this.lease.transmitting(route.circuitId);
    await this.radio.transmit(route.net, track);
  }
  release() {
    this.lease.transmitting(null);
    void this.radio.release().catch(() => {});
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    this.muted = true;
    this.request++;
    this.mic?.stop();
    this.mic = undefined;
    void this.radio.close().catch(() => {});
    this.lease.release();
  }
}
