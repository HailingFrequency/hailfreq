import type { MatrixClient } from "matrix-js-sdk";
import type { RoleState, Draft } from "./communityRoles";
import type { HierarchyNode } from "./hierarchyTypes";
import type {
  Layout,
  LayoutState,
  Category,
  Rules,
  LayoutChannel,
  ImportRoom,
  ImportedRoom,
} from "./layoutTypes";
import {
  reviewImport,
  snapshot,
  stillWritable,
  type ImportMode,
} from "./layoutMerge";
export { conflicts } from "./layoutMerge";
export function orderedNodes(
  nodes: HierarchyNode[],
  categories: Category[],
  archived: readonly string[] = [],
) {
  const removed = new Set(archived);
  if (!categories.length) return nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const result: HierarchyNode[] = [];
  for (const cat of categories) {
    const n = byId.get(cat.id);
    if (!n) continue;
    byId.delete(cat.id);
    const children = new Map(n.children.map((ch) => [ch.id, ch]));
    result.push({
      ...n,
      children: cat.channels
        .filter((ch) => !removed.has(ch.id))
        .flatMap((ch) => {
          const c = children.get(ch.id);
          return c ? [c] : [];
        })
        .concat(
          n.children
            .filter(
              (c) =>
                c.type === "voice" &&
                !c.voiceRoomId &&
                c.netId === n.id &&
                !c.id.endsWith("#voice"),
            )
            .slice(0, 1),
        ),
    });
  }
  return [...result, ...byId.values()];
}
// The owner budget spans previews. A quick second merge must respect the
// last write even when the first import has already saved its permissions.
const nextStart = new WeakMap<MatrixClient, number>();
export type ProvisionContext = {
  client: MatrixClient;
  state: LayoutState;
  roles: RoleState;
  add: (revision: number, draft: Draft) => Promise<RoleState>;
  save: (revision: number, categories: Category[]) => Promise<LayoutState>;
  refresh: () => Promise<LayoutState>;
  progress: (status: string) => void;
  createdVoice?: Set<string>;
  signal?: AbortSignal;
  mode?: ImportMode;
  manageNets?: boolean;
  recoverLinked?: boolean;
  reviewedKey?: string;
  importRoom?: (room: ImportRoom) => Promise<ImportedRoom>;
};
function stateEvent(type: string, content: Record<string, unknown>) {
  return { type, state_key: "", content };
}
export async function createLayoutRoom(
  client: MatrixClient,
  name: string,
  kind: "category" | "text" | "voice",
) {
  const category = kind === "category";
  const initial_state = [
    stateEvent("m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" }),
    stateEvent("m.room.history_visibility", { history_visibility: "joined" }),
    ...(category
      ? [
          stateEvent("org.hailfreq.net.priority", { value: 1 }),
          stateEvent("org.hailfreq.net.name", { value: name }),
          stateEvent("org.hailfreq.net.color", { value: "#65C7DB" }),
        ]
      : [
          stateEvent("org.hailfreq.channel.type", {
            value: kind === "voice" ? "voice-room" : "text",
          }),
        ]),
  ];
  const room = await client.createRoom({
    name,
    preset: "private_chat" as any,
    invite: [],
    creation_content: {
      "m.federate": false,
      ...(category ? { type: "m.space" } : {}),
    },
    power_level_content_override: { invite: 50 },
    initial_state,
  });
  if (!room.room_id?.startsWith("!"))
    throw Error("Room creation not confirmed.");
  return room.room_id;
}
export async function linkLayoutRoom(
  client: MatrixClient,
  parent: string,
  id: string,
) {
  const via = client.getDomain();
  if (!via) throw Error("Missing local domain.");
  await client.sendStateEvent(
    parent,
    "m.space.child" as any,
    { via: [via] },
    id,
  );
}
// Synapse checks the create-room and message buckets before allocating a
// room. Never replay an ambiguous network/HTTP failure on this POST.
function cooldown(error: unknown, attempt: number): number | null {
  if (!error || typeof error !== "object") return null;
  const e = error as {
    httpStatus?: number;
    errcode?: string;
    getRetryAfterMs?: () => number | null;
    data?: { retry_after_ms?: unknown };
  };
  if (e.httpStatus !== 429 || e.errcode !== "M_LIMIT_EXCEEDED") return null;
  const delay =
    e.getRetryAfterMs?.() ?? e.data?.retry_after_ms ?? 5000 * 2 ** attempt;
  if (
    typeof delay !== "number" ||
    !Number.isSafeInteger(delay) ||
    delay < 0 ||
    delay > 300000
  )
    return null;
  // Avoid racing the server's clock when the hint was rounded down.
  return Math.max(1000, delay + 250);
}

