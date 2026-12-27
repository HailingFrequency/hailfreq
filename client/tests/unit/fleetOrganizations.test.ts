import { test, expect, vi } from "vitest";
import type { MatrixClient } from "matrix-js-sdk";
import * as fleet from "@/renderer/matrix/fleetOrganizations";
const me = "@lead:lab",
  member = "@pilot:lab",
  id = "!org:lab",
  marker = "org.hailfreq.organization";
function scenario() {
  const events = new Map();
  const put = (
    type: string,
    content: object,
    author = me,
    eventId = "$start",
  ) =>
    events.set(type, {
      getSender: () => author,
      getContent: () => content,
      getId: () => eventId,
    });
  put(marker, { version: 1 });
  put("m.room.power_levels", { invite: 100 });
  put("m.room.create", { type: "m.space", "m.federate": false });
  put("m.room.join_rules", { join_rule: "invite" });
  put("m.room.history_visibility", { history_visibility: "joined" });
  put("m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" });
  const memberships = new Map([[me, "join"]]);
  const room = {
    roomId: id,
    name: "Flight",
    getMyMembership: () => "join",
    getCreator: () => me,
    isSpaceRoom: () => true,
    canInvite: () => true,
    getMember: (userId: string) =>
      memberships.has(userId)
        ? {
            userId,
            membership: memberships.get(userId),
            powerLevel: userId === me ? 100 : 0,
          }
        : null,
    currentState: { getStateEvents: (type: string) => events.get(type) },
  };
  const invite = vi.fn(),
    createRoom = vi.fn().mockResolvedValue({ room_id: id });
  const raw = {
    getRooms: () => [room],
    getRoom: (key: string) => (key === id ? room : null),
    getUserId: () => me,
    getDomain: () => "lab",
    createRoom,
    invite,
  };
  return {
    client: raw as unknown as MatrixClient,
    room,
    put,
    raw,
    memberships,
    invite,
    createRoom,
  };
}
test("create a separate local invite-only organization without adding anyone", async () => {
  const { client, invite, createRoom } = scenario();
  await expect(fleet.createOrganization(client, "  Test Org  ")).resolves.toBe(
    id,
  );
  expect(createRoom).toHaveBeenCalledWith(
    expect.objectContaining({
      preset: "private_chat",
      power_level_content_override: { invite: 100 },
      name: "Test Org",
      creation_content: { type: "m.space", "m.federate": false },
      invite: [],
      initial_state: expect.arrayContaining([
        { type: marker, state_key: "", content: { version: 1 } },
        {
          type: "m.room.encryption",
          state_key: "",
          content: { algorithm: "m.megolm.v1.aes-sha2" },
        },
        {
          type: "m.room.history_visibility",
          state_key: "",
          content: { history_visibility: "joined" },
        },
      ]),
    }),
  );
  expect(invite).not.toHaveBeenCalled();
});
test.each([" ", "x".repeat(81), "Flight\nOne", "R\u202eT"])(
  "reject invalid name %# before creating a space",
  async (name) => {
    const { client, createRoom } = scenario();
    await expect(fleet.createOrganization(client, name)).rejects.toThrow();
    expect(createRoom).not.toHaveBeenCalled();
  },
);
test("review exact recipient, then invite into only the reviewed organization", async () => {
  const { client, invite } = scenario();
  expect(fleet.managedOrganizations(client).map((r) => r.roomId)).toEqual([id]);
  const review = fleet.reviewMember(client, id, member)!;
  expect(review).toMatchObject({
    organization: id,
    recipient: member,
    owner: me,
  });
  expect(invite).not.toHaveBeenCalled();
  await fleet.inviteMember(client, review);
  expect(invite.mock.calls).toEqual([[id, member]]);
});
test.each([
  "pilot",
  "@pilot:other",
  " @pilot:lab",
  "@pilot:lab ",
  "@pilot:lab/path",
  "@a:b:lab",
  "@a\u202eb:lab",
  me,
  "@pilot:lab\n",
  "@pilot:lab?foo",
  "@pilot#ok:lab",
  "@pilot%2froom:lab",
])("reject unreviewable recipient %#", (recipient) => {
  const { client } = scenario();
  expect(fleet.reviewMember(client, id, recipient)).toBeUndefined();
});
test.each([
  "invite",
  "join",
  "ban",
  "knock",
  "leave",
  "power",
  "owner",
  "switched",
  "policy",
  "open invites",
  "space",
  "marker",
  "inviter",
  "changed",
  "public",
  "history",
  "unmarked",
  "operation",
  "encrypted",
  "federated",
])("cancel stale reviews: %s", async (why) => {
  const { client, invite, room, raw, memberships, put } = scenario();
  const seen = fleet.reviewMember(client, id, member)!;
  if (["invite", "join", "ban", "knock"].includes(why))
    memberships.set(member, why);
  if (why === "leave") room.getMyMembership = () => "leave";
  if (why === "power")
    room.getMember = () => ({ powerLevel: 50, membership: "join", userId: me });
  if (why === "owner") room.getCreator = () => member;
  if (why === "switched") raw.getUserId = () => member;
  if (why === "policy") room.canInvite = () => false;
  if (why === "open invites") put("m.room.power_levels", { invite: 0 });
  if (why === "space") room.isSpaceRoom = () => false;
  if (why === "marker") put(marker, { version: 1 }, member);
  if (why === "inviter") memberships.set(me, "leave");
  if (why === "changed") room.name = "Another";
  if (why === "public") put("m.room.join_rules", { join_rule: "public" });
  if (why === "history")
    put("m.room.history_visibility", { history_visibility: "shared" });
  if (why === "unmarked") put(marker, {});
  if (why === "operation") put("org.hailfreq.operation", { commanderId: me });
  if (why === "encrypted") put("m.room.encryption", {});
  if (why === "federated") put("m.room.create", { type: "m.space" });
  await expect(fleet.inviteMember(client, seen)).rejects.toThrow();
  expect(invite).not.toHaveBeenCalled();
});
