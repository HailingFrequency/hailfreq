import type { MatrixClient } from "matrix-js-sdk";
import type { RoleState, Draft } from "./communityRoles";
import type { HierarchyNode } from "./hierarchyTypes";
import type {
  Layout,
  LayoutState,
  Category,
  Rules,
  LayoutChannel,
} from "./layoutTypes";
import { channelRights } from "./layoutTypes";
const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase();
export function conflicts(
  plan: Layout,
  state: LayoutState,
  roles: RoleState,
  nets: string[],
) {
  const errors: string[] = [];
  const taken = new Set(roles.roles.map((r) => norm(r.name)));
  const groups = new Set(
    [...nets, ...state.categories.map((c) => c.name)].map(norm),
  );
  const ids = new Set(["@everyone", "Guest", "Recruit", "Member"]);
  if (
    !state.owner ||
    !roles.owner ||
    roles.actor !== state.actor ||
    roles.revision !== state.revision
  )
    errors.push("Refresh and sign in as the current community owner.");
  if (!plan.categories.length && !plan.roles.length)
    errors.push("Nothing compatible to import.");
  if (
    roles.roles.filter(
      (r) => !["@everyone", "Member", "Guest", "Recruit"].includes(r.id),
    ).length +
      plan.roles.length >
      64 ||
    state.categories.length + plan.categories.length > 50 ||
    [...state.categories, ...plan.categories].reduce(
      (n, c) => n + c.channels.length,
      0,
    ) > 200
  )
    errors.push("This would exceed the server layout limits.");
  for (const role of plan.roles) {
    if (ids.has(role.id) || taken.has(norm(role.name)))
      errors.push(`Role already exists: ${role.name}`);
    ids.add(role.id);
    taken.add(norm(role.name));
  }
  for (const cat of plan.categories) {
    if (groups.has(norm(cat.name)))
      errors.push(`Category already exists: ${cat.name}`);
    groups.add(norm(cat.name));
    for (const item of [cat, ...cat.channels])
      for (const [key, rule] of Object.entries(item.rules))
        if (
          !ids.has(key) ||
          !Object.entries(rule).every(
            ([k, v]) =>
              channelRights.includes(k as any) && typeof v === "boolean",
          )
        )
          errors.push(`Unresolved permission in ${item.name}.`);
  }
  return [...new Set(errors)];
}
export function orderedNodes(nodes: HierarchyNode[], categories: Category[]) {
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
      children: cat.channels.flatMap((ch) => {
        const c = children.get(ch.id);
        return c ? [c] : [];
      }),
    });
  }
  return [...result, ...byId.values()];
}
export type ProvisionContext = {
  client: MatrixClient;
  state: LayoutState;
  roles: RoleState;
  add: (revision: number, draft: Draft) => Promise<RoleState>;
  save: (revision: number, categories: Category[]) => Promise<LayoutState>;
  refresh: () => Promise<LayoutState>;
  progress: (status: string) => void;
  signal?: AbortSignal;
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
    add,
    progress,
    refresh,
    save,
    signal,
  }: ProvisionContext,
) {
  const names = client
    .getRooms()
    .filter((r) => r.getMyMembership() === "join" && r.isSpaceRoom())
    .map((r) => r.name);
  const issues = conflicts(plan, state, roles, names);
  if (issues.length) throw Error(issues.join(" "));
  const live = await refresh();
  if (
    client.getUserId() !== state.actor ||
    !client.getDomain() ||
    !live.owner ||
    live.actor !== state.actor ||
    live.revision !== state.revision
  )
    throw Error("Your access or layout changed. Refresh before importing.");
  const mapping = new Map(
    ["@everyone", "Member", "Guest", "Recruit"].map((id) => [id, id]),
  );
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
  const known = new Set(roles.roles.map((r) => r.id));
  let stage = "Review";
  let reason = "";
  const total = plan.categories.reduce((n, c) => n + 1 + c.channels.length, 0);
  let current = 0;
  function checkActor() {
    if (signal?.aborted || client.getUserId() !== state.actor) {
      reason = "Import interrupted or account changed.";
      throw Error(reason);
    }
  }
  const announce = (s: string) => {
    checkActor();
    stage = s;
    progress(stage);
  };
  async function matrixWrite<T>(
    label: string,
    work: () => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      announce(`Room ${current} of ${total} · ${label}`);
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
    // New owner-created roles go to the top. Reverse to preserve the reviewed order.
    for (const { id, ...draft } of [...plan.roles].reverse()) {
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
    const categories = [...state.categories];
    for (const cat of plan.categories) {
      current++;
      const id = await matrixWrite("Creating category: " + cat.name, () =>
        createLayoutRoom(client, cat.name, "category"),
      );
      history.push(`${cat.name}: ${id}`);
      const channels: LayoutChannel[] = [];
      for (const ch of cat.channels) {
        current++;
        const cid = await matrixWrite(`Creating ${ch.kind}: ${ch.name}`, () =>
          createLayoutRoom(client, ch.name, ch.kind),
        );
        history.push(`${ch.name}: ${cid}`);
        await matrixWrite(`Linking ${ch.kind}: ${ch.name}`, () =>
          linkLayoutRoom(client, id, cid),
        );
        channels.push({ ...ch, id: cid, rules: remap(ch.rules) });
      }
      categories.push({
        id,
        name: cat.name,
        rules: remap(cat.rules),
        channels,
      });
    }
    if (!plan.categories.length) return { ...state, revision };
    announce("Saving channel permissions");
    const saved = await save(revision, categories);
    if (
      !saved.owner ||
      saved.actor !== state.actor ||
      saved.revision !== revision + 1 ||
      !categories.every((c) =>
        saved.categories.some(
          (v) => v.id === c.id && v.channels.length === c.channels.length,
        ),
      )
    )
      throw Error("Cannot verify result");
    return saved;
  } catch {
    throw Error(
      `Stopped at ${stage}. ${reason || "The server did not confirm this step."} Changes may already exist. No further retries. Check these private rooms and roles before continuing; do not invite anyone until permissions are confirmed.\n${history.join("\n")}`,
    );
  }
}