export async function provision(
  plan: Layout,
  {
    client,
    state,
    roles,
    createdVoice,
    add,
    progress,
    refresh,
    save,
    signal,
    mode = "new",
    manageNets,
    recoverLinked,
    reviewedKey,
    importRoom,
  }: ProvisionContext,
) {
  const review = reviewImport(client, plan, state, roles, mode);
  const { issues, targets, kept, recover, newRoles, total } = review;
  if (issues.length) throw Error(issues.join(" "));
  if (recover.size && (!recoverLinked || reviewedKey !== review.key))
    throw Error(
      "Review and approve the exact linked channels before recovery.",
    );
  if (review.adopt.length && !manageNets)
    throw Error(
      "Review the existing nets before adding them to channel settings.",
    );
  if (reviewedKey !== undefined && review.key !== reviewedKey)
    throw Error("Preview changed. Review again.");
  const live = await refresh();
  const rechecked = reviewImport(client, plan, live, roles, mode);
  if (
    client.getUserId() !== state.actor ||
    !client.getDomain() ||
    !live.owner ||
    live.actor !== state.actor ||
    live.revision !== state.revision ||
    !!live.importRooms !== !!state.importRooms ||
    (live.importRooms && !importRoom) ||
    rechecked.issues.length ||
    rechecked.key !== review.key
  )
    throw Error("Your access or layout changed. Refresh before importing.");
  const paced = live.importRooms === true ? importRoom : undefined;
  const usedRooms = new Set(
    [...state.categories, ...review.adopt].flatMap((c) => [
      c.id,
      ...c.channels.map((h) => h.id),
    ]),
  );
  for (const linked of recover.values()) usedRooms.add(linked.id);
  const mapping = new Map(
    ["@everyone", "Member", "Guest", "Recruit"].map((id) => [id, id]),
  );
  for (const [id, target] of review.keepRoles) mapping.set(id, target);
  function remap(rules: Rules): Rules {
    return Object.fromEntries(
      Object.entries(rules).map(([id, rule]) => {
        const target = mapping.get(id);
        if (!target) throw Error("Unknown role");
        return [target, rule];
      }),
    );
  }
  let revision = state.revision;
  const history: string[] = [];
  const newCalls: string[] = [];
  const known = new Set(roles.roles.map((r) => r.id));
  let stage = "Review";
  let reason = "";

  let current = 0;
  let parent: Category | undefined;
  let created = new Set<string>();
  const createdByParent = new Map<string, Set<string>>();
  function checkActor() {
    if (signal?.aborted || client.getUserId() !== state.actor) {
      reason = "Import interrupted or account changed.";
      throw Error(reason);
    }
  }
  async function verifyLinked() {
    // Lazy-loaded sync membership alone cannot prove that nobody was invited.
    for (const { id } of recover.values()) {
      checkActor();
      const events = await client.roomState(id);
      const members = events.filter((e) => e.type === "m.room.member");
      if (
        events.some(
          (e) => e.room_id !== id || e.type === "m.room.third_party_invite",
        ) ||
        members.length !== 1 ||
        members[0].state_key !== state.actor ||
        members[0].content.membership !== "join"
      ) {
        reason = "Cannot verify sole membership of the linked channel.";
        throw Error(reason);
      }
    }
    checkActor();
    for (const target of targets.values()) {
      if (
        [...recover.values()].some((h) => h.parentId === target.id) &&
        !stillWritable(
          client,
          state,
          target,
          createdByParent.get(target.id) ?? new Set(),
          recover,
        )
      ) {
        reason = "Reviewed linked channels changed. Refresh before importing.";
        throw Error(reason);
      }
    }
  }
  const announce = (s: string) => {
    checkActor();
    stage = s;
    progress(stage);
  };
  // The owner action creates and links one private room. An uncertain reply
  // may have committed both: never retry it or fall back to a second POST.
  async function makeRoom(
    kind: ImportRoom["kind"],
    name: string,
    parentId = "",
  ): Promise<string> {
    const label = `Creating ${kind}: ${name}`;
    if (!paced)
      return matrixWrite(label, () => createLayoutRoom(client, name, kind));
    announce(`Room ${current} of ${total} · ${label}`);
    for (;;) {
      const due = nextStart.get(client) ?? 0;
      if (due === Infinity) throw Error("Another import is in progress.");
      const delay = Math.ceil(due - performance.now());
      if (delay <= 0) break;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      checkActor();
    }
    checkActor();
    if (parent && !stillWritable(client, state, parent, created, recover)) {
      reason = "Existing net or access changed during import.";
      throw Error(reason);
    }
    let result: ImportedRoom;
    nextStart.set(client, Infinity);
    try {
      result = await paced({ kind, name, parentId, revision });
    } catch (error) {
      const { status, partialRoom } = (error ?? {}) as {
        status?: unknown;
        partialRoom?: ImportedRoom;
      };
      if (
        status === 503 &&
        parentId &&
        partialRoom?.actor === state.actor &&
        partialRoom.revision === revision &&
        partialRoom.parentId === parentId &&
        /^![!-~]{1,254}$/.test(partialRoom.roomId) &&
        !usedRooms.has(partialRoom.roomId)
      ) {
        history.push(`${name}: ${partialRoom.roomId}`);
        reason =
          "Private room created; link not confirmed. Check the room ID before continuing.";
      } else if (status === 429)
        reason =
          "Server import limit reached. Wait before reviewing the remaining rooms.";
      else if (status === 403 || status === 409)
        reason =
          "Check your ownership, room permissions and current layout revision.";
      throw error;
    } finally {
      nextStart.set(client, performance.now() + 1100);
    }
    if (
      result.actor !== state.actor ||
      result.parentId !== parentId ||
      result.revision !== revision ||
      !/^![!-~]{1,254}$/.test(result.roomId) ||
      usedRooms.has(result.roomId)
    )
      throw Error("Room not confirmed");
    usedRooms.add(result.roomId);
    return result.roomId;
  }
  async function matrixWrite<T>(
    label: string,
    work: () => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      announce(`Room ${current} of ${total} · ${label}`);
      if (parent && !stillWritable(client, state, parent, created, recover)) {
        reason = "Existing net or access changed during import.";
        throw Error(reason);
      }
      try {
        return await work();
      } catch (error) {
        const delay = cooldown(error, attempt);
        if (delay === null || attempt >= 4) {
          if (delay !== null) reason = "The server is still limiting requests.";
          throw error;
        }
        const until = Date.now() + delay;
        for (
          let remaining = delay;
          remaining > 0;
          remaining = until - Date.now()
        ) {
          checkActor();
          progress(
            `${stage} · Server rate limit. Retrying this step in ${Math.ceil(remaining / 1000)}s. Keep this window open.`,
          );
          await new Promise<void>((resolve) =>
            setTimeout(resolve, Math.min(remaining, 1000)),
          );
        }
        checkActor();
        const latest = await refresh();
        if (
          !latest.owner ||
          latest.actor !== state.actor ||
          latest.revision !== revision
        ) {
          reason = "Access, roles or channels changed during the wait.";
          throw Error(reason);
        }
      }
    }
  }
  try {
    const categories = [...state.categories, ...review.adopt];
    if (recover.size && (total || newRoles.length)) await verifyLinked();
    // The server verifies ownership, power, type, links and encryption before
    // any new rooms are allocated. Never replay adoption on a lost response.
    if (review.adopt.length) {
      announce("Adding existing nets to channel settings");
      const managed = await save(revision, categories);
      if (
        !managed.owner ||
        managed.actor !== state.actor ||
        managed.revision !== revision + 1 ||
        snapshot(managed.categories) !== snapshot(categories)
      )
        throw Error("Could not verify existing nets");
      revision = managed.revision;
      history.push(...review.adopt.map((c) => `Managed: ${c.name} ${c.id}`));
    }
    // New owner-created roles go to the top. Reverse to preserve the reviewed order.
    for (const { id, ...draft } of [...newRoles].reverse()) {
      announce("Creating role: " + draft.name);
      const updated = await add(revision, draft);
      const made = updated.roles.filter(
        (r) => !known.has(r.id) && r.name === draft.name,
      );
      if (
        !updated.owner ||
        updated.actor !== state.actor ||
        updated.revision !== revision + 1 ||
        made.length !== 1
      )
        throw Error("Cannot identify the role.");
      revision = updated.revision;
      mapping.set(id, made[0].id);
      known.add(made[0].id);
      history.push("Role: " + draft.name);
    }
    for (const cat of review.layout.categories) {
      const target = targets.get(cat.id);
      parent = target;
      created = new Set();
      if (target) createdByParent.set(target.id, created);
      let id: string;
      if (target) id = target.id;
      else {
        current++;
        id = await makeRoom("category", cat.name);
        history.push(`${cat.name}: ${id}`);
      }
      const channels: LayoutChannel[] = [...(target?.channels ?? [])];
      for (const ch of cat.channels) {
        if (kept.has(ch.id)) continue;
        const linked = recover.get(ch.id);
        if (linked) {
          channels.push({ ...ch, id: linked.id, rules: remap(ch.rules) });
          continue;
        }
        current++;
        const cid = await makeRoom(ch.kind, ch.name, id);
        history.push(`${ch.name}: ${cid}`);
        created.add(cid);
        if (ch.kind === "voice") newCalls.push(cid);
        if (!paced)
          await matrixWrite(`Linking ${ch.kind}: ${ch.name}`, () =>
            linkLayoutRoom(client, id, cid),
          );
        channels.push({ ...ch, id: cid, rules: remap(ch.rules) });
      }
      if (target && channels.length === target.channels.length) continue;
      if (target)
        categories[categories.indexOf(target)] = { ...target, channels };
      else
        categories.push({
          id,
          name: cat.name,
          rules: remap(cat.rules),
          channels,
        });
    }
    if (!total && !recover.size) return { ...state, revision };
    if (recover.size) {
      announce("Verifying linked channels");
      await verifyLinked();
    }
    announce("Saving channel permissions");
    const saved = await save(revision, categories);
    if (
      !saved.owner ||
      saved.actor !== state.actor ||
      saved.revision !== revision + 1 ||
      snapshot(saved.categories) !== snapshot(categories)
    )
      throw Error("Cannot verify result");
    // Never rotate existing rooms during adoption, recovery, or a repeat merge.
    for (const id of newCalls) createdVoice?.add(id);
    return saved;
  } catch {
    throw Error(
      `Stopped at ${stage}. ${reason || "The server did not confirm this step."} Changes may already exist. No further retries. Check these private rooms and roles before continuing; do not invite anyone until permissions are confirmed.\n${history.join("\n")}`,
    );
  }
}
