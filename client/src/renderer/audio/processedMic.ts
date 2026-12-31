import type { Processing } from "../voice/voicePrefs";
import { micConstraints } from "./deviceConstraints";
import { prepareFanFilter } from "./fanFilter";

/** Owns one capture, never connects to speakers or a sender. */
export async function openProcessedMic(
  deviceId: string | undefined,
  settings: Processing,
  onFailure: () => void,
  signal?: AbortSignal,
): Promise<{ stream: MediaStream; stop: () => void }> {
  type Filter = Awaited<ReturnType<typeof prepareFanFilter>>;
  let filter: Filter | undefined;
  let filtered: ReturnType<Filter["start"]> | undefined;
  let raw: MediaStream | undefined;
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener("abort", stop);
    raw?.getTracks().forEach(track => {
      track.onended = null;
      track.stop();
    });
    if (filtered) {
      filtered.track.onended = null;
      filtered.stop();
    }
    filter?.close();
  }
  function fail() {
    if (stopped) return;
    stop();
    onFailure();
  }
  try {
    signal?.throwIfAborted();
    if (settings.suppression === "enhanced") filter = await prepareFanFilter(fail, signal);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", stop, { once: true });
    const stream = await navigator.mediaDevices.getUserMedia(micConstraints(deviceId, settings));
    // Permission prompts aren't abortable. Never connect a late grant to the graph.
    if (stopped) {
      stream.getTracks().forEach(track => track.stop());
      throw signal?.reason ?? Error("Microphone stopped");
    }
    raw = stream;
    const [input] = raw.getAudioTracks();
    if (!input || input.readyState === "ended") throw Error("Microphone unavailable");
    input.onended = fail;
    if (!filter) return { stream: raw, stop };
    filtered = filter.start(input);
    filtered.track.onended = fail;
    return { stream: new MediaStream([filtered.track]), stop };
  } catch (error) {
    stop();
    throw error;
  }
}