import type { RemoteAudioTrack } from "livekit-client";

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
};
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
  const entry = { owner, net, from, hz: 0, bytes: 0, encrypted };
  const sid = owner + ":" + net + ":" + track.sid;
  receivers.set(sid, entry);
  const timer = window.setInterval(async () => {
    analyser.getFloatFrequencyData(spectrum);
    const peak = Math.max(...spectrum);
    entry.hz =
      peak > -65
        ? Math.round(
            (spectrum.indexOf(peak) * context.sampleRate) / analyser.fftSize,
          )
        : 0;
    try {
      entry.bytes = (await track.getReceiverStats())?.bytesReceived ?? 0;
    } catch {
      /* teardown */
    }
  }, 100);
  return () => {
    clearInterval(timer);
    receivers.delete(sid);
    source.disconnect();
    analyser.disconnect();
    track.detach(sink);
  };
}
