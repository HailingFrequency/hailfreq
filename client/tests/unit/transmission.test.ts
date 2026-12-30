import { afterEach, expect, it, vi } from "vitest";
import { Transmission } from "../../src/renderer/voice/transmission";
import type { Room } from "livekit-client";

afterEach(() => vi.useRealTimers());
function fixture() {
  vi.useFakeTimers();
  const track = { enabled: true, muted: false, readyState: "live" } as MediaStreamTrack;
  const input = { rms: 0, packets: 400, ssrc: 1 };
  const stats = async () =>
    new Map([
      [
        "audio",
        { type: "outbound-rtp", kind: "audio", ssrc: input.ssrc, packetsSent: input.packets },
      ],
      ["decoy", { type: "outbound-rtp", kind: "video", ssrc: 22, packetsSent: Date.now() }],
    ]) as unknown as RTCStatsReport;
  const sender = { track, getStats: vi.fn(stats) };
  const pub = {
    isEncrypted: true,
    isMuted: false,
    source: "microphone",
    track: { sender, mediaStreamTrack: track },
  };
  const room = {
    state: "connected",
    isE2EEEnabled: true,
    localParticipant: { isE2EEEnabled: true, getTrackPublication: () => pub },
  };
  const meter = new Transmission();
  const analyser = {
    context: { state: "running" },
    getFloatTimeDomainData: (samples: Float32Array) => samples.fill(input.rms),
  } as unknown as AnalyserNode;
  meter.reset("net");
  const publish = () => meter.watch("net", room as unknown as Room, track, () => analyser);
  return { track, input, sender, pub, room, meter, publish };
}

it("needs rising audio packet counts AND mic signal, not a PTT press or silence packets", async () => {
  const { meter, input, publish } = fixture();
  input.rms = 0.05;
  publish();
  await vi.advanceTimersByTimeAsync(320);
  expect(meter.snapshot()?.phase).toBe("starting");
  input.packets++;
  await vi.advanceTimersByTimeAsync(300);
  expect(meter.snapshot()).toMatchObject({
    phase: "sending",
    room: "net",
    signal: true,
    packets: true,
    encrypted: true,
  });
  expect(meter.snapshot()!.level).toBeGreaterThan(0);
  input.rms = 0;
  for (let i = 0; i < 6; i++) {
    input.packets++;
    await vi.advanceTimersByTimeAsync(250);
  }
  expect(meter.snapshot()).toMatchObject({ phase: "quiet", signal: false, packets: true, level: 0 });
  meter.reset();
  expect(vi.getTimerCount()).toBe(0);
});
it("distinguishes stopped packet counters from unavailable telemetry", async () => {
  const { meter, input, publish, sender } = fixture();
  input.rms = 0.09;
  publish();
  await vi.advanceTimersByTimeAsync(2000);
  expect(meter.snapshot()).toMatchObject({ phase: "failed", packets: false, signal: true });
  sender.getStats.mockRejectedValue(Error("unavailable"));
  await vi.advanceTimersByTimeAsync(2000);
  expect(meter.snapshot()?.phase).toBe("unknown");
  meter.reset();
});

it("drops green immediately for a different sender track, unconfirmed encryption or a changed stream", async () => {
  const { meter, input, publish, sender, pub } = fixture();
  input.rms = 0.04;
  publish();
  await vi.advanceTimersByTimeAsync(100);
  input.packets++;
  await vi.advanceTimersByTimeAsync(300);
  expect(meter.snapshot()?.phase).toBe("sending");
  input.ssrc++;
  await vi.advanceTimersByTimeAsync(240);
  expect(meter.snapshot()?.packets).toBe(false);
  pub.isEncrypted = false;
  await vi.advanceTimersByTimeAsync(100);
  expect(meter.snapshot()).toMatchObject({ encrypted: false, phase: "failed" });
  pub.isEncrypted = true;
  sender.track = { ...sender.track };
  await vi.advanceTimersByTimeAsync(100);
  expect(meter.snapshot()).toMatchObject({ phase: "failed", packets: false });
  meter.reset();
});

it("stops polling on release and never leaks a delayed report into the next press", async () => {
  const { meter, publish, sender } = fixture();
  let done!: (r: RTCStatsReport) => void;
  sender.getStats.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  publish();
  await vi.advanceTimersByTimeAsync(2300);
  expect(meter.snapshot()?.phase).toBe("unknown");
  expect(sender.getStats).toHaveBeenCalledOnce();
  meter.reset();
  meter.reset("other");
  done(new Map() as unknown as RTCStatsReport);
  await vi.advanceTimersByTimeAsync(500);
  expect(meter.snapshot()).toMatchObject({ room: "other", phase: "starting", packets: false });
  expect(vi.getTimerCount()).toBe(0);
});
it("reports an unavailable mic analyser as unknown even when audio packets advance", async () => {
  const { meter, input, room, track } = fixture();
  let suspended = true;
  const mic = {
    context: {
      get state() {
        return suspended ? "suspended" : "running";
      },
    },
    getFloatTimeDomainData: (buf: Float32Array) => {
      buf.fill(0.06);
    },
  } as unknown as AnalyserNode;
  meter.watch("net", room as unknown as Room, track, () => mic);
  await vi.advanceTimersByTimeAsync(120);
  input.packets++;
  await vi.advanceTimersByTimeAsync(360);
  expect(meter.snapshot()).toMatchObject({ phase: "unknown", level: 0, packets: true });
  suspended = false;
  await vi.advanceTimersByTimeAsync(120);
  expect(meter.snapshot()?.phase).toBe("sending");
  meter.reset();
});
