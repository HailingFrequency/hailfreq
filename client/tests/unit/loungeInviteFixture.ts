import { vi } from "vitest";
import { EventEmitter } from "node:events";
import { inviteToLounge } from "../../src/renderer/matrix/loungeSetup";
import { RoomStateEvent, type MatrixClient } from "matrix-js-sdk";
import type { HierarchyNode } from "../../src/renderer/matrix/hierarchyTypes";

export const recipient = "@pilot:hf.test";
export function setup() {
  const types = new Map(Object.entries({
    "!text": "text", "!main": "voice", "!second": "voice-room",
  }));
  const net: HierarchyNode = {
    id: "!net", type: "net", name: "General",
    children: [...types].map(([id, value]) => ({
      id, type: value === "text" ? "text" : "voice", netId: "!net",
      name: id === "!text" ? "general" : id, children: [],
      voiceRoomId: value === "voice-room" ? id : undefined,
    })),
  };
  const membership = new Map<string, string>();
  const eventIds = new Map<string, string>();
  const events = new EventEmitter();
  function setMember(room: string, state: string, eventId: string) {
    membership.set(room, state);
    eventIds.set(room, eventId);
  }
  function sync(room: string, state: string, eventId: string) {
    setMember(room, state, eventId);
    events.emit(RoomStateEvent.Members, { getId: () => eventId }, { roomId: room },
      { roomId: room, userId: recipient, membership: state });
  }
  const blocked = new Set<string>();
  const invite = vi.fn(async (_id: string, _who: string) => ({}));
  const actor = { id: "@me:hf.test", device: "one" };
  const client = {
    on: events.on.bind(events), off: events.off.bind(events),
    invite, getUserId: () => actor.id, getSafeUserId: () => actor.id,
    getDeviceId: () => actor.device, getDomain: () => "hf.test",
    getHomeserverUrl: () => "https://hf.test",
    getRoom: (id: string) => ({
      roomId: id, name: id === "!net" ? "General" : id === "!text" ? "general" : id,
      getMyMembership: () => "join", canInvite: () => !blocked.has(id),
      getMember: (user: string) => user === actor.id ? { membership: "join", powerLevel: 100 } :
        membership.has(id) ? {
          membership: membership.get(id), events: { member: { getId: () => eventIds.get(id) } },
        } : null,
      currentState: {
        maySendStateEvent: () => true,
        getStateEvents: (type: string) => ({ getContent: () => ({
          "m.space.child": { via: ["hf.test"] },
          "m.room.join_rules": { join_rule: "invite" },
          "m.room.encryption": { algorithm: "m.megolm.v1.aes-sha2" },
          "org.hailfreq.channel.type": { value: types.get(id) },
          "org.hailfreq.net.priority": { value: 50 },
        })[type] }),
      },
    }),
  } as unknown as MatrixClient;
  const rooms = net.children.map(c => c.id);
  const progress = vi.fn();
  const controller = new AbortController();
  const send = () => inviteToLounge(client, net, recipient, rooms, {
    progress, signal: controller.signal,
  });
  const calls = () => invite.mock.calls.map(([room]) => room);
  const listeners = () => events.listenerCount(RoomStateEvent.Members);
  return {
    actor, invite, calls, send, progress, membership, setMember, sync, listeners,
    controller, blocked, types, client, net, rooms,
  };
}
