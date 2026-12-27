import { it, expect, vi } from "vitest";
import type { MatrixClient } from "matrix-js-sdk";
import { createOperation } from "@/renderer/matrix/operations";
const check = "org.hailfreq.attendance";
const me = "@pilot:lab",
  lead = "@lead:lab",
  roomId = "!op:lab";
it("opts in only during creation, preserving server power rules and other event types", async () => {
  const rules = {
    users: { [lead]: 100 },
    state_default: 50,
    events: { "m.room.encryption": 100 },
  };
  const sendStateEvent = vi.fn();
  const client = {
    getUserId: () => lead,
    createRoom: async () => ({ room_id: roomId }),
    getStateEvent: vi.fn().mockResolvedValue(rules),
    sendStateEvent,
  } as unknown as MatrixClient;
  await createOperation(client, "Demo", "test");
  expect(sendStateEvent).not.toHaveBeenCalled();
  await createOperation(client, "Demo", "test", undefined, true);
  expect(sendStateEvent.mock.calls).toEqual([
    [
      roomId,
      "m.room.power_levels",
      { ...rules, events: { ...rules.events, [check]: 0 } },
      "",
    ],
  ]);
  expect(rules.events).toEqual({ "m.room.encryption": 100 });
});
import * as call from "@/renderer/matrix/rollCall";
import { OperationState } from "@/renderer/matrix/operationTypes";
const op = {
  id: roomId,
  commanderId: lead,
  name: "Op",
  description: "Test",
  state: OperationState.ACTIVE,
};
function fixture() {
  const events = new Map();
  function put(
    type: string,
    key: string,
    content: object,
    author = lead,
    id = "$1",
    replaces_state?: string,
  ) {
    events.set(type + key, {
      getId: () => id,
      getUnsigned: () => ({ replaces_state }),
      getSender: () => author,
      getContent: () => content,
      getStateKey: () => key,
    });
  }
  put("org.hailfreq.operation", "", { ...op, attendance: true });
  put("m.room.power_levels", "", { events: { [check]: 0 } });
  const entries = [
    {
      userId: me,
      shipId: "Saber",
      role: "Pilot",
      status: "assigned",
      circuitId: "!secret",
    },
  ];
  put("org.hailfreq.roster", "", { entries }, lead, "$crew");
  for (const id of [me, lead])
    put("m.room.member", id, { membership: "join" }, id, "$joined");
  const room = {
    getMyMembership: () => "join",
    getJoinedMembers: () =>
      [me, lead].map((userId) => ({
        userId,
        name: userId === me ? "Vector" : "Lead",
      })),
    currentState: {
      getStateEvents: (t: string, k: string) => events.get(t + k),
      maySendStateEvent: () => true,
    },
  };
  const send = vi.fn();
  const client = {
    getUserId: () => me,
    getRoom: () => room,
    sendStateEvent: send,
  } as unknown as MatrixClient;
  return { client, put, room, entries, send };
}
it("separates the commander's assigned seats from self-reported attendance", () => {
  const { client, put } = fixture();
  const view = () => call.readRollCall(client, op)!;
  expect(view().rows).toContainEqual({
    id: me,
    name: "Vector",
    ship: "Saber",
    role: "Pilot",
    checked: false,
    rsvp: "No reply",
  });
  expect(JSON.stringify(view())).not.toContain("!secret");
  put(
    check,
    me,
    {
      membership: "$joined",
      schedule: "initial",
      rsvp: "Going",
      roster: "$crew",
    },
    me,
  );
  expect(view().rows.find((r) => r.id === me)).toMatchObject({
    rsvp: "Going",
    checked: true,
  });
});
it("only submits my own RSVP and current roster check-in, not voice settings", async () => {
  const { client, send, put } = fixture();
  const before = call.readRollCall(client, op)!;
  await call.sendReply(client, op, before, "Going", false);
  expect(send.mock.calls).toEqual([
    [
      roomId,
      check,
      {
        membership: "$joined",
        schedule: "initial",
        rsvp: "Going",
        roster: null,
      },
      me,
    ],
  ]);
  await expect(
    call.sendReply(client, op, before, "Going", true),
  ).rejects.toThrow();
  put(check, me, send.mock.calls[0][2], me);
  await call.sendReply(
    client,
    op,
    call.readRollCall(client, op)!,
    "Going",
    true,
  );
  expect(send.mock.calls[1]).toEqual([
    roomId,
    check,
    {
      membership: "$joined",
      schedule: "initial",
      rsvp: "Going",
      roster: "$crew",
    },
    me,
  ]);
});
it.each([
  "join",
  "schedule",
  "roster",
  "forged",
  "no power",
  "leave",
  "ended",
  "duplicate",
])("invalidates stale replies or check-ins after %s", async (reason) => {
  const { client, put, room, entries, send } = fixture();
  put(
    check,
    me,
    {
      membership: "$joined",
      schedule: "initial",
      rsvp: "Going",
      roster: "$crew",
    },
    me,
  );
  const before = call.readRollCall(client, op)!;
  if (reason === "join")
    put("m.room.member", me, { membership: "join" }, me, "$new");
  if (reason === "schedule")
    put("org.hailfreq.schedule", lead, { scheduledStart: null }, lead, "$new");
  if (reason === "roster")
    put("org.hailfreq.roster", "", { entries }, lead, "$new");
  if (reason === "duplicate")
    put(
      "org.hailfreq.roster",
      "",
      { entries: [...entries, ...entries] },
      lead,
      "$crew",
    );
  if (reason === "forged")
    put(
      check,
      me,
      {
        membership: "$joined",
        schedule: "initial",
        rsvp: "Going",
        roster: "$crew",
      },
      lead,
    );
  if (reason === "leave") room.getMyMembership = () => "leave";
  if (reason === "no power") room.currentState.maySendStateEvent = () => false;
  if (reason === "ended")
    put("org.hailfreq.operation", "", { ...op, state: "completed" });
  const after = call
    .readRollCall(client, op)
    ?.rows.find((row) => row.id === me);
  if (reason !== "no power") expect(after?.checked).not.toBe(true);
  if (reason === "roster") expect(after?.rsvp).toBe("Going");
  await expect(
    call.sendReply(client, op, before, "Going", true),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
it("does not accept replies against an outdated displayed time or an untrusted override", () => {
  const { client, put } = fixture();
  const scheduledStart = "2090-04-01T12:00:00.000Z";
  put("org.hailfreq.schedule", lead, { scheduledStart }, lead, "$time");
  expect(call.readRollCall(client, op)?.writable).not.toBe(true);
  expect(call.readRollCall(client, { ...op, scheduledStart })?.writable).toBe(
    true,
  );
  put("org.hailfreq.schedule", lead, { scheduledStart }, me, "$wrong");
  expect(call.readRollCall(client, op)?.writable).not.toBe(true);
});
it("does not overwrite a newer RSVP from a second device", async () => {
  const { client, put, send } = fixture();
  const seen = call.readRollCall(client, op)!;
  put(
    check,
    me,
    { membership: "$joined", schedule: "initial", rsvp: "Maybe", roster: null },
    me,
    "$newer",
  );
  await expect(
    call.sendReply(client, op, seen, "Going", false),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
it("keeps legacy operations read-only even if default send permissions allow it", async () => {
  const { client, put, send } = fixture();
  put("org.hailfreq.operation", "", op);
  const seen = call.readRollCall(client, op)!;
  expect(seen.enabled).toBe(false);
  await expect(
    call.sendReply(client, op, seen, "Going", false),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
it("shares a preference only with my own RSVP and keeps it separate from the assigned role", async () => {
  const { client, send, put } = fixture();
  const view = () => call.readRollCall(client, op)!;
  await call.sendReply(client, op, view(), "Going", false, "Engineer");
  expect(send.mock.calls).toEqual([
    [
      roomId,
      check,
      {
        membership: "$joined",
        schedule: "initial",
        rsvp: "Going",
        roster: null,
        preference: "Engineer",
      },
      me,
    ],
  ]);
  put(check, me, send.mock.calls[0][2], me, "$response");
  expect(view().rows.find((s) => s.id === me)).toMatchObject({
    preference: "Engineer",
    role: "Pilot",
    checked: false,
  });
});
it.each([
  "No reply",
  "Can't go",
  "wrong sender",
  "old schedule",
  "old join",
  "bad role",
  "object",
  "disabled",
])("ignores invalid role preference: %s", (reason) => {
  const { client, put } = fixture();
  put(
    check,
    me,
    {
      membership: reason === "old join" ? "$past" : "$joined",
      schedule: reason === "old schedule" ? "$past" : "initial",
      rsvp: ["No reply", "Can't go"].includes(reason) ? reason : "Maybe",
      preference:
        reason === "object"
          ? {}
          : reason === "bad role"
            ? "Fleet commander"
            : "Gunner",
    },
    reason === "wrong sender" ? lead : me,
  );
  if (reason === "disabled") put("m.room.power_levels", "", { events: {} });
  expect(
    call.readRollCall(client, op)!.rows.find((s) => s.id === me)?.preference,
  ).toBeUndefined();
});
it("keeps my preference through check-in and Maybe, drops it when withdrawn or cleared", async () => {
  const { client, send, put } = fixture();
  put(
    check,
    me,
    {
      membership: "$joined",
      schedule: "initial",
      rsvp: "Going",
      preference: "Medic",
    },
    me,
    "$yes",
  );
  const view = call.readRollCall(client, op)!;
  for (const [value, checked] of [
    ["Going", true],
    ["Maybe", false],
    ["Can't go", false],
    ["No reply", false],
  ] as const)
    await call.sendReply(client, op, view, value, checked);
  await call.sendReply(client, op, view, "Going", false, null);
  expect(send.mock.calls.map((args) => args[2].preference)).toEqual([
    "Medic",
    "Medic",
    undefined,
    undefined,
    undefined,
  ]);
});
it("does not restore a withdrawn preference by checking in before sync", async () => {
  const { client, send, put } = fixture();
  const view = () => call.readRollCall(client, op)!;
  put(
    check,
    me,
    {
      membership: "$joined",
      schedule: "initial",
      rsvp: "Going",
      preference: "Medic",
    },
    me,
    "$shared",
  );
  send.mockResolvedValueOnce({ event_id: "$clear" });
  const before = view();
  await call.sendReply(client, op, before, "Going", false, null);
  const reopened = view();
  await expect(
    call.sendReply(client, op, reopened, "Going", true),
  ).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(reopened.pending).toBe(true);
  expect(reopened.rows).toEqual(before.rows);
  expect(reopened.writable).toBe(true);

  put(check, me, send.mock.calls[0][2], me, "$clear");
  expect(view().pending).toBe(false);
  await expect(
    call.sendReply(client, op, before, "Going", true),
  ).rejects.toThrow();
  await call.sendReply(client, op, view(), "Going", true);
  expect(send.mock.calls[1][2].roster).toBe("$crew");
  expect(send.mock.calls[1][2]).not.toHaveProperty("preference");
});
it("keeps a new share through an RSVP even if sync delivers an older reply first", async () => {
  const { client, send, put } = fixture();
  const view = () => call.readRollCall(client, op)!;
  send.mockResolvedValueOnce({ event_id: "$share" });
  await call.sendReply(client, op, view(), "Going", false, "Medic");
  await expect(
    call.sendReply(client, op, view(), "Maybe", false),
  ).rejects.toThrow();
  const shared = send.mock.calls[0][2];
  put(check, me, { ...shared, preference: "Pilot" }, me, "$earlier");
  await expect(
    call.sendReply(client, op, view(), "Maybe", false),
  ).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  put(check, me, shared, me, "$share");
  await call.sendReply(client, op, view(), "Maybe", false);
  expect(send.mock.calls[1][2]).toMatchObject({
    rsvp: "Maybe",
    preference: "Medic",
  });
});
it("accepts a synced replacement of our event when sync skips the event itself", async () => {
  const { client, send, put } = fixture();
  const view = () => call.readRollCall(client, op)!;
  send.mockResolvedValueOnce({ event_id: "$share" });
  await call.sendReply(client, op, view(), "Going", false, "Medic");
  const updated = { ...send.mock.calls[0][2], preference: "Scout" };
  put(check, me, updated, me, "$otherDevice", "$share");
  expect(view().pending).toBe(false);
  await call.sendReply(client, op, view(), "Maybe", false);
  expect(send.mock.calls[1][2].preference).toBe("Scout");
});
it("blocks duplicate submissions even when sync beats the send response", async () => {
  const { client, send, put } = fixture();
  const view = () => call.readRollCall(client, op)!;
  let finish!: (result: { event_id: string }) => void;
  send.mockReturnValueOnce(
    new Promise<{ event_id: string }>((resolve) => {
      finish = resolve;
    }),
  );
  const seen = view();
  const sending = call.sendReply(client, op, seen, "Going", false, "Medic");
  await expect(
    call.sendReply(client, op, seen, "Maybe", false),
  ).rejects.toThrow();
  put(check, me, send.mock.calls[0][2], me, "$share");
  expect(view().pending).toBe(true);
  await expect(
    call.sendReply(client, op, view(), "Maybe", false),
  ).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  finish({ event_id: "$share" });
  await sending;
  expect(view().pending).toBe(false);
  await call.sendReply(client, op, view(), "Maybe", false);
  expect(send.mock.calls[1][2].preference).toBe("Medic");
});
it.each(["sync-first success", "HTTP failure"])(
  "refreshes only the reopened desk when a reply settles: %s",
  async (outcome) => {
    const { client, send, put } = fixture();
    const view = () => call.readRollCall(client, op)!;
    const old = vi.fn();
    const close = call.subscribeRollCall(client, roomId, old);
    const error = Error("offline");
    if (outcome === "HTTP failure") send.mockRejectedValueOnce(error);
    else send.mockResolvedValueOnce({ event_id: "$sent" });
    const sending = call.sendReply(client, op, view(), "Going", false);
    close();
    old.mockClear();

    let displayed = view();
    const refresh = () => {
      displayed = view();
    };
    const closeReopened = call.subscribeRollCall(client, roomId, refresh);
    const unrelated = vi.fn();
    const otherClient = call.subscribeRollCall(
      fixture().client,
      roomId,
      unrelated,
    );
    const otherRoom = call.subscribeRollCall(client, "!other:lab", unrelated);
    unrelated.mockClear();
    expect(displayed.pending).toBe(true);
    if (outcome === "HTTP failure") {
      await expect(sending).rejects.toBe(error);
    } else {
      put(check, me, send.mock.calls[0][2], me, "$sent");
      refresh(); // Home rerenders on Matrix sync before the HTTP continuation.
      expect(displayed.pending).toBe(true);
      await sending;
    }
    expect(displayed.pending).toBe(false);
    expect(old).not.toHaveBeenCalled();
    expect(unrelated).not.toHaveBeenCalled();
    closeReopened();
    otherClient();
    otherRoom();
  },
);
it("rechecks a reply that settled between rendering and subscribing", async () => {
  const { client, send, put } = fixture();
  const view = () => call.readRollCall(client, op)!;
  send.mockResolvedValueOnce({ event_id: "$sent" });
  const sending = call.sendReply(client, op, view(), "Going", false);
  put(check, me, send.mock.calls[0][2], me, "$sent");
  let displayed = view();
  expect(displayed.pending).toBe(true);
  await sending;
  const close = call.subscribeRollCall(client, roomId, () => {
    displayed = view();
  });
  expect(displayed.pending).toBe(false);
  close();
});
it("releases a failed write for retry without losing its error", async () => {
  const { client, send } = fixture();
  const view = () => call.readRollCall(client, op)!;
  const error = Error("offline");
  send.mockRejectedValueOnce(error).mockResolvedValueOnce({
    event_id: "$retry",
  });
  const failed = call.sendReply(client, op, view(), "Going", false);
  const inFlight = view().pending;
  await expect(failed).rejects.toBe(error);
  expect(inFlight).toBe(true);
  expect(view().pending).toBe(false);
  await call.sendReply(client, op, view(), "Going", false);
  expect(send).toHaveBeenCalledTimes(2);
  expect(view().pending).toBe(true);
});
it("limits pending replies to the same client, room and user", async () => {
  const { client, send } = fixture();
  send.mockResolvedValueOnce({ event_id: "$share" });
  const seen = call.readRollCall(client, op)!;
  await call.sendReply(client, op, seen, "Going", false, "Medic");
  expect(call.readRollCall(fixture().client, op)?.pending).toBe(false);
  const other = { ...op, id: "!other:lab" };
  expect(call.readRollCall(client, other)?.pending).toBe(false);
  vi.spyOn(client, "getUserId").mockReturnValueOnce(lead);
  expect(call.readRollCall(client, op)?.pending).toBe(false);
  expect(call.readRollCall(client, op)?.pending).toBe(true);
});
it("rejects invalid preferences and preference changes against stale attendance", async () => {
  const { client, send, put } = fixture();
  const view = call.readRollCall(client, op)!;
  await expect(
    call.sendReply(client, op, view, "Maybe", false, "Commander" as any),
  ).rejects.toThrow();
  await expect(
    call.sendReply(client, op, view, "Can't go", false, "Pilot"),
  ).rejects.toThrow();
  put(
    check,
    me,
    {
      membership: "$joined",
      schedule: "initial",
      rsvp: "Going",
      preference: "Medic",
    },
    me,
    "$new",
  );
  await expect(
    call.sendReply(client, op, view, "Going", false, "Engineer"),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
const offer = {
  model: "RSI Galaxy",
  callSign: "Atlas",
  seats: [{ role: "Medic", required: true }],
};
it("shares one explicit ship with a Going reply, preserves it on check-in and drops it on withdrawal", async () => {
  const { client, put, send } = fixture();
  const view = () => call.readRollCall(client, op)!;
  const initial = view();
  put(
    check,
    me,
    {
      membership: "$joined",
      schedule: "initial",
      rsvp: "Going",
      preference: "Scout",
    },
    me,
    "$yes",
  );
  await call.sendReply(client, op, view(), "Going", false, undefined, {
    ...offer,
    notes: "private",
    configs: [],
  } as typeof offer);
  expect(send.mock.calls[0][2]).toEqual({
    membership: "$joined",
    schedule: "initial",
    rsvp: "Going",
    preference: "Scout",
    roster: null,
    offer,
  });
  put(check, me, send.mock.calls[0][2], me, "$offered");
  const seen = view();
  expect(seen.rows.find((s) => s.id === me)?.offer).toEqual(offer);
  await call.sendReply(client, op, seen, "Going", true);
  await call.sendReply(client, op, seen, "Going", false, "Medic");
  await call.sendReply(client, op, seen, "Maybe", false);
  await call.sendReply(client, op, seen, "Going", false, undefined, null);
  expect(send.mock.calls.map((args) => args[2].offer)).toEqual([
    offer,
    offer,
    offer,
    undefined,
    undefined,
  ]);
  await expect(
    call.sendReply(client, op, initial, "Going", false, undefined, offer),
  ).rejects.toThrow();
  await expect(
    call.sendReply(client, op, seen, "Maybe", false, undefined, offer),
  ).rejects.toThrow();
});
it.each(["foreign", "stale", "malformed", "declined"])(
  "excludes %s offers without losing other attendance",
  (reason) => {
    const { client, put } = fixture();
    put(
      check,
      me,
      {
        membership: "$joined",
        schedule: reason === "stale" ? "$old" : "initial",
        rsvp: reason === "declined" ? "Can't go" : "Going",
        offer: reason === "malformed" ? { ...offer, seats: "oops" } : offer,
      },
      reason === "foreign" ? lead : me,
      "$ship",
    );
    const mine = call.readRollCall(client, op)!.rows.find((s) => s.id === me)!;
    expect(mine.offer).toBeUndefined();
    expect(mine.role).toBe("Pilot");
  },
);
