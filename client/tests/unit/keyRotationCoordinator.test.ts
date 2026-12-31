import { afterEach, expect, it, vi } from "vitest";
import { VoiceEngine } from "@/renderer/voice/VoiceEngine";

const media = vi.hoisted(() => ({
  setKey: vi.fn(async (_bytes: ArrayBuffer) => {}), connect: vi.fn(), terminate: vi.fn(),
  disconnect: vi.fn(async () => {}), publishTrack: vi.fn(),
  stateChanged: vi.fn<(_state: string) => void>(),
}));
vi.mock("@/renderer/voice/chirpPlayer", () => ({ loadChirp: async () => null }));
vi.mock("@/renderer/voice/auth", () => ({
  authBaseUrlFromHomeserver: () => "https://test.invalid",
  fetchLiveKitToken: async () => ({ url: "wss://test.invalid", token: "fixture" }),
}));
vi.mock("@/renderer/voice/e2eeWorker", () => ({ createLiveKitE2EEWorker: () => ({ terminate: media.terminate }) }));
vi.mock("livekit-client", () => ({
  RoomEvent: { ConnectionStateChanged: "state" },
  Track: { Source: { Microphone: "microphone" } },
  ExternalE2EEKeyProvider: class { setKey = media.setKey; },
  Room: class {
    constructor(readonly options: unknown) {}
    on(name: string, handler: (state: string) => void) {
      if (name === "state") media.stateChanged.mockImplementation(handler);
    }
    isE2EEEnabled = true;
    localParticipant = { isE2EEEnabled: true, publishTrack: media.publishTrack, getTrackPublications: () => [] };
    async setE2EEEnabled() {}
    connect = media.connect;
    disconnect = media.disconnect;
  },
}));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

function key(id: number, wrapped = false) {
  return {
    getRoomId: () => "net", getSender: () => "mod", getId: () => `event${id}`, getTs: () => id,
    getType: () => wrapped ? "m.room.encrypted" : "org.hailfreq.net.sframe-key",
    isBeingDecrypted: () => false, isDecryptionFailure: () => false, isEncrypted: () => true,
    shouldAttemptDecryption: () => wrapped, open: () => { wrapped = false; },
    getContent: () => ({ key: btoa(String.fromCharCode(id).repeat(32)), algorithm: "SFrame-AES-256" }),
  };
}

function setup() {
  vi.stubGlobal("AudioContext", class {
    createGain() { return { gain: { setTargetAtTime: vi.fn() }, connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return this.createGain(); }
    createAnalyser() { return this.createGain(); }
    async resume() {}
    async close() {}
  });
  const timeline: (ReturnType<typeof key> & { status?: string; getOriginalContent?: ReturnType<typeof key>["getContent"] })[] = [key(1)];
  const handlers = new Map<string, (event: unknown) => Promise<void>>();
  const room = {
    getMyMembership: () => "join",
    getMember: (id: string) => ({ powerLevel: id === "mod" ? 50 : 0, membership: "join" }),
    getLiveTimeline: () => ({ getEvents: () => timeline }),
    currentState: { getStateEvents: (type: string) => type === "m.room.encryption"
      ? { getContent: () => ({ algorithm: "m.megolm.v1.aes-sha2" }) } : null },
  };
  const client = {
    getAccessToken: () => "fixture", getHomeserverUrl: () => "https://test.invalid", getSafeUserId: () => "listener",
    getRoom: (id: string) => id === "net" ? room : null,
    on: (name: string, fn: (event: unknown) => Promise<void>) => handlers.set(name, fn),
    off: (name: string) => handlers.delete(name),
    decryptEventIfNeeded: vi.fn(async (event: ReturnType<typeof key>) => event.open()),
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => true }),
    sendEvent: vi.fn(async () => ({})),
  };
  const engine = new VoiceEngine(client as any);
  const join = (current?: () => boolean) => engine.monitorNet({ matrixRoomId: "net", priority: 1, current });
  const emit = (event: unknown, name = "Room.timeline") => handlers.get(name)?.(event);
  const applied = () => media.setKey.mock.calls.map(([bytes]) => new Uint8Array(bytes)[0]);
  return { engine, join, client, room, timeline, emit, applied };
}

it("restores remaining audio after a speaking priority room fails encrypted rotation", async () => {
  const { engine, client, room, join, timeline, emit } = setup();
  const otherKey = { ...key(1), getRoomId: () => "other" };
  const secondary = { ...room, getLiveTimeline: () => ({ getEvents: () => [otherKey] }) };
  client.getRoom = id => id === "other" ? secondary : id === "net" ? room : null;
  vi.useFakeTimers();
  try {
    await engine.monitorNet({ matrixRoomId: "other", priority: 0 });
    await join();
    const nets = (engine as any).nets;
    const gain = nets.get("other").duckGain.gain.setTargetAtTime;
    (engine as any).handleActiveSpeakersChanged(nets.get("net"), ["mod"]);
    expect(gain.mock.calls.at(-1)[0]).toBeCloseTo(10 ** (-35/20));
    const update = key(2);
    timeline.push(update);
    media.setKey.mockRejectedValueOnce(Error("rotation failure"));
    await emit(update);
    expect(nets.has("net")).toBe(false);
    expect(nets.has("other")).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(gain.mock.calls.at(-1)[0]).toBe(1);
  } finally { await engine.shutdown(); vi.useRealTimers(); }
});

