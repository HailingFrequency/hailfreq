import { ShipRadio, type Grant } from "../src/renderer/voice/ShipRadio";
import {
  attachSignal,
  testTone,
  type Signal,
  labels,
  frequencies,
} from "./signals";

declare global {
  interface Window {
    radioPlans: Record<string, { primary: string; routes: Grant[] }>;
    radioSnapshot: () => unknown;
  }
}
const plans = window.radioPlans;
const main = document.querySelector("main")!;
const byId = (id: string) => document.getElementById(id)!;
const button = (id: string) => byId(id) as HTMLButtonElement;
const select = (id: string) => byId(id) as HTMLSelectElement;
const radios = new Map<string, ShipRadio>();
const keys = new Map<string, Uint8Array>();
const tones = new Map<string, OscillatorNode>();
const monitors = new Map<string, GainNode>();
const receivers = new Map<string, Signal>();
const orders = plans.pilot.routes.find((r) => !r.publish)!;
let context: AudioContext;
let muted = true,
  held = false,
  changing = false,
  mic: MediaStream | undefined;
let generation = 0;
const ready = () => main.dataset.state === "ready";
const listening = () => radios.get("pilot")?.nets.includes(orders.net) ?? false;
const status = (message: string) => {
  byId("status").textContent = message;
};
const target = (name: string) =>
  name === "captain" ? select("destination").value : plans[name].primary;
const routes = (name: string) => plans[name].routes.filter((r) => r.publish);

// This is the local test desk's output selector, not a subscription or a bridge.
// Follow the last synthetic source with a listener. Never loop a live mic back automatically.
function renderPlayback() {
  const mode = select("mix").value;
  const destinations = [...tones.keys()].reverse().flatMap((name) => {
    const net = radios.get(name)?.tx;
    const route = routes(name).find((r) => r.net === net);
    return (
      route?.audience.filter((id) =>
        radios.get(id)?.nets.includes(route.net),
      ) ?? []
    );
  });
  const selected = mode === "auto" ? (destinations[0] ?? "pilot") : mode;
  const output = ready() ? selected : "";
  for (const [name, node] of monitors) {
    const volume = name === output ? 0.28 : 0;
    if (node.gain.value !== volume) node.gain.value = volume;
    byId("card-" + name).classList.toggle("headset", name === output);
  }
  const received = [...receivers.values()].filter(
    (t) => t.owner === output && t.hz > 0,
  );
  let message = ready()
    ? `Headset: ${labels[output]}`
    : "Choose a headset or follow test tones automatically.";
  if (ready() && !output)
    message = "Playback off. Choose Auto to hear test tones.";
  else if (ready()) {
    if (received.length)
      message +=
        " · Hearing " + received.map((t) => labels[t.from]).join(" + ");
    else if (destinations.length && !destinations.includes(output))
      message += ` · No incoming tone here. Try ${labels[destinations[0]]} or Auto.`;
    else if (held && !tones.has("pilot") && output !== "gunner")
      message +=
        " · To monitor your microphone, choose the gunner with headphones.";
    else
      message += destinations.length
        ? " · Waiting for audio…"
        : " · No incoming signal";
    if (radios.get("captain")?.tx === orders.net && !listening())
      message += " · Pilot is not subscribed. Click Listen to captain.";
  }
  if (byId("playing").textContent !== message)
    byId("playing").textContent = message;
}

for (const [name, label] of Object.entries(labels)) {
  const row = document.createElement("section");
  row.id = "card-" + name;
  row.innerHTML = `<div class="line"><h2>${label}</h2><span class="push badge" id="tx-${name}">Offline</span></div>
    <div class="line out"><button id="send-${name}" disabled>Send ${frequencies[name]} Hz</button>
    ${
      name === "captain"
        ? `<select id="destination" aria-label="Captain destination" disabled>${routes(
            name,
          )
            .map(
              (r) =>
                `<option value="${r.net}">${r.net === plans[name].primary ? "Idris intercom" : "Captain broadcast"}</option>`,
            )
            .join("")}</select>`
        : ""
    }
    ${name === "pilot" ? '<button id="monitor" disabled>Listen to captain</button>' : ""}</div>
    <small id="aud-${name}"></small><div class="meter" id="rx-${name}"></div>`;
  byId("grid").append(row);
  button("send-" + name).onclick = () => {
    if (ready() && !held) {
      if (tones.has(name)) void stop(name);
      else void send(name, true);
    }
  };
}

