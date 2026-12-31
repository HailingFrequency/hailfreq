import { afterEach, expect, it, vi } from "vitest";
import { OperationSession } from "@/renderer/voice/OperationSession";
import { VoiceEngine } from "@/renderer/voice/VoiceEngine";
import { micConstraints } from "@/renderer/audio/deviceConstraints";

const off = { suppression: "off", echoCancellation: false, autoGainControl: true } as const;
const enhanced = { ...off, suppression: "enhanced" } as const;

it.each([[off, false], [{ ...off, suppression: "standard" } as const, true], [enhanced, true]] as const)(
  "applies %o in the browser before local processing", (settings, noiseSuppression) => {
    expect(micConstraints("selected", settings)).toEqual({ audio: {
      noiseSuppression, echoCancellation: false, autoGainControl: true,
      deviceId: { exact: "selected" }, channelCount: 1, sampleRate: 48000,
    } });
  },
);
vi.mock("@sapphi-red/web-noise-suppressor", () => ({ loadRnnoise: async () => new ArrayBuffer(0) }));
const prepare = vi.hoisted(() => vi.fn());
vi.mock("@/renderer/audio/fanFilter", () => ({ prepareFanFilter: prepare }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  prepare.mockReset();
});

function microphone() {
  const outgoing = { stop: vi.fn() };
  const raw = { readyState: "live", stop: vi.fn(), clone: vi.fn(), onended: null as null | (() => void) };
  const filtered = { ...raw, stop: vi.fn(), clone: vi.fn(() => outgoing) };
  const stream = { getTracks: () => [raw], getAudioTracks: () => [raw] };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaStream", class {
    constructor(private tracks: unknown[]) {}
    getAudioTracks() { return this.tracks; }
    getTracks() { return this.tracks; }
  });
  const stop = vi.fn(() => filtered.stop());
  const filter = { start: vi.fn(() => ({ track: filtered, stop })), close: vi.fn() };
  prepare.mockResolvedValue(filter);
  return { outgoing, raw, filtered, filter, getUserMedia, stream, stop };
}

it("isolates the preview, releases both stages on processor error and ignores stale callbacks", async () => {
  const { openProcessedMic } = await import("@/renderer/audio/processedMic");
  const { raw, filtered, filter, getUserMedia, stop } = microphone();
  const failed = vi.fn();
  const preview = await openProcessedMic("selected", enhanced, failed);
  expect(getUserMedia).toHaveBeenCalledWith(micConstraints("selected", enhanced));
  expect(filter.start).toHaveBeenCalledWith(raw);
  expect(preview.stream.getAudioTracks()[0]).toBe(filtered);
  const fail = prepare.mock.calls[0][0];
  fail();
  expect(failed).toHaveBeenCalledOnce();
  expect(raw.stop).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(filter.close).toHaveBeenCalledOnce();
  preview.stop();
  fail();
  expect(failed).toHaveBeenCalledOnce();
  expect(raw.stop).toHaveBeenCalledOnce();
});
function lounge() {
  const devices = microphone();
  const connection = {
    startMicPublishing: vi.fn(async () => {}), stopMicPublishing: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
  };
  const gain = { disconnect: vi.fn() };
  const net = { connection, duckGain: gain, volumeGain: gain, trackNodes: new Map(), activeSpeakers: new Set<string>() };
  const analyser = { disconnect: vi.fn(), getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0.25) };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const createMediaStreamSource = vi.fn(() => source);
  const engine = Object.assign(Object.create(VoiceEngine.prototype), {
    audioCtx: { createMediaStreamSource, createAnalyser: () => analyser, close: vi.fn() },
    nets: new Map([["talk", net], ["listen", net]]), joining: 0, duckHangoverTimers: new Map(),
    listeners: {}, selfMonitorNets: new Set(), netChirps: new Map(), localMonitorNodes: new Map(),
    playNetChirp: vi.fn(),
  }) as VoiceEngine;
  return { ...devices, engine, source, analyser, createMediaStreamSource, connection };
}

it.each(["processor", "input", "output"])("meters, analyses and sends the same enhanced source, then cuts TX on %s loss", async loss => {
  vi.useFakeTimers();
  const { engine, source, analyser, createMediaStreamSource, connection, outgoing, raw, filtered, filter, stop } = lounge();
  const failed = vi.fn();
  engine.setProcessing(enhanced);
  const unsubscribe = engine.onInputFailure(failed);
  const level = vi.fn();
  const endMeter = engine.subscribeMicLevel(level);
  expect(await engine.getMicSource("voice")).toBe(source);
  await engine.startPtt("talk");
  expect(createMediaStreamSource).toHaveBeenCalledOnce();
  expect(createMediaStreamSource.mock.calls[0][0].getAudioTracks()[0]).toBe(filtered);
  expect(source.connect).toHaveBeenCalledWith(analyser);
  expect(connection.startMicPublishing).toHaveBeenCalledWith(outgoing);
  expect(raw.clone).not.toHaveBeenCalled();
  vi.advanceTimersByTime(33);
  expect(level).toHaveBeenLastCalledWith(0.25);
  if (loss === "processor") prepare.mock.calls[0][0]();
  else (loss === "input" ? raw : filtered).onended!();
  expect(outgoing.stop).toHaveBeenCalled();
  expect(raw.stop).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(filter.close).toHaveBeenCalledOnce();
  expect(source.disconnect).toHaveBeenCalled();
  expect(connection.stopMicPublishing).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(33);
  expect(level).toHaveBeenLastCalledWith(0);
  endMeter();
  unsubscribe();
});
it("immediately releases pending permission, accepts a new request and discards the old grant before filtering", async () => {
  const { engine, stream, getUserMedia, filter, raw, source } = lounge();
  engine.setProcessing(enhanced);
  let grant!: () => void;
  getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = () => resolve(stream); }));
  const permission = engine.getMicSource("voice");
  const denied = expect(permission).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(grant).toBeDefined());
  engine.releaseVoiceInput();
  expect(filter.close).toHaveBeenCalledOnce();
  await denied;
  engine.setProcessing(off);
  const next = { ...raw, stop: vi.fn() };
  getUserMedia.mockResolvedValueOnce({ getAudioTracks: () => [next], getTracks: () => [next] });
  expect(await engine.getMicSource()).toBe(source);
  grant();
  await vi.waitFor(() => expect(raw.stop).toHaveBeenCalledOnce());
  expect(filter.start).not.toHaveBeenCalled();
  expect(next.stop).not.toHaveBeenCalled();
  engine.releaseVoiceInput();
  expect(next.stop).toHaveBeenCalledOnce();
});

