import { createRoot } from "react-dom/client";
import { Room, RoomEvent, DisconnectReason } from "livekit-client";
import { DeviceBusyError, validateDevice } from "../../src/renderer/matrix/deviceStore";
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
  // The disposable test runner holds the credential envelope across reloads.

  if (creds.localDevice) await validateDevice(creds);
  window.saved = creds;
  const { client, shutdown } = await startClient(creds, async (record) => {
    window.saved = record;
  });
  window.logoutDevice = async () => {
    await shutdown(true);
    return (await indexedDB.databases()).some((db) =>
      db.name?.startsWith("hf-v1-"),
    );
  };
  window.duplicateBlocked = async () => {
    try {
      await startClient(window.saved);
      return false;
    } catch (error) {
      return error instanceof DeviceBusyError;
    }
  };
  window.fingerprint = async () =>
    (await client.getCrypto()!.getOwnDeviceKeys()).ed25519;

  const engine = new VoiceEngine(client);
  // An idle, authorized participant with no StationPanel disconnect handler.
  // No subscriptions or microphone: only the SFU can pass the eviction check.
  window.idleParticipant = async (id) => {
    const plan = await requestStation(client, id);
    const room = new Room();
    await room.connect(plan.url, plan.routes[0].token, { autoSubscribe: false });
    window.removed = false;
    room.on(RoomEvent.Disconnected, (reason) => {
      window.removed = reason === DisconnectReason.PARTICIPANT_REMOVED;
    });
    window.idleConnected = () => room.state === "connected";
  };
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
  window.awaitKeys = async (id) => {
    const until = performance.now() + 20000;
    while (performance.now() < until) {
      if ((await window.encrypted(id)).every(Boolean)) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw Error("Timed out waiting for encrypted circuits");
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
