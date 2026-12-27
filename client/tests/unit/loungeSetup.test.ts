import { describe, expect, it, vi } from "vitest";
import { createNet } from "../../src/renderer/matrix/nets";
import {
  createVoiceChannel,
  CHANNEL_TYPE_EVENT,
} from "../../src/renderer/matrix/channels";

function fixture() {
  let i = 0;
  return {
    createRoom: vi.fn(async (_opts: any) => ({ room_id: `!room${++i}` })),
    sendStateEvent: vi.fn(async (..._args: any[]) => ({ event_id: "$link" })),
    getDomain: () => "hf.test",
  };
}
const props = { name: "General", priority: 50, color: "#22d3ee" };
describe("Lounge starter", () => {
  it("marks extra voice rooms as independent, never as another label for the parent call", async () => {
    const c = fixture();
    await createVoiceChannel(c as any, "!net", "Briefing room", true);
    expect(
      c.createRoom.mock.calls[0][0].initial_state.find(
        (s: any) => s.type === CHANNEL_TYPE_EVENT,
      ).content,
    ).toEqual({ value: "voice-room" });
  });
  it("does not silently reuse a claimed General alias", async () => {
    const c = fixture();
    c.createRoom.mockRejectedValueOnce({ errcode: "M_ROOM_IN_USE" });
    await expect(
      createNet(c as any, props, { starter: true }),
    ).rejects.toMatchObject({ errcode: "M_ROOM_IN_USE" });
    expect(c.createRoom).toHaveBeenCalledTimes(1);
  });
  it("reserves General once on this server, creates both private encrypted channels and links even v12 rooms", async () => {
    const c = fixture();
    const result = await createNet(c as any, props, { starter: true });
    const requests = c.createRoom.mock.calls.map(([request]) => request);
    expect(requests[0].room_alias_name).toBe("hailfreq-general");
    expect(requests.map((r) => r.name)).toEqual([
      "General",
      "general",
      "General Voice",
    ]);
    for (const r of requests) {
      expect(r.preset).toBe("private_chat");
      expect(r.power_level_content_override?.invite).toBe(50);
      expect(
        r.initial_state.some((s: any) => s.type === "m.room.encryption"),
      ).toBe(true);
    }
    expect(
      requests
        .slice(1)
        .map(
          (r) =>
            r.initial_state.find((s: any) => s.type === CHANNEL_TYPE_EVENT)
              .content.value,
        ),
    ).toEqual(["text", "voice"]);
    expect(c.sendStateEvent.mock.calls.map((x) => x.slice(0, 4))).toEqual([
      ["!room1", "m.space.child", { via: ["hf.test"] }, "!room2"],
      ["!room1", "m.space.child", { via: ["hf.test"] }, "!room3"],
    ]);
    expect(result).toBe("!room1");
  });
});
import { buildNetNode } from "../../src/renderer/matrix/hierarchyBuilder";
it("addresses new voice channels independently while keeping old voice on its original net", async () => {
  const net = {
    roomId: "!parent",
    name: "Alpha",
    currentState: { getStateEvents: () => null },
  };
  function v(id: string, own: boolean, joined = true) {
    return {
      roomId: id,
      name: id,
      getMyMembership: () => (joined ? "join" : "invite"),
      currentState: {
        getStateEvents: (type: string) =>
          type === CHANNEL_TYPE_EVENT
            ? { getContent: () => ({ value: own ? "voice-room" : "voice" }) }
            : null,
      },
    };
  }
  const rooms = [
    v("!base", false),
    v("!second", true),
    v("!invite", true, false),
  ];
  const client = {
    getRoomHierarchy: async () => ({
      rooms: rooms.map((r) => ({ room_id: r.roomId })),
    }),
    getRoom: (id: string) => rooms.find((r) => r.roomId === id),
  };
  const node = await buildNetNode(client as any, net as any);
  expect(node.children.map((c) => [c.id, c.voiceRoomId ?? c.netId])).toEqual([
    ["!base", "!parent"],
    ["!second", "!second"],
  ]);
});
import {
  prepareVoice,
  canAddChannel,
} from "../../src/renderer/matrix/loungeSetup";
it("will not send a key until the new room is joined and encryption is on", async () => {
  const sendEvent = vi.fn();
  const c = {
    getRoom: () => ({
      getMyMembership: () => "join",
      currentState: {
        getStateEvents: () => ({
          getContent: () => ({ algorithm: "m.megolm.v1.aes-sha2" }),
        }),
      },
    }),
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => false }),
    sendEvent,
  };
  await expect(prepareVoice(c as any, "!new", 0)).rejects.toThrow();
  expect(sendEvent).not.toHaveBeenCalled();
  c.getCrypto = () => ({ isEncryptionEnabledInRoom: async () => true });
  await prepareVoice(c as any, "!new");
  expect(sendEvent).toHaveBeenCalledWith(
    "!new",
    "org.hailfreq.net.sframe-key",
    expect.any(Object),
  );
});
it("uses joined room permissions for channel creation, not server admin status", () => {
  const c = {
    getSafeUserId: () => "@a:h",
    getRoom: () => ({
      getMyMembership: () => "join",
      currentState: { maySendStateEvent: () => true },
    }),
  };
  expect(canAddChannel(c as any, "!net")).toBe(true);
  c.getRoom = () => ({
    getMyMembership: () => "invite",
    currentState: { maySendStateEvent: () => true },
  });
  expect(canAddChannel(c as any, "!net")).toBe(false);
});
import { inviteToLounge } from "../../src/renderer/matrix/loungeSetup";
function inviteSetup() {
  const links = new Set(["!text", "!voice"]);
  const priv = (id: string) => ({
    roomId: id,
    name: id,
    getMyMembership: () => "join",
    getMember: () => null,
    canInvite: () => true,
    currentState: {
      maySendStateEvent: () => true,
      mayInvite: () => true,
      getStateEvents: (type: string, key: string) => ({
        getContent: () =>
          ({
            "m.space.child": links.has(key) ? { via: ["hf.test"] } : {},
            "m.room.join_rules": { join_rule: "invite" },
            "m.room.encryption": { algorithm: "m.megolm.v1.aes-sha2" },
            "org.hailfreq.channel.type": {
              value: id === "!text" ? "text" : "voice",
            },
            "org.hailfreq.net.priority": { value: 50 },
          })[type],
      }),
    },
  });
  const client = {
    invite: vi.fn(async (_id: string, _user: string) => {}),
    getRoom: priv,
    getSafeUserId: () => "@me:hf.test",
    getUserId: () => "@me:hf.test",
    getDomain: () => "hf.test",
  };
  const net = {
    id: "!net",
    type: "net",
    name: "!net",
    children: [
      { id: "!text", type: "text", name: "!text", netId: "!net", children: [] },
      {
        id: "!voice",
        type: "voice",
        name: "!voice",
        netId: "!net",
        children: [],
      },
    ],
  };
  return { links, client, net };
}
it("invites one local account to only the reviewed net and channels", async () => {
  const { client, net } = inviteSetup();
  await inviteToLounge(client as any, net as any, "@other:hf.test", ["!text"]);
  expect(client.invite.mock.calls).toEqual([
    ["!net", "@other:hf.test"],
    ["!text", "@other:hf.test"],
  ]);
});
it("rejects a foreign ID or a stale link before sending", async () => {
  const { links, client, net } = inviteSetup();
  await expect(
    inviteToLounge(client as any, net as any, "@x:foreign", ["!text"]),
  ).rejects.toThrow();
  links.clear();
  await expect(
    inviteToLounge(client as any, net as any, "@x:hf.test", ["!text"]),
  ).rejects.toThrow();
  expect(client.invite).not.toHaveBeenCalled();
});
import { voiceAccessTargets } from "../../src/renderer/matrix/loungeSetup";
it("cannot issue voice access to a pending member or an unrelated child", () => {
  const { client, net } = inviteSetup();
  expect(() =>
    voiceAccessTargets(client as any, net as any, "@x:hf.test", ["!voice"]),
  ).toThrow();
  const c = {
    ...client,
    getRoom: (id: string) => ({
      ...client.getRoom(id),
      getMember: () => ({ membership: "join", powerLevel: 100 }),
    }),
  };
  expect(
    voiceAccessTargets(c as any, net as any, "@x:hf.test", ["!voice"]),
  ).toEqual(["!net"]);
  expect(() =>
    voiceAccessTargets(c as any, net as any, "@x:hf.test", ["!unrelated"]),
  ).toThrow();
});
