import { expect, test, vi } from "vitest";
import {
  loadCircuitKey,
  publishCircuitKey,
} from "../../src/renderer/voice/operationRadio";

const me = "@lead:test",
  peer = "@helm:test";
const route = {
  kind: "crew" as const,
  circuitId: "!crew:test",
  authority: me,
  net: "hf/station/one",
  members: [me, peer],
  publish: true,
  audience: [peer],
  receiveFrom: [peer],
  token: "",
};
function setup() {
  const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  const event = {
    getType: () => "org.hailfreq.station.key",
    getWireType: () => "m.room.encrypted",
    getSender: () => me,
    isBeingDecrypted: () => false,
    isDecryptionFailure: () => false,
    getContent: (): Record<string, unknown> => ({ net: route.net, key }),
    getId: () => "$first",
  };
  const events = [event];
  const room = {
    getMyMembership: () => "join",
    getEncryptionTargetMembers: async () =>
      route.members.map((userId) => ({ userId, membership: "join" })),
    getMember: () => ({ membership: "join", powerLevel: 100 }),
    getLiveTimeline: () => ({ getEvents: () => events }),
  };
  const client = {
    getRoom: () => room,
    getUserId: () => me,
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => true }),
    sendEvent: vi.fn(),
  };
  return { client, room, event, events, key };
}
test("station keys require encrypted timeline provenance, epoch and issuing member", async () => {
  const { client, event, key } = setup();
  expect((await loadCircuitKey(client as any, route))?.bytes).toEqual(
    new Uint8Array(32).fill(7),
  );
  event.getWireType = () => event.getType();
  expect(await loadCircuitKey(client as any, route)).toBeNull();
  event.getWireType = () => "m.room.encrypted";
  event.getSender = () => peer;
  expect(await loadCircuitKey(client as any, route)).toBeNull();
  event.getSender = () => me;
  event.getContent = () => ({ net: "stale", key });
  expect(await loadCircuitKey(client as any, route)).toBeNull();
});
test.each(["pending", "still encrypted", "failed"])(
  "a newer %s event blocks older keys only for the issuer",
  async (state) => {
    const { client, event, events } = setup();
    const failed = state === "failed";
    const newer = {
      ...event,
      getId: () => "$newer",
      getType: () => (failed ? "m.room.message" : "m.room.encrypted"),
      getContent: () => (failed ? { msgtype: "m.bad.encrypted" } : {}),
      isBeingDecrypted: () => state === "pending",
      isDecryptionFailure: () => failed,
    };
    events.push(newer);
    expect(await loadCircuitKey(client as any, route)).toBeNull();
    newer.getSender = () => peer;
    expect((await loadCircuitKey(client as any, route))?.id).toBe("$first");
  },
);
test("a decrypted issuer message does not block an older key", async () => {
  const { client, event, events } = setup();
  events.push({
    ...event,
    getId: () => "$message",
    getType: () => "m.room.message",
    getContent: () => ({ msgtype: "m.text", body: "hello" }),
  });
  expect((await loadCircuitKey(client as any, route))?.id).toBe("$first");
});
test("issue a fresh key only for the exact encrypted audience", async () => {
  const { client, room } = setup();
  await publishCircuitKey(client as any, route);
  expect(client.sendEvent).toHaveBeenCalledWith(
    route.circuitId,
    "org.hailfreq.station.key",
    { net: route.net, key: expect.any(String) },
  );
  room.getEncryptionTargetMembers = async () => [
    { userId: me, membership: "join" },
    { userId: "@unexpected:test", membership: "join" },
  ];
  await expect(publishCircuitKey(client as any, route)).rejects.toThrow();
  client.getCrypto = () => ({ isEncryptionEnabledInRoom: async () => false });
  await expect(publishCircuitKey(client as any, route)).rejects.toThrow();
  expect(client.sendEvent).toHaveBeenCalledTimes(1);
});
import { VoiceEngine } from "../../src/renderer/voice/VoiceEngine";
import { OperationSession } from "../../src/renderer/voice/OperationSession";

