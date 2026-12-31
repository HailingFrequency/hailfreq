import type { MatrixClient, Room } from "matrix-js-sdk";
import { elevated } from "./layoutEdit";
import { fixed, type RoleState } from "./communityRoles";
import {
  type ChannelRight,
  channelRights,
  type Category,
  type Layout,
  type LayoutChannel,
  type LayoutState,
} from "./layoutTypes";

import { layoutIdentity as norm } from "./layoutIdentity";
import { layoutSaveBytes, layoutSaveLimit } from "./layoutSize";
export type ImportMode = "new" | "merge" | "copy";
const starters = ["@everyone", "Guest", "Recruit", "Member"];

// Object key order can change on a round trip through Synapse. Array order
// (including the channel list) is significant and must be preserved.
export function snapshot(value: unknown) {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}

function separate(name: string, used: Set<string>, max: number) {
  for (let i = 2; ; i++) {
    const suffix = ` (${i})`;
    const next =
      name
        .slice(0, max - suffix.length)
        .replace(/[\uD800-\uDBFF]$/, "")
        .trimEnd() + suffix;
    if (!used.has(norm(next))) return next;
  }
}

const excluded = [
  "m.room.tombstone",
  "org.hailfreq.operation",
  "org.hailfreq.organization",
  "org.hailfreq.ship.type",
  "org.hailfreq.roster",
  "org.hailfreq.lead.room",
];
function marker(room: Room, type: string) {
  return room.currentState.getStateEvents(type as any, "");
}
function namesOf(room: Room) {
  const alias = marker(room, "org.hailfreq.net.name")?.getContent().value;
  return typeof alias === "string" ? [room.name, alias] : [room.name];
}
function privateRoom(room: Room, actor: string, adopting: boolean) {
  const create = marker(room, "m.room.create");
  return (
    create &&
    !Object.hasOwn(create.getContent(), "org.hailfreq.direct") &&
    (!adopting ||
      (create.getSender() === actor &&
        marker(room, "m.room.name")?.getContent().name === room.name)) &&
    room.getMyMembership() === "join" &&
    !excluded.some((t) => marker(room, t)) &&
    !marker(room, "org.hailfreq.net.broadcast")?.getContent().value &&
    marker(room, "m.room.join_rules")?.getContent().join_rule === "invite" &&
    marker(room, "m.room.encryption")?.getContent().algorithm ===
      "m.megolm.v1.aes-sha2"
  );
}

type LinkedChannel = Pick<LayoutChannel, "id" | "name" | "kind"> & {
  parentId: string;
};

// Only consider rooms shaped like a fresh createLayoutRoom. Sync summaries
// and loaded membership must agree; recheck full state before binding.
function ownerOnly(child: Room, actor: string) {
  const create = marker(child, "m.room.create")?.getContent();
  const joined = child.getJoinedMembers();
  return (
    create?.["m.federate"] === false &&
    create.additional_creators === undefined &&
    create.predecessor === undefined &&
    !create.type &&
    !marker(child, "org.hailfreq.net.priority") &&
    marker(child, "m.room.history_visibility")?.getContent()
      .history_visibility === "joined" &&
    child.getJoinedMemberCount() === 1 &&
    joined.length === 1 &&
    joined[0].userId === actor &&
    child.getInvitedMemberCount() === 0 &&
    child.getMembersWithMembership("invite").length === 0
  );
}

