import { vi } from "vitest";
import { SyncState } from "matrix-js-sdk";
import { type setup, recipient } from "./loungeInviteFixture";

// Install after the invite fixture has synced all selected memberships.
export function joinedVoice(f: ReturnType<typeof setup>) {
  const { client, actor, net } = f;
  const crypto = { isEncryptionEnabledInRoom: vi.fn(async () => true) };
  const sent: string[] = [];
  const rooms = new Map([net.id, ...f.rooms].map(id => {
    const room = client.getRoom(id)!;
    const state = new Map<string, object>([
      ["m.room.create", id === net.id ? { type: "m.space" } : {}],
      ["m.room.history_visibility", { history_visibility: "shared" }],
      ["m.room.join_rules", { join_rule: "invite" }],
      ["m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" }],
      ["m.space.child", { via: ["hf.test"] }],
      id === net.id ? ["org.hailfreq.net.priority", { value: 50 }] :
        ["org.hailfreq.channel.type", { value: f.types.get(id) }],
    ]);
    const members = new Map([actor.id, recipient].map(userId => [userId, {
      userId, membership: room.getMember(userId)?.membership ?? "leave", powerLevel: userId === actor.id ? 100 : 0,
      events: { member: { getId: () => "$join" + id + userId } },
    }]));
    return [id, { ...room, state, members, membersLoaded: (): boolean => true,
      getMember: (user: string) => members.get(user), getJoinedMemberCount: () => members.size,
      getJoinedMembers: () => [...members.values()], getInvitedMemberCount: (): number => 0,
      getMembersWithMembership: () => [],
      currentState: { maySendStateEvent: () => true, maySendEvent: (): boolean => true,
        getStateEvents: (type: string) => state.has(type) ? { getContent: () => state.get(type) } : null },
    }];
  }));
  Object.assign(client, {
    getRoom: (id: string) => rooms.get(id), isLoggedIn: () => true, getAccessToken: () => "session",
    getSyncState: () => SyncState.Syncing, getSyncStateData: () => ({ catchingUp: false }),
    getCrypto: () => crypto, sendEvent: async (id: string, type: string) => { sent.push(`${id}/${type}`); },
  });
  return { crypto, rooms, sent };
}