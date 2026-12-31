import { it, expect, vi } from "vitest";
import { reviewImport } from "../../src/renderer/matrix/layoutMerge";
import {
  provision,
  conflicts,
  orderedNodes,
} from "../../src/renderer/matrix/layoutApply";
import type {
  Layout,
  LayoutState,
} from "../../src/renderer/matrix/layoutTypes";
import type { RoleState } from "../../src/renderer/matrix/communityRoles";
const layout: Layout = {
  version: 1,
  name: "Club",
  roles: [
    {
      id: "r1",
      name: "Crew",
      icon: "",
      color: "#66ccff",
      permissions: [],
      separate: true,
    },
  ],
  categories: [
    {
      name: "Ships",
      id: "c1",
      rules: { "@everyone": { view: false }, r1: { view: true } },
      channels: [
        { id: "h1", kind: "text", name: "chat", rules: {}, synced: true },
        {
          id: "h2",
          kind: "voice",
          name: "Pilot",
          rules: { r1: { speak: false } },
          synced: false,
        },
      ],
    },
  ],
};

it("honors Synapse room 11 cooldown then creates only the missing voice room and saves once", async () => {
  vi.useFakeTimers();
  try {
    const { ctx, client } = fixture();
    const plan = structuredClone(layout);
    plan.categories[0].channels = Array.from({ length: 8 }, (_, n) => ({
      ...layout.categories[0].channels[0],
      id: `h${n}`,
      name: `chat-${n}`,
    }));
    plan.categories.push({
      ...layout.categories[0],
      name: "Voice",
      id: "c2",
      channels: [layout.categories[0].channels[1]],
    });
    let made = 0,
      limited = false;
    client.createRoom.mockImplementation(async () => {
      if (made === 10 && !limited) {
        limited = true;
        throw {
          httpStatus: 429,
          errcode: "M_LIMIT_EXCEEDED",
          data: { retry_after_ms: 61689 },
        };
      }
      return { room_id: `!${++made}:t` };
    });
    ctx.refresh = async () => ({
      ...ctx.state,
      revision: ctx.add.mock.calls.length ? 4 : 3,
    });
    const pending = provision(plan, ctx).then(
      (v) => v,
      () => null,
    );
    await vi.advanceTimersByTimeAsync(61688);
    expect(client.createRoom).toHaveBeenCalledTimes(11);
    expect(ctx.save).not.toHaveBeenCalled();
    expect(
      ctx.progress.mock.calls.some(
        ([s]) => s.includes("Pilot") && s.includes("62s"),
      ),
    ).toBe(true);
    await vi.runAllTimersAsync();
    const saved = await pending;
    expect(saved?.categories[1].channels[0].id).toBe("!11:t");
    expect(client.createRoom).toHaveBeenCalledTimes(12);
    expect(client.createRoom.mock.calls[10]).toEqual(
      client.createRoom.mock.calls[11],
    );
    expect(client.sendStateEvent).toHaveBeenCalledTimes(9);
    expect(ctx.save).toHaveBeenCalledOnce();
    expect(ctx.add).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
it("retries a rejected space link, not its successful createRoom", async () => {
  vi.useFakeTimers();
  try {
    const { ctx, client } = fixture();
    ctx.refresh = async () => ({
      ...ctx.state,
      revision: ctx.add.mock.calls.length ? 4 : 3,
    });
    client.sendStateEvent.mockRejectedValueOnce({
      httpStatus: 429,
      errcode: "M_LIMIT_EXCEEDED",
      getRetryAfterMs: () => 3000,
    });
    const pending = provision(layout, ctx);
    await vi.advanceTimersByTimeAsync(2999);
    expect(client.sendStateEvent).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    await pending;
    expect(client.createRoom).toHaveBeenCalledTimes(3);
    expect(client.sendStateEvent).toHaveBeenCalledTimes(3);
    expect(client.sendStateEvent.mock.calls[1]).toEqual(
      client.sendStateEvent.mock.calls[0],
    );
  } finally {
    vi.useRealTimers();
  }
});
it("never repeats a room on network loss, server failure, ambiguous proxy 429 or invalid delay", async () => {
  for (const error of [
    Error("lost response"),
    { httpStatus: 503 },
    { httpStatus: 429 },
    {
      httpStatus: 429,
      errcode: "M_LIMIT_EXCEEDED",
      data: { retry_after_ms: 999999999 },
    },
  ]) {
    const { ctx, client } = fixture();
    client.createRoom.mockRejectedValueOnce(error);
    await expect(provision(layout, ctx)).rejects.toThrow(/Stopped/);
    expect(client.createRoom).toHaveBeenCalledOnce();
    expect(ctx.save).not.toHaveBeenCalled();
  }
});
it("stops on policy change or dismissal during backoff and bounds repeated throttling", async () => {
  vi.useFakeTimers();
  try {
    for (const kind of ["changed", "dismissed", "limited"]) {
      const { ctx, client } = fixture();
      const controller = new AbortController();
      ctx.refresh = async () => ({
        ...ctx.state,
        revision: ctx.add.mock.calls.length ? (kind === "changed" ? 5 : 4) : 3,
      });
      client.createRoom.mockRejectedValue({
        httpStatus: 429,
        errcode: "M_LIMIT_EXCEEDED",
      });
      const pending = provision(layout, {
        ...ctx,
        signal: controller.signal,
      }).catch((e) => e.message);
      await vi.advanceTimersByTimeAsync(1);
      if (kind === "dismissed") controller.abort();
      await vi.runAllTimersAsync();
      expect(await pending).toMatch(
        kind === "changed"
          ? /changed during/
          : kind === "limited"
            ? /still limiting/
            : /interrupted/,
      );
      expect(client.createRoom).toHaveBeenCalledTimes(
        kind === "limited" ? 5 : 1,
      );
      expect(ctx.save).not.toHaveBeenCalled();
    }
  } finally {
    vi.useRealTimers();
  }
});
it("checks cancellation after a server confirmation before saving the layout", async () => {
  const { ctx, client } = fixture();
  ctx.state.importRooms = true;
  const c = new AbortController();
  const one = structuredClone(layout);
  one.categories[0].channels = [];
  const importRoom = vi.fn(async () => {
    c.abort();
    return {
      actor: ctx.state.actor,
      revision: 4,
      parentId: "",
      roomId: "!new:t",
    };
  });
  await expect(
    provision(one, { ...ctx, importRoom, signal: c.signal }),
  ).rejects.toThrow(/interrupted/);
  expect(ctx.save).not.toHaveBeenCalled();
  expect(client.createRoom).not.toHaveBeenCalled();
});
it("distinguishes an exhausted paced import budget from a connection failure", async () => {
  const { ctx } = fixture();
  ctx.state.importRooms = true;
  const importRoom = vi.fn(async () => {
    throw Object.assign(new Error("not sent"), { status: 429 });
  });
  await expect(provision(layout, { ...ctx, importRoom })).rejects.toThrow(
    /import limit/,
  );
  expect(importRoom).toHaveBeenCalledOnce();
  expect(ctx.save).not.toHaveBeenCalled();
});
it("lists a created but unconfirmed child and stops without replay or save", async () => {
  vi.useFakeTimers();
  try {
    const { ctx, client } = fixture();
    ctx.state.importRooms = true;
    const parent = {
      actor: ctx.state.actor,
      revision: 4,
      parentId: "",
      roomId: "!new:t",
    };
    const importRoom = vi
      .fn()
      .mockResolvedValueOnce(parent)
      .mockRejectedValueOnce(
        Object.assign(new Error("link"), {
          status: 503,
          partialRoom: {
            ...parent,
            parentId: parent.roomId,
            roomId: "!unlinked:t",
          },
        }),
      );
    const finished = provision(layout, { ...ctx, importRoom }).catch(
      (e) => e.message,
    );
    await vi.runAllTimersAsync();
    expect(await finished).toMatch(/link not confirmed[\s\S]*!unlinked:t/i);
    expect(importRoom).toHaveBeenCalledTimes(2);
    expect(ctx.save).not.toHaveBeenCalled();
    expect(client.createRoom).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
it("paces the first request of a second import on the same session", async () => {
  vi.useFakeTimers();
  try {
    const { ctx } = fixture();
    ctx.state.importRooms = true;
    const times: number[] = [];
    const importRoom = vi.fn(async () => {
      times.push(Date.now());
      return {
        actor: ctx.state.actor,
        revision: ctx.state.revision,
        parentId: "",
        roomId: `!fast${times.length}:t`,
      };
    });
    for (const name of ["A", "B"]) {
      const plan = {
        ...layout,
        roles: [],
        categories: [{ id: "c1", name, rules: {}, channels: [] }],
      };
      const pending = provision(plan, { ...ctx, importRoom });
      await vi.runAllTimersAsync();
      const saved = await pending;
      Object.assign(ctx.state, saved);
      ctx.roles.revision = saved.revision;
    }
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1100);
  } finally {
    vi.useRealTimers();
  }
});
function fixture() {
  const state: LayoutState = {
    revision: 3,
    actor: "@o:t",
    owner: true,
    categories: [],
  };
  const roles = { ...state, roles: [] } as unknown as RoleState;
  let n = 0;
  const client = {
    getUserId: () => state.actor,
    getDomain: () => "t",
    getRooms: () => [],
    createRoom: vi.fn(async (_body: unknown) => ({ room_id: `!${++n}:t` })),
    sendStateEvent: vi.fn(async () => ({ event_id: "$ok" })),
  };
  const add = vi.fn(async () => ({
    ...roles,
    revision: 4,
    roles: [{ ...layout.roles[0], id: "db" }],
  }));
  const save = vi.fn(
    async (revision: number, categories: LayoutState["categories"]) => ({
      ...state,
      revision: revision + 1,
      categories,
    }),
  );
  const ctx = {
    client: client as any,
    state,
    roles,
    add,
    save,
    refresh: async () => state,
    progress: vi.fn(),
  };
  return { ctx, client };
}
it("uses the advertised import path for paced owner creation and linking with the latest revision", async () => {
  vi.useFakeTimers();
  try {
    const { ctx, client } = fixture();
    ctx.state.importRooms = true;
    const times: number[] = [];
    const importRoom = vi.fn(
      async ({
        parentId,
        revision,
      }: {
        parentId: string;
        revision: number;
      }) => {
        times.push(Date.now());
        return {
          roomId: `!fast${times.length}:t`,
          revision,
          parentId,
          actor: ctx.state.actor,
        };
      },
    );
    const pending = provision(layout, { ...ctx, importRoom });
    await vi.runAllTimersAsync();
    const saved = await pending;
    expect(importRoom.mock.calls.map((c) => c[0])).toEqual([
      { kind: "category", name: "Ships", parentId: "", revision: 4 },
      { kind: "text", name: "chat", parentId: "!fast1:t", revision: 4 },
      { kind: "voice", name: "Pilot", parentId: "!fast1:t", revision: 4 },
    ]);
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(1100);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1100);
    expect(saved.categories[0].channels[1]).toMatchObject({
      id: "!fast3:t",
      rules: { db: { speak: false } },
    });
    expect(client.createRoom).not.toHaveBeenCalled();
    expect(client.sendStateEvent).not.toHaveBeenCalled();
    expect(ctx.save).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
it("never retries or switches to direct room creation after an uncertain server write", async () => {
  for (const failure of [
    "network",
    "rate",
    "actor",
    "revision",
    "parentId",
    "roomId",
  ]) {
    const { ctx, client } = fixture();
    ctx.state.importRooms = true;
    const importRoom = vi.fn(async () => {
      if (failure === "network") throw Error("lost");
      if (failure === "rate")
        throw {
          httpStatus: 429,
          errcode: "M_LIMIT_EXCEEDED",
          data: { retry_after_ms: 1 },
        };
      return {
        actor: ctx.state.actor,
        revision: 4,
        parentId: "",
        roomId: "!fast:t",
        [failure]: "wrong",
      };
    });
    await expect(provision(layout, { ...ctx, importRoom })).rejects.toThrow(
      /Stopped/,
    );
    expect(importRoom).toHaveBeenCalledOnce();
    expect(client.createRoom).not.toHaveBeenCalled();
    expect(ctx.save).not.toHaveBeenCalled();
  }
});
it("stops before writes on changed server import capability", async () => {
  const { ctx, client } = fixture();
  ctx.state.importRooms = true;
  ctx.refresh = async () => ({ ...ctx.state, importRooms: undefined });
  const importRoom = vi.fn();
  await expect(provision(layout, { ...ctx, importRoom })).rejects.toThrow(
    /changed/,
  );
  expect(ctx.add).not.toHaveBeenCalled();
  expect(client.createRoom).not.toHaveBeenCalled();
  expect(importRoom).not.toHaveBeenCalled();
});
it("provisions only encrypted private new rooms, maps ACL IDs, links independent voice, never enrolls members", async () => {
  const { ctx, client } = fixture();
  const result = await provision(layout, ctx);
  expect(client.createRoom).toHaveBeenCalledTimes(3);
  expect(client.sendStateEvent).toHaveBeenCalledTimes(2);
  expect(ctx.add).toHaveBeenCalledOnce();
  for (const [b] of client.createRoom.mock.calls as any) {
    expect(b.preset).toBe("private_chat");
    expect(b.creation_content["m.federate"]).toBe(false);
    expect(b.invite ?? []).toEqual([]);
    expect(b.initial_state).toContainEqual(
      expect.objectContaining({ type: "m.room.encryption" }),
    );
  }
  expect(
    (client.createRoom.mock.calls[2][0] as any).initial_state,
  ).toContainEqual(
    expect.objectContaining({ content: { value: "voice-room" } }),
  );
  expect(result.categories[0].rules).toEqual({
    "@everyone": { view: false },
    db: { view: true },
  });
  expect(result.categories[0].channels[1].rules).toEqual({
    db: { speak: false },
  });
  expect(result.categories[0].channels[0].id).toBe("!2:t");
  expect(result.revision).toBe(5);
});
it("refuses stale layouts, collisions and unsupported ACLs before any writes", async () => {
  for (const kind of ["stale", "collision", "invalid", "owner"]) {
    const { ctx, client } = fixture();
    const plan = structuredClone(layout);
    if (kind === "stale")
      ctx.refresh = async () => ({ ...ctx.state, revision: 5 });
    if (kind === "collision")
      ctx.roles.roles = [{ ...plan.roles[0], name: "CREW" }];
    if (kind === "invalid") plan.categories[0].rules.unmapped = { view: true };
    if (kind === "owner") ctx.state.owner = false;
    await expect(provision(plan, ctx)).rejects.toThrow();
    expect(client.createRoom).not.toHaveBeenCalled();
    expect(ctx.add).not.toHaveBeenCalled();
    expect(ctx.save).not.toHaveBeenCalled();
  }
});
it("reports private orphan IDs after a partial link failure and never silently retries", async () => {
  const { ctx, client } = fixture();
  client.sendStateEvent.mockRejectedValueOnce(Error("sensitive"));
  await expect(provision(layout, ctx)).rejects.toThrow(/!2:t/);
  expect(client.createRoom).toHaveBeenCalledTimes(2);
  expect(ctx.save).not.toHaveBeenCalled();
});
it("rejects duplicate categories without overwriting existing rooms and orders managed rows", () => {
  const { ctx } = fixture();
  ctx.state.categories = layout.categories;
  expect(conflicts(layout, ctx.state, ctx.roles, []).length).toBeGreaterThan(0);
  const nodes = [
    { id: "other", children: [] },
    { id: "c1", children: [{ id: "h2" }, { id: "h1" }, { id: "fake" }] },
  ] as any;
  const sorted = orderedNodes(nodes, ctx.state.categories);
  expect(sorted.map((n) => n.id)).toEqual(["c1", "other"]);
  expect(sorted[0].children.map((n) => n.id)).toEqual(["h1", "h2"]);
});
function space(
  id: string,
  name: string,
  kind = "category",
  children: string[] = [],
  creator = "@o:t",
) {
  const values: Record<string, any> = {
    "m.room.create":
      kind === "category" ? { type: "m.space" } : { "m.federate": false },
    "m.room.history_visibility": { history_visibility: "joined" },
    "m.room.name": { name },
    "m.room.join_rules": { join_rule: "invite" },
    "m.room.encryption": { algorithm: "m.megolm.v1.aes-sha2" },
    ...(kind === "category"
      ? { "org.hailfreq.net.priority": { value: 1 } }
      : { "org.hailfreq.channel.type": { value: kind } }),
  };
  return {
    roomId: id,
    name,
    values,
    isSpaceRoom: () => kind === "category",
    getMyMembership: () => "join",
    getJoinedMemberCount: () => 1,
    getInvitedMemberCount: () => 0,
    getJoinedMembers: () => [{ userId: "@o:t" }],
    getMembersWithMembership: (_membership: string): { userId: string }[] => [],
    currentState: {
      maySendStateEvent: () => true,
      getStateEvents: (type: string) =>
        type === "m.space.child"
          ? children.map((child) => ({
              getStateKey: () => child,
              getSender: () => "@o:t",
              getContent: () => ({ via: ["t"] }),
            }))
          : values[type]
            ? { getContent: () => values[type], getSender: () => creator }
            : null,
    },
  };
}
it("rejects expanded rules over the server body limit before adopting, creating or linking", async () => {
  const { ctx, client, plan } = matchingGeneral();
  plan.roles = Array.from({ length: 64 }, (_, i) => ({
    ...plan.roles[0],
    id: `r${i + 1}`,
    name: i ? `Squad ${i}` : "Crew",
  }));
  const cat = plan.categories[0];
  cat.rules = Object.fromEntries(
    plan.roles.map((r) => [
      r.id,
      {
        view: false,
        send: false,
        invite: false,
        connect: false,
        speak: false,
        listen: false,
      },
    ]),
  );
  cat.channels = Array.from({ length: 199 }, (_, i) => ({
    ...cat.channels[0],
    id: `h${i + 1}`,
    name: `channel-${i}`,
  }));
  const review = reviewImport(ctx.client, plan, ctx.state, ctx.roles, "merge");
  expect(review.issues.join(" ")).toMatch(/1 MiB/);
  await expect(provision(plan, { ...ctx, mode: "merge" })).rejects.toThrow(
    /1 MiB/,
  );
  expect(ctx.add).not.toHaveBeenCalled();
  expect(ctx.save).not.toHaveBeenCalled();
  expect(client.createRoom).not.toHaveBeenCalled();
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
function matchingGeneral() {
  const f = fixture();
  const plan = structuredClone(layout);
  plan.categories[0].name = "General";
  plan.categories[0].channels[0].name = "general";
  const existing = {
    id: "!general:t",
    name: "GENERAL",
    rules: { "@everyone": { send: false } },
    channels: [
      {
        ...plan.categories[0].channels[0],
        id: "!chat:t",
        rules: { "@everyone": { view: false } },
        synced: false,
      },
    ],
  };
  f.ctx.state.categories = [existing];
  f.ctx.roles.roles = [{ ...plan.roles[0], name: "crew", id: "crew-id" }];
  const rooms = [
    space(existing.id, existing.name, "category", ["!chat:t", "!main:t"]),
    space("!chat:t", "general", "text"),
    space("!main:t", "General Voice", "voice"),
  ];
  f.ctx.client.getRooms = () => rooms;
  return { ...f, plan, existing, rooms };
}
function linkedFixture() {
  const f = matchingGeneral();
  const { ctx, rooms, existing, plan } = f;
  const links = ["!chat:t", "!main:t"];
  rooms[0] = space(existing.id, existing.name, "category", links);
  function linked(id: string, name = "Pilot", kind = "voice-room") {
    links.push(id);
    const child = space(id, name, kind);
    rooms.push(child);
    return child;
  }
  const members = [
    { state_key: ctx.state.actor, content: { membership: "join" } },
  ];
  ctx.client.roomState = async (id: string) => {
    const room = rooms.find((r) => r.roomId === id)!;
    return [
      ...Object.entries(room.values).map(([type, content]) => ({
        type,
        content,
        room_id: id,
        sender: ctx.state.actor,
        state_key: "",
      })),
      ...members.map((m) => ({ type: "m.room.member", room_id: id, ...m })),
    ];
  };
  const preview = () =>
    reviewImport(ctx.client, plan, ctx.state, ctx.roles, "merge");
  return { ...f, linked, members, preview, links };
}
it.each(["save", "later create"])(
  "recovers the exact linked channel after a failed %s only with separate review, then becomes a no-op",
  async (failure) => {
    const { ctx, client, existing, plan, linked, preview } = linkedFixture();
    if (failure === "save") ctx.save.mockRejectedValueOnce(Error("lost"));
    else {
      plan.categories[0].channels.push({
        ...plan.categories[0].channels[0],
        id: "h3",
        name: "news",
      });
      client.createRoom
        .mockResolvedValueOnce({ room_id: "!1:t" })
        .mockRejectedValueOnce(Error("lost"))
        .mockResolvedValueOnce({ room_id: "!2:t" });
      plan.categories[0].channels[1] = {
        ...plan.categories[0].channels[1],
        synced: true,
        rules: {},
      };
    }
    const mode = "merge" as const;
    await expect(provision(plan, { ...ctx, mode })).rejects.toThrow(
      /Pilot: !1:t/,
    );
    expect(client.sendStateEvent).toHaveBeenCalledOnce();
    expect(client.createRoom).toHaveBeenCalledTimes(failure === "save" ? 1 : 2);
    expect(ctx.save).toHaveBeenCalledTimes(failure === "save" ? 1 : 0);
    linked("!1:t"); // Matrix sync after the failed attempt
    const review = preview();
    expect(review.issues).toEqual([]);
    expect(review.recover.get("h2")).toMatchObject({
      parentId: existing.id,
      id: "!1:t",
    });
    expect(review.total).toBe(failure === "save" ? 0 : 1);
    const reviewedKey = review.key;
    await expect(
      provision(plan, { ...ctx, mode, manageNets: true, reviewedKey }),
    ).rejects.toThrow(/linked/i);
    await expect(
      provision(plan, { ...ctx, mode, recoverLinked: true }),
    ).rejects.toThrow(/review/i);
    const saved = await provision(plan, {
      ...ctx,
      mode,
      reviewedKey,
      recoverLinked: true,
    });
    expect(saved.categories[0].channels[0]).toEqual(existing.channels[0]);
    expect(saved.categories[0].channels[1]).toEqual({
      id: "!1:t",
      name: "Pilot",
      kind: "voice",
      synced: false,
      rules:
        failure === "save"
          ? { "crew-id": { speak: false } }
          : { "@everyone": { view: false }, "crew-id": { view: true } },
    });
    if (failure !== "save") linked("!2:t", "news", "text");
    Object.assign(ctx.state, saved);
    ctx.roles.revision = saved.revision;
    await expect(provision(plan, { ...ctx, mode })).rejects.toThrow(
      /No changes needed/,
    );
    expect(client.createRoom).toHaveBeenCalledTimes(failure === "save" ? 1 : 3);
    expect(client.sendStateEvent).toHaveBeenCalledTimes(
      failure === "save" ? 1 : 2,
    );
    expect(ctx.save).toHaveBeenCalledTimes(failure === "save" ? 2 : 1);
    expect(ctx.add).not.toHaveBeenCalled();
  },
);
it("never binds unrelated, ambiguous, occupied or unsafe linked rooms even with approval", async () => {
  for (const problem of [
    "extra",
    "duplicate",
    "wrong kind",
    "different creator",
    "other member",
    "invited",
    "loaded invite",
    "not joined",
    "direct",
    "already managed",
    "additional creator",
  ]) {
    const { ctx, client, plan, rooms, linked, preview } = linkedFixture();
    const child = linked("!1:t");
    if (problem === "extra") linked("!2:t", "private");
    if (problem === "duplicate") linked("!2:t");
    if (problem === "wrong kind") plan.categories[0].channels[1].kind = "text";
    if (problem === "different creator")
      rooms[3] = space("!1:t", "Pilot", "voice-room", [], "@other:t");
    if (problem === "other member") child.getJoinedMemberCount = () => 2;
    if (problem === "invited") child.getInvitedMemberCount = () => 1;
    if (problem === "loaded invite")
      child.getMembersWithMembership = () => [{ userId: "@i:t" }];
    if (problem === "not joined") child.getMyMembership = () => "invite";
    if (problem === "direct")
      child.values["m.room.create"]["org.hailfreq.direct"] = {};
    if (problem === "already managed")
      ctx.state.categories.push({
        id: "!elsewhere:t",
        name: "Elsewhere",
        rules: {},
        channels: [{ ...plan.categories[0].channels[1], id: child.roomId }],
      });
    if (problem === "additional creator")
      child.values["m.room.create"].additional_creators = ["@other:t"];
    const review = preview();
    expect(review.issues.length, problem).toBeGreaterThan(0);
    await expect(
      provision(plan, {
        ...ctx,
        mode: "merge",
        reviewedKey: review.key,
        recoverLinked: true,
      }),
    ).rejects.toThrow();
    expect(ctx.save).not.toHaveBeenCalled();
    expect(client.createRoom).not.toHaveBeenCalled();
    expect(client.sendStateEvent).not.toHaveBeenCalled();
  }
});
it("invalidates linked room approval on ID substitution and refuses stale membership even before mixed imports", async () => {
  const { ctx, client, plan, linked, preview, links, members } =
    linkedFixture();
  linked("!1:t");
  const approval = {
    ...ctx,
    mode: "merge" as const,
    reviewedKey: preview().key,
    recoverLinked: true,
  };
  links.pop();
  linked("!2:t");
  expect(preview().key).not.toBe(approval.reviewedKey);
  await expect(provision(plan, approval)).rejects.toThrow(/Review/);
  plan.categories[0].channels.push({
    ...plan.categories[0].channels[0],
    id: "h3",
    name: "news",
  });
  members.push({ state_key: "@o2:t", content: { membership: "invite" } });
  await expect(
    provision(plan, { ...approval, reviewedKey: preview().key }),
  ).rejects.toThrow(/sole membership/);
  expect(ctx.save).not.toHaveBeenCalled();
  expect(client.createRoom).not.toHaveBeenCalled();
});
it("rechecks linked room membership after creating other rooms, before saving", async () => {
  const { ctx, client, plan, linked, preview, members } = linkedFixture();
  linked("!linked:t");
  plan.categories[0].channels.push({
    ...plan.categories[0].channels[0],
    id: "h3",
    name: "news",
  });
  client.sendStateEvent.mockImplementationOnce(async () => {
    members.push({ state_key: "@o2:t", content: { membership: "join" } });
    return { event_id: "$ok" };
  });
  await expect(
    provision(plan, {
      ...ctx,
      mode: "merge",
      reviewedKey: preview().key,
      recoverLinked: true,
    }),
  ).rejects.toThrow(/sole membership/);
  expect(ctx.save).not.toHaveBeenCalled();
  expect(client.createRoom).toHaveBeenCalledOnce();
  expect(client.sendStateEvent).toHaveBeenCalledOnce();
});
it("merges into General without recreating the category, existing text channel or existing role", async () => {
  const { ctx, client, plan, existing } = matchingGeneral();
  const before = structuredClone(existing);
  const saved = await provision(plan, { ...ctx, mode: "merge" });
  expect(ctx.add).not.toHaveBeenCalled();
  expect(client.createRoom).toHaveBeenCalledOnce();
  expect(client.sendStateEvent).toHaveBeenCalledWith(
    existing.id,
    "m.space.child",
    { via: ["t"] },
    "!1:t",
  );
  expect(saved.categories).toEqual([
    {
      ...before,
      channels: [
        ...before.channels,
        {
          id: "!1:t",
          name: "Pilot",
          kind: "voice",
          synced: false,
          rules: { "crew-id": { speak: false } },
        },
      ],
    },
  ]);
  expect(existing).toEqual(before);
});
it("copy mode creates separate categories and roles with unique names without redirecting permissions to existing roles", async () => {
  const { ctx, client, existing, plan } = matchingGeneral();
  ctx.roles.roles.push({
    ...ctx.roles.roles[0],
    id: "second",
    name: "Crew (2)",
  });
  ctx.add.mockImplementation(async () => ({
    ...ctx.roles,
    revision: 4,
    roles: [
      ...ctx.roles.roles,
      { ...plan.roles[0], name: "Crew (3)", id: "fresh" },
    ],
  }));
  const saved = await provision(plan, { ...ctx, mode: "copy" });
  expect(client.createRoom).toHaveBeenCalledTimes(3);
  expect(saved.categories[0]).toEqual(existing);
  expect(saved.categories[1].name).toBe("General (2)");
  expect(saved.categories[1].rules).toEqual({
    "@everyone": { view: false },
    fresh: { view: true },
  });
});
it("never makes a private template channel inherit a more permissive matching category", async () => {
  const { ctx, plan } = matchingGeneral();
  plan.categories[0].channels[1] = {
    ...plan.categories[0].channels[1],
    synced: true,
    rules: {},
  };
  const saved = await provision(plan, { ...ctx, mode: "merge" });
  expect(saved.categories[0].channels[1]).toMatchObject({
    synced: false,
    rules: { "@everyone": { view: false }, "crew-id": { view: true } },
  });
});
it("refuses an identical repeat, including at capacity, without writes", async () => {
  const { ctx, client, plan } = matchingGeneral();
  plan.categories[0].channels.pop();
  await expect(provision(plan, { ...ctx, mode: "merge" })).rejects.toThrow(
    /No changes needed/,
  );
  expect(ctx.add).not.toHaveBeenCalled();
  expect(ctx.save).not.toHaveBeenCalled();
  expect(client.createRoom).not.toHaveBeenCalled();
});
it("can explicitly put an owner-created starter General under channel settings before adding a new call", async () => {
  const { ctx, client, plan, existing } = matchingGeneral();
  ctx.state.categories = [];
  const saved = await provision(plan, {
    ...ctx,
    mode: "merge",
    manageNets: true,
  });
  expect(client.createRoom).toHaveBeenCalledOnce();
  expect(ctx.save).toHaveBeenCalledTimes(2);
  expect(ctx.save.mock.invocationCallOrder[0]).toBeLessThan(
    client.createRoom.mock.invocationCallOrder[0],
  );
  expect(saved.categories[0].id).toBe(existing.id);
  expect(saved.categories[0].channels.map((ch) => ch.id)).toEqual([
    "!chat:t",
    "!1:t",
  ]);
  const nodes = [
    {
      id: existing.id,
      children: [
        { id: "!chat:t" },
        { id: "!main:t", type: "voice", netId: existing.id },
        { id: "!1:t" },
      ],
    },
  ] as any;
  expect(
    orderedNodes(nodes, saved.categories)[0].children.map((ch) => ch.id),
  ).toContain("!main:t");
});
it("rejects ambiguous, stale, unauthorized or unapproved targets before writing", async () => {
  for (const kind of [
    "not managed",
    "duplicate",
    "stale",
    "no access",
    "other type",
    "missing",
    "foreign",
    "broadcast",
    "extra",
  ]) {
    const { ctx, client, plan, rooms } = matchingGeneral();
    if (kind === "not managed") ctx.state.categories = [];
    if (kind === "duplicate") rooms.push(space("!dup:t", "General"));
    if (kind === "stale")
      ctx.refresh = async () => ({ ...ctx.state, categories: [] });
    if (kind === "no access")
      rooms[0].currentState.maySendStateEvent = () => false;
    if (kind === "other type") plan.categories[0].channels[0].kind = "voice";
    if (kind === "missing") rooms.splice(0, 1);
    if (kind === "foreign") rooms[0].values["org.hailfreq.organization"] = {};
    if (kind === "broadcast")
      rooms[0].values["org.hailfreq.net.broadcast"] = { value: true };
    if (kind === "extra")
      rooms[0] = space("!general:t", "General", "category", [
        "!chat:t",
        "!invisible:t",
      ]);
    await expect(
      provision(plan, { ...ctx, mode: "merge" }),
      kind,
    ).rejects.toThrow();
    expect(client.createRoom).not.toHaveBeenCalled();
    expect(ctx.save).not.toHaveBeenCalled();
    expect(ctx.add).not.toHaveBeenCalled();
  }
});
it("checks saved identities and ignores JSON object order rather than trusting channel counts", async () => {
  const { ctx, plan } = matchingGeneral();
  ctx.save.mockImplementationOnce(async (rev, categories) => ({
    ...ctx.state,
    revision: rev + 1,
    categories: categories.map((c) => ({
      ...c,
      channels: c.channels.map((h) => ({ ...h, id: "!other:t" })),
    })),
  }));
  await expect(provision(plan, { ...ctx, mode: "merge" })).rejects.toThrow(
    /Stopped/,
  );
  const second = matchingGeneral();
  second.ctx.refresh = async () => ({
    ...second.ctx.state,
    categories: second.ctx.state.categories.map(
      ({ id, name, rules, channels }) => ({ rules, name, id, channels }),
    ),
  });
  await expect(
    provision(second.plan, { ...second.ctx, mode: "merge" }),
  ).resolves.toMatchObject({ revision: 4 });
});
it("does not ignore visible net aliases, reuse legacy direct rooms or accept conflicting room kinds as matches", async () => {
  for (const kind of ["alias", "direct", "ambiguous"]) {
    const { ctx, client, plan, rooms } = matchingGeneral();
    if (kind === "alias") {
      rooms[0].values["org.hailfreq.net.name"] = { value: "Renamed" };
      plan.categories[0].name = "Renamed";
    }
    if (kind === "direct")
      rooms[2].values["m.room.create"]["org.hailfreq.direct"] = {};
    if (kind === "ambiguous") {
      rooms[2].name = "general";
      plan.categories[0].channels[0].kind = "voice";
    }
    await expect(
      provision(plan, { ...ctx, mode: "merge" }),
      kind,
    ).rejects.toThrow();
    expect(client.createRoom).not.toHaveBeenCalled();
  }
});
it("blocks changes to the reviewed target during throttling", async () => {
  vi.useFakeTimers();
  try {
    const { ctx, client, plan, rooms } = matchingGeneral();
    client.createRoom.mockRejectedValueOnce({
      httpStatus: 429,
      errcode: "M_LIMIT_EXCEEDED",
      data: { retry_after_ms: 2000 },
    });
    const done = provision(plan, { ...ctx, mode: "merge" }).catch(
      (e) => e.message,
    );
    await vi.advanceTimersByTimeAsync(1);
    rooms[0].currentState.maySendStateEvent = () => false;
    await vi.runAllTimersAsync();
    expect(await done).toMatch(/changed/);
    expect(client.createRoom).toHaveBeenCalledOnce();
    expect(ctx.save).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
it("counts only missing rooms when a merge reaches the category limit", async () => {
  const { ctx, plan } = matchingGeneral();
  for (let i = 1; i < 50; i++)
    ctx.state.categories.push({
      id: `!cat${i}:t`,
      name: `Room ${i}`,
      rules: {},
      channels: [],
    });
  await expect(provision(plan, { ...ctx, mode: "copy" })).rejects.toThrow(
    /exceed/,
  );
  const saved = await provision(plan, { ...ctx, mode: "merge" });
  expect(saved.categories.length).toBe(50);
});
it("never offers imports that grant elevated permissions to an existing role", async () => {
  const { ctx, client, plan } = matchingGeneral();
  plan.categories[0].channels[1].rules.r1.manage = true;
  await expect(provision(plan, { ...ctx, mode: "merge" })).rejects.toThrow(
    /permission/,
  );
  expect(client.createRoom).not.toHaveBeenCalled();
});

it("schedules only fresh independent calls after a confirmed save, not ambiguous imports", async () => {
  const { ctx } = fixture();
  const createdVoice = new Set<string>();
  const failed = { ...ctx, createdVoice, save: async () => { throw Error("Unknown result"); } };
  await expect(provision(layout, failed)).rejects.toThrow(/Stopped/);
  expect(createdVoice.size).toBe(0);
  await provision(layout, { ...fixture().ctx, createdVoice });
  expect([...createdVoice]).toEqual(["!3:t"]);
});