// A net made by Set up General is initially outside the layout service.
// Read direct space links (not a possibly truncated hierarchy result).
// A legacy voice alias uses the parent call and isn't a standalone channel.
function destination(
  space: Room,
  rooms: Map<string, Room>,
  state: LayoutState,
  existing?: Category,
  created?: Set<string>,
) {
  const id = space.roomId;
  if (
    namesOf(space).some((n) => norm(n) !== norm(space.name)) ||
    !privateRoom(space, state.actor, !existing) ||
    !space.isSpaceRoom() ||
    !marker(space, "org.hailfreq.net.priority") ||
    !space.currentState.maySendStateEvent("m.space.child", state.actor)
  )
    return;
  const channels: Category["channels"] = [];
  const unbound: LinkedChannel[] = [];
  const legacy: string[] = [];
  const linked = new Set<string>();
  for (const link of space.currentState.getStateEvents("m.space.child")) {
    const via = link.getContent().via;
    if (!via) continue;
    const childId = link.getStateKey();
    if (childId && created?.has(childId)) continue;
    const child = childId && rooms.get(childId);
    if (
      !child ||
      !Array.isArray(via) ||
      !via.includes(state.actor.slice(state.actor.indexOf(":") + 1))
    )
      return;
    const type = marker(child, "org.hailfreq.channel.type")?.getContent().value;
    if (type === "voice") {
      if (
        child.isSpaceRoom() ||
        !privateRoom(child, state.actor, false) ||
        legacy.length
      )
        return;
      legacy.push(child.name);
      continue;
    }
    const bound = existing?.channels.find((c) => c.id === child.roomId);
    if (
      (type !== "text" && type !== "voice-room") ||
      child.isSpaceRoom() ||
      !privateRoom(child, state.actor, !bound)
    )
      return;
    const kind = type === "text" ? "text" : "voice";
    if (existing && !bound) {
      if (link.getSender() !== state.actor || !ownerOnly(child, state.actor))
        return;
      unbound.push({ parentId: id, id: child.roomId, name: child.name, kind });
      continue;
    }
    if (bound && (bound.kind !== kind || norm(bound.name) !== norm(child.name)))
      return;
    linked.add(child.roomId);
    channels.push({
      id: child.roomId,
      name: child.name,
      kind,
      synced: true,
      rules: {},
    });
  }
  if (existing && existing.channels.some((ch) => !linked.has(ch.id))) return;
  return {
    category: existing ?? { id, name: space.name, rules: {}, channels },
    legacy,
    unbound,
  };
}

// While waiting for a rate limit, a space can change independently of the
// server layout revision. Ignore only links created in this exact invocation.
export function stillWritable(
  client: MatrixClient,
  state: LayoutState,
  target: Category,
  created: Set<string>,
  recover: ReadonlyMap<string, LinkedChannel> = new Map(),
) {
  const rooms = new Map(client.getRooms().map((r) => [r.roomId, r]));
  const space = rooms.get(target.id);
  if (!space || norm(space.name) !== norm(target.name)) return false;
  const live = destination(space, rooms, state, target, created);
  const expected = [...recover.values()].filter(
    (h) => h.parentId === target.id,
  );
  return (
    !!live &&
    live.unbound.length === expected.length &&
    expected.every((h) =>
      live.unbound.some(
        (u) => u.id === h.id && u.kind === h.kind && u.name === h.name,
      ),
    )
  );
}

