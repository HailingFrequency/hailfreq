import { EventEmitter } from "node:events";
import { RoomEvent, Track } from "livekit-client";
import { expect, test, vi } from "vitest";
import { OperationSession } from "../../src/renderer/voice/OperationSession";
import { ShipRadio } from "../../src/renderer/voice/ShipRadio";
import { radioFrame } from "../../src/renderer/voice/radioFrame";

vi.mock("@/renderer/voice/operationRadio", () => ({
  loadCircuitKey: async () => ({ id: "key", bytes: new Uint8Array(32) }),
}));
const connect = vi.hoisted(() => vi.fn());
vi.mock("@/renderer/voice/NetConnection", () => ({
  NetConnection: class {
    rawRoom = Object.assign(new EventEmitter(), {
      name: "",
      localParticipant: { identity: "pilot" },
      remoteParticipants: new Map(),
    });
    connectShipRadio(_: string, token: string) {
      this.rawRoom.name = token;
      return connect(this.rawRoom);
    }
    async disconnect() {}
  },
}));

const crew = {
  kind: "crew",
  net: "private-crew",
  receiveFrom: ["@charlie:private.test", "@second:private.test"],
  publish: true,
};
const orders = {
  kind: "orders",
  net: "private-orders",
  receiveFrom: ["@alpha:private.test"],
  publish: false,
};
function station() {
  return {
    ready: true,
    plan: { routes: [crew, orders] },
    mic: undefined,
    muted: true,
    tx: null,
    monitoring: false,
    published: false,
    receiving: [],
  } as any;
}
test("radio display distinguishes mic off, muted, ready, keying and actual publication", () => {
  const s = station();
  const read = () => radioFrame(s);
  expect(read()).toEqual({ status: "MIC OFF", crew: "", orders: null });
  s.mic = {};
  expect(read().status).toBe("MUTED");
  s.muted = false;
  expect(read().status).toBe("READY");
  s.tx = crew.net;
  expect(read().status).toBe("KEYING CREW");
  s.published = true;
  expect(read().status).toBe("TX CREW");
  s.tx = null;
  expect(read().status).toBe("READY");
  s.plan.routes = [crew, { ...orders, publish: true }];
  s.tx = orders.net;
  expect(read().status).toBe("TX ORDERS");
  s.muted = true;
  expect(read().status).toBe("MUTED");
});
test("crew activity cannot show orders as listening before the orders connection succeeds", async () => {
  const refresh = vi.fn(() => radioFrame(session));
  const radio = new ShipRadio({
    identity: "pilot",
    url: "ws://localhost",
    worker: () => ({ addEventListener: vi.fn(), terminate: vi.fn() }) as any,
    receive: () => vi.fn(),
    failure: vi.fn(),
    receptionChanged: refresh,
  });
  const routes = [crew, orders].map((r) => ({ ...r, token: r.net }));
  const session: OperationSession = new OperationSession(
    {} as any,
    { routes } as any,
    { release: vi.fn() } as any,
    radio,
  );
  await session.join();
  const crewRoom = connect.mock.calls[0][0];
  let finish!: () => void;
  connect.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const pending = session.monitor();
  await Promise.resolve();
  expect(radio.nets).toContain(orders.net);
  crewRoom.emit(
    RoomEvent.TrackSubscribed,
    {},
    {
      kind: Track.Kind.Audio,
      source: Track.Source.Microphone,
      isEncrypted: true,
      trackSid: "mic",
    },
    { identity: crew.receiveFrom[0] },
  );
  expect(refresh).toHaveLastReturnedWith({
    status: "MIC OFF",
    crew: "charlie",
    orders: null,
  });
  finish();
  await pending;
  expect(radioFrame(session).orders).toBe("");
  await session.monitor();
  expect(radioFrame(session).orders).toBeNull();
  session.close();
});
test("only subscribed, authorized radio senders appear and dropping orders clears that line", () => {
  const s = station();
  s.monitoring = true;
  s.receiving = [
    { net: crew.net, from: "@intruder:test" },
    { net: crew.net, from: crew.receiveFrom[0] },
    { net: crew.net, from: crew.receiveFrom[0] },
    { net: orders.net, from: orders.receiveFrom[0] },
  ];
  expect(radioFrame(s)).toEqual({
    status: "MIC OFF",
    crew: "charlie",
    orders: "alpha",
  });
  s.monitoring = false;
  s.receiving.push({ net: crew.net, from: crew.receiveFrom[1] });
  expect(radioFrame(s)).toEqual({
    status: "MIC OFF",
    crew: "charlie +1",
    orders: null,
  });
  s.receiving = [];
  expect(radioFrame(s).crew).toBe("");
});
import { hudSvg, validFrame } from "../../src/shared/radioHud";
test("the native surface receives bounded plain radio labels, no room identifiers, URLs or markup", () => {
  const frame = radioFrame(station());
  expect(validFrame(frame)).toBe(true);
  for (const bad of [
    null,
    {},
    { ...frame, crew: "<script/>" },
    { ...frame, orders: "user:server" },
    { ...frame, crew: "a".repeat(55) },
    { ...frame, status: "TX ALL" },
    { ...frame, token: "private" },
  ])
    expect(validFrame(bad)).toBe(false);
  const img = hudSvg({ ...frame, status: "TX ORDERS", crew: "charlie +1" });
  expect(img).toContain("TX ORDERS");
  expect(img).toContain("charlie +1");
  expect(img).not.toContain("private");
});
test("orders transmitter does not falsely claim to be listening", () => {
  const s = station();
  s.monitoring = true;
  s.plan.routes = [crew, { ...orders, publish: true, receiveFrom: [] }];
  expect(hudSvg(radioFrame(s))).toContain("Transmit only");
});
test("station roster reflects only allowed peers in joined rooms and separates RX from voice activity", async () => {
  const refresh = vi.fn();
  connect.mockClear();
  const radio = new ShipRadio({
    identity: "pilot",
    url: "ws://localhost",
    worker: () => ({ addEventListener: vi.fn(), terminate: vi.fn() }) as any,
    receive: () => vi.fn(),
    failure: vi.fn(),
    receptionChanged: refresh,
  });
  await radio.join(
    { ...crew, token: crew.net, audience: crew.receiveFrom },
    new Uint8Array(32),
  );
  const room = connect.mock.calls[0][0];
  for (const identity of [crew.receiveFrom[0], "@outsider:test"])
    room.remoteParticipants.set(identity, { identity, isSpeaking: true });
  room.emit(RoomEvent.ParticipantConnected);
  expect(refresh).toHaveBeenCalled();
  const id = crew.receiveFrom[0];
  expect(radio.peerState(crew.net, id)).toBe("Connected");
  expect(radio.peerState(crew.net, "@outsider:test")).toBe("Not seen");
  const pub = {
    kind: Track.Kind.Audio,
    source: Track.Source.Microphone,
    isEncrypted: true,
    trackSid: "mic",
  };
  room.emit(RoomEvent.TrackSubscribed, {}, pub, { identity: id });
  expect(radio.peerState(crew.net, id)).toBe("Speaking");
  room.remoteParticipants.get(id).isSpeaking = false;
  refresh.mockClear();
  room.emit(RoomEvent.ActiveSpeakersChanged, []);
  expect(refresh).toHaveBeenCalled();
  expect(radio.peerState(crew.net, id)).toBe("Receiving");
  room.emit(RoomEvent.TrackUnsubscribed, {}, pub);
  expect(radio.peerState(crew.net, id)).toBe("Connected");
  room.remoteParticipants.delete(id);
  room.emit(RoomEvent.ParticipantDisconnected);
  expect(radio.peerState(crew.net, id)).toBe("Not seen");
  await radio.close();
  expect(radio.peerState(crew.net, id)).toBe("Not seen");
});
