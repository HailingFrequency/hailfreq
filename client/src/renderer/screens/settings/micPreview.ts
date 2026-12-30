import { openProcessedMic } from "../../audio/processedMic";
import type { Processing } from "../../voice/voicePrefs";

export type PreviewState = "starting" | "recording" | "playing" | "complete" | "failed";

/** A single opt-in, local recording. Never connects the mic to a call or speakers. */
export function startPreview(
  input: string | undefined,
  output: string | undefined,
  processing: Processing,
  status: (state: PreviewState) => void,
  level: (db: number) => void,
) {
  const controller = new AbortController();
  let stopped = false;
  let mic: Awaited<ReturnType<typeof openProcessedMic>> | undefined;
  let context: AudioContext | undefined;
  let meter: ReturnType<typeof setInterval> | undefined;
  let duration: ReturnType<typeof setTimeout> | undefined;
  let recorder: MediaRecorder | undefined;
  let audio: HTMLAudioElement | undefined;
  let url: string | undefined;
  const chunks: Blob[] = [];
  const deadline = setTimeout(fail, 15000);

  function releaseCapture() {
    clearInterval(meter);
    clearTimeout(duration);
    mic?.stop();
    mic = undefined;
    void context?.close().catch(() => {});
    context = undefined;
  }

  function dispose() {
    if (stopped) return;
    stopped = true;
    clearTimeout(deadline);
    if (recorder) {
      recorder.onstop = recorder.onerror = recorder.ondataavailable = null;
      if (recorder.state !== "inactive") {
        try { recorder.stop(); } catch { /* Release the stream even if the encoder failed. */ }
      }
      recorder = undefined;
    }
    releaseCapture();
    controller.abort();
    if (audio) {
      audio.onended = audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audio = undefined;
    }
    if (url) URL.revokeObjectURL(url);
    chunks.length = 0;
  }

  function fail() {
    if (stopped) return;
    dispose();
    status("failed");
  }

  async function replay() {
    if (stopped) return;
    if (!chunks.length || !recorder) return fail();
    audio = new Audio();
    audio.onerror = fail;
    audio.onended = () => {
      if (stopped) return;
      dispose();
      status("complete");
    };
    // A missing or rejected selected sink must not fall back to speakers.
    if (output) await audio.setSinkId(output);
    if (stopped) return;
    url = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType }));
    audio.src = url;
    status("playing");
    await audio.play();
  }

  async function record() {
    const opened = await openProcessedMic(input, processing, fail, controller.signal);
    if (stopped) return opened.stop();
    mic = opened;
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(mic.stream).connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    meter = setInterval(() => {
      analyser.getFloatTimeDomainData(data);
      let energy = 0;
      for (const sample of data) energy += sample * sample;
      level(Math.max(-70, Math.round(10 * Math.log10(energy / data.length))));
    }, 80);
    recorder = new MediaRecorder(mic.stream);
    recorder.onerror = fail;
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    // A premature end isn't a successful recording.
    recorder.onstop = fail;
    recorder.start();
    status("recording");
    duration = setTimeout(() => {
      if (stopped || !recorder || recorder.state !== "recording") return fail();
      recorder.onstop = () => void replay().catch(fail);
      try {
        recorder.stop();
        releaseCapture();
      } catch {
        fail();
      }
    }, 3000);
  }
  status("starting");
  void record().catch(fail);
  return dispose;
}
