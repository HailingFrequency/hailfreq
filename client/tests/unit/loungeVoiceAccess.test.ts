import { afterEach, expect, it, vi } from "vitest";
import { loungeRoute } from "@/renderer/voice/loungeAccess";
import { VoiceEngine } from "@/renderer/voice/VoiceEngine";
import { LoungeRoutes, type LoungeState } from "@/renderer/voice/loungeRoutes";

const media = vi.hoisted(() => ({
  subscribed: vi.fn(), worker: vi.fn(), enable: vi.fn(), connect: vi.fn(), disconnect: vi.fn(),
}));
vi.mock("@/renderer/voice/chirpPlayer", () => ({ loadChirp: async () => null }));
vi.mock("@/renderer/voice/e2eeWorker", () => ({ createLiveKitE2EEWorker: media.worker }));
vi.mock("livekit-client", () => ({
  RoomEvent: { TrackSubscribed: "subscribed" }, Track: { Kind: { Audio: "audio" } },
  ExternalE2EEKeyProvider: class { async setKey() {} },
  Room: class {
    on(event: string, callback: () => void) {
      if (event === "subscribed") media.subscribed.mockImplementation(callback);
    }
    isE2EEEnabled = true;
    localParticipant = { isE2EEEnabled: true };
    setE2EEEnabled = media.enable;
    connect = media.connect;
    disconnect = media.disconnect;
  },
}));
const secret = "private-data-not-for-display";
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

function keyEvent() {
  return {
    getType: () => "org.hailfreq.net.sframe-key", getSender: () => "moderator",
    isBeingDecrypted: () => false, isDecryptionFailure: () => false, isEncrypted: () => true,
    getContent: () => ({ key: btoa("x".repeat(32)), algorithm: "SFrame-AES-256" }),
  };
}

function setup() {
  const membership = new Map([["other", "join"], ["net", "join"], ["channel", "join"]]);
  const state = new Map<string, unknown>([
    ["net:m.space.child:channel", { via: ["test"] }],
    ["net:org.hailfreq.net.priority:", { value: 1 }],
    ["channel:org.hailfreq.channel.type:", { value: "voice-room" }],
    ["channel:m.room.encryption:", { algorithm: "m.megolm.v1.aes-sha2" }],
  ]);
  const timeline = vi.fn(() => ({ getEvents: () => [] as unknown[] }));
  const decrypt = vi.fn(async () => {});
  const client = {
    decryptEventIfNeeded: decrypt,
    on: vi.fn(), off: vi.fn(), getAccessToken: () => secret, getHomeserverUrl: () => "https://test.invalid",
    getRoom: (roomId: string) => !membership.has(roomId) ? null : {
      getMember: () => ({ powerLevel: 50 }),
      roomId, getMyMembership: () => membership.get(roomId), getLiveTimeline: timeline,
      currentState: { getStateEvents(type: string, key: string) {
        const content = state.get(`${roomId}:${type}:${key}`);
        return content ? { getContent: () => content } : null;
      } },
    },
  };
  const token = vi.fn(async (_url: string, _options: { body: string }) => Response.json({ token: secret, url: "wss://test.invalid" }));
  vi.stubGlobal("fetch", token);
  const engine = new VoiceEngine(client as any);
  vi.stubGlobal("AudioContext", class {
    createGain() { return { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }; }
    createMediaStreamSource() { return this.createGain(); }
    async resume() {}
    async close() {}
  });
  media.worker.mockReturnValue({ terminate: vi.fn() });
  media.disconnect.mockResolvedValue(undefined);
  const mic = vi.spyOn(engine, "getMicSource").mockRejectedValue(Error(secret));
  const seen: LoungeState[] = [];
  const selected = { id: "channel", net: "net" };
  const routes = new LoungeRoutes(engine, s => seen.push(s), id => loungeRoute(client as any, [selected], id));
  function failure() {
    const result = seen.at(-1)!;
    expect(result).toMatchObject({ primary: null, listeners: [], muted: true, busy: false });
    expect(mic).not.toHaveBeenCalled();
    expect(result.error).not.toContain(secret);
    return result.error;
  }
  return { membership, state, timeline, token, engine, routes, failure, selected, decrypt, seen, mic };
}

it("only permits automatic voice setup while the engine is idle, including joins in flight", async () => {
  const { engine, token, routes } = setup();
  expect(engine.idleForVoiceSetup()).toBe(true);
  let release!: () => void;
  token.mockImplementationOnce(() => new Promise<Response>(resolve => {
    release = () => resolve(new Response(null, {status:403}));
  }));
  const request = routes.listen("channel", 1);
  await vi.waitFor(() => expect(token).toHaveBeenCalledOnce());
  expect(engine.idleForVoiceSetup()).toBe(false);
  release();
  await request;
  expect(engine.idleForVoiceSetup()).toBe(true);
  const stop = vi.fn();
  const claim = engine.claimStation(stop);
  expect(engine.idleForVoiceSetup()).toBe(false);
  claim.release();
  expect(engine.idleForVoiceSetup()).toBe(true);
  await engine.shutdown();
  expect(engine.idleForVoiceSetup()).toBe(false);
});

