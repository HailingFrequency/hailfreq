import { expect, test, vi } from "vitest";
import {
  loadCircuitKey,
  prepareCircuit,
  publishCircuitKey,
  requestStation,
  waitForStationSync,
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
  const timeline = {
    getEvents: () => events,
    getPaginationToken: vi.fn((): string | null => null),
    getNeighbouringTimeline: vi.fn((): object | null => null),
  };
  const creation: Record<string, unknown> = { room_version: "12" };
  const room = {
    roomId: route.circuitId,
    currentState: {
      getStateEvents: (type: string) => type === "m.room.create" ? { getContent: () => creation } : null,
    },
    getMyMembership: () => "join",
    getEncryptionTargetMembers: async () =>
      route.members.map((userId) => ({ userId, membership: "join" })),
    getMember: () => ({ membership: "join", powerLevel: 100 }),
    getLiveTimeline: () => timeline,
  };
  const client = {
    getRoom: () => room,
    getUserId: () => me,
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => true }),
    createMessagesRequest: vi.fn(async () => ({
      chunk: [{ event_id: "$first" }],
    })),
    paginateEventTimeline: vi.fn<() => Promise<boolean>>(),
    sendEvent: vi.fn(),
  };
  return { client, room, timeline, event, events, key, creation };
}
test("station review rejects a server route into an accepted direct room", async () => {
  const { client, creation } = setup();
  Object.assign(client, { getAccessToken: () => "fixture", getHomeserverUrl: () => "https://lab.invalid" });
  const plan = { identity: me, operationId: "!op:test", organizationId: "!org:test", routes: [route] };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => plan })));
  try {
    await expect(requestStation(client as any, plan.operationId)).resolves.toEqual(plan);
    creation.type = "org.hailfreq.direct";
    await expect(requestStation(client as any, plan.operationId)).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});
test("direct rooms cannot supply station history or receive radio keys", async () => {
  const { client, creation } = setup();
  creation.type = "org.hailfreq.direct";
  await expect(loadCircuitKey(client as any, route)).rejects.toThrow();
  await expect(publishCircuitKey(client as any, route)).rejects.toThrow();
  await expect(waitForStationSync(client as any, {
    operationId: "!op:test", organizationId: "!org:test", routes: [route],
  }, () => false)).rejects.toThrow();
  expect(client.createMessagesRequest).not.toHaveBeenCalled();
  expect(client.sendEvent).not.toHaveBeenCalled();
});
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
  await expect(
    session.verify({
      ...plan,
      routes: [
        route,
        { ...orders, receiveFrom: ["@other:test"], token: "bad" },
      ],
    }),
  ).rejects.toThrow("Assignment changed");
  await session.monitor();
  expect(radio.join.mock.calls.at(-1)?.[0].token).toBe("new");
  await session.press(orders);
  expect(radio.transmit).not.toHaveBeenCalled();
  await expect(session.verify({ ...plan, routes: [route] })).rejects.toThrow();
});
test("joining a changed roster rotates once, never for a listener or an existing generation", async () => {
  const { client, event, events, key } = setup();
  const next = { ...route, net: "hf/station/two" };
  const active = () => true;
  await prepareCircuit(client as any, route, active);
  await prepareCircuit(client as any, { ...next, authority: peer }, active);
  expect(client.sendEvent).not.toHaveBeenCalled();
  await prepareCircuit(client as any, next, active);
  expect(client.sendEvent).toHaveBeenCalledTimes(1);
  const issued = client.sendEvent.mock.calls[0][2];
  expect(issued.net).toBe(next.net);
  expect(issued.key).not.toBe(key);
  events.push({ ...event, getContent: () => issued });
  await prepareCircuit(client as any, next, active);
  expect(client.sendEvent).toHaveBeenCalledTimes(1);
});
test.each([true, false])(
  "muted join checks the final backward page before issuing (current key: %s)",
  async (current) => {
    const { client, timeline, event, events, key } = setup();
    events.length = 0;
    timeline.getPaginationToken.mockReturnValue("older");
    client.paginateEventTimeline.mockImplementation(async () => {
      events.unshift({
        ...event,
        getContent: () => ({ net: current ? route.net : "previous", key }),
      });
      timeline.getPaginationToken.mockReturnValue(null);
      return false; // The last SDK page can still contain events.
    });
    expect(await prepareCircuit(client as any, route, () => true)).toBe(
      !current,
    );
    expect(client.sendEvent).toHaveBeenCalledTimes(current ? 0 : 1);
    expect(timeline.getPaginationToken).toHaveBeenCalledWith("b");
    expect(client.paginateEventTimeline).toHaveBeenCalledExactlyOnceWith(
      timeline,
      { backwards: true, limit: expect.any(Number) },
    );
  },
);
test("muted join stops after three backward pages without issuing on truncated history", async () => {
  const { client, timeline, event, events } = setup();
  events.length = 0;
  timeline.getPaginationToken.mockReturnValue("start");
  client.paginateEventTimeline.mockImplementation(async () => {
    const page = client.paginateEventTimeline.mock.calls.length;
    if (page > 3) throw Error("Unbounded pagination");
    events.unshift({
      ...event,
      getSender: () => peer,
      getId: () => `$${page}`,
    });
    timeline.getPaginationToken.mockReturnValue(`older-${page}`);
    return true;
  });
  await expect(
    prepareCircuit(client as any, route, () => true),
  ).rejects.toThrow("Cannot confirm current circuit key");
  expect(client.paginateEventTimeline).toHaveBeenCalledTimes(3);
  expect(client.sendEvent).not.toHaveBeenCalled();
});
test("a complete but stale initial sync must not replace the lead's newer server key", async () => {
  const { client, events, event } = setup();
  events.length = 0;
  await expect(
    prepareCircuit(client as any, route, () => true),
  ).rejects.toThrow(/confirm/i);
  expect(client.createMessagesRequest).toHaveBeenCalledWith(
    route.circuitId,
    null,
    1,
    "b",
  );
  expect(client.sendEvent).not.toHaveBeenCalled();
  events.push(event);
  expect(await prepareCircuit(client as any, route, () => true)).toBe(false);
  expect(client.sendEvent).not.toHaveBeenCalled();
});

