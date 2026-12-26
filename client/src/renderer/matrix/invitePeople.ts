import type { MatrixClient, Room } from "matrix-js-sdk";
export type Person = { userId: string; displayName: string };
export function playerName(id: string, name?: string) {
  const clean =
    typeof name === "string" ? name.trim().replace(/[\p{Cc}\p{Cf}]/gu, "") : "";
  return clean && clean !== id ? clean : id.slice(1).split(":")[0];
}
export function joinedPeople(room: Room): Person[] {
  return room.getJoinedMembers().map((m) => ({
    userId: m.userId,
    displayName: playerName(m.userId, m.name),
  }));
}
export function knownPeople(client: MatrixClient) {
  return client
    .getRooms()
    .filter((r) => r.getMyMembership() === "join")
    .flatMap(joinedPeople);
}
export function filterPeople(
  people: Person[],
  query: string,
  me: string | null,
) {
  const needle = query.trim().toLowerCase();
  const distinct = new Map<string, Person>();
  for (const row of people) {
    if (!row || typeof row.userId !== "string") continue;
    const { userId, displayName } = row;
    if (
      userId === me ||
      userId.length > 255 ||
      !/^@[^:\s\p{Cc}\p{Cf}]+:[^\s/\p{Cc}\p{Cf}]+$/u.test(userId) ||
      distinct.has(userId)
    )
      continue;
    const name = playerName(userId, displayName);
    if (
      name.toLowerCase().includes(needle) ||
      (needle.includes(":") ? userId : userId.split(":")[0])
        .toLowerCase()
        .includes(needle)
    )
      distinct.set(userId, { userId, displayName: name });
  }
  return [...distinct.values()].sort(
    (a, b) =>
      a.displayName.localeCompare(b.displayName) ||
      a.userId.localeCompare(b.userId),
  );
}
// Only a plain username may be expanded. Never retarget a supplied Matrix ID.
export function localAccount(client: MatrixClient, query: string) {
  const domain = client.getDomain(),
    text = query.trim();
  if (!domain || !text) return;
  const id = /^@?[a-zA-Z0-9._=+\-]+$/.test(text)
    ? `@${text.replace(/^@/, "").toLowerCase()}:${domain}`
    : text;
  const split = id.indexOf(":");
  return split > 1 &&
    id.length <= 255 &&
    id !== client.getUserId() &&
    /^@[a-z0-9._=+\-]+$/.test(id.slice(0, split)) &&
    id.slice(split + 1) === domain
    ? id
    : undefined;
}
