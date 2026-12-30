import { afterEach, expect, it, vi } from "vitest";
import { VoiceEngine } from "@/renderer/voice/VoiceEngine";
import { LoungeRoutes } from "@/renderer/voice/loungeRoutes";

afterEach(() => { vi.unstubAllGlobals(); });

function engine() {
  const track = { stop: vi.fn() };
  const clone = vi.fn(() => track);
  const raw = { stop: vi.fn(), clone };
  const stream = { getTracks: () => [raw], getAudioTracks: () => [raw] };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const connection = {
    startMicPublishing: vi.fn(async () => {}),
    stopMicPublishing: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
  };
  const gain = { disconnect() {} };
  const room = () => ({ connection, duckGain: gain, volumeGain: gain, trackNodes: new Map(), activeSpeakers: new Set<string>() });
  const nets = new Map([["!voice", room()], ["!listen", room()]]);
  const e = Object.assign(Object.create(VoiceEngine.prototype), {
    nets, joining: 0, duckHangoverTimers: new Map(),
    client: {
      getAccessToken: () => "fixture",
      getRoom: (roomId: string) => ({
        roomId, getMyMembership: () => "join",
        currentState: { getStateEvents: (type: string) => type === "m.room.encryption"
          ? { getContent: () => ({ algorithm: "m.megolm.v1.aes-sha2" }) } : null },
      }),
    },
    audioCtx: {
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
      createAnalyser: () => ({ disconnect() {} }),
    },
    listeners: {},
    selfMonitorNets: new Set(),
    netChirps: new Map(),
    playNetChirp: async () => {},
    localMonitorNodes: new Map(),
  }) as VoiceEngine;
  return { e, track, connection, clone, raw, getUserMedia, stream, nets };
}

it.each(["leave", "revoke"])("%s ends raw Talk capture while Listen remains connected", async action => {
  const { e, track, raw, nets } = engine();
  let allowed = true;
  const routes = new LoungeRoutes(e, () => {}, id => id === "!listen" || allowed);
  await routes.talk("!voice", 1);
  await routes.listen("!listen", 2);
  await routes.toggleMute();
  await routes.press();
  expect(e.getActivePttNet()).toBe("!voice");
  allowed = action !== "revoke";
  await (allowed ? routes.leave("!voice") : routes.reconcile());
  expect([...nets.keys()]).toEqual(["!listen"]);
  expect(track.stop).toHaveBeenCalled();
  expect(raw.stop).toHaveBeenCalledOnce();
});

it("discards late microphone permission after Talk disconnects with Listen still connected", async () => {
  const { e, raw, stream, getUserMedia, nets } = engine();
  let grant!: () => void;
  getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = () => resolve(stream); }));
  const pending = e.startPtt("!voice");
  await e.unmonitorNet("!voice");
  expect([...nets.keys()]).toEqual(["!listen"]);
  grant();
  await pending;
  expect(raw.clone).not.toHaveBeenCalled();
  expect(raw.stop).toHaveBeenCalledOnce();
});

it("a failed publish releases the raw microphone without waiting for key-up", async () => {
  const { e, raw, connection } = engine();
  connection.startMicPublishing.mockRejectedValueOnce(Error("failed"));
  await expect(e.startPtt("!voice")).rejects.toThrow("failed");
  expect(raw.stop).toHaveBeenCalledOnce();
});

it("dropping a listener preserves Talk until release, then the next press captures anew", async () => {
  const { e, raw, track, getUserMedia } = engine();
  await e.startPtt("!voice");
  await e.unmonitorNet("!listen");
  expect(e.getActivePttNet()).toBe("!voice");
  expect(track.stop).not.toHaveBeenCalled();
  expect(raw.stop).not.toHaveBeenCalled();
  await e.stopPtt();
  expect(raw.stop).toHaveBeenCalledOnce();
  await e.startPtt("!voice");
  expect(getUserMedia).toHaveBeenCalledTimes(2);
  await e.stopPtt();
});

it("shares one pending capture with voice activation and keeps it across PTT release", async () => {
  const { e, getUserMedia, raw, track } = engine();
  const press = e.startPtt("!voice");
  const source = await e.getMicSource();
  await press;
  await e.stopPtt();
  expect(track.stop).toHaveBeenCalled();
  expect(raw.stop).not.toHaveBeenCalled();
  expect(await e.getMicSource()).toBe(source);
  expect(getUserMedia).toHaveBeenCalledOnce();
  await e.unmonitorNet("!voice");
  await e.unmonitorNet("!listen");
  expect(raw.stop).toHaveBeenCalledOnce();
});

it("failed voice activation does not retain a later PTT capture", async () => {
  const { e, getUserMedia, raw } = engine();
  getUserMedia.mockRejectedValueOnce(Error("denied"));
  await expect(e.getMicSource()).rejects.toThrow("denied");
  await e.startPtt("!voice");
  await e.stopPtt();
  expect(raw.stop).toHaveBeenCalledOnce();
});

it("a quick release before microphone permission cannot start a transmission", async () => {
  const { e, clone, raw } = engine();
  const pending = e.startPtt("!voice");
  await e.stopPtt();
  await pending;
  expect(clone).not.toHaveBeenCalled();
  expect(raw.stop).toHaveBeenCalledOnce();
  expect(e.getActivePttNet()).toBeFalsy();
});
it("release while publishing immediately stops the outbound track", async () => {
  const { e, connection, track, raw } = engine();
  let finish!: () => void;
  connection.startMicPublishing.mockImplementation(
    () =>
      new Promise<void>((ok) => {
        finish = ok;
      }),
  );
  const pending = e.startPtt("!voice");
  await vi.waitFor(() => expect(finish).toBeDefined());
  const stop = e.stopPtt();
  expect(track.stop).toHaveBeenCalled();
  expect(raw.stop).toHaveBeenCalledOnce();
  finish();
  await Promise.all([pending, stop]);
  expect(connection.stopMicPublishing).toHaveBeenCalled();
  expect(e.getActivePttNet()).toBeFalsy();
});
it("reports keying, publish failure and release independently of the PTT gesture", async () => {
  const { e, getUserMedia, connection } = engine();
  const meter = e.transmission;
  const change = vi.fn();
  expect(meter?.snapshot()).toBeNull();
  const stop = meter.subscribe(change);
  expect(getUserMedia).not.toHaveBeenCalled();
  connection.startMicPublishing.mockRejectedValueOnce(Error("failed"));
  const pending = e.startPtt("!voice");
  expect(meter.snapshot()).toMatchObject({room:"!voice", phase:"starting"});
  await expect(pending).rejects.toThrow();
  expect(meter.snapshot()).toMatchObject({room:"!voice", phase:"failed"});
  await e.startPtt("!voice");
  expect(meter.snapshot()?.phase).not.toBe("failed");
  await e.stopPtt();
  expect(meter.snapshot()).toBeNull();
  expect(change).toHaveBeenCalled();
  stop();
});

it("flags a press on a missing Talk connection without opening the microphone", async () => {
  const { e, getUserMedia, nets } = engine();
  nets.delete("!voice");
  await expect(e.startPtt("!voice")).rejects.toThrow(/not monitoring/);
  expect(e.transmission.snapshot()).toMatchObject({
    room: "!voice", phase: "failed", packets: false, signal: false,
  });
  expect(getUserMedia).not.toHaveBeenCalled();
  await e.stopPtt();
  expect(e.transmission.snapshot()).toBeNull();
});
