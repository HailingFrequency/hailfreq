import { isE2EESupported } from "livekit-client";
import { ShipRadio, type Grant } from "../src/renderer/voice/ShipRadio";
import {
  attachSignal,
  qualityText,
  testTone,
  labels,
  frequencies,
  type Signal,
} from "./signals";

const wireless = location.origin === "http://127.0.0.1:18787";
const mobileLabel = wireless
  ? "Nightfall · Wi-Fi radio"
  : "Nightfall · USB radio";

type SeatRoute = Grant & { key: number[] };
type Assignment = { identity: string; primary: string; routes: SeatRoute[] };
declare global {
  interface Window {
    startStation?: (seat: Assignment) => void;
    stationSnapshot: () => unknown;
  }
}

// Called once from the local launcher, not from a URL, storage, or a public room list.
window.startStation = ({ identity, primary, routes }) => {
  delete window.startStation;
  const crew = routes.find((r) => r.net === primary && r.publish);
  if (!crew || !labels[identity]) throw Error("Missing crew assignment");
  const cast = routes.find((r) => r.net !== primary && r.publish);
  const monitor = routes.find((r) => !r.publish);
  const main = document.querySelector("main")!;
  const el = (id: string) => document.getElementById(id)!;
  const button = (id: string) => el(id) as HTMLButtonElement;
  const signals = new Map<string, Signal>();
  document.title = el("name").textContent = labels[identity];
  button("cast").hidden = button("castTone").hidden = !cast;
  button("monitor").hidden = !monitor;
  const destinations = (r: Grant) =>
    r.audience.map((id) => labels[id]).join(", ");
  el("audience").textContent =
    `Crew → ${destinations(crew)}` +
    (cast ? ` · Orders → ${destinations(cast)} (if listening)` : "");

  let radio: ShipRadio | undefined;
  let context: AudioContext | undefined;
  let output: GainNode | undefined;
  let speaker = identity === "pilot",
    muted = true,
    changing = false,
    requesting = false;
  let mic: MediaStreamTrack | undefined,
    requestId = 0;
  let oscillator: OscillatorNode | undefined;
  let heldBy: string | undefined;
  let message = "Offline";
  let epoch = 0;
  async function checkLink(minimum: number, previous?: number) {
    const response = await fetch("/link", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) throw Error("Link unavailable");
    const [current, links] = await response.json();
    if (
      !Number.isInteger(links) ||
      links < minimum ||
      !Number.isInteger(current) ||
      (previous !== undefined && current !== previous)
    )
      throw Error("Link lost");
    return current;
  }
  let joinedBefore = false;
  let rejoinMs: number | undefined;
  const ready = () => main.dataset.state === "ready";
  const listening = () => !!monitor && !!radio?.nets.includes(monitor.net);
  const latched = () => !!oscillator && !heldBy;
  const text = (id: string, value: string) => {
    if (el(id).textContent !== value) el(id).textContent = value;
  };
  function paint() {
    const live = ready(),
      tx = radio?.tx;
    text(
      "status",
      tx
        ? `${latched() ? "Test tone" : "Transmitting"} · ${tx === primary ? "Crew" : "Orders"}`
        : message,
    );
    button("join").disabled = main.dataset.state !== "idle";
    button("leave").disabled = !live || changing;
    button("speaker").disabled = !live;
    button("speaker").setAttribute("aria-pressed", String(speaker));
    text("speaker", speaker ? "Speaker on" : "Speaker off");
    if (output) output.gain.value = live && speaker ? 0.28 : 0;
    text(
      "listen",
      live
        ? `Listening: ${crew!.receiveFrom.map((id) => labels[id]).join(", ")}${listening() ? " + Idris captain" : ""}`
        : "No active channels",
    );
    button("monitor").disabled = !live || changing;
    button("monitor").classList.toggle("on", listening());
    text(
      "monitor",
      changing
        ? "Updating…"
        : listening()
          ? "Stop listening to captain"
          : "Listen to captain",
    );
    text(
      "input",
      requesting
        ? "Waiting for microphone permission…"
        : mic
          ? "Microphone selected · Headphones recommended"
          : "Test input · Microphone off",
    );
    button("mic").disabled = !live || !!tx || requesting;
    text("mic", mic ? "Release microphone" : "Use microphone…");
    button("mute").disabled = !live || requesting || latched();
    text("mute", muted ? "Unmute" : "Mute");
    button("stop").disabled = !live;
    for (const [id, route] of [
      ["crew", crew],
      ["cast", cast],
    ] as const) {
      if (!route) continue;
      const active = tx === route.net;
      button(id).disabled =
        !live || muted || requesting || (!!tx && (!active || latched()));
      button(id).classList.toggle("on", active && !!heldBy);
      const tone = id + "Tone";
      button(tone).disabled =
        !live || !!mic || requesting || !!heldBy || (!!tx && !active);
      button(tone).classList.toggle("on", active && latched());
      text(
        tone,
        active && latched()
          ? "Stop tone"
          : `${id === "crew" ? "Crew" : "Orders"} · ${frequencies[identity]} Hz`,
      );
    }
  }
  function meters() {
    const lines = [...signals.values()].map(
      (t) =>
        `${labels[t.from]} · ${t.hz ? t.hz + " Hz" : "quiet"} · ${t.bytes.toLocaleString()} B`,
    );
    text("rx", lines.join("\n") || "No incoming audio tracks");
    text("quality", qualityText(signals.values()));
  }
  function release() {
    heldBy = undefined;
    oscillator?.stop();
    oscillator?.disconnect();
    oscillator = undefined;
    void radio?.release();
    paint();
  }
  function stopAll() {
    muted = true;
    requestId++;
    requesting = false;
    mic?.stop();
    mic = undefined;
    release();
  }
  async function leave(reason = "Offline") {
    if (main.dataset.state === "closing") return;
    main.dataset.state = "closing";
    message = reason;
    stopAll();
    const old = radio;
    radio = undefined;
    try {
      await old?.close();
    } catch {
      message = "Disconnect interrupted · relaunch to retry";
    }
    await context?.close();
    context = undefined;
    output = undefined;
    signals.clear();
    main.dataset.state = "idle";
    changing = false;
    paint();
    meters();
  }
  async function join() {
    const started = performance.now();
    main.dataset.state = "connecting";
    message = "Joining…";
    paint();
    const audio = new AudioContext({ sampleRate: 48000 });
    context = audio;
    const gain = audio.createGain();
    output = gain;
    gain.gain.value = 0;
    gain.connect(audio.destination);
    const session: ShipRadio = new ShipRadio({
      identity,
      url: wireless ? "ws://127.0.0.1:18787" : "ws://127.0.0.1:7880",
      worker: () => new Worker("/worker.js", { type: "module" }),
      receive: (net, from, track, encrypted) =>
        attachSignal(
          audio,
          gain,
          signals,
          identity,
          net,
          from,
          track,
          encrypted,
        ),
      failure: (reason) => {
        if (radio === session) void leave(reason);
      },
    });
    radio = session;
    try {
      await audio.resume();
      if (wireless && radio === session) {
        // Android may still have cellular data while the Wi-Fi link is down.
        // Check this paired gateway before fetching the encryption worker;
        // a failed worker download otherwise surfaces as an encryption error.
        try {
          await checkLink(0);
        } catch {
          if (radio === session)
            void leave("Check Wi-Fi and the companion, then tap Join");
          return;
        }
      }
      for (const route of routes) {
        if (radio !== session) return;
        if (route.publish) await session.join(route, new Uint8Array(route.key));
      }
      if (radio !== session) return;
      if (wireless) {
        const current = await checkLink(session.nets.length);
        if (radio !== session) return;
        epoch = current;
      }
      main.dataset.state = "ready";
      rejoinMs = joinedBefore
        ? Math.round(performance.now() - started)
        : undefined;
      joinedBefore = true;
      message =
        rejoinMs === undefined
          ? "Connected"
          : `Rejoined muted · ${rejoinMs} ms from Join`;
      paint();
    } catch {
      if (radio === session) void leave("Unable to join · retry or relaunch");
    }
  }
  button("join").onclick = () =>
    void join().catch(() => leave("Audio unavailable"));
  button("leave").onclick = () => void leave();
  button("speaker").onclick = () => {
    speaker = !speaker;
    void context?.resume();
    paint();
  };
  button("monitor").onclick = async () => {
    const session = radio;
    if (!session || !monitor || !ready() || changing) return;
    changing = true;
    paint();
    try {
      if (listening()) await session.leave(monitor.net);
      else await session.join(monitor, new Uint8Array(monitor.key));
    } catch {
      if (session === radio) void leave("Monitor interrupted");
    } finally {
      if (session === radio) {
        changing = false;
        paint();
      }
    }
  };
  button("stop").onclick = stopAll;
  button("mute").onclick = () => {
    muted = !muted;
    if (muted) release();
    else paint();
  };
  button("mic").onclick = async () => {
    if (mic) {
      stopAll();
      return;
    }
    muted = true;
    requesting = true;
    const id = ++requestId;
    paint();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (requestId !== id || !ready()) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const input = stream.getAudioTracks()[0];
      if (!input || input.readyState !== "live") throw Error("No audio input");
      input.enabled = false;
      mic = input;
      input.onended = () => {
        if (input === mic) stopAll();
      };
      message = "Connected";
    } catch {
      if (id === requestId)
        message = "Microphone unavailable · test tones only";
    } finally {
      if (id === requestId) {
        requesting = false;
        paint();
      }
    }
  };

  // A latched signal is always synthetic. A real mic can only be cloned for a held press.
  function begin(route: Grant, press?: string) {
    const session = radio;
    if (
      !session ||
      !context ||
      !ready() ||
      session.tx ||
      requesting ||
      (press ? muted : !!mic)
    )
      return;
    let track: MediaStreamTrack;
    if (mic) {
      if (mic.readyState !== "live") {
        stopAll();
        return;
      }
      track = mic.clone();
      track.enabled = true;
    } else {
      const tone = testTone(context, identity);
      oscillator = tone.oscillator;
      track = tone.track;
    }
    heldBy = press;
    if (!press) muted = true;
    void session.transmit(route.net, track).catch(() => {
      if (session === radio) void leave("Transmission failed");
    });
    paint();
  }
  function end(press: string) {
    if (heldBy === press) release();
  }
  function bind(id: string, route: Grant) {
    const hold = button(id);
    hold.onpointerdown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      hold.setPointerCapture(e.pointerId);
      begin(route, "ptr" + e.pointerId);
    };
    hold.onpointerup =
      hold.onpointercancel =
      hold.onlostpointercapture =
        (e) => end("ptr" + e.pointerId);
    button(id + "Tone").onclick = () => {
      if (latched()) release();
      else begin(route);
    };
  }
  bind("crew", crew);
  if (cast) bind("cast", cast);
  window.onkeydown = (e) => {
    if (
      e.repeat ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.isComposing ||
      e.target instanceof HTMLInputElement
    )
      return;
    if (e.code === "KeyV") begin(crew, e.code);
    if (e.code === "KeyB" && cast) begin(cast, e.code);
  };
  window.onkeyup = (e) => end(e.code);
  const blur = () => {
    if (!latched()) {
      muted = true;
      release();
    }
  };
  window.onblur = blur;
  document.onvisibilitychange = () => {
    if (document.hidden) blur();
  };
  // A failed ICE-TCP socket can still appear connected to the browser for seconds.
  // This is a liveness tripwire, not a permission check or proof of decoded audio.
  if (wireless) {
    let checking = false;
    setInterval(async () => {
      const session = radio;
      if (!session || checking || !ready() || changing || (!mic && !session.tx))
        return;
      checking = true;
      const count = session.nets.length;
      try {
        await checkLink(count, epoch);
      } catch {
        if (session === radio && !changing && session.nets.length === count)
          void leave(
            "Wi-Fi link interrupted · restore connection, then tap Join",
          );
      } finally {
        checking = false;
      }
    }, 750);
  }
  window.onpagehide = stopAll;
  window.addEventListener("offline", () => {
    if (radio)
      void leave("Network offline · restore connection, then tap Join");
  });
  window.stationSnapshot = () => ({
    identity,
    ready: ready(),
    rejoinMs,
    muted,
    mic: !!mic,
    speaker,
    nets: radio?.nets ?? [],
    tx: radio?.tx ?? null,
    rx: [...signals.values()],
  });
  setInterval(meters, 200);
  paint();
  meters();
};

