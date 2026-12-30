import { afterEach, expect, it, vi } from "vitest";
import { VoiceEngine } from "@/renderer/voice/VoiceEngine";

vi.mock("@/renderer/voice/auth", () => ({
  authBaseUrlFromHomeserver: () => "https://test.invalid",
  fetchLiveKitToken: async () => ({ url: "wss://test.invalid", token: "fixture" }),
}));
vi.mock("@/renderer/voice/sframeKeys", () => ({ fetchSframeKey: async () => new Uint8Array(32) }));
vi.mock("@/renderer/voice/e2eeWorker", () => ({ createLiveKitE2EEWorker: () => ({ terminate: vi.fn() }) }));
const live = vi.hoisted(() => ({name:""}));
vi.mock("@/renderer/voice/NetConnection", () => ({ NetConnection: class {
  rawRoom = live;
  handlers = new Map();
  on(name: string, handler: unknown) { this.handlers.set(name, handler); return this; }
  async connect() {}
  async disconnect() {}
} }));
afterEach(() => vi.unstubAllGlobals());

function joinedClient() {
  return {
    getAccessToken: () => "fixture", getHomeserverUrl: () => "https://test.invalid", on: vi.fn(), off: vi.fn(),
    getRoom: (roomId: string) => ({
      roomId, getMyMembership: () => "join",
      currentState: { getStateEvents: (type: string) => type === "m.room.encryption"
        ? { getContent: () => ({ algorithm: "m.megolm.v1.aes-sha2" }) } : null },
    }),
  } as any;
}

it("requires recent positive relay evidence for native setup; never downgrades an approval server", async () => {
  vi.stubGlobal("AudioContext", class {
    createGain() { return { connect: vi.fn(), disconnect: vi.fn(), gain: {} }; }
    async resume() {}
    async close() {}
  });
  const engine = new VoiceEngine(joinedClient());
  const clock = vi.spyOn(Date, "now");
  const room = "!legacy:hf.test";
  const join = async (name: string) => {
    live.name = name;
    await engine.monitorNet({ matrixRoomId:room, priority:1 });
    await engine.unmonitorNet(room);
  };
  try {
    expect(engine.legacyVoiceVerified()).toBe(false);
    await join("other");
    expect(engine.legacyVoiceVerified()).toBe(false);
    await join("legacy");
    expect(engine.legacyVoiceVerified()).toBe(true);
    clock.mockReturnValue(Date.now()+301000);
    expect(engine.legacyVoiceVerified()).toBe(false);
    await join("hf/open/legacy");
    await join("legacy");
    expect(engine.legacyVoiceVerified()).toBe(false);
  } finally { live.name=""; clock.mockRestore(); await engine.shutdown(); }
});

it("deafens before first join and across new listeners without overwriting per-room volume", async () => {
  const destination = {};
  vi.stubGlobal("AudioContext", class {
    destination = destination;
    createGain() {
      return { connect: vi.fn(), disconnect: vi.fn(), gain: {
        value: 1, setTargetAtTime(value: number) { this.value = value; },
      } };
    }
    async resume() {}
    async close() {}
  });
  const engine = new VoiceEngine(joinedClient());
  engine.setDeafened(true);
  await engine.monitorNet({ matrixRoomId: "a", priority: 1 });
  engine.setNetVolume("a", 0.45);
  await engine.monitorNet({ matrixRoomId: "b", priority: 2 });
  function level(id: string) {
    let node = (engine as any).nets.get(id).volumeGain;
    let level = 1;
    while (node !== destination) {
      level *= node.gain.value;
      node = node.connect.mock.calls[0][0];
    }
    return level;
  }
  expect([level("a"), level("b")]).toEqual([0, 0]);
  engine.setDeafened(false);
  expect([level("a"), level("b")]).toEqual([0.45, 1]);
  engine.setDeafened(true);
  expect([level("a"), level("b")]).toEqual([0, 0]);
  await engine.shutdown();
});

