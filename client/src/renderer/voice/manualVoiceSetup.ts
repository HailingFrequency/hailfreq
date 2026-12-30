import { SyncState, type MatrixClient, type Room } from "matrix-js-sdk";
import { CHANNEL_TYPE_EVENT, INDEPENDENT_VOICE } from "../matrix/channels";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import { localAccount } from "../matrix/invitePeople";
import type { LoungeLayout } from "../matrix/layoutTypes";
import { inviteIdentity, prepareVoice, voiceAccessTargets } from "../matrix/loungeSetup";
import { NET_PRIORITY_EVENT, SHIP_TYPE_EVENT } from "../matrix/nets";
import { registration } from "../matrix/registration";
import { KEY_AUTHORITY_PL } from "./sframeKeys";

export type ManualVoiceAccess = {
  layout?: LoungeLayout;
  idleForVoiceSetup: () => boolean;
  /** Positive native-server evidence, never a failed registration probe. */
  legacyVoiceVerified?: () => boolean;
};

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Cannot verify voice access.");
}

function join(room: Room, user: string) {
  const member = room.getMember(user);
  const event = member?.events.member;
  const id = event?.getId();
  check(member?.membership === "join" && !event?.status && id?.startsWith("$"));
  return id;
}

const excluded = ["m.room.tombstone", SHIP_TYPE_EVENT, "org.hailfreq.operation",
  "org.hailfreq.organization", "org.hailfreq.roster", "org.hailfreq.lead.room"];

// Megolm encrypts for the room, not just the person selected in the dialog.
function audience(client: MatrixClient, room: Room, parent: Room, actor: string, recipient: string, native: boolean) {
  const state = (type: string) => room.currentState.getStateEvents(type, "")?.getContent();
  const create = state("m.room.create"), priority = state(NET_PRIORITY_EVENT), channel = state(CHANNEL_TYPE_EVENT);
  check(create && !Object.hasOwn(create, "org.hailfreq.direct") && !excluded.some(state) &&
    (state("org.hailfreq.net.broadcast")?.value ?? false) === false &&
    (room.getMember(actor)?.powerLevel ?? 0) >= KEY_AUTHORITY_PL &&
    room.currentState.maySendEvent("m.room.encrypted", actor));
  check(room === parent ? create.type === "m.space" && !channel && priority && Number.isInteger(priority.value) &&
    priority.value >= 0 && priority.value <= 100 : !create.type && !priority && channel?.value === INDEPENDENT_VOICE);
  const history = state("m.room.history_visibility")?.history_visibility;
  // Native private_chat uses shared history; the SDK also targets invitees there.
  check(history === "joined" || (native && history === "shared" && room.getInvitedMemberCount() === 0 &&
    room.getMembersWithMembership("invite").length === 0));
  const members = room.getJoinedMembers().map(m => m.userId).sort();
  check(room.membersLoaded() && members.length === room.getJoinedMemberCount() &&
    new Set(members).size === members.length && members.includes(actor) && members.includes(recipient));
  return members.map(user => {
    check(user === actor || localAccount(client, user) === user);
    return { user, event: join(room, user), parentEvent: join(parent, user) };
  });
}

function checkLayout(layout: LoungeLayout | undefined, actor: string, net: HierarchyNode,
  ids: string[], revision: number) {
  check(layout?.actor === actor && layout.owner && layout.enrolled !== false &&
    layout.revision === revision && layout.channelAccess && !layout.withheld?.includes(net.id));
  const parent = layout.categories.find(c => c.id === net.id);
  check(parent && parent.name === net.name);
  for (const id of ids) {
    check(!layout.channelAccess.archived.includes(id));
    if (id !== net.id) check(parent.channels.some(c => c.id === id && c.kind === "voice" &&
      c.name === net.children.find(node => node.id === id)?.name));
  }
}

export async function finishVoiceSetup(client: MatrixClient, net: HierarchyNode, recipient: string,
  channels: string[], identity: string, signal: AbortSignal, access: () => ManualVoiceAccess) {
  const actor = client.getSafeUserId(), crypto = client.getCrypto(), token = client.getAccessToken();
  const server = { url: client.getHomeserverUrl(), token: () => client.getAccessToken() };
  const revision = access().layout?.revision;
  const deadline = Date.now() + 30_000;
  const ids = voiceAccessTargets(client, net, recipient, channels);
  function current() {
    signal.throwIfAborted();
    const live = access(), sync = client.getSyncStateData();
    check(Date.now() <= deadline && live.idleForVoiceSetup() && inviteIdentity(client) === identity && client.isLoggedIn() &&
      client.getUserId() === actor && client.getSafeUserId() === actor && token && client.getAccessToken() === token &&
      crypto && client.getCrypto() === crypto && client.getSyncState() === SyncState.Syncing &&
      sync?.catchingUp === false && !sync.fromCache);
    if (revision === undefined) check(!live.layout && live.legacyVoiceVerified?.());
    else checkLayout(live.layout, actor, net, ids, revision);
  }
  function review() {
    current();
    check(JSON.stringify(ids) === JSON.stringify(voiceAccessTargets(client, net, recipient, channels)));
    const parent = client.getRoom(net.id)!;
    const selected = channels.map(id => {
      const via = parent.currentState.getStateEvents("m.space.child", id)?.getContent().via;
      check(Array.isArray(via) && via.includes(client.getDomain()));
      return [id, join(client.getRoom(id)!, recipient)];
    });
    const calls = ids.map(id => ({ id,
      members: audience(client, client.getRoom(id)!, parent, actor, recipient, revision === undefined) }));
    return { calls, selected };
  }
  const reviewed = review();
  const snapshot = JSON.stringify(reviewed);
  const allowed = () => JSON.stringify(review()) === snapshot;
  let policyRevision: number | undefined;
  if (revision !== undefined) {
    // Preflight the entire selection before the first write. Every child
    // listener must also have passed the separate parent ACL inspection.
    const roles = await registration(server, { action: "roleState" }, signal);
    check(roles.actor === actor && roles.owner && roles.ownership?.owner === actor &&
      roles.initialized && roles.enrolled !== false && roles.revision >= revision);
    policyRevision = roles.revision;
    const enrolled = new Map(roles.members.map(m => [m.account, m.owner]));
    const parentListeners = new Set<string>();
    for (const { id: roomId, members } of reviewed.calls) {
      for (const { user: subject } of members) {
        current();
        check(enrolled.get(subject) === (subject === actor));
        if (roomId !== net.id) check(parentListeners.has(subject));
        const { rights } = await registration(server, { action: "layoutInspect", roomId, subject }, signal);
        check(rights.view && rights.listen && rights.connect);
        if (roomId === net.id) parentListeners.add(subject);
      }
    }
  }
  const expected = policyRevision;
  const confirmPolicy = expected === undefined ? undefined : async () => {
    const latest = await registration(server, { action: "layoutState" }, signal);
    checkLayout(latest, actor, net, ids, expected);
    return true;
  };
  for (const call of reviewed.calls) {
    check(allowed());
    await prepareVoice(client, call.id, 0, allowed, confirmPolicy);
  }
}
