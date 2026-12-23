import { createRoot } from "react-dom/client";
import { startClient } from "../../src/renderer/matrix/client";
import { VoiceEngine } from "../../src/renderer/voice/VoiceEngine";
import { StationPanel } from "../../src/renderer/components/StationPanel";
import {
  requestStation,
  loadCircuitKey,
} from "../../src/renderer/voice/operationRadio";
import { getOperation } from "../../src/renderer/matrix/operations";
import { createCircuit } from "../../src/renderer/matrix/stationSetup";
const root = createRoot(document.getElementById("app")!);
window.boot = async (creds) => {
  const { client } = await startClient(creds);
  const engine = new VoiceEngine(client);
  window.ready = (id, n) => client.getRoom(id)?.getJoinedMembers().length === n;
  window.start = async (id) => {
    const operation = await getOperation(client, id);
    root.render(
      <StationPanel operation={operation} client={client} engine={engine} />,
    );
  };
  window.encrypted = async (id) => {
    const plan = await requestStation(client, id);
    return Promise.all(
      plan.routes.map(async (r) => !!(await loadCircuitKey(client, r))),
    );
  };
  window.live = () => engine.getActivePttNet() !== null;
  window.activated = async (id) =>
    (await getOperation(client, id)).state === "active";
  window.circuit = (...args) => createCircuit(client, ...args);
  const capture = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    ),
    inputs = [];
  navigator.mediaDevices.getUserMedia = async (opts) => {
    const stream = await capture(opts);
    inputs.push(...stream.getAudioTracks());
    return stream;
  };
  window.capturing = () => inputs.some((t) => t.readyState === "live");
  const claim = engine.claimStation.bind(engine),
    analysers = new Set();
  engine.claimStation = (stop) => {
    const lease = claim(stop);
    const receive = lease.receive;
    lease.receive = (net, from, track) => {
      const remove = receive(net, from, track);
      const an = engine.audioCtx.createAnalyser();
      const node = engine.audioCtx.createMediaStreamSource(
        new MediaStream([track.mediaStreamTrack]),
      );
      node.connect(an);
      analysers.add(an);
      return () => {
        analysers.delete(an);
        node.disconnect();
        remove();
      };
    };
    return lease;
  };
  window.sound = () =>
    [...analysers].filter((an) => {
      const v = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(v);
      return v.some((x) => Math.abs(x) > 0.0005);
    }).length;
};