it("opens a deferred encrypted rotation before filtering on the inner event type", async () => {
  const { engine, join, timeline, emit, applied } = setup();
  await join();
  const update = key(2, true);
  timeline.push(update);
  await emit(update);
  expect(applied()).toEqual([1, 2]);
  await engine.shutdown();
});

it("rescans in timeline order without accepting edits, clear, unconfirmed or invalid setup", async () => {
  const { engine, join, timeline, emit, applied } = setup();
  await join();
  const update = key(2, true);
  const original = key(3);
  timeline.push(update, { ...original, getOriginalContent: original.getContent, getContent: key(4).getContent },
    { ...key(5), getSender: () => "listener" },
    { ...key(6), isDecryptionFailure: () => true },
    { ...key(7), getContent: () => ({ ...key(7).getContent(), key: btoa("short") }) },
    { ...key(8), status: "sending" },
    { ...key(9), isEncrypted: () => false });
  await emit(update);
  expect(applied()).toEqual([1, 3]);
  await engine.shutdown();
});

it("catches rotations during relay connect and during catch-up before exposing the room", async () => {
  const { engine, join, timeline, emit, applied } = setup();
  media.connect.mockImplementationOnce(async () => {
    const update = key(2, true);
    timeline.push(update);
    await emit(update);
    media.setKey.mockImplementationOnce(async () => {
      expect(engine.getLiveKitRoom("net")).toBeNull();
      const newer = key(3, true);
      timeline.push(newer);
      await emit(newer);
    });
  });
  await join();
  expect(applied()).toEqual([1, 2, 3]);
  expect(engine.getLiveKitRoom("net")).not.toBeNull();
  await engine.shutdown();
});

it.each(["rescan", "import"])("rejects a relay disconnect during the final %s", async phase => {
  const { engine, join, client, timeline } = setup();
  media.connect.mockImplementationOnce(async () => {
    timeline.push(key(2, true));
    if (phase === "rescan") {
      client.decryptEventIfNeeded.mockImplementationOnce(async event => {
        media.stateChanged("disconnected");
        event.open();
      });
    } else {
      media.setKey.mockImplementationOnce(async () => { media.stateChanged("disconnected"); });
    }
  });
  await expect(join()).rejects.toMatchObject({ stage: "connection" });
  expect(engine.getLiveKitRoom("net")).toBeNull();
  expect(media.setKey).toHaveBeenCalledTimes(phase === "rescan" ? 1 : 2);
  expect(media.connect).toHaveBeenCalledOnce();
  expect(media.disconnect).toHaveBeenCalledOnce();
  expect(media.terminate).toHaveBeenCalledOnce();
  expect(engine.idleForVoiceSetup()).toBe(true);
  await engine.shutdown();
});

it("does not expose a join if the key loses authority during the final import", async () => {
  const { engine, join, timeline, room } = setup();
  media.connect.mockImplementationOnce(async () => {
    timeline.push(key(2));
    media.setKey.mockImplementationOnce(async () => {
      room.getMember = () => ({ powerLevel: 0, membership: "join" });
    });
  });
  await expect(join()).rejects.toMatchObject({ stage: "keySync" });
  expect(engine.getLiveKitRoom("net")).toBeNull();
  expect(media.terminate).toHaveBeenCalledOnce();
  await engine.shutdown();
});

it.each(["route", "token", "membership", "authority", "leave"])("rechecks %s after decryption", async reason => {
  const { engine, join, client, room, timeline, emit, applied } = setup();
  let current = true;
  await join(() => current);
  const update = key(2, true);
  timeline.push(update);
  client.decryptEventIfNeeded.mockImplementationOnce(async event => {
    if (reason === "route") current = false;
    if (reason === "token") client.getAccessToken = () => "different";
    if (reason === "membership") room.getMyMembership = () => "leave";
    if (reason === "authority") room.getMember = () => ({ powerLevel: 0, membership: "join" });
    if (reason === "leave") await engine.unmonitorNet("net");
    event.open();
  });
  await emit(update);
  expect(applied()).toEqual([1]);
  await engine.shutdown();
});

