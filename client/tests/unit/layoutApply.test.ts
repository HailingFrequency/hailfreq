import { it, expect, vi } from "vitest";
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
