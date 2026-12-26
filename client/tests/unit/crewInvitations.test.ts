import type { MatrixClient } from "matrix-js-sdk";
import { test, expect, vi } from "vitest";
import { crewReview, sendCrewInvites } from "@/renderer/matrix/crewInvitations";
const lead = "@lead:lab",
  pilot = "@pilot:lab",
  gunner = "@gunner:lab",
  op = "!op:lab",
  org = "!org:lab";
function fixture() {
  const people = new Map([
    [lead, "join"],
    [pilot, "join"],
    [gunner, "join"],
  ]);
  const seats = new Map([[lead, "join"]]);
  const state = { commanderId: lead, name: "Patrol", state: "planning" };
  const meta = {
    getSender: () => lead,
    getId: () => "$created",
    getContent: () => state,
  };
  const make = (roomId: string, members: Map<string, string>) => ({
    roomId,
    name: roomId === org ? "Group" : "Patrol",
    isSpaceRoom: () => true,
    canInvite: () => true,
    getCreator: () => lead,
    getMyMembership: () => "join",
    getMember: (id: string) =>
      members.has(id)
        ? { membership: members.get(id), powerLevel: id === lead ? 100 : 0 }
        : null,
    currentState: {
      getStateEvents: (type: string) => {
        if (type === "org.hailfreq.operation")
          return roomId === op ? meta : null;
        const content: Record<string, object> = {
          "org.hailfreq.organization": { version: 1 },
          "m.room.encryption": { algorithm: "m.megolm.v1.aes-sha2" },
          "m.room.create": { "m.federate": false },
          "m.room.power_levels": { invite: 100 },
          "m.room.history_visibility": { history_visibility: "joined" },
          "m.room.join_rules": { join_rule: "invite" },
        };
        return {
          getContent: () => content[type] ?? {},
          getSender: () => lead,
          getId: () => "$start",
        };
      },
    },
  });
  const group = make(org, people),
    operation = make(op, seats),
    invite = vi.fn(),
    sendStateEvent = vi.fn();
  const raw = {
    getRoom: (id: string) =>
      id === org ? group : id === op ? operation : null,
    getRooms: () => [operation, group],
    getUserId: () => lead,
    invite,
    sendStateEvent,
  };
  const client = raw as unknown as MatrixClient;
  const review = (ids = [pilot, gunner], source = org) =>
    crewReview(client, op, source, ids);
  return {
    client,
    people,
    seats,
    state,
    meta,
    operation,
    group,
    raw,
    invite,
    sendStateEvent,
    review,
  };
}
test.each(["planning", "active"])(
  "%s: invites go only to the operation, never overwrite the voice roster",
  async (state) => {
    const f = fixture();
    f.state.state = state;
    const plan = f.review()!;
    expect(plan).toMatchObject({
      operation: op,
      name: "Patrol",
      organization: org,
      recipients: [pilot, gunner],
    });
    expect(f.invite).not.toHaveBeenCalled();
    expect(await sendCrewInvites(f.client, plan)).toEqual({
      sent: [pilot, gunner],
      failed: [],
    });
    expect(f.invite.mock.calls).toEqual([
      [op, pilot],
      [op, gunner],
    ]);
    expect(f.sendStateEvent).not.toHaveBeenCalled();
  },
);
test.each(["invite", "join", "ban", "knock"])(
  "skip ineligible operation member %s",
  (status) => {
    const f = fixture();
    f.seats.set(pilot, status);
    expect(f.review()).toBeUndefined();
  },
);
test.each(
  [[], [pilot, pilot], [lead], ["@a\u202e:lab"], ["not-an-id"]].map((ids) => ({
    ids,
  })),
)("reject bad selection %#", ({ ids }) => {
  expect(fixture().review(ids, "")).toBeUndefined();
});
test.each([
  "left",
  "invited",
  "power",
  "closed",
  "forged",
  "changed",
  "renamed",
  "other account",
  "lost access",
  "wrong group",
])("stale %s cancels before first write", async (why) => {
  const f = fixture();
  const seen = f.review()!;
  if (why === "left") f.people.delete(gunner);
  if (why === "invited") f.people.set(gunner, "invite");
  if (why === "power") f.operation.canInvite = () => false;
  if (why === "closed") f.state.state = "completed";
  if (why === "forged") f.meta.getSender = () => pilot;
  if (why === "changed") f.meta.getId = () => "$different";
  if (why === "renamed") f.state.name = "Other";
  if (why === "other account") f.raw.getUserId = () => pilot;
  if (why === "lost access") f.operation.getMyMembership = () => "leave";
  if (why === "wrong group") f.group.getCreator = () => gunner;
  expect((await sendCrewInvites(f.client, seen)).failed).toEqual([
    pilot,
    gunner,
  ]);
  expect(f.invite).not.toHaveBeenCalled();
});
test("recheck each remaining member after an await", async () => {
  const f = fixture();
  f.invite.mockImplementationOnce(async () => {
    f.people.delete(gunner);
  });
  expect(await sendCrewInvites(f.client, f.review()!)).toEqual({
    sent: [pilot],
    failed: [gunner],
  });
  expect(f.invite.mock.calls).toEqual([[op, pilot]]);
});
test("directory alternative reports partial delivery without raw errors", async () => {
  const f = fixture();
  f.people.clear();
  f.invite.mockRejectedValueOnce(Error("private"));
  expect(
    await sendCrewInvites(f.client, f.review([pilot, gunner], "")!),
  ).toEqual({ sent: [gunner], failed: [pilot] });
});