it("stops live PTT and blocks reuse when a trusted rotation fails even if disconnect rejects", async () => {
  const { engine, join, timeline, emit } = setup();
  const clone = { stop: vi.fn() };
  const mic = { clone: () => clone, stop: vi.fn() };
  const stream = { getAudioTracks: () => [mic], getTracks: () => [mic] };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
  engine.setProcessing({ suppression: "standard", autoGainControl: false, echoCancellation: true });
  const failed = vi.fn();
  engine.onInputFailure(failed);
  await join();
  await engine.startPtt("net");
  expect(engine.getActivePttNet()).toBe("net");
  const update = key(2);
  timeline.push(update);
  media.setKey.mockRejectedValueOnce(Error("private import detail"));
  media.disconnect.mockRejectedValueOnce(Error("private relay detail"));
  await emit(update);
  expect(engine.getActivePttNet()).toBeNull();
  expect(clone.stop).toHaveBeenCalledOnce();
  expect(mic.stop).toHaveBeenCalledOnce();
  expect(engine.getLiveKitRoom("net")).toBeNull();
  expect(failed).toHaveBeenCalledExactlyOnceWith("Voice encryption update failed. Leave and rejoin the channel.");
  expect(media.disconnect).toHaveBeenCalledOnce();
  expect(media.terminate).toHaveBeenCalledOnce();
  await expect(engine.startPtt("net")).rejects.toThrow();
  expect(media.publishTrack).toHaveBeenCalledOnce();
  await engine.shutdown();
});

it("ignores a late rotation rejection from a previous join of the same room", async () => {
  const { engine, join, timeline, emit } = setup();
  const failed = vi.fn();
  engine.onInputFailure(failed);
  await join();
  const started = Promise.withResolvers<void>(), pending = Promise.withResolvers<void>();
  media.setKey.mockImplementationOnce(() => { started.resolve(); return pending.promise; });
  const update = key(2);
  timeline.push(update);
  const importing = emit(update);
  await started.promise;
  const oldState = media.stateChanged.getMockImplementation()!;
  await engine.unmonitorNet("net");
  await join();
  const replacement = engine.getLiveKitRoom("net");
  const changed = vi.fn();
  engine.on("netStateChanged", changed);
  oldState("disconnected");
  pending.reject(Error("old import"));
  await importing;
  expect(changed).not.toHaveBeenCalled();
  expect(engine.getLiveKitRoom("net")).toBe(replacement);
  expect(failed).not.toHaveBeenCalled();
  expect(media.disconnect).toHaveBeenCalledOnce();
  await engine.shutdown();
});

it("serializes live imports and rechecks the newest key when decryptions finish late", async () => {
  const { engine, join, timeline, emit } = setup();
  await join();
  const installed: number[] = [];
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  media.setKey.mockImplementation(async bytes => {
    const id = new Uint8Array(bytes)[0];
    if (id === 2) { started.resolve(); await release.promise; }
    installed.push(id);
  });
  const first = key(2), next = key(3);
  timeline.push(first);
  const slow = emit(first);
  await started.promise;
  timeline.push(next);
  const newer = emit(next);
  await Promise.resolve();
  release.resolve();
  await Promise.all([slow, newer]);
  await emit(first);
  expect(installed).toEqual([2, 3]);
  await engine.shutdown();
});

it("recovers on the SDK's later decryption notice and ignores duplicate delivery", async () => {
  const { engine, join, client, timeline, emit, applied } = setup();
  await join();
  const update = key(2, true);
  timeline.push(update);
  client.decryptEventIfNeeded.mockRejectedValueOnce(Error("not ready"));
  await emit(update);
  expect(applied()).toEqual([1]);
  update.open();
  await emit(update, "Event.decrypted");
  expect(applied()).toEqual([1, 2]);
  await emit(update);
  expect(applied()).toEqual([1, 2]);
  await engine.shutdown();
});

it("orders the moderator's own confirmed rotation with other devices, not the send response", async () => {
  const { engine, join, client, timeline, emit, applied } = setup();
  client.getSafeUserId = () => "mod";
  await join();
  const kick = { getType: () => "m.room.member", getRoomId: () => "net", getSender: () => "mod",
    getStateKey: () => "removed", getPrevContent: () => ({ membership: "join" }),
    getContent: () => ({ membership: "leave" }) };
  await emit(kick, "RoomMember.membership");
  expect(client.sendEvent).toHaveBeenCalledOnce();
  expect(media.setKey).toHaveBeenCalledTimes(1);
  const echo = key(2);
  timeline.push(echo);
  await emit(echo, "Room.localEchoUpdated");
  expect(applied()).toEqual([1, 2]);
  await engine.shutdown();
});

it("opens a newer deferred wrapper already on the timeline when an older notice arrives", async () => {
  const { engine, join, timeline, emit, applied } = setup();
  await join();
  const delayed = key(2, true);
  timeline.push(delayed, key(3, true));
  await emit(delayed);
  expect(applied()).toEqual([1, 3]);
  await engine.shutdown();
});

it("does not reinstall an old key when a malformed encrypted setup arrives", async () => {
  const { engine, join, timeline, emit, applied } = setup();
  await join();
  const malformed = { ...key(2), getContent: () => ({ ...key(2).getContent(), key: "!" }) };
  timeline.push(malformed);
  await emit(malformed);
  expect(applied()).toEqual([1]);
  await engine.shutdown();
});