// Plan entirely in portable IDs. Only reviewed, unambiguous existing IDs
// become destinations. Never take a Matrix room ID from the template.
export function planImport(
  plan: Layout,
  state: LayoutState,
  roles: RoleState,
  all: Room[],
  mode: ImportMode,
  names: string[] = [],
) {
  const rooms = new Map(all.map((r) => [r.roomId, r]));
  const spaces = all.filter(
    (r) => r.getMyMembership() === "join" && r.isSpaceRoom(),
  );
  const errors: string[] = [];
  const adopt: Category[] = [];
  const reserved = new Set(
    state.categories.flatMap((c) => [c.id, ...c.channels.map((h) => h.id)]),
  );
  const roomKeys = new Set<string>();
  const keepRoles = new Map<string, string>();
  const targets = new Map<string, Category>();
  const kept = new Set<string>();
  const recover = new Map<string, LinkedChannel>();
  const taken = new Set(roles.roles.map((r) => norm(r.name)));
  const groups = new Set(
    [
      ...names,
      ...spaces.flatMap(namesOf),
      ...state.categories.map((c) => c.name),
    ].map(norm),
  );
  const ids = new Set(starters);
  if (
    !state.owner ||
    !roles.owner ||
    roles.actor !== state.actor ||
    roles.revision !== state.revision
  )
    errors.push("Refresh and sign in as the current community owner.");
  if (!plan.categories.length && !plan.roles.length)
    errors.push("Nothing compatible to import.");
  const resolved: Layout = { ...plan, roles: [], categories: [] };
  for (let role of plan.roles) {
    if (mode === "copy" && taken.has(norm(role.name)))
      role = { ...role, name: separate(role.name, taken, 36) };
    const key = norm(role.name);
    const matches = roles.roles.filter(
      (r) => norm(r.name) === key && !fixed(r),
    );
    if (ids.has(role.id) || role.permissions.length)
      errors.push(`Invalid import role: ${role.name}`);
    if (mode === "merge" && matches.length === 1) {
      const actual = matches[0];
      keepRoles.set(role.id, actual.id);
      // The ACL still refers to the portable ID. Show the live identity, not
      // the template's spelling, colour or icon. Never copy role authority.
      role = {
        ...role,
        name: actual.name,
        color: actual.color,
        icon: actual.icon,
      };
    } else if (taken.has(key)) errors.push(`Role already exists: ${role.name}`);
    ids.add(role.id);
    taken.add(key);
    resolved.roles.push(role);
  }
  const used = new Set<string>();
  for (let cat of plan.categories) {
    if (mode === "copy" && groups.has(norm(cat.name)))
      cat = { ...cat, name: separate(cat.name, groups, 80) };
    const key = norm(cat.name);
    const matches = state.categories.filter((c) => norm(c.name) === key);
    const live = spaces.filter((r) => namesOf(r).some((n) => norm(n) === key));
    let target: Category | undefined;
    let legacy: string[] = [];
    if (mode === "merge" && groups.has(key)) {
      const current = matches[0];
      const found =
        live.length === 1 &&
        matches.length <= 1 &&
        (!current || current.id === live[0].roomId)
          ? destination(live[0], rooms, state, current)
          : undefined;
      if (found) {
        target = found.category;
        legacy = found.legacy;
        // Never fold unbound children into the existing category defaults.
        // Each must identify exactly one missing template channel; unlike a
        // kept channel, a new server binding requires the exact Matrix name.
        for (const child of found.unbound) {
          const same = (h: LayoutChannel) => norm(h.name) === norm(child.name);
          const rows = cat.channels.filter(same);
          if (
            rows.length !== 1 ||
            rows[0].name !== child.name ||
            rows[0].kind !== child.kind ||
            target.channels.some(same) ||
            legacy.some((n) => norm(n) === norm(child.name)) ||
            reserved.has(child.id) ||
            recover.has(rows[0].id)
          ) {
            errors.push(
              `Cannot safely match linked channel ${child.name} (${child.id}) in ${cat.name}.`,
            );
            continue;
          }
          reserved.add(child.id);
          recover.set(rows[0].id, child);
        }
        if (!current) {
          for (const entry of [target, ...target.channels]) {
            if (reserved.has(entry.id))
              errors.push(`Room already managed elsewhere: ${entry.name}.`);
            reserved.add(entry.id);
          }
        }
      } else
        errors.push(
          `Cannot verify a unique private net you control for ${cat.name}. Check joined rooms or import separate copies.`,
        );
    }
    if (target && !used.has(key)) targets.set(cat.id, target);
    else if (groups.has(key))
      errors.push(`Category already exists: ${cat.name}`);
    groups.add(key);
    used.add(key);
    for (const item of [cat, ...cat.channels]) {
      if (mode === "merge" && roomKeys.has(item.id))
        errors.push("Duplicate layout ID.");
      roomKeys.add(item.id);
      for (const [id, rule] of Object.entries(item.rules))
        if (
          !ids.has(id) ||
          (starters.includes(id) && id !== "@everyone") ||
          !Object.entries(rule).every(
            ([k, v]) =>
              channelRights.includes(k as ChannelRight) &&
              typeof v === "boolean" &&
              !(v && elevated.has(k as ChannelRight)),
          )
        )
          errors.push(`Unresolved permission in ${item.name}.`);
    }
    const sourceNames = new Set<string>();
    const channels = cat.channels.map((ch) => {
      const identity = ch.kind + ":" + norm(ch.name);
      if (target && sourceNames.has(identity))
        errors.push(
          `Repeated template channel: ${cat.name} / ${ch.name}. Use separate copies.`,
        );
      sourceNames.add(identity);
      const hits =
        target?.channels.filter((h) => norm(h.name) === norm(ch.name)) ?? [];
      if (legacy.some((name) => norm(name) === norm(ch.name))) {
        if (ch.kind === "voice" && !hits.length) {
          kept.add(ch.id);
          return ch;
        }
        errors.push(
          `Ambiguous main call or different channel type: ${cat.name} / ${ch.name}.`,
        );
      }
      if (hits.length === 1 && hits[0].kind === ch.kind) kept.add(ch.id);
      else if (hits.length)
        errors.push(
          `Ambiguous name or different channel type: ${cat.name} / ${ch.name}.`,
        );
      // Never discard a template deny because the destination parent has a
      // different policy. Existing rooms keep their settings; only new rooms
      // use the template rights as a standalone snapshot.
      if (target && !hits.length && ch.synced)
        return { ...ch, synced: false, rules: cat.rules };
      return ch;
    });
    if (target && !matches.length && channels.some((ch) => !kept.has(ch.id)))
      adopt.push(target);
    resolved.categories.push({ ...cat, channels });
  }
  const newRoles = resolved.roles.filter((r) => !keepRoles.has(r.id));
  const newCategories = resolved.categories.length - targets.size;
  const newChannels =
    resolved.categories.reduce((n, c) => n + c.channels.length, 0) -
    kept.size -
    recover.size;
  if (
    roles.roles.filter((r) => !fixed(r)).length + newRoles.length > 64 ||
    state.categories.length + adopt.length + newCategories > 50 ||
    [...state.categories, ...adopt].reduce((n, c) => n + c.channels.length, 0) +
      newChannels +
      recover.size >
      200
  )
    errors.push("This would exceed the server layout limits.");
  if (
    !errors.length &&
    layoutSaveBytes(state, {
      layout: resolved,
      adopt,
      targets,
      kept,
      recover,
      keepRoles,
    }) > layoutSaveLimit
  )
    errors.push(
      "The expanded layout may exceed the 1 MiB server limit. Reduce the number of channels or permission rules before importing.",
    );
  const total = newCategories + newChannels;
  if (
    mode === "merge" &&
    !total &&
    !recover.size &&
    !newRoles.length &&
    !errors.length
  )
    errors.push("Everything already exists. No changes needed.");
  const key = snapshot([
    mode,
    state.actor,
    state.revision,
    state.categories,
    resolved,
    [...targets],
    [...kept],
    [...recover],
    [...keepRoles],
    adopt,
  ]);
  return {
    key,
    adopt,
    layout: resolved,
    issues: [...new Set(errors)],
    keepRoles,
    targets,
    kept,
    recover,
    newRoles,
    newCategories,
    newChannels,
    total,
  };
}

export function conflicts(
  plan: Layout,
  state: LayoutState,
  roles: RoleState,
  nets: string[],
) {
  return planImport(plan, state, roles, [], "new", nets).issues;
}
export function reviewImport(
  client: MatrixClient,
  plan: Layout,
  state: LayoutState,
  roles: RoleState,
  mode: ImportMode,
) {
  return planImport(plan, state, roles, client.getRooms(), mode);
}
