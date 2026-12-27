import type { MatrixClient, Room } from "matrix-js-sdk";
import { Preset } from "matrix-js-sdk";
const marker = "org.hailfreq.organization";
export function organizationName(name: string) {
  const trimmed = name.trim();
  return trimmed && trimmed.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(name)
    ? trimmed
    : undefined;
}
export async function createOrganization(client: MatrixClient, name: string) {
  const clean = organizationName(name);
  if (!clean || !client.getUserId()) throw Error("Invalid organization");
  const result = await client.createRoom({
    preset: Preset.PrivateChat,
    name: clean,
    creation_content: { type: "m.space", "m.federate": false },
    // Private chat otherwise allows ordinary members to invite. Preserve event rules.
    power_level_content_override: { invite: 100 },
    invite: [],
    initial_state: [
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
    ],
  });
  return result.room_id;
}
// This manager only writes to dedicated private Spaces made by this identity.
// Existing externally managed Spaces can still be selected for fleet activation.
function managed(room: Room, owner: string) {
  const state = (type: string) =>
    room.currentState.getStateEvents(type as any, "");
  const tag = state(marker),
    mine = room.getMember(owner);
  return (
    room.isSpaceRoom() &&
    room.getMyMembership() === "join" &&
    mine?.membership === "join" &&
    mine.powerLevel >= 100 &&
    room.canInvite(owner) &&
    room.getCreator() === owner &&
    tag?.getSender() === owner &&
    tag.getContent().version === 1 &&
    !state("org.hailfreq.operation") &&
    state("m.room.create")?.getContent()["m.federate"] === false &&
    state("m.room.power_levels")?.getContent().invite === 100 &&
    state("m.room.encryption")?.getContent().algorithm ===
      "m.megolm.v1.aes-sha2" &&
    state("m.room.join_rules")?.getContent().join_rule === "invite" &&
    state("m.room.history_visibility")?.getContent().history_visibility ===
      "joined"
  );
}
export function managedOrganizations(client: MatrixClient) {
  const owner = client.getUserId();
  return owner ? client.getRooms().filter((room) => managed(room, owner)) : [];
}
export interface MemberReview {
  owner: string;
  organization: string;
  name: string;
  recipient: string;
}
export function reviewMember(
  client: MatrixClient,
  organization: string,
  recipient: string,
): MemberReview | undefined {
  const owner = client.getUserId(),
    domain = client.getDomain();
  const room = client.getRoom(organization);
  if (
    !room ||
    !owner ||
    !domain ||
    !managed(room, owner) ||
    recipient === owner ||
    recipient.length > 255
  )
    return;
  const split = recipient.indexOf(":");
  if (
    split < 2 ||
    !/^@[a-z0-9._=+\-]+$/u.test(recipient.slice(0, split)) ||
    recipient.slice(split + 1) !== domain
  )
    return;
  const membership = room.getMember(recipient)?.membership;
  if (membership !== undefined && membership !== "leave") return;
  return { owner, organization, name: room.name, recipient };
}
export async function inviteMember(client: MatrixClient, seen: MemberReview) {
  const live = reviewMember(client, seen.organization, seen.recipient);
  if (!live || live.owner !== seen.owner || live.name !== seen.name)
    throw Error("Organization changed");
  await client.invite(live.organization, live.recipient);
}