function paint() {
  const live = ready();
  for (const name of Object.keys(labels)) {
    const r = radios.get(name),
      tx = r?.tx;
    byId("card-" + name).classList.toggle("live", !!tx);
    byId("tx-" + name).textContent = tx
      ? "Sending"
      : live
        ? "Connected"
        : "Offline";
    const btn = button("send-" + name);
    btn.disabled = !live || held;
    btn.textContent = tones.has(name)
      ? "Stop signal"
      : `Send ${frequencies[name]} Hz`;
    btn.classList.toggle("on", tones.has(name));
    const route = routes(name).find((route) => route.net === target(name))!;
    const audience =
      route.net === orders.net && !listening()
        ? "No active listener"
        : route.audience.map((id) => labels[id]).join(", ");
    byId("aud-" + name).textContent = "Talk → " + audience;
    const rx = [...receivers.values()].filter((t) => t.owner === name);
    byId("rx-" + name).replaceChildren(
      ...rx.map((t) => {
        const line = document.createElement("div");
        line.className = "ok";
        line.textContent = `${labels[t.from]} · ${t.hz || "…"} Hz · ${t.bytes.toLocaleString()} B`;
        return line;
      }),
    );
    if (!rx.length)
      byId("rx-" + name).textContent = live ? "No incoming tracks" : "—";
  }
  button("join").disabled = main.dataset.state !== "idle";
  button("example").disabled = button("join").disabled;
  button("monitor").textContent = listening()
    ? "Stop listening"
    : "Listen to captain";
  button("monitor").classList.toggle("on", listening());
  button("monitor").disabled = !live || changing;
  select("destination").disabled = !live || !!radios.get("captain")?.tx;
  button("stop").disabled = !live;
  button("leave").disabled = !live || changing;
  button("mute").disabled = !live;
  button("mute").textContent = muted ? "Unmute" : "Mute";
  button("ptt").disabled = !live || muted || (!held && tones.has("pilot"));
  button("ptt").textContent = held ? "Talking to crew" : "Hold V to talk";
  select("source").disabled = !live || held || tones.size > 0;
  select("mix").disabled = !live;
  renderPlayback();
}

async function connect(exercise = false) {
  main.dataset.state = "connecting";
  paint();
  status("Connecting to the local relay…");
  context = new AudioContext({ sampleRate: 48000 });
  await context.resume();
  for (const [identity, plan] of Object.entries(plans)) {
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.connect(context.destination);
    monitors.set(identity, gain);
    const radio = new ShipRadio({
      identity,
      url: "ws://127.0.0.1:7880",
      worker: () => new Worker("/worker.js", { type: "module" }),
      receive: (net, from, track, encrypted) =>
        attachSignal(
          context,
          gain,
          receivers,
          identity,
          net,
          from,
          track,
          encrypted,
        ),
      failure: fail,
    });
    radios.set(identity, radio);
    for (const grant of plan.routes) {
      if (!keys.has(grant.net))
        keys.set(grant.net, crypto.getRandomValues(new Uint8Array(32)));
      if (grant.publish || exercise)
        await radio.join(grant, keys.get(grant.net)!);
    }
  }
  if (main.dataset.state !== "connecting") return;
  main.dataset.state = "ready";
  status(
    "LiveKit connected · Send a test tone or unmute and hold V to talk to your crew.",
  );
  paint();
  if (exercise) {
    select("destination").value = orders.net;
    status(
      "Flight check · The pilot should receive two signals. The gunner should receive only the pilot.",
    );
    await Promise.all(
      ["captain", "pilot", "gunner"].map((name) => send(name, true)),
    );
  }
}

