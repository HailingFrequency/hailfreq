import {
  Direction,
  type EventTimeline,
  type MatrixClient,
} from "matrix-js-sdk";
import type { Grant } from "./ShipRadio";
import { generateSframeKey } from "./sframeKeys";
import { authBaseUrlFromHomeserver } from "./auth";
import { hasCircuitCreation } from "../matrix/stationSetup";

export type Circuit = Grant & {
  kind: "crew" | "orders";
  authority: string;
  circuitId: string;
  members: string[];
};
export interface Assignment {
  identity: string;
  organizationId: string;
  operationId: string;
  ship: string;
  url: string;
  routes: Circuit[];
}
export const STATION_KEY = "org.hailfreq.station.key";

// A server assignment may have been published by an older client. Never
// inspect a DM timeline or distribute a station key into a direct room.
function joinedCircuit(client: MatrixClient, id: string) {
  const room = client.getRoom(id);
  return room?.getMyMembership() === "join" && room.roomId === id && hasCircuitCreation(room)
    ? room
    : null;
}

export async function requestStation(
  client: MatrixClient,
  operationId: string,
): Promise<Assignment> {
  const matrixAccessToken = client.getAccessToken();
  if (!matrixAccessToken || !client.getUserId()) throw Error("Sign in first");
  const url = authBaseUrlFromHomeserver(client.getHomeserverUrl()) + "/station";
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ matrixAccessToken, operationId }),
  });
  if (!response.ok) throw Error("No active station");
  const plan: Assignment = await response.json();
  if (
    plan.identity !== client.getUserId() ||
    plan.operationId !== operationId ||
    plan.routes[0]?.kind !== "crew" ||
    plan.routes.length > 2 ||
    (plan.routes[1] && plan.routes[1].kind !== "orders") ||
    !plan.routes.every(
      (r) =>
        r.members.includes(plan.identity) &&
        r.members.includes(r.authority) &&
        r.net.startsWith("hf/station/") &&
        joinedCircuit(client, r.circuitId),
    ) ||
    [operationId, plan.organizationId].some(
      (id) => client.getRoom(id)?.getMyMembership() !== "join",
    )
  ) {
    throw Error("Station mismatch");
  }
  return plan;
}

async function checkedRoom(client: MatrixClient, route: Circuit) {
  const room = joinedCircuit(client, route.circuitId);
  if (
    !room ||
    !(await client.getCrypto()?.isEncryptionEnabledInRoom(route.circuitId))
  )
    throw Error("Encrypted circuit required");
  const targets = await room.getEncryptionTargetMembers();
  const issuer = room.getMember(route.authority);
  if (
    targets.length !== route.members.length ||
    targets.some(
      (m) => m.membership !== "join" || !route.members.includes(m.userId),
    ) ||
    !issuer ||
    issuer.membership !== "join" ||
    !(issuer.powerLevel >= 100)
  )
    throw Error("Circuit membership changed");
  return room;
}

// State events are not encrypted. Only accept decrypted Megolm timeline events
// from this circuit's designated issuer, for this precise roster generation.
export async function loadCircuitKey(client: MatrixClient, route: Circuit) {
  return (await findKey(client, route)) ?? null;
}

// undefined: no key for this generation. null: ambiguous; do not auto-issue.
async function findKey(client: MatrixClient, route: Circuit) {
  const room = await checkedRoom(client, route);
  const timeline = room.getLiveTimeline();
  const requested = new Set<string>();
  let more: boolean | undefined;
  for (;;) {
    // Even the final page can contain events. Check live arrivals again too.
    const result = scanTimeline(timeline, route);
    if (result !== undefined) return result;
    // The SDK also clears the token when it links a separate older timeline.
    if (timeline.getNeighbouringTimeline(Direction.Backward) !== null)
      return null;
    const token = timeline.getPaginationToken(Direction.Backward);
    if (requested.size && more !== (token !== null)) return null;
    if (token === null) return undefined;
    if (!token || requested.has(token) || requested.size >= 3) return null;
    requested.add(token);
    more = await client.paginateEventTimeline(timeline, {
      backwards: true,
      limit: 50,
    });
    if (room.getLiveTimeline() !== timeline) return null;
  }
}

