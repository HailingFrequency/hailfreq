import { createHash } from "node:crypto";
import { AccessToken, TrackSource } from "livekit-server-sdk";

interface State {
  type: string;
  state_key: string;
  event_id: string;
  sender: string;
  content: Record<string, unknown>;
}
interface Seat {
  userId: string;
  shipId: string;
  circuitId: string;
  status: string;
  orders?: boolean;
}
export class Denied extends Error {}
function requireState(condition: unknown): asserts condition {
  if (!condition) throw new Denied();
}
export function validId(id: unknown, prefix: "!" | "@"): id is string {
  return (
    typeof id === "string" &&
    id.startsWith(prefix) &&
    id.length <= 255 &&
    (/^[!@][^\s/:]+:[^\s/]+$/.test(id) ||
      (prefix === "!" && /^![\w-]{43}$/.test(id)))
  );
}
function state(events: State[], type: string, key = "") {
  const ev = events.find((e) => e.type === type && e.state_key === key);
  requireState(ev?.event_id && ev.content);
  return ev;
}
function member(room: State[], id: string) {
  const event = state(room, "m.room.member", id);
  requireState(event.content.membership === "join");
  return event.event_id;
}
function admin(room: State[], id: string) {
  member(room, id);
  const pl = state(room, "m.room.power_levels").content.users as Record<
    string,
    unknown
  >;
  const create = state(room, "m.room.create");
  // Room v12 creators have implicit infinite power.
  return (
    pl?.[id] === 100 ||
    (create.content.room_version === "12" && create.sender === id)
  );
}

/** Only homeserver state is authoritative. Never use client-supplied routes, role text or handles. */
export async function authorizeStation(
  identity: string,
  operationId: string,
  read: (id: string) => Promise<State[]>,
) {
  requireState(validId(identity, "@") && validId(operationId, "!"));
  const op = await read(operationId);
  const operation = state(op, "org.hailfreq.operation");
  const roster = state(op, "org.hailfreq.roster");
  const { organizationId, commanderId, ordersId } = operation.content;
  requireState(
    operation.content.state === "active" &&
      validId(organizationId, "!") &&
      organizationId !== operationId,
  );
  requireState(
    validId(commanderId, "@") &&
      commanderId === operation.sender &&
      commanderId === roster.sender,
  );
  const org = await read(organizationId);
  const link = state(org, "m.space.child", operationId);
  requireState(
    Array.isArray(link.content.via) &&
      link.content.via.length &&
      admin(org, link.sender),
  );
  for (const room of [org, op]) {
    requireState(
      state(room, "m.room.create").content.type === "m.space" &&
        admin(room, commanderId),
    );
    member(room, identity);
  }
  const rows = roster.content.entries as Seat[];
  requireState(Array.isArray(rows) && rows.length <= 256);
  const seats = new Map<string, Seat>();
  const seen = new Set<string>();
  for (const row of rows) {
    requireState(row && validId(row.userId, "@") && !seen.has(row.userId));
    seen.add(row.userId);
    if (row.status === "pending") continue;
    requireState(row.status === "assigned" || row.status === "joined");
    requireState(
      typeof row.shipId === "string" &&
        row.shipId.trim() &&
        row.shipId.length <= 80 &&
        validId(row.circuitId, "!"),
    );
    requireState(
      ![operationId, organizationId, ordersId].includes(row.circuitId),
    );
    for (const other of seats.values()) {
      requireState(
        (other.shipId === row.shipId) === (other.circuitId === row.circuitId),
      );
    }
    seats.set(row.userId, row);
  }
  const me = seats.get(identity);
  requireState(me);
  const crew = [...seats.values()]
    .filter((e) => e.shipId === me.shipId)
    .map((e) => e.userId);
  const listeners = [...seats.values()]
    .filter((e) => e.orders === true && e.userId !== commanderId)
    .map((e) => e.userId);
  async function route(
    kind: "crew" | "orders",
    circuitId: string,
    users: string[],
    publish: boolean,
  ) {
    const room = await read(circuitId);
    requireState(
      state(room, "m.room.encryption").content.algorithm ===
        "m.megolm.v1.aes-sha2",
    );
    requireState(
      state(room, "m.room.join_rules").content.join_rule === "invite",
    );
    requireState(
      state(room, "m.room.history_visibility").content.history_visibility ===
        "joined",
    );
    const joined = room.filter(
      (e) =>
        e.type === "m.room.member" &&
        ["join", "invite"].includes(String(e.content.membership)),
    );
    requireState(
      joined.length === users.length &&
        joined.every((e) => users.includes(e.state_key)),
    );
    const members = users
      .sort()
      .map((id) => [id, member(org, id), member(op, id), member(room, id)]);
    const authority = users.find((id) => admin(room, id));
    requireState(authority);
    const scope = [
      organizationId,
      operationId,
      operation.event_id,
      roster.event_id,
      link.event_id,
      kind,
      circuitId,
      authority,
      members,
    ];
    const net =
      "hf/station/" +
      createHash("sha256").update(JSON.stringify(scope)).digest("hex");
    const others = users.filter((id) => id !== identity);
    return {
      kind,
      circuitId,
      authority,
      members: users,
      net,
      publish,
      receiveFrom:
        kind === "crew" ? others : publish ? [] : [String(commanderId)],
      audience: publish ? others : [],
    };
  }
  const routes = [await route("crew", me.circuitId, crew, true)];
  if (
    listeners.length &&
    (identity === commanderId || listeners.includes(identity))
  ) {
    requireState(
      validId(ordersId, "!") &&
        seats.has(commanderId) &&
        ![operationId, organizationId].includes(ordersId),
    );
    routes.push(
      await route(
        "orders",
        ordersId,
        [commanderId, ...listeners],
        identity === commanderId,
      ),
    );
  }
  return { identity, organizationId, operationId, ship: me.shipId, routes };
}

export const STATION_TTL_SECONDS = 60;

export async function issueStation(
  plan: Awaited<ReturnType<typeof authorizeStation>>,
  key: string,
  secret: string,
) {
  const routes = await Promise.all(
    plan.routes.map(async (route) => {
      const token = new AccessToken(key, secret, {
        identity: plan.identity,
        ttl: STATION_TTL_SECONDS,
      });
      token.addGrant({
        room: route.net,
        roomJoin: true,
        canPublish: route.publish,
        canSubscribe: route.receiveFrom.length > 0,
        canPublishData: false,
        canPublishSources: route.publish ? [TrackSource.MICROPHONE] : [],
      });
      return { ...route, token: await token.toJwt() };
    }),
  );
  return { ...plan, routes };
}
