import { afterEach, expect, test, vi } from "vitest";
import { StationMixer } from "../../src/renderer/audio/StationMixer";
import { defaultMix } from "../../src/renderer/audio/stationMix";

function graph() {
  const param = () => ({
    value: 1,
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  const node = () => ({
    gain: param(),
    pan: param(),
    connect: vi.fn((target) => target),
    disconnect: vi.fn(),
  });
  const ctx = { createGain: node, createStereoPanner: node, currentTime: 0 };
  const output = node();
  const init = defaultMix();
  init.speakers.set("gunner", { level: 77, muted: true });
  const mixer = new StationMixer(ctx as any, output as any, init);
  return { mixer, node, output, init, ctx };
}
afterEach(() => vi.unstubAllGlobals());
test("speaker mute is applied before connection and level changes reach all active tracks for only this speaker", () => {
  const { mixer, node, init } = graph();
  const inputs = [node(), node(), node()];
  const remove = inputs.map((n, i) =>
    mixer.attach(
      n as any,
      i === 2 ? "orders" : "crew",
      i === 2 ? "lead" : "gunner",
    ),
  );
  const gains = inputs.map((n) => n.connect.mock.calls[0][0].gain);
  expect(gains.map((g) => g.value)).toEqual([0, 0, 1]);
  const next = {
    ...init,
    speakers: new Map([["gunner", { level: 77, muted: false }]]),
  };
  mixer.apply(next);
  for (const gain of gains.slice(0, 2))
    expect(gain.setTargetAtTime).toHaveBeenCalledWith(
      0.77,
      0,
      expect.any(Number),
    );
  expect(gains[2].setTargetAtTime).not.toHaveBeenCalledWith(
    0.77,
    0,
    expect.any(Number),
  );
  remove[0]();
  remove[0]();
  mixer.close();
  for (const input of inputs) expect(input.disconnect).toHaveBeenCalledOnce();
});
test("a detector failure removes its side chain only, leaving the voice paths intact", async () => {
  const { mixer, ctx, node } = graph();
  const failure = vi.fn();
  const detector = {
    ...node(),
    port: { postMessage: vi.fn() },
    onprocessorerror: null as null | (() => void),
  };
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      constructor() {
        return detector;
      }
    },
  );
  Object.assign(ctx, { audioWorklet: { addModule: vi.fn() } });
  const orders = node();
  mixer.attach(orders as any, "orders", "lead");
  const volume = orders.connect.mock.calls[0][0].connect.mock.calls[0][0];
  await mixer.enablePriority(failure);
  expect(volume.connect).toHaveBeenCalledWith(detector);
  detector.onprocessorerror!();
  expect(failure).toHaveBeenCalledOnce();
  expect(volume.disconnect).toHaveBeenCalledWith(detector);
  expect(volume.disconnect).toHaveBeenCalledOnce();
  expect(orders.disconnect).not.toHaveBeenCalled();
  expect(detector.port.postMessage).toHaveBeenCalledWith("stop");
  mixer.close();
});
test("release during worklet loading cannot start a stale detector or report a false failure", async () => {
  const { mixer, ctx } = graph();
  const ctor = vi.fn(),
    failure = vi.fn();
  vi.stubGlobal("AudioWorkletNode", ctor);
  let finish!: () => void;
  Object.assign(ctx, {
    audioWorklet: {
      addModule: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    },
  });
  const starting = mixer.enablePriority(failure);
  mixer.close();
  finish();
  await starting;
  expect(ctor).not.toHaveBeenCalled();
  expect(failure).not.toHaveBeenCalled();
});
