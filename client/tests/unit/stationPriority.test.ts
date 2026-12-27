import { expect, test, vi } from "vitest";

test("priority follows audio, not an open orders track; smooth attack, hold, recovery and stop", async () => {
  const register = vi.fn();
  vi.stubGlobal("registerProcessor", register);
  vi.stubGlobal(
    "AudioWorkletProcessor",
    class {
      port = { close: vi.fn() };
    },
  );
  vi.stubGlobal("sampleRate", 48000);
  try {
    await import("../../src/renderer/audio/priority.worklet");
    const [name, Processor] = register.mock.calls[0];
    expect(name).toBe("hf-orders-priority");
    const processor = new Processor();
    const block = (level?: number) => {
      const out = new Float32Array(128);
      const orders =
        level === undefined ? [] : [new Float32Array(128).fill(level)];
      expect(processor.process([orders], [[out]])).toBe(true);
      return out;
    };
    expect(block().every((x) => x === 0)).toBe(true);
    expect(block(0.0001).every((x) => x === 0)).toBe(true);
    const first = block(-0.02);
    expect(first[0]).toBeGreaterThan(-0.01);
    expect(first[127]).toBeLessThan(first[0]);
    for (let i = 0; i < 20; i++) block(0.02);
    expect(block(0.02)[127]).toBeCloseTo(-1, 2);
    for (let i = 0; i < 50; i++) block(0);
    expect(block()[127]).toBeCloseTo(-1, 2);
    for (let i = 0; i < 60; i++) block();
    expect(block()[127]).toBeGreaterThan(-0.95);
    expect(block()[127]).toBeLessThan(-0.01);
    for (let i = 0; i < 260; i++) block();
    expect(block()[127]).toBeCloseTo(0, 2);
    processor.port.onmessage({ data: "stop" });
    expect(processor.process([], [])).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
