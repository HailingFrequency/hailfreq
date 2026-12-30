/// <reference types="vite/client" />
import workletUrl from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import wasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import simdUrl from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import tailUrl from "./fanTail.worklet.ts?worker&url";

// Load only on explicit mic selection. Nothing here connects to the speakers.
export async function prepareFanFilter(onFailure: () => void, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const ctx = new AudioContext({
    sampleRate: 48000,
    latencyHint: "interactive",
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    void ctx.close().catch(() => {});
  };
  signal?.addEventListener("abort", close, { once: true });
  try {
    const lib = import("@sapphi-red/web-noise-suppressor");
    const [{ RnnoiseWorkletNode }, wasmBinary] = await Promise.all([
      lib,
      lib.then(({ loadRnnoise }) => loadRnnoise({ url: wasmUrl, simdUrl })),
      ctx.audioWorklet.addModule(workletUrl),
      ctx.audioWorklet.addModule(tailUrl),
      ctx.resume(),
    ]);
    signal?.throwIfAborted();
    if (
      ctx.sampleRate !== 48000 ||
      ctx.state !== "running" ||
      !WebAssembly.validate(wasmBinary)
    )
      throw Error("Filter unavailable");
    return {
      close,
      // Fresh processor per press: no pre-roll or audio from a previous audience.
      start(input: MediaStreamTrack) {
        const copy = input.clone();
        let source: MediaStreamAudioSourceNode | undefined;
        let node: InstanceType<typeof RnnoiseWorkletNode> | undefined;
        let tail: AudioWorkletNode | undefined;
        let output: MediaStreamAudioDestinationNode | undefined;
        const stop = () => {
          copy.stop();
          output?.stream.getTracks().forEach((track) => track.stop());
          source?.disconnect();
          if (tail) {
            tail.onprocessorerror = null;
            tail.port.postMessage("stop");
            tail.disconnect();
          }
          if (node) {
            node.onprocessorerror = null;
            node.disconnect();
            node.destroy();
          }
        };
        try {
          source = ctx.createMediaStreamSource(new MediaStream([copy]));
          node = new RnnoiseWorkletNode(ctx, { wasmBinary, maxChannels: 1 });
          node.channelCount = 1;
          node.channelCountMode = "explicit";
          node.onprocessorerror = onFailure;
          tail = new AudioWorkletNode(ctx, "hf-fan-tail", {
            outputChannelCount: [1],
          });
          tail.onprocessorerror = onFailure;
          output = ctx.createMediaStreamDestination();
          output.channelCount = 1;
          source.connect(node).connect(tail).connect(output);
          const [track] = output.stream.getAudioTracks();
          if (!track || track.readyState !== "live")
            throw Error("Missing filtered audio");
          copy.enabled = true;
          return { track, stop };
        } catch (error) {
          stop();
          throw error;
        }
      },
    };
  } catch (error) {
    close();
    throw error;
  } finally {
    signal?.removeEventListener("abort", close);
  }
}
