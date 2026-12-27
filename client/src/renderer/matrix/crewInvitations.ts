import type { MatrixClient, Room } from "matrix-js-sdk";
import { OPERATION_EVENT } from "./operations";
import { managedOrganizations } from "./fleetOrganizations";

export function crewTarget(client: MatrixClient, operation: string) {
  const room = client.getRoom(operation),
    owner = client.getUserId();
  if (
    !owner ||
    !room ||
    !room.isSpaceRoom() ||
    room.getMyMembership() !== "join" ||
    !room.canInvite(owner)
  )
    return;
  const meta = room.currentState.getStateEvents(OPERATION_EVENT as any, "");
  const data = meta?.getContent(),
    event = meta?.getId();
  if (
    !data ||
    !event ||
    meta?.getSender() !== owner ||
    data.commanderId !== owner ||
    typeof data.name !== "string" ||
    !["planning", "active"].includes(data.state)
  )
    return;
  return { room, owner, name: data.name as string, event };
}
export function crewStatus(room: Room, id: string) {
  const status = room.getMember(id)?.membership;
  if (status === "join") return "Joined";
  if (status === "invite") return "Invited";
  if (
    (status !== undefined && status !== "leave") ||
    id.length > 255 ||
    !/^@[^:\s\p{Cc}\p{Cf}]+:[^\s/\p{Cc}\p{Cf}]+$/u.test(id)
  )
    return "Unavailable";
  return "";
}
export function crewReview(
  client: MatrixClient,
  operation: string,
  organization: string,
  recipients: string[],
) {
  const target = crewTarget(client, operation);
  if (
    !target ||
    !recipients.length ||
    new Set(recipients).size !== recipients.length
  )
    return;
  const { room, name, event, owner } = target;
  const source = organization
    ? managedOrganizations(client).find((r) => r.roomId === organization)
    : undefined;
  if (organization && !source) return;
  if (
    recipients.some(
      (id) =>
        id === owner ||
        crewStatus(room, id) ||
        (source && source.getMember(id)?.membership !== "join"),
    )
  )
    return;
  return {
    operation,
    name,
    owner,
    event,
    organization,
    sourceName: source?.name,
    recipients: [...recipients],
  };
}
export type CrewReview = NonNullable<ReturnType<typeof crewReview>>;
export function stillCurrent(
  client: MatrixClient,
  plan: CrewReview,
  ids = plan.recipients,
) {
  const now = crewReview(client, plan.operation, plan.organization, ids);
  return (
    !!now &&
    now.event === plan.event &&
    now.owner === plan.owner &&
    now.name === plan.name &&
    now.sourceName === plan.sourceName
  );
}
// Invitations are membership events. Never write a pending seat to the live
// roster: the roster event ID participates in radio authorization and check-in.
export async function sendCrewInvites(client: MatrixClient, plan: CrewReview) {
  const sent: string[] = [],
    failed: string[] = [];
  if (!stillCurrent(client, plan))
    return { sent, failed: [...plan.recipients] };
  for (const id of plan.recipients) {
    if (!stillCurrent(client, plan, [id])) {
      failed.push(id);
      continue;
    }
    try {
      await client.invite(plan.operation, id);
      sent.push(id);
    } catch {
      failed.push(id);
    }
  }
  return { sent, failed };
}