test("a restored station waits for current operation state and the circuit head before offering join", async () => {
  vi.useFakeTimers();
  try {
    const { client, room, events, event } = setup();
    events.length = 0;
    let state = "planning";
    Object.assign(room, {
      currentState: {
        getStateEvents: (type: string) => ({
          getContent: () => type === "m.room.create" ? { room_version: "12" } : { state, organizationId: "!org" },
        }),
      },
    });
    const ready = vi.fn();
    const pending = waitForStationSync(
      client as any,
      { operationId: "!op", organizationId: "!org", routes: [route] },
      () => true,
    ).then(ready);
    await vi.advanceTimersByTimeAsync(150);
    expect(ready).not.toHaveBeenCalled();
    events.push(event);
    await vi.advanceTimersByTimeAsync(150);
    expect(ready).not.toHaveBeenCalled();
    state = "active";
    await vi.advanceTimersByTimeAsync(150);
    await pending;
    expect(ready).toHaveBeenCalledOnce();
    expect(client.sendEvent).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("an unresponsive station sync is bounded and cannot issue keys", async () => {
  vi.useFakeTimers();
  try {
    const { client } = setup();
    client.createMessagesRequest.mockImplementation(
      () => new Promise(() => {}),
    );
    const pending = expect(
      waitForStationSync(
        client as any,
        { operationId: "!op", organizationId: "!org", routes: [route] },
        () => true,
      ),
    ).rejects.toThrow(/sync/i);
    await vi.advanceTimersByTimeAsync(6000);
    await pending;
    expect(client.sendEvent).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("an empty latest page cannot justify a new generation", async () => {
  const { client } = setup();
  client.createMessagesRequest.mockResolvedValue({ chunk: [] });
  await expect(
    prepareCircuit(client as any, { ...route, net: "next" }, () => true),
  ).rejects.toThrow();
  expect(client.sendEvent).not.toHaveBeenCalled();
});

test("a key arriving during the server check wins over auto-issuance", async () => {
  const { client, events, event } = setup();
  events.length = 0;
  client.createMessagesRequest.mockImplementation(async () => {
    events.push(event);
    return { chunk: [{ event_id: event.getId() }] };
  });
  expect(await prepareCircuit(client as any, route, () => true)).toBe(false);
  expect(client.sendEvent).not.toHaveBeenCalled();
});

test("a stalled backward token blocks rotation without retrying the same page", async () => {
  const { client, timeline, events } = setup();
  events.length = 0;
  timeline.getPaginationToken.mockReturnValue("stuck");
  client.paginateEventTimeline.mockResolvedValue(true);
  await expect(
    prepareCircuit(client as any, route, () => true),
  ).rejects.toThrow("Cannot confirm current circuit key");
  expect(client.paginateEventTimeline).toHaveBeenCalledOnce();
  expect(client.sendEvent).not.toHaveBeenCalled();
});
test("a null backward token with a linked older timeline cannot authorize issuance", async () => {
  const { client, timeline, events, event } = setup();
  events.length = 0;
  timeline.getNeighbouringTimeline.mockReturnValue({
    getEvents: () => [event],
  });
  await expect(
    prepareCircuit(client as any, route, () => true),
  ).rejects.toThrow("Cannot confirm current circuit key");
  expect(timeline.getNeighbouringTimeline).toHaveBeenCalledWith("b");
  expect(client.sendEvent).not.toHaveBeenCalled();
});
test("unreadable, unconfirmed or cancelled rotation never publishes", async () => {
  const { client, event, events } = setup();
  const next = { ...route, net: "hf/station/two" };
  for (const newer of [
    { ...event, isDecryptionFailure: () => true },
    { ...event, isBeingDecrypted: () => true },
    { ...event, getId: () => "pending" },
  ]) {
    events.push(newer);
    await expect(
      prepareCircuit(client as any, next, () => true),
    ).rejects.toThrow();
    events.pop();
  }
  await expect(
    prepareCircuit(client as any, next, () => false),
  ).rejects.toThrow();
  expect(client.sendEvent).not.toHaveBeenCalled();
});
