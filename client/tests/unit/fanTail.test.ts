import { beforeAll, expect, test, vi } from "vitest";

let FanTail: new () => {
  port: MessagePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
};

beforeAll(async () => {
  vi.stubGlobal(
    "AudioWorkletProcessor",
    class {
      port = { onmessage: null, close() {} };
    },
  );
  vi.stubGlobal("registerProcessor", (name: string, Audio: typeof FanTail) => {
    if (name === "hf-fan-tail") FanTail = Audio;
  });
  try {
    await import("@/renderer/audio/fanTail.worklet");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("fan tail survives empty render quanta before connect and passes the first speech block", () => {
  const processor = new FanTail();
  const output = new Float32Array(128);
  for (let i = 0; i < 3; i++) {
    expect(processor.process([[]], [[output]])).toBe(true);
    expect(output.every((x) => x === 0)).toBe(true);
  }
  const speech = new Float32Array(128).fill(0.05);
  expect(processor.process([[speech]], [[output]])).toBe(true);
  expect(output[0]).toBeGreaterThan(0);
  expect(output[127]).toBeCloseTo(0.05, 5);
});

test.each([false, true])(
  "fan tail stops silently on release (received audio: %s)",
  (connected) => {
    const processor = new FanTail();
    const inputs = connected ? [[new Float32Array(128).fill(0.05)]] : [[]];
    expect(processor.process(inputs, [[new Float32Array(128)]])).toBe(true);
    processor.port.onmessage?.(new MessageEvent("message", { data: "stop" }));
    const output = new Float32Array(128);
    expect(processor.process(inputs, [[output]])).toBe(false);
    expect(output.every((x) => x === 0)).toBe(true);
  },
);

test("fan tail reduction softens low steady sound, opens quickly, and preserves word endings", () => {
  const processor = new FanTail();
  const block = (amplitude: number) => {
    const input = new Float32Array(128).fill(amplitude);
    const output = new Float32Array(128);
    processor.process([[input]], [[output]]);
    return output;
  };
  const floor = block(0.0008);
  expect(floor[127]).toBeGreaterThan(0);
  expect(floor[127]).toBeLessThan(0.0004);
  const speech = block(0.05);
  expect(speech[127]).toBeCloseTo(0.05, 5);
  for (let n = 0; n < 30; n++)
    expect(block(0.001)[127]).toBeCloseTo(0.001, 6);
  for (let n = 0; n < 200; n++) block(0.0008);
  expect(block(0.0008)[127]).toBeLessThan(0.0004);
  expect(block(0).every((x) => x === 0)).toBe(true);
});