it.each([
  ["net", "invite", /net invitation.*accept.*Invitations/i],
  ["net", "leave", /net membership.*join/i],
  ["channel", "invite", /voice channel invitation.*accept.*Invitations/i],
  ["channel", null, /voice channel membership.*join/i],
] as const)("checks the selected %s (%s) before requesting voice access", async (id, value, pattern) => {
  const { membership, routes, failure, token, timeline } = setup();
  if (value) membership.set(id, value);
  else membership.delete(id);
  await routes.listen("channel", 1);
  expect(failure()).toMatch(pattern);
  expect(token).not.toHaveBeenCalled();
  expect(timeline).not.toHaveBeenCalled();
});

it("rejects a detached or unspecified parent rather than treating a separate channel as a main call", async () => {
  const { engine, routes, state, failure, token } = setup();
  await expect(engine.monitorNet({ matrixRoomId: "channel", priority: 1 })).rejects.toThrow(/category/i);
  state.delete("net:m.space.child:channel");
  await routes.talk("channel", 1);
  expect(failure()).toMatch(/category/i);
  expect(token).not.toHaveBeenCalled();
});

it.each(["leave", "invite", "move", "restore"])("rechecks at token completion (%s) before reading keys", async action => {
  const { membership, routes, failure, token, timeline, selected } = setup();
  token.mockImplementationOnce(async () => {
    if (action === "move") selected.net = "other";
    else if (action === "restore") {
      membership.delete("net");
      void routes.reconcile();
      membership.set("net", "join");
    } else membership.set("net", action);
    return Response.json({ token: secret, url: "wss://test.invalid" });
  });
  await routes.talk("channel", 1);
  expect(token).toHaveBeenCalledOnce();
  expect(timeline).not.toHaveBeenCalled();
  expect(failure()).toMatch(action === "move" ? /category/i : action === "invite" ? /net invitation/i : /net membership/i);
});

it("reports the new channel membership even if token authorization fails", async () => {
  const { membership, routes, failure, token } = setup();
  token.mockImplementationOnce(async () => {
    membership.set("channel", "invite");
    return Response.json({ error: "Voice access denied" }, { status: 403 });
  });
  await routes.listen("channel", 1);
  expect(failure()).toMatch(/voice channel invitation/i);
});

it.each([
  ["Voice access denied", /policy.*connect permission/i, /membership|invitation|key/i],
  ["Matrix membership required", /membership.*sync/i, /invitation|connect permission|key/i],
  ["Voice access denied " + secret, /access denied/i, /policy|invitation|key/i],
] as const)("uses only known 403 reasons (%s)", async (error, expected, avoid) => {
  const { routes, failure, token, timeline } = setup();
  token.mockResolvedValueOnce(Response.json({ error }, { status: 403 }));
  await routes.listen("channel", 1);
  expect(failure()).toMatch(expected);
  expect(failure()).not.toMatch(avoid);
  expect(timeline).not.toHaveBeenCalled();
});

it("requires evidence of room encryption before requesting a token", async () => {
  const { routes, failure, token, state } = setup();
  state.delete("channel:m.room.encryption:");
  await routes.talk("channel", 1);
  expect(failure()).toMatch(/room encryption.*owner/i);
  expect(failure()).not.toMatch(/Finish voice setup|invitation/i);
  expect(token).not.toHaveBeenCalled();
});

it.each(["pending", "failed", "exception", "clear", "short"])("does not prescribe setup or connect with %s key data", async action => {
  const { routes, failure, timeline, decrypt } = setup();
  if (action === "exception") decrypt.mockRejectedValueOnce(Error(secret));
  const event = {
    ...keyEvent(),
    getType: () => ["pending", "exception"].includes(action) ? "m.room.encrypted" : keyEvent().getType(),
    shouldAttemptDecryption: () => ["pending", "exception"].includes(action),
    isDecryptionFailure: () => action === "failed",
    isEncrypted: () => action !== "clear",
    getContent: () => action === "short" ? { key: btoa("x") } : keyEvent().getContent(),
  };
  timeline.mockReturnValue({ getEvents: () => [keyEvent(), event] });
  await routes.listen("channel", 1);
  expect(failure()).toMatch(/voice key.*sync/i);
  expect(failure()).not.toMatch(/Finish voice setup|invitation/i);
  expect(media.worker).not.toHaveBeenCalled();
});

it("distinguishes no available key from blocked decryption for a separate call", async () => {
  const { routes, failure } = setup();
  await routes.talk("channel", 1);
  expect(failure()).toMatch(/voice key.*Voice setup/i);
  expect(media.worker).not.toHaveBeenCalled();
});

it("rechecks net membership after Matrix decryption before starting media", async () => {
  const { routes, failure, timeline, decrypt, membership } = setup();
  let pending = true;
  const event = { ...keyEvent(), isBeingDecrypted: () => pending };
  timeline.mockReturnValue({ getEvents: () => [event] });
  decrypt.mockImplementationOnce(async () => { membership.delete("net"); pending = false; });
  await routes.talk("channel", 1);
  expect(decrypt).toHaveBeenCalledOnce();
  expect(media.worker).not.toHaveBeenCalled();
  expect(failure()).toMatch(/net membership/i);
});

