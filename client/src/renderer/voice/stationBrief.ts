import type { SeatInput } from "../matrix/stationSetup";
import type { Assignment } from "./operationRadio";
import type { RosterEntry } from "../matrix/operationTypes";
export interface Brief {
  identity: string;
  ship: string;
  role: string;
  crew: string[];
  orders?: { publish: boolean; peers: string[] };
}
// A planning aid only. No routing IDs, room credentials, or permission decisions.
export function draftBrief(
  seats: SeatInput[],
  commander: string,
  id: string,
): Brief | undefined {
  const assigned = seats.filter((s) => s.shipId.trim());
  const seat = assigned.find((s) => s.userId === id);
  if (!seat) return;
  const result: Brief = {
    identity: id,
    ship: seat.shipId,
    role: seat.role ?? "",
    crew: assigned
      .filter((s) => s.shipId === seat.shipId && s.userId !== id)
      .map((s) => s.userId),
  };
  const listeners = assigned
    .filter((s) => s.orders && s.userId !== commander)
    .map((s) => s.userId);
  if (listeners.length && assigned.some((s) => s.userId === commander)) {
    if (id === commander) result.orders = { publish: true, peers: listeners };
    else if (seat.orders)
      result.orders = { publish: false, peers: [commander] };
  }
  return result;
}
// Only the descriptive role comes from the local roster. Never build a live audience
// from the draft, which may be ahead of (or behind) the authorized roster.
export function verifiedBrief(plan: Assignment, roster: RosterEntry[]): Brief {
  const {
    identity,
    ship,
    routes: [crew, orders],
  } = plan;
  const role = roster.find(
    (r) =>
      r?.userId === identity &&
      r.shipId === ship &&
      (r.status === "assigned" || r.status === "joined"),
  )?.role;
  return {
    identity,
    ship,
    role: typeof role === "string" ? role.slice(0, 80) : "",
    crew: crew.audience,
    orders: orders
      ? {
          publish: orders.publish,
          peers: orders.publish ? orders.audience : orders.receiveFrom,
        }
      : undefined,
  };
}

// Renewed tokens are expected between checking and joining. No other change
// should carry a listener's one-time opt-in into a different circuit.
export function sameReview(a: Assignment, b: Assignment) {
  return (
    a.identity === b.identity &&
    a.operationId === b.operationId &&
    a.organizationId === b.organizationId &&
    a.url === b.url &&
    a.ship === b.ship &&
    a.routes.length === b.routes.length &&
    a.routes.every((r, i) => {
      const next = b.routes[i];
      return (
        r.net === next.net &&
        r.kind === next.kind &&
        r.publish === next.publish &&
        r.circuitId === next.circuitId &&
        r.authority === next.authority &&
        (["members", "audience", "receiveFrom"] as const).every(
          (key) =>
            r[key].length === next[key].length &&
            r[key].every((id, j) => id === next[key][j]),
        )
      );
    })
  );
}