test("operation ownership excludes other PTT and joins until release", async () => {
  const engine = new VoiceEngine({
    on: vi.fn(),
    off: vi.fn(),
    getHomeserverUrl: () => "https://test",
  } as any);
  vi.spyOn(engine, "ensureAudio").mockImplementation(() => {});
  const lease = engine.claimStation(vi.fn());
  expect(() => engine.claimStation(vi.fn())).toThrow();
  await expect(
    engine.monitorNet({ matrixRoomId: "!a:test", priority: 0 }),
  ).rejects.toThrow(/station/i);
  await expect(engine.startPtt("!a:test")).rejects.toThrow(/station/i);
  lease.release();
  const stop = vi.fn();
  engine.claimStation(stop);
  await engine.shutdown();
  expect(stop).toHaveBeenCalledOnce();
});

test("an outstanding lounge microphone request cannot race a station claim", async () => {
  const engine = new VoiceEngine({
    on: vi.fn(),
    off: vi.fn(),
    getHomeserverUrl: () => "https://test",
  } as any);
  vi.spyOn(engine, "ensureAudio").mockImplementation(() => {});
  let deny!: (error: Error) => void;
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: () =>
        new Promise((_, reject) => {
          deny = reject;
        }),
    },
  });
  try {
    const pending = engine.getMicSource();
    expect(() => engine.claimStation(vi.fn())).toThrow();
    deny(Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
    engine.claimStation(vi.fn()).release();
  } finally {
    vi.unstubAllGlobals();
  }
});
test("revocation discards a pending microphone and disconnects the station", async () => {
  const { client } = setup();
  const track = { stop: vi.fn(), kind: "audio", readyState: "live" };
  let finish!: (s: any) => void;
  const capture = () =>
    new Promise((res) => {
      finish = res;
    });
  const radio = {
    join: vi.fn(),
    close: vi.fn(async () => {}),
    release: vi.fn(),
    transmit: vi.fn(),
    leave: vi.fn(),
  };
  const lease = { capture, release: vi.fn() };
  const plan = {
    routes: [route],
    identity: me,
    operationId: "!a:test",
    organizationId: "!b:test",
    ship: "Alpha",
    url: "ws://localhost",
  };
  const session = new OperationSession(
    client as any,
    plan,
    lease as any,
    radio as any,
  );
  await session.join();
  expect(session.muted).toBe(true);
  const pending = session.selectMic();
  session.close();
  finish({ getAudioTracks: () => [track] });
  await pending;
  expect(track.stop).toHaveBeenCalledOnce();
  expect(session.muted).toBe(true);
  expect(lease.release).toHaveBeenCalledOnce();
  expect(radio.close).toHaveBeenCalledOnce();
});
test("a delayed orders subscription uses a fresh grant, with no listener transmit", async () => {
  const { client, events, event, key } = setup();
  const orders = {
    ...route,
    kind: "orders" as const,
    net: "hf/station/two",
    publish: false,
    audience: [],
    token: "old",
  };
  events.push({ ...event, getContent: () => ({ net: orders.net, key }) });
  const radio = { nets: [], join: vi.fn(), transmit: vi.fn() };
  const plan = {
    routes: [route, orders],
    identity: me,
    operationId: "!a:test",
    organizationId: "!b:test",
    ship: "Alpha",
    url: "ws://localhost",
  };
  const session = new OperationSession(
    client as any,
    plan,
    {} as any,
    radio as any,
  );
  await session.join();
  expect(radio.join).toHaveBeenCalledOnce();
  await session.verify({
    ...plan,
    routes: [route, { ...orders, token: "new" }],
  });
  await session.monitor();
  expect(radio.join.mock.calls.at(-1)?.[0].token).toBe("new");
  await session.press(orders);
  expect(radio.transmit).not.toHaveBeenCalled();
  await expect(session.verify({ ...plan, routes: [route] })).rejects.toThrow();
});