it.each(["worker", "enable", "relay"] as const)("separates %s failures from missing keys", async stage => {
  const { routes, timeline, failure } = setup();
  timeline.mockReturnValue({ getEvents: () => [keyEvent()] });
  const fail = () => { throw Error(secret); };
  if (stage === "worker") media.worker.mockImplementationOnce(fail);
  if (stage === "enable") media.enable.mockImplementationOnce(fail);
  if (stage === "relay") media.connect.mockImplementationOnce(fail);
  await routes.talk("channel", 1);
  expect(failure()).toMatch(stage === "relay" ? /voice relay.*network/i : /start.*encryption/i);
  expect(failure()).not.toMatch(/invitation|setup|confirmed/i);
  if (stage !== "relay") expect(media.connect).not.toHaveBeenCalled();
  if (stage !== "worker") expect(media.disconnect).toHaveBeenCalledOnce();
});

it.each(["enable", "connect"] as const)("drops access lost during %s and never publishes a route", async stage => {
  const { membership, routes, timeline, failure, engine } = setup();
  timeline.mockReturnValue({ getEvents: () => [keyEvent()] });
  media[stage].mockImplementationOnce(async () => { membership.delete("channel"); });
  await routes.talk("channel", 1);
  if (stage === "enable") expect(media.connect).not.toHaveBeenCalled();
  expect(media.disconnect).toHaveBeenCalledOnce();
  expect(engine.getLiveKitRoom("channel")).toBeNull();
  expect(failure()).toMatch(/voice channel membership/i);
});

it("joins only the requested encrypted channel muted, then explains a parent revocation", async () => {
  const { membership, routes, timeline, token, seen, mic, failure } = setup();
  timeline.mockReturnValue({ getEvents: () => [keyEvent()] });
  await routes.talk("channel", 1);
  expect(JSON.parse(token.mock.calls[0][1].body).matrixRoomId).toBe("channel");
  expect(media.enable).toHaveBeenCalledWith(true);
  expect(media.connect).toHaveBeenCalledOnce();
  expect(seen.at(-1)).toMatchObject({ primary: "channel", muted: true, error: null });
  expect(mic).not.toHaveBeenCalled();
  membership.set("net", "invite");
  await routes.reconcile();
  expect(failure()).toMatch(/net invitation/i);
  expect(media.disconnect).toHaveBeenCalledOnce();
});

it("never caches a late connection when the parent membership changes without a route event", async () => {
  const { membership, timeline, engine } = setup();
  timeline.mockReturnValue({ getEvents: () => [keyEvent()] });
  media.connect.mockImplementationOnce(async () => { membership.set("net", "invite"); });
  await expect(engine.monitorNet({ matrixRoomId: "channel", parentNetId: "net", priority: 1 }))
    .rejects.toThrow(/net invitation/i);
  expect(engine.getLiveKitRoom("channel")).toBeNull();
  expect(media.disconnect).toHaveBeenCalledOnce();
  expect(media.worker.mock.results[0].value.terminate).toHaveBeenCalledOnce();
});

it.each(["changed", "pending"])("pins the selection at the gesture, before queued joins (%s)", async action => {
  const { membership, state, routes, selected, token, failure } = setup();
  state.set("other:m.space.child:channel", { via: ["test"] });
  state.set("other:org.hailfreq.net.priority:", { value: 1 });
  if (action === "pending") membership.set("net", "invite");
  const join = routes.talk("channel", 1);
  if (action === "changed") selected.net = "other";
  else membership.set("net", "join");
  await join;
  expect(token).not.toHaveBeenCalled();
  expect(failure()).toMatch(action === "pending" ? /net invitation/i : /category/i);
});

it("does not attach a clear publication in an encrypted Lounge call", async () => {
  const { routes, timeline } = setup();
  timeline.mockReturnValue({ getEvents: () => [keyEvent()] });
  await routes.listen("channel", 1);
  const track = { kind: "audio", sid: "sid", attach: vi.fn(), detach: vi.fn() };
  vi.stubGlobal("MediaStream", class {});
  vi.stubGlobal("Audio", class {});
  media.subscribed(track, { isEncrypted: false }, { identity: "peer" });
  expect(track.attach).not.toHaveBeenCalled();
  media.subscribed(track, { isEncrypted: true }, { identity: "peer" });
  expect(track.attach).toHaveBeenCalledOnce();
  await routes.leaveAll();
});

it("cancels a main call before key lookup when its route disappears during authorization", async () => {
  const { engine, timeline, token, state } = setup();
  state.set("net:m.room.encryption:", { algorithm: "m.megolm.v1.aes-sha2" });
  let listed = true;
  const routes = new LoungeRoutes(engine, () => {}, () => listed);
  token.mockImplementationOnce(async () => {
    listed = false;
    return Response.json({ token: secret, url: "wss://test.invalid" });
  });
  await routes.listen("net", 1);
  expect(token).toHaveBeenCalledOnce();
  expect(timeline).not.toHaveBeenCalled();
  expect(media.worker).not.toHaveBeenCalled();
});
