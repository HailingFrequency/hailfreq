import type { RoomServiceClient } from "livekit-server-sdk";
import { type authorizeStation, Denied, STATION_TTL_SECONDS } from "./station.js";

type Plan = Awaited<ReturnType<typeof authorizeStation>>;
type LiveKit = Pick<RoomServiceClient, "listRooms" | "listParticipants" | "removeParticipant">;
type Lease = {
  identity: string;
  nets: string[];
  expires: number;
  check: () => Promise<Plan>;
};

export class StationGuard {
  private readonly leases = new Map<string, Lease>();
  private readonly now: () => number;
  private readonly limit: number;

  constructor(private readonly livekit: LiveKit, options: { now?: () => number; limit?: number } = {}) {
    this.limit = options.limit ?? 512;
    this.now = options.now ?? (() => performance.now());
  }

  track(plan: Plan, check: Lease["check"]) {
    const key = JSON.stringify([plan.operationId, plan.identity]);
    if (this.leases.size >= this.limit && !this.leases.has(key)) {
      this.prune();
      if (this.leases.size >= this.limit) throw Error("Station capacity reached");
    }
    this.leases.set(key, {
      identity: plan.identity,
      expires: this.now() + STATION_TTL_SECONDS * 1000,
      nets: plan.routes.map(route => route.net),
      check,
    });
  }

  private checking = false;
  private scanning = false;

  async revalidate() {
    if (this.checking) return;
    this.checking = true;
    try {
      // Snapshot only keys: don't hold old credentials or chase new arrivals.
      const keys = [...this.leases.keys()].values();
      await Promise.all(Array.from({ length: 8 }, () => this.recheck(keys)));
    } finally {
      this.checking = false;
    }
  }

  private async recheck(keys: Iterable<string>) {
    for (const key of keys) {
      const lease = this.leases.get(key);
      if (!lease) continue;
      if (lease.expires <= this.now()) {
        this.leases.delete(key);
        continue;
      }
      try {
        const current = await lease.check();
        if (current.identity !== lease.identity) throw new Denied();
        // A background check can only narrow, never issue new grants.
        lease.nets = lease.nets.filter(net => current.routes.some(route => route.net === net));
        if (!lease.nets.length) throw new Denied();
      } catch (error) {
        if (error instanceof Denied && this.leases.get(key) === lease) this.leases.delete(key);
      }
    }
  }

  // Don't let a slow Matrix batch block replay eviction or lease expiry.
  async sweep() {
    this.prune();
    if (this.scanning) return;
    this.scanning = true;
    try {
      return await this.evict();
    } finally {
      this.scanning = false;
    }
  }

  private prune() {
    const now = this.now();
    for (const [id, lease] of this.leases) {
      if (lease.expires <= now) this.leases.delete(id);
    }
  }

  private allowed(name: string, identity: string) {
    const now = this.now();
    for (const lease of this.leases.values()) {
      if (lease.expires > now && lease.identity === identity && lease.nets.includes(name)) return true;
    }
    return false;
  }

  private async evict() {
    let failures = 0;
    for (const { name } of await this.livekit.listRooms()) {
      if (!/^hf\/station\/[0-9a-f]{64}$/.test(name)) continue;
      // Rooms and participants can disappear between list and remove.
      const participants = await this.livekit.listParticipants(name).catch(() => {
        failures++;
        return [];
      });
      for (const { identity } of participants) {
        // Check the live map immediately before removal; /station can renew mid-scan.
        if (!this.allowed(name, identity)) {
          await this.livekit.removeParticipant(name, identity).catch(() => { failures++; });
        }
      }
    }
    return failures;
  }
}