async function send(name: string, test: boolean) {
  const radio = radios.get(name)!;
  if (!ready() || radio.tx) return;
  let track: MediaStreamTrack;
  if (!test && select("source").value === "mic") {
    const input = mic?.getAudioTracks()[0];
    if (!input || input.readyState !== "live") {
      muted = true;
      held = false;
      paint();
      return;
    }
    track = input.clone();
    track.enabled = true;
  } else {
    const tone = testTone(context, name);
    tones.set(name, tone.oscillator);
    track = tone.track;
  }
  const start = radio.transmit(target(name), track);
  paint();
  try {
    await start;
  } catch {
    fail("Cannot publish to that audience.");
  }
}
async function stop(name: string) {
  if (name === "pilot") held = false;
  const osc = tones.get(name);
  osc?.stop();
  osc?.disconnect();
  tones.delete(name);
  const done = radios.get(name)?.release();
  paint();
  await done;
}
function stopAll() {
  muted = true;
  held = false;
  return Promise.all([...radios.keys()].map(stop));
}
function closeMic() {
  generation++;
  mic?.getTracks().forEach((t) => t.stop());
  mic = undefined;
  select("source").value = "tone";
  if (ready()) status("LiveKit connected · Test tones only. Microphone off.");
}
async function leave(
  message = "Offline · The local stations have disconnected.",
) {
  if (main.dataset.state === "closing") return;
  main.dataset.state = "closing";
  closeMic();
  if (select("mix").value !== "") select("mix").value = "auto";
  select("destination").selectedIndex = 0;
  await stopAll();
  await Promise.allSettled([...radios.values()].map((r) => r.close()));
  radios.clear();
  receivers.clear();
  monitors.clear();
  keys.clear();
  await context?.close();
  main.dataset.state = "idle";
  status(message);
  paint();
}
function fail(reason: string) {
  void leave(reason + " Reconnect to retry.");
}
button("join").onclick = () =>
  connect().catch((e) => fail(e.message.slice(0, 120)));
button("example").onclick = () =>
  connect(true).catch((e) => fail(e.message.slice(0, 120)));
button("leave").onclick = () => void leave();
button("stop").onclick = () => {
  closeMic();
  void stopAll();
};
select("destination").onchange = paint;
button("monitor").onclick = async () => {
  changing = true;
  paint();
  const radio = radios.get("pilot")!;
  try {
    if (listening()) await radio.leave(orders.net);
    else await radio.join(orders, keys.get(orders.net)!);
  } catch {
    fail("Unable to change captain subscription.");
  } finally {
    changing = false;
    paint();
  }
};
select("mix").onchange = () => {
  void context.resume();
  renderPlayback();
};
select("source").onchange = async () => {
  muted = true;
  paint();
  if (select("source").value !== "mic") {
    closeMic();
    return;
  }
  const request = ++generation;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (request !== generation || !ready()) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    mic = stream;
    const track = stream.getAudioTracks()[0];
    track.enabled = false;
    track.onended = () => {
      muted = true;
      closeMic();
      void stop("pilot");
    };
    status(
      "Microphone selected · Unmute and hold V to speak to the gunner. Stop all releases the input.",
    );
  } catch (err) {
    if (request === generation) {
      closeMic();
      status(
        `Microphone unavailable (${err instanceof Error ? err.name + ": " + err.message : "input error"}). Test tones only.`,
      );
    }
  }
};
button("mute").onclick = () => {
  muted = !muted;
  if (muted) void stop("pilot");
  paint();
};
function down() {
  if (ready() && !held && !muted && !radios.get("pilot")?.tx) {
    held = true;
    void send("pilot", false);
  }
}
function up() {
  if (held) void stop("pilot");
}
const ptt = button("ptt");
ptt.onpointerdown = (e) => {
  if (e.button === 0) {
    e.preventDefault();
    ptt.setPointerCapture(e.pointerId);
    down();
  }
};
ptt.onpointerup = ptt.onlostpointercapture = ptt.onpointercancel = up;
window.onkeydown = (e) => {
  if (
    e.code === "KeyV" &&
    !e.repeat &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.metaKey &&
    !e.isComposing &&
    !(e.target instanceof HTMLInputElement)
  )
    down();
};
window.onkeyup = (e) => {
  if (e.code === "KeyV") up();
};
window.onblur = () => {
  if (ready()) void stopAll();
};
document.onvisibilitychange = () => {
  if (document.hidden && ready()) void stopAll();
};
window.radioSnapshot = () =>
  Object.fromEntries(
    [...radios.entries()].map(([id, r]) => [
      id,
      {
        nets: r.nets,
        tx: r.tx,
        rx: [...receivers.values()].filter((t) => t.owner === id),
      },
    ]),
  );
setInterval(paint, 200);
paint();