it("cancels an enhanced press during filter setup without ever asking permission", async () => {
  const { engine, filter, getUserMedia } = lounge();
  engine.setProcessing(enhanced);
  const press = engine.startPtt("talk");
  engine.releaseVoiceInput();
  await press;
  expect(filter.close).toHaveBeenCalledOnce();
  expect(getUserMedia).not.toHaveBeenCalled();
});
it.each([[enhanced, false], [enhanced, true], [off, true]] as const)(
  "Ship uses %o and extra opt-in %s with exactly one fresh filter per audience", async (processing, extra) => {
    const { filter, getUserMedia, raw, stop } = microphone();
    const engine = new VoiceEngine({ on: vi.fn(), off: vi.fn(), getHomeserverUrl: () => "https://test" } as any);
    vi.spyOn(engine, "ensureAudio").mockImplementation(() => {});
    engine.setProcessing(processing);
    const lease = engine.claimStation(vi.fn());
    const routes = ["crew", "orders"].map(net => ({ net, circuitId: net, publish: true }));
    const radio = { transmit: vi.fn(), release: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    const session = new OperationSession({} as any, { routes } as any, lease, radio as any);
    session.ready = true;
    await session.selectMic(extra);
    expect(prepare).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledWith(micConstraints(undefined, processing));
    session.toggleMute();
    for (const route of routes) {
      await session.press(route as any);
      session.release();
    }
    expect(filter.start).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(raw.clone).not.toHaveBeenCalled();
    session.close();
    await engine.shutdown();
  },
);
it.each(["device", "disconnect", "shutdown"])("%s cuts live activation even before async teardown completes", async action => {
  const { engine, raw, filter, outgoing } = lounge();
  engine.setProcessing(enhanced);
  await engine.getMicSource();
  await engine.startPtt("talk");
  const pending = action === "device" ? engine.setAudioDevices({ inputDeviceId: "different" })
    : action === "disconnect" ? engine.unmonitorNet("talk") : engine.shutdown();
  expect(raw.stop).toHaveBeenCalledOnce();
  expect(outgoing.stop).toHaveBeenCalled();
  expect(filter.close).toHaveBeenCalledOnce();
  await pending;
});

it("never publishes a raw track when filter construction fails", async () => {
  const { engine, raw, filter, connection } = lounge();
  engine.setProcessing(enhanced);
  filter.start.mockImplementationOnce(() => { throw Error("filter unavailable"); });
  await expect(engine.startPtt("talk")).rejects.toThrow("filter unavailable");
  expect(filter.close).toHaveBeenCalledOnce();
  expect(raw.stop).toHaveBeenCalledOnce();
  expect(raw.clone).not.toHaveBeenCalled();
  expect(connection.startMicPublishing).not.toHaveBeenCalled();
});
it("closes the local filter context synchronously when cancelled during worklet loading", async () => {
  const { prepareFanFilter } = await vi.importActual<typeof import("@/renderer/audio/fanFilter")>("@/renderer/audio/fanFilter");
  const close = vi.fn(async () => {});
  let reject!: () => void;
  const loading = new Promise<void>((_, fail) => { reject = () => fail(Error("cancelled")); });
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: () => loading };
    resume = async () => {};
    close = close;
  });
  const request = new AbortController();
  const ready = prepareFanFilter(vi.fn(), request.signal);
  request.abort();
  const immediate = close.mock.calls.length;
  reject();
  await expect(ready).rejects.toThrow();
  expect(immediate).toBe(1);
  expect(close).toHaveBeenCalledOnce();
});
it("fails closed if a Ship worklet cannot be created on press", async () => {
  const { raw, stream, filter } = microphone();
  const route = { net: "crew", circuitId: "crew", publish: true };
  const lease = { enhanced: true, capture: async () => stream, release: vi.fn() };
  const radio = { transmit: vi.fn(), close: vi.fn(async () => {}) };
  const failed = vi.fn();
  const session = new OperationSession({} as any, { routes: [route] } as any, lease as any, radio as any, failed);
  session.ready = true;
  await session.selectMic();
  session.toggleMute();
  filter.start.mockImplementationOnce(() => { throw Error("worklet unavailable"); });
  await expect(session.press(route as any)).rejects.toThrow("worklet unavailable");
  expect(session.closed).toBe(true);
  expect(raw.stop).toHaveBeenCalledOnce();
  expect(filter.close).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledOnce();
  expect(radio.transmit).not.toHaveBeenCalled();
});