it("releases listener audio and cancels ducking even if relay disconnect rejects", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("Audio", class {});
    vi.stubGlobal("MediaStream", class {});
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    vi.stubGlobal("AudioContext", class {
      createGain() { return { gain: { setTargetAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() }; }
      createMediaStreamSource() { return source; }
      async resume() {}
      async close() {}
    });
    const engine = new VoiceEngine(joinedClient());
    engine.setChirps("listen", { inbound: "builtin:none", outbound: "builtin:none" });
    await engine.monitorNet({ matrixRoomId: "listen", priority: 1 });
    const state = (engine as any).nets.get("listen");
    const track = { sid: "incoming", attach: vi.fn(), detach: vi.fn() };
    state.connection.handlers.get("trackSubscribed")(track, { identity: "peer" });
    state.connection.handlers.get("activeSpeakersChanged")([]);
    expect(vi.getTimerCount()).toBe(1);
    vi.spyOn(state.connection, "disconnect").mockRejectedValue(Error("relay failure"));
    await expect(engine.unmonitorNet("listen")).rejects.toThrow("relay failure");
    expect(engine.getLiveKitRoom("listen")).toBeNull();
    expect(state.duckGain.disconnect).toHaveBeenCalledOnce();
    expect(state.volumeGain.disconnect).toHaveBeenCalledOnce();
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(track.detach).toHaveBeenCalledWith(track.attach.mock.calls[0][0]);
    expect(state.trackNodes.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    await engine.shutdown();
  } finally { vi.useRealTimers(); }
});

it("shutdown releases every room and closes audio even if the first disconnect rejects", async () => {
  const close = vi.fn(async () => {});
  vi.stubGlobal("Audio", class {});
  vi.stubGlobal("MediaStream", class {});
  vi.stubGlobal("AudioContext", class {
    createGain() { return { gain: {}, connect: vi.fn(), disconnect: vi.fn() }; }
    createMediaStreamSource() { return this.createGain(); }
    async resume() {}
    close = close;
  });
  const engine = new VoiceEngine(joinedClient());
  const rooms = [];
  for (const id of ["first", "second"]) {
    engine.setChirps(id, { inbound: "builtin:none", outbound: "builtin:none" });
    await engine.monitorNet({ matrixRoomId: id, priority: 1 });
    const state = (engine as any).nets.get(id);
    const track = { sid: "incoming", attach: vi.fn(), detach: vi.fn() };
    state.connection.handlers.get("trackSubscribed")(track, { identity: "peer" });
    const disconnect = vi.spyOn(state.connection, "disconnect");
    if (id === "first") disconnect.mockRejectedValue(Error("relay failure"));
    rooms.push({ id, state, track, disconnect });
  }
  await engine.shutdown();
  for (const { id, state, track, disconnect } of rooms) {
    expect(engine.getLiveKitRoom(id)).toBeNull();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(state.worker.terminate).toHaveBeenCalledOnce();
    expect(state.duckGain.disconnect).toHaveBeenCalledOnce();
    expect(state.volumeGain.disconnect).toHaveBeenCalledOnce();
    expect(track.detach).toHaveBeenCalledExactlyOnceWith(track.attach.mock.calls[0][0]);
    expect(state.trackNodes.size).toBe(0);
  }
  expect(close).toHaveBeenCalledOnce();
});

it("an unexpected disconnect cannot leave idle voice activation live through rejoin", async () => {
  const track = { stop: vi.fn() };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
  vi.stubGlobal("AudioContext", class {
    createGain() { return { connect: vi.fn(), disconnect: vi.fn(), gain: {} }; }
    createMediaStreamSource() { return this.createGain(); }
    createAnalyser() { return this.createGain(); }
    async resume() {}
    async close() {}
  });
  const engine = new VoiceEngine(joinedClient());
  engine.setProcessing({ suppression: "standard", autoGainControl: false, echoCancellation: true });
  await engine.monitorNet({ matrixRoomId: "talk", priority: 1 });
  await engine.monitorNet({ matrixRoomId: "listen", priority: 2 });
  const failure = vi.fn();
  engine.onInputFailure(failure);
  await engine.getMicSource();
  vi.spyOn(engine, "monitorNet").mockResolvedValue(undefined);
  (engine as any).nets.get("talk").connection.handlers.get("connectionStateChanged")("disconnected");
  expect(track.stop).toHaveBeenCalledOnce();
  expect(failure).toHaveBeenCalledOnce();
  await engine.shutdown();
});
