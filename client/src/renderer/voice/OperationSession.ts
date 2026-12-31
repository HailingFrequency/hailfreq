import type { MatrixClient } from "matrix-js-sdk";
import type { VoiceEngine } from "./VoiceEngine";
import { sameReview } from "./stationBrief";
import type { ShipRadio } from "./ShipRadio";
import { prepareFanFilter } from "../audio/fanFilter";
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
  private filter?: Awaited<ReturnType<typeof prepareFanFilter>>;
  private stopFilter?: () => void;
  private request = 0;
  private readonly lifetime = new AbortController();
  private ordersReady = false;
  private readonly keys = new Map<string, string>();
  constructor(
    private client: MatrixClient,
    readonly plan: Assignment,
    private lease: Lease,
    private radio: ShipRadio,
    private onFilterError?: () => void,
    private onMicEnded?: () => void,
  ) {}

  get enhanced() {
    return this.lease.enhanced;
  }
  get mixer() {
    return this.lease.mixer;
  }
  get tx() {
    return this.radio.tx;
  }
  get published() {
    return this.radio.published;
  }
  peerState(net: string, id: string) {
    return this.radio.peerState(net, id);
  }
  get receiving() {
    return this.radio.receiving;
  }
  get monitoring() {
    return this.ordersReady;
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
  async join(listenToOrders = false) {
    for (const route of this.plan.routes) {
      const listen =
        route.kind === "orders" && !route.publish && listenToOrders;
      if (!route.publish && !listen) continue;
      await this.connect(route);
      if (this.closed) return;
      if (listen) this.ordersReady = true;
    }
    this.ready = !this.closed;
  }
  async monitor() {
    const route = this.plan.routes[1];
    if (!route || route.publish || !this.ready) return;
    // Pending links are already in nets for teardown, not yet for display.
    if (this.radio.nets.includes(route.net)) {
      this.ordersReady = false;
      this.keys.delete(route.net);
      await this.radio.leave(route.net);
    } else {
      await this.connect(route);
      this.ordersReady = !this.closed;
    }
  }
  async verify(next: Assignment) {
    if (!sameReview(this.plan, next)) throw Error("Assignment changed");
    for (const [index, route] of next.routes.entries()) {
      this.plan.routes[index].token = route.token;
      if (!this.keys.has(route.net)) continue;
      const key = await loadCircuitKey(this.client, route);
      key?.bytes.fill(0);
      if (!key || this.keys.get(route.net) !== key.id)
        throw Error("Key changed");
    }
  }
  private filterFailed() {
    if (this.closed) return;
    this.close();
    this.onFilterError?.();
  }
  async selectMic(suppressFans = false) {
    if (!this.ready || this.mic) return;
    const generation = ++this.request;
    if (suppressFans || this.enhanced) {
      const filter = await prepareFanFilter(() => this.filterFailed(), this.lifetime.signal);
      if (!this.ready || generation !== this.request) {
        filter.close();
        return;
      }
      this.filter = filter;
    }
    let input: MediaStreamTrack;
    try {
      [input] = (await this.lease.capture()).getAudioTracks();
      if (!input) throw Error("No microphone");
    } catch (error) {
      if (this.request === generation) this.close();
      throw error;
    }
    input.enabled = false;
    if (
      !this.ready ||
      generation !== this.request ||
      input.readyState !== "live"
    ) {
      input.stop();
      if (generation === this.request) this.close();
      return;
    }
    this.mic = input;
    this.muted = true;
    input.onended = () => {
      if (this.closed) return;
      this.close();
      this.onMicEnded?.();
    };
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
    let filtered;
    try {
      filtered = this.filter?.start(this.mic);
    } catch (error) {
      this.filterFailed();
      throw error;
    }
    this.stopFilter = filtered?.stop;
    const track = filtered ? filtered.track : this.mic.clone();
    track.enabled = true;
    this.lease.transmitting(route.circuitId);
    await this.radio.transmit(route.net, track);
  }
  private stopProcessing() {
    this.stopFilter?.();
    this.stopFilter = undefined;
  }
  release() {
    this.stopProcessing();
    this.lease.transmitting(null);
    void this.radio.release().catch(() => {});
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    this.ordersReady = false;
    this.muted = true;
    this.request++;
    this.lifetime.abort();
    this.stopProcessing();
    this.filter?.close();
    this.filter = undefined;
    this.mic?.stop();
    this.mic = undefined;
    void this.radio.close().catch(() => {});
    this.lease.release();
  }
}
