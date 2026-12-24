import { afterEach, expect, test, vi } from "vitest";
import { OperationSession } from "@/renderer/voice/OperationSession";

const prepare = vi.hoisted(() => vi.fn());
vi.mock("@/renderer/audio/fanFilter", () => ({ prepareFanFilter: prepare }));
afterEach(() => prepare.mockReset());

function fixture(onMicEnded?: () => void) {
  const route = { net: "crew", circuitId: "!crew", publish: true };
  const raw = {
    enabled: true,
    readyState: "live",
    stop: vi.fn(),
    clone: vi.fn(() => ({ enabled: false, stop: vi.fn() })),
  };
  const lease = {
    capture: vi.fn(async () => ({ getAudioTracks: () => [raw] })),
    release: vi.fn(),
    transmitting: vi.fn(),
  };
  const radio = {
    transmit: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const filter = {
    start: vi.fn(() => ({
      track: { kind: "audio", stop: vi.fn() },
      stop: vi.fn(),
    })),
    close: vi.fn(),
  };
  prepare.mockResolvedValue(filter);
  const session = new OperationSession(
    {} as any,
    { routes: [route] } as any,
    lease as any,
    radio as any,
    undefined,
    onMicEnded,
  );
  session.ready = true;
  return { session, route: route as any, raw, lease, radio, filter };
}

test("fan suppression only publishes filtered audio while PTT is held; mute and leave cut the source too", async () => {
  const { session, route, raw, lease, radio, filter } = fixture();
  await session.selectMic(true);
  expect(prepare).toHaveBeenCalledOnce();
  expect(lease.capture).toHaveBeenCalledOnce();
  expect(raw.enabled).toBe(false);
  await session.press(route);
  expect(filter.start).not.toHaveBeenCalled();
  session.toggleMute();
  await session.press(route);
  expect(filter.start).toHaveBeenCalledWith(raw);
  const first = filter.start.mock.results[0].value;
  expect(radio.transmit).toHaveBeenCalledWith("crew", first.track);
  expect(raw.clone).not.toHaveBeenCalled();
  session.toggleMute();
  expect(first.stop).toHaveBeenCalledOnce();
  session.toggleMute();
  await session.press(route);
  const second = filter.start.mock.results[1].value;
  expect(second).not.toBe(first);
  session.close();
  expect(second.stop).toHaveBeenCalledOnce();
  expect(filter.close).toHaveBeenCalledOnce();
  expect(raw.stop).toHaveBeenCalledOnce();
});

test("microphone loss invalidates the displayed station immediately and only once", async () => {
  const ended = vi.fn();
  const { session } = fixture(ended);
  await session.selectMic();
  const mic = session.mic!;
  mic.onended!(new Event("ended"));
  mic.onended!(new Event("ended"));
  expect(session.ready).toBe(false);
  expect(ended).toHaveBeenCalledOnce();
});

test("capture denial disposes prepared suppression immediately", async () => {
  const { session, filter, lease, radio } = fixture();
  lease.capture.mockRejectedValueOnce(Error("denied"));
  await expect(session.selectMic(true)).rejects.toThrow("denied");
  expect(filter.close).toHaveBeenCalledOnce();
  expect(radio.transmit).not.toHaveBeenCalled();
  session.close();
  expect(filter.close).toHaveBeenCalledOnce();
});

test("leaving while suppression loads never opens the microphone", async () => {
  const { session, filter, lease } = fixture();
  const pending = session.selectMic(true);
  session.close();
  await pending;
  expect(lease.capture).not.toHaveBeenCalled();
  expect(filter.close).toHaveBeenCalledOnce();
});

test("failed filter loading cannot silently publish an unfiltered microphone", async () => {
  const { session, lease, radio, route } = fixture();
  prepare.mockRejectedValueOnce(Error("unavailable"));
  await expect(session.selectMic(true)).rejects.toThrow("unavailable");
  session.toggleMute();
  await session.press(route);
  expect(lease.capture).not.toHaveBeenCalled();
  expect(radio.transmit).not.toHaveBeenCalled();
});

test("processor error during PTT closes capture, processor and radio", async () => {
  const { session, filter, raw, radio, route } = fixture();
  await session.selectMic(true);
  session.toggleMute();
  await session.press(route);
  prepare.mock.calls[0][0]();
  expect(session.closed).toBe(true);
  expect(filter.start.mock.results[0].value.stop).toHaveBeenCalledOnce();
  expect(raw.stop).toHaveBeenCalledOnce();
  expect(filter.close).toHaveBeenCalledOnce();
  expect(radio.close).toHaveBeenCalledOnce();
});

test("default PTT keeps its original path with no extra processing", async () => {
  const { session, raw, radio, route } = fixture();
  await session.selectMic();
  session.toggleMute();
  await session.press(route);
  expect(prepare).not.toHaveBeenCalled();
  expect(radio.transmit).toHaveBeenCalledWith(
    "crew",
    raw.clone.mock.results[0].value,
  );
  session.close();
});
