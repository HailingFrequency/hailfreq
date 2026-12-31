import { afterEach, expect, it, vi } from "vitest";
import { openProcessedMic } from "../../src/renderer/audio/processedMic";
import { defaultVoicePrefs } from "../../src/renderer/voice/voicePrefs";
import { startPreview } from "../../src/renderer/screens/settings/micPreview";

vi.mock("../../src/renderer/audio/processedMic", () => ({ openProcessedMic: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

function devices() {
  vi.useFakeTimers();
  const stop = vi.fn();
  const close = vi.fn(async () => {});
  const play = vi.fn(async () => {});
  const pause = vi.fn();
  const setSinkId = vi.fn(async (_sink: string) => {});
  const status = vi.fn();
  const level = vi.fn();
  const create = vi.spyOn(URL, "createObjectURL");
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const mic = { stream: {} as MediaStream, stop };
  vi.mocked(openProcessedMic).mockResolvedValue(mic);
  vi.stubGlobal("AudioContext", class {
    close = close;
    createMediaStreamSource() { return { connect: vi.fn() }; }
    createAnalyser() { return { getFloatTimeDomainData: (data: Float32Array) => data.fill(.2) }; }
  });
  vi.stubGlobal("MediaRecorder", class {
    state = "inactive";
    mimeType = "audio/webm";
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["sample"]) });
      this.onstop?.();
    }
    ondataavailable?: (ev: {data: Blob}) => void;
    onstop?: () => void;
  });
  vi.stubGlobal("Audio", class {
    play = play; pause = pause; setSinkId = setSinkId;
    removeAttribute() {} load() {}
  });
  const processing = defaultVoicePrefs().processing;
  const start = () => startPreview("mic", "headset", processing, status, level);
  return { stop, close, play, pause, setSinkId, status, level, create, revoke, mic, start, processing };
}

it("meters processed audio, releases capture before replay at the chosen sink and disposes on cancel", async () => {
  const x = devices();
  const cancel = x.start();
  expect(openProcessedMic).toHaveBeenCalledWith("mic", x.processing, expect.any(Function), expect.any(AbortSignal));
  await vi.advanceTimersByTimeAsync(200);
  expect(x.level).toHaveBeenCalledWith(expect.any(Number));
  expect(x.play).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3000);
  expect(x.stop).toHaveBeenCalledBefore(x.play);
  expect(x.close).toHaveBeenCalledTimes(1);
  expect(x.setSinkId).toHaveBeenCalledWith("headset");
  expect(x.setSinkId).toHaveBeenCalledBefore(x.play);
  cancel();
  expect(x.pause).toHaveBeenCalled();
  expect(x.revoke).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("disposes a late microphone grant without ever playing", async () => {
  const x = devices();
  const deferred = Promise.withResolvers<typeof x.mic>();
  vi.mocked(openProcessedMic).mockReturnValueOnce(deferred.promise);
  x.start()();
  deferred.resolve(x.mic);
  await vi.runAllTimersAsync();
  expect(x.stop).toHaveBeenCalledOnce();
  expect(x.play).not.toHaveBeenCalled();
});

it("does not leak a private recording to the default sink if routing fails", async () => {
  const x = devices();
  x.setSinkId.mockRejectedValueOnce(new Error());
  x.start();
  await vi.advanceTimersByTimeAsync(4000);
  expect(x.play).not.toHaveBeenCalled();
  expect(x.status).toHaveBeenLastCalledWith("failed");
  expect(x.create).not.toHaveBeenCalled();
  expect(x.stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("stops capture even when the recorder fails to finalize", async () => {
  const x = devices();
  vi.spyOn(MediaRecorder.prototype, "stop").mockImplementation(() => { throw Error("encoder ended"); });
  x.start();
  await vi.advanceTimersByTimeAsync(3200);
  expect(x.status).toHaveBeenLastCalledWith("failed");
  expect(x.stop).toHaveBeenCalledOnce();
  expect(x.close).toHaveBeenCalledOnce();
  expect(x.play).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("tears down on a processing failure during a recording and never replays it", async () => {
  const x = devices();
  x.start();
  await vi.advanceTimersByTimeAsync(100);
  vi.mocked(openProcessedMic).mock.calls.at(-1)![2]();
  await vi.runAllTimersAsync();
  expect(x.status).toHaveBeenLastCalledWith("failed");
  expect(x.close).toHaveBeenCalledOnce();
  expect(x.stop).toHaveBeenCalledOnce();
  expect(x.play).not.toHaveBeenCalled();
});

it("aborts a hung permission request on timeout and ignores late completion", async () => {
  const x = devices();
  const deferred = Promise.withResolvers<typeof x.mic>();
  vi.mocked(openProcessedMic).mockReturnValueOnce(deferred.promise);
  x.start();
  await vi.advanceTimersByTimeAsync(15000);
  expect(vi.mocked(openProcessedMic).mock.calls.at(-1)![3]?.aborted).toBe(true);
  deferred.resolve(x.mic);
  await vi.runAllTimersAsync();
  expect(x.status).toHaveBeenLastCalledWith("failed");
  expect(x.stop).toHaveBeenCalledOnce();
  expect(x.play).not.toHaveBeenCalled();
});
