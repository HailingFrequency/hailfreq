import type { MatrixClient } from "matrix-js-sdk";
import type { Grant } from "./ShipRadio";
import { generateSframeKey } from "./sframeKeys";
import { authBaseUrlFromHomeserver } from "./auth";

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
        r.net.startsWith("hf/station/"),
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
  const room = client.getRoom(route.circuitId);
  if (
    !room ||
    room.getMyMembership() !== "join" ||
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
  const room = await checkedRoom(client, route);
  for (const ev of [...room.getLiveTimeline().getEvents()].reverse()) {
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
    if (type !== STATION_KEY || ev.getContent().net !== route.net) continue;
    const id = ev.getId(),
      key = ev.getContent().key;
    if (!id?.startsWith("$") || typeof key !== "string" || key.length !== 44)
      return null;
    const bytes = Uint8Array.from(atob(key), (ch) => ch.charCodeAt(0));
    return bytes.length === 32 ? { bytes, id } : null;
  }
  return null;
}
export async function publishCircuitKey(client: MatrixClient, route: Circuit) {
  await checkedRoom(client, route);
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
