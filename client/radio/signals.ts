import type { RemoteAudioTrack } from "livekit-client";
import { receiverSample, type Quality } from "./quality";

export const labels: Record<string, string> = {
  captain: "Idris captain",
  engineer: "Idris engineer",
  pilot: "Hammerhead pilot",
  gunner: "Hammerhead gunner",
};
export const frequencies: Record<string, number> = {
  captain: 660,
  engineer: 440,
  pilot: 880,
  gunner: 1100,
};

export type Signal = {
  owner: string;
  from: string;
  net: string;
  hz: number;
  bytes: number;
  encrypted: boolean;
  quality?: Quality;
};

function metric(value: number | undefined, unit: string) {
  if (value === undefined) return "—";
  return (value > 0 && value < 0.1 ? "<0.1" : value.toFixed(1)) + unit;
}

export function qualityText(
  signals: Iterable<Pick<Signal, "from" | "quality">>,
) {
  const lines = Array.from(signals, ({ from, quality }) =>
    [
      labels[from],
      `Jitter ${metric(quality?.jitterMs, " ms")}`,
      `Loss ${metric(quality?.lossPct, "%")}`,
      `RTT ${metric(quality?.rttMs, " ms")}`,
    ].join(" · "),
  );
  return lines.join("\n") || "No incoming audio tracks";
}

export function testTone(context: AudioContext, name: string) {
  const osc = context.createOscillator(),
    level = context.createGain(),
    sink = context.createMediaStreamDestination();
  osc.frequency.value = frequencies[name];
  level.gain.value = 0.16;
  osc.connect(level).connect(sink);
  osc.start();
  return { oscillator: osc, track: sink.stream.getAudioTracks()[0] };
}

export function attachSignal(
  context: AudioContext,
  output: GainNode,
  receivers: Map<string, Signal>,
  owner: string,
  net: string,
  from: string,
  track: RemoteAudioTrack,
  encrypted: boolean,
) {
  // Chromium needs an active media sink to pull remote WebRTC audio into Web Audio.
  // Keep it silent: the station mixer below is the only audible output.
  const sink = new Audio();
  sink.muted = true;
  sink.volume = 0;
  track.attach(sink);
  const source = context.createMediaStreamSource(
    new MediaStream([track.mediaStreamTrack]),
  );
  const analyser = context.createAnalyser();
  analyser.fftSize = 4096;
  analyser.smoothingTimeConstant = 0;
  source.connect(analyser);
  analyser.connect(output);
  const spectrum = new Float32Array(analyser.frequencyBinCount);
  const entry: Signal = { owner, net, from, hz: 0, bytes: 0, encrypted };
  const sid = owner + ":" + net + ":" + track.sid;
  receivers.set(sid, entry);
  const timer = window.setInterval(() => {
    analyser.getFloatFrequencyData(spectrum);
    const peak = Math.max(...spectrum);
    entry.hz =
      peak > -65
        ? Math.round(
            (spectrum.indexOf(peak) * context.sampleRate) / analyser.fftSize,
          )
        : 0;
  }, 100);

  const panel = document.querySelector<HTMLDetailsElement>("#diagnostics");
  const sample = receiverSample();
  let pending = false;
  const stats = window.setInterval(async () => {
    if (pending) return;
    pending = true;
    const report = await track.getRTCStatsReport().catch(() => undefined);
    pending = false;
    if (receivers.get(sid) !== entry) return;
    const { bytes, quality } = sample(report, !!panel?.open);
    if (bytes !== undefined) entry.bytes = bytes;
    entry.quality = quality;
  }, 1000);
  return () => {
    clearInterval(timer);
    clearInterval(stats);
    if (receivers.get(sid) === entry) receivers.delete(sid);
    source.disconnect();
    analyser.disconnect();
    track.detach(sink);
  };
}