if (location.pathname === "/phone") {
  const main = document.querySelector("main")!;
  const form = document.querySelector<HTMLFormElement>("#pairing")!;
  const code = document.querySelector<HTMLInputElement>("#code")!;
  const pair = document.querySelector<HTMLButtonElement>("#pair")!;
  const notice = document.querySelector("#notice")!;
  form.querySelector(".eyebrow")!.textContent = mobileLabel;
  main.hidden = true;
  form.hidden = false;
  if (
    !isSecureContext ||
    !navigator.mediaDevices?.getUserMedia ||
    !isE2EESupported()
  ) {
    notice.textContent =
      "Secure microphone or encrypted audio unavailable. Use current Chrome on the displayed address.";
    code.disabled = pair.disabled = true;
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (pair.disabled) return;
    pair.disabled = true;
    try {
      const response = await fetch("/pair", {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(code.value),
      });
      if (!response.ok) throw Error("Pairing refused");
      const seat: Assignment = await response.json();
      if (seat.identity !== "pilot" || !window.startStation)
        throw Error("Wrong seat");
      window.startStation(seat);
      form.remove();
      main.hidden = false;
      main.querySelector(".eyebrow")!.textContent = mobileLabel;
      document.querySelector("#crew")!.textContent = "Hold to talk · Crew";
      document.querySelector("#status")!.textContent = "Paired · Tap Join";
    } catch {
      notice.textContent =
        "Check connection and code. If expired or already used, restart the desktop exercise.";
      pair.disabled = false;
    } finally {
      code.value = "";
    }
  };
}
