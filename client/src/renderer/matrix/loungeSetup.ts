import { localAccount } from "./invitePeople";
import type { HierarchyNode } from "./hierarchyTypes";
import { getChannelType } from "./channels";
import { NET_PRIORITY_EVENT } from "./nets";
import type { MatrixClient } from "matrix-js-sdk";
import { generateSframeKey, uploadSframeKey } from "../voice/sframeKeys";

export function canAddChannel(client: MatrixClient, id: string) {
  const room = client.getRoom(id);
  return (
    room?.getMyMembership() === "join" &&
    room.currentState.maySendStateEvent("m.space.child", client.getSafeUserId())
  );
}

// The createRoom response can precede both room sync and crypto initialization.
export async function prepareVoice(
  client: MatrixClient,
  id: string,
  timeout = 10000,
) {
  const until = Date.now() + timeout;
  do {
    const room = client.getRoom(id);
    if (
      room?.getMyMembership() === "join" &&
      room.currentState.getStateEvents("m.room.encryption", "")?.getContent()
        .algorithm === "m.megolm.v1.aes-sha2" &&
      (await client.getCrypto()?.isEncryptionEnabledInRoom(id))
    ) {
      await uploadSframeKey(client, id, generateSframeKey());
      return;
    }
    if (Date.now() >= until) break;
    await new Promise((resolve) => setTimeout(resolve, 120));
  } while (Date.now() < until);
  throw new Error("Room encryption is still syncing.");
}
// Only direct, joined, private channels from the displayed net can be shared.
function target(client: MatrixClient, net: HierarchyNode, id: string) {
  const parent = client.getRoom(net.id),
    room = client.getRoom(id);
  if (
    !parent ||
    parent.name !== net.name ||
    !room ||
    !canAddChannel(client, net.id) ||
    !parent.currentState.getStateEvents(NET_PRIORITY_EVENT, "") ||
    room.getMyMembership() !== "join" ||
    !room.canInvite(client.getSafeUserId()) ||
    room.currentState.getStateEvents("m.room.join_rules", "")?.getContent()
      .join_rule !== "invite" ||
    room.currentState.getStateEvents("m.room.encryption", "")?.getContent()
      .algorithm !== "m.megolm.v1.aes-sha2"
  )
    throw Error("Check room access");
  if (id !== net.id) {
    const via = parent.currentState
      .getStateEvents("m.space.child", id)
      ?.getContent().via;
    const child = net.children.find((c) => c.id === id);
    if (
      !Array.isArray(via) ||
      !via.length ||
      !child ||
      child.netId !== net.id ||
      room.name !== child.name ||
      getChannelType(room) !== child.type
    )
      throw Error("Channel changed");
  }
  return room;
}
export async function inviteToLounge(
  client: MatrixClient,
  net: HierarchyNode,
  recipient: string,
  channels: string[],
) {
  if (localAccount(client, recipient) !== recipient)
    throw Error("Select a different local account");
  const ids = [...new Set([net.id, ...channels])];
  function check(id: string) {
    const membership = target(client, net, id).getMember(recipient)?.membership;
    if (membership === "ban") throw Error("Member not eligible");
    return membership === "invite" || membership === "join";
  }
  ids.forEach(check);
  for (const id of ids) {
    if (id !== net.id) check(net.id);
    if (!check(id)) await client.invite(id, recipient);
  }
}
export function voiceAccessTargets(
  client: MatrixClient,
  net: HierarchyNode,
  recipient: string,
  channels: string[],
) {
  if (localAccount(client, recipient) !== recipient)
    throw Error("Check recipient");
  const voices = [net.id];
  for (const id of [net.id, ...channels]) {
    const room = target(client, net, id);
    if (room.getMember(recipient)?.membership !== "join")
      throw Error("Membership not confirmed");
    if (net.children.some((c) => c.id === id && c.voiceRoomId === id))
      voices.push(id);
  }
  for (const id of voices)
    if (
      (client.getRoom(id)?.getMember(client.getSafeUserId())?.powerLevel ?? 0) <
      50
    )
      throw Error("Only a voice manager can refresh keys");
  return voices;
}
