import { afterEach, expect, it, vi } from "vitest";
import type { RemoteAudioTrack } from "livekit-client";
import { attachSignal, qualityText, type Signal } from "../../radio/signals";
import { receiverSample } from "../../radio/quality";

function report(audio = {}, pair = {}) {
  const rows = [
    { id: "video", type: "inbound-rtp", kind: "video", jitter: 1 },
    {
      id: "stream",
      type: "inbound-rtp",
      kind: "audio",
      transportId: "link",
      timestamp: 1000,
      bytesReceived: 900,
      jitter: 0.0025,
      packetsReceived: 75,
      packetsLost: 25,
      ...audio,
    },
    {
      id: "other",
      type: "candidate-pair",
      nominated: true,
      currentRoundTripTime: 1,
    },
    { id: "link", type: "transport", selectedCandidatePairId: "active" },
    {
      id: "active",
      type: "candidate-pair",
      currentRoundTripTime: 0.0007,
      ...pair,
    },
  ];
  return new Map(rows.map((row) => [row.id, row]));
}

it("reads inbound audio and its selected transport RTT in ms without exposing RTC identifiers", () => {
  const sample = receiverSample();
  expect(sample(report(), true)).toEqual({
    bytes: 900,
    quality: { jitterMs: 2.5, rttMs: 0.7 },
  });
});

it("uses packet deltas for the last sample window, separately for each receiver", () => {
  const sample = receiverSample();
  sample(report(), true);
  const next = report({
    timestamp: 2000,
    packetsReceived: 124,
    packetsLost: 26,
  });
  expect(sample(next, true).quality?.lossPct).toBe(2);
  expect(receiverSample()(next, true).quality?.lossPct).toBeUndefined();
  const clean = report({
    timestamp: 3000,
    packetsReceived: 174,
    packetsLost: 26,
  });
  expect(sample(clean, true).quality?.lossPct).toBe(0);
});

it.each([
  { packetsReceived: 75 }, // no new packets
  { packetsReceived: 1 },
  { packetsLost: 24 }, // late or reset
  { packetsLost: undefined },
  { packetsLost: -1 },
  { packetsReceived: Infinity },
  { id: "replacement" },
  { ssrc: 2 },
  { timestamp: 900 },
])(
  "does not report loss for a discontinuous or empty window: %o",
  (changes) => {
    const sample = receiverSample();
    sample(report(), true);
    const next = report({ timestamp: 2000, packetsReceived: 90, ...changes });
    expect(sample(next, true).quality?.lossPct).toBeUndefined();
  },
);

it("clears the baseline on opt-out or missing reports, without losing byte metering", () => {
  const sample = receiverSample();
  const next = report({ timestamp: 2000, packetsReceived: 100 });
  sample(report(), true);
  expect(sample(report(), false)).toEqual({ bytes: 900 });
  expect(sample(next, true).quality?.lossPct).toBeUndefined();
  expect(sample(undefined, true)).toEqual({});
  expect(sample(new Map(), true)).toEqual({});
  const after = report({ timestamp: 4000, packetsReceived: 200 });
  expect(sample(after, true).quality?.lossPct).toBeUndefined();
});

it("keeps missing or invalid timings distinct from measured zero", () => {
  const sample = receiverSample();
  const missing = report({ jitter: undefined });
  missing.delete("active");
  expect(sample(missing, true).quality).toEqual({});
  const invalid = report({ jitter: -1 }, { currentRoundTripTime: NaN });
  expect(sample(invalid, true).quality).toEqual({});
  const zero = report({ jitter: 0 }, { currentRoundTripTime: 0 });
  expect(sample(zero, true).quality).toEqual({ jitterMs: 0, rttMs: 0 });
});

it("renders one compact line per stream with LAN precision and explicit gaps", () => {
  expect(qualityText([])).toBe("No incoming audio tracks");
  expect(
    qualityText([
      { from: "captain", quality: { jitterMs: 0.02, rttMs: 0.5, lossPct: 0 } },
      { from: "gunner" },
    ]),
  ).toBe(
    "Idris captain · Jitter <0.1 ms · Loss 0.0% · RTT 0.5 ms\n" +
      "Hammerhead gunner · Jitter — · Loss — · RTT —",
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shares a slow stats poll with bytes, only adds diagnostics when opened and cleans up", async () => {
  vi.useFakeTimers();
  const details = { open: false };
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", { querySelector: () => details });
  vi.stubGlobal("Audio", class {});
  vi.stubGlobal("MediaStream", class {});
  const node = { connect: vi.fn(), disconnect: vi.fn() };
  const analyser = {
    ...node,
    frequencyBinCount: 128,
    getFloatFrequencyData: vi.fn((bins: Float32Array) => {
      bins[56] = 1;
    }),
  };
  const audio = {
    sampleRate: 48000,
    createMediaStreamSource: () => node,
    createAnalyser: () => analyser,
  } as unknown as AudioContext;
  const getRTCStatsReport = vi.fn(async () => report());
  const track = { attach: vi.fn(), detach: vi.fn(), getRTCStatsReport };
  const receivers = new Map<string, Signal>();
  const detach = attachSignal(
    audio,
    {} as GainNode,
    receivers,
    "pilot",
    "orders",
    "captain",
    track as unknown as RemoteAudioTrack,
    true,
  );
  const [signal] = receivers.values();
  await vi.advanceTimersByTimeAsync(1000);
  expect(getRTCStatsReport).toHaveBeenCalledTimes(1);
  expect(analyser.getFloatFrequencyData).toHaveBeenCalledTimes(10);
  expect(signal).toMatchObject({ bytes: 900, hz: 656, encrypted: true });
  expect(signal.quality).toBeUndefined();
  details.open = true;
  await vi.advanceTimersByTimeAsync(1000);
  expect(signal.quality?.jitterMs).toBe(2.5);
  getRTCStatsReport.mockRejectedValueOnce(Error("unavailable"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(signal.quality).toBeUndefined();
  expect(signal.bytes).toBe(900);
  detach();
  expect(receivers.size).toBe(0);
  expect(track.detach).toHaveBeenCalledOnce();
  expect(node.disconnect).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
