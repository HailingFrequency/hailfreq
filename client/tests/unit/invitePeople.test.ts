import { test, expect } from "vitest";
import type { MatrixClient } from "matrix-js-sdk";
import * as invites from "../../src/renderer/matrix/invitePeople";
const person = (userId: string, name = userId) => ({ userId, name });
const vec = person("@v17:demo", "Vector"),
  second = person("@other:demo", "Vector"),
  rook = person("@rook:demo"),
  rock = person("@rock:demo", "Rock");
const room = (joined: boolean, ...members: ReturnType<typeof person>[]) => ({
  getMyMembership: () => (joined ? "join" : "leave"),
  getJoinedMembers: () => members,
});
const client = {
  getUserId: () => rock.userId,
  getDomain: () => "demo",
  getRooms: () => [
    room(true, rock, vec, rook),
    room(true, second, vec),
    room(false, person("@former:demo")),
  ],
} as unknown as MatrixClient;
test("show joined contacts without typing, keep namesakes distinct and filter by partial name", () => {
  const people = invites.knownPeople(client);
  expect(
    invites.filterPeople(people, "", rock.userId).map((p) => p.displayName),
  ).toEqual(["rook", "Vector", "Vector"]);
  expect(
    invites
      .filterPeople(people, " VeC ", rock.userId)
      .map((p) => p.userId)
      .sort(),
  ).toEqual([second.userId, vec.userId]);
});
test("select a local username without entering server syntax; never reinterpret an explicit foreign ID", () => {
  expect(invites.localAccount(client, " Vector ")).toBe("@vector:demo");
  expect(invites.localAccount(client, "@vector:demo")).toBe("@vector:demo");
  for (const bad of [
    "@vector:elsewhere",
    "@vector:DEMO",
    "V ector",
    "@rock:demo",
    "Rock",
    "vector:elsewhere",
    "@vector/demo",
    "v\u202eec",
    "a".repeat(255),
  ])
    expect(invites.localAccount(client, bad)).toBeUndefined();
});
test("filter by name rather than matching everyone's server, but keep full ID lookup", () => {
  const people = invites.knownPeople(client);
  expect(invites.filterPeople(people, "demo", rock.userId)).toEqual([]);
  expect(
    invites.filterPeople(people, "@v17:demo", rock.userId).map((p) => p.userId),
  ).toEqual([vec.userId]);
});
test("skip malformed search rows and invalid or misleading IDs", () => {
  const invalid = [
    null,
    { userId: 42 },
    { userId: "@s\u202E:demo" },
    { userId: "no domain" },
  ] as unknown as invites.Person[];
  expect(invites.filterPeople(invalid, "", rock.userId)).toEqual([]);
});