function scanTimeline(timeline: EventTimeline, route: Circuit) {
  for (const ev of [...timeline.getEvents()].reverse()) {
    if (
      ev.getWireType() !== "m.room.encrypted" ||
      ev.getSender() !== route.authority
    )
      continue;
    // An unreadable issuer event could be a rotation superseding every older key.
    const type = ev.getType();
    if (
      ev.isBeingDecrypted() ||
      ev.isDecryptionFailure() ||
      type === "m.room.encrypted"
    )
      return null;
    if (type !== STATION_KEY) continue;
    if (!ev.getId()?.startsWith("$")) return null;
    if (ev.getContent().net !== route.net) continue;
    const id = ev.getId(),
      key = ev.getContent().key;
    if (!id?.startsWith("$") || typeof key !== "string" || key.length !== 44)
      return null;
    const bytes = Uint8Array.from(atob(key), (ch) => ch.charCodeAt(0));
    return bytes.length === 32 ? { bytes, id } : null;
  }
  return undefined;
}

// Backpagination only covers the past of the current /sync snapshot. After
// restart that snapshot can predate the last key, even with no backward token.
async function latestCircuitEvent(client: MatrixClient, route: Circuit) {
  if (!joinedCircuit(client, route.circuitId)) throw Error("Circuit sync incomplete");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { chunk } = await Promise.race([
    client.createMessagesRequest(route.circuitId, null, 1, Direction.Backward),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("Circuit sync timed out")), 5000);
    }),
  ]).finally(() => clearTimeout(timer));
  const id = chunk[0]?.event_id;
  if (chunk.length !== 1 || !id?.startsWith("$"))
    throw Error("Cannot confirm current circuit key");
  return id;
}

// Wait before the user can join, not during key publication. Catch-up state
// events would otherwise look like live revocations and interrupt the station.
export async function waitForStationSync(
  client: MatrixClient,
  plan: Pick<Assignment, "operationId" | "organizationId" | "routes">,
  active: () => boolean,
) {
  const heads = await Promise.all(
    plan.routes.map((route) => latestCircuitEvent(client, route)),
  );
  for (let i = 0; i < 50 && active(); i++) {
    const op = client
      .getRoom(plan.operationId)
      ?.currentState.getStateEvents("org.hailfreq.operation" as any, "")
      ?.getContent();
    if (
      op?.state === "active" &&
      op.organizationId === plan.organizationId &&
      plan.routes.every((route, index) => {
        const room = joinedCircuit(client, route.circuitId);
        if (!room) return false;
        const head = room
          .getLiveTimeline()
          .getEvents()
          .find((ev) => ev.getId() === heads[index]);
        return head && !head.isBeingDecrypted();
      })
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error("Station sync incomplete");
}

// Only after an explicit Join on a freshly authorized and reviewed roster.
// Never distribute keys on background sync or to a new audience on reconnect.
export async function prepareCircuit(
  client: MatrixClient,
  route: Circuit,
  active: () => boolean,
) {
  if (client.getUserId() !== route.authority) return false;
  const timeline = joinedCircuit(client, route.circuitId)?.getLiveTimeline();
  let existing = await findKey(client, route);
  if (existing === undefined) {
    const latest = await latestCircuitEvent(client, route);
    const room = await checkedRoom(client, route);
    if (
      !timeline ||
      room.getLiveTimeline() !== timeline ||
      !timeline.getEvents().some((event) => event.getId() === latest)
    )
      throw Error("Cannot confirm current circuit key");
    // Sync might have delivered the missing key during either request.
    existing = scanTimeline(timeline, route);
  }
  if (existing === null) throw Error("Cannot confirm current circuit key");
  if (existing) {
    existing.bytes.fill(0);
    return false;
  }
  await sendKey(client, route, active);
  return true;
}
export async function publishCircuitKey(
  client: MatrixClient,
  route: Circuit,
  active = () => true,
) {
  await checkedRoom(client, route);
  await sendKey(client, route, active);
}

async function sendKey(
  client: MatrixClient,
  route: Circuit,
  active: () => boolean,
) {
  if (!active()) throw Error("Station closed");
  if (client.getUserId() !== route.authority)
    throw Error("Only the circuit lead can issue keys");
  const bytes = generateSframeKey();
  try {
    await client.sendEvent(route.circuitId, STATION_KEY as any, {
      net: route.net,
      key: btoa(String.fromCharCode(...bytes)),
    });
  } finally {
    bytes.fill(0);
  }
}
