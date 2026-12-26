import { expect, test, vi } from "vitest";
import { OperationSession } from "../../src/renderer/voice/OperationSession";
vi.mock("@/renderer/voice/operationRadio", () => ({
  loadCircuitKey: async () => ({ id: "key", bytes: new Uint8Array(32) }),
}));
function fixture(publish = false) {
  const routes = [
    { kind: "crew", net: "one", publish: true },
    { kind: "orders", net: "two", publish },
  ];
  const radio = {
    join: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    nets: [],
  };
  const lease = { capture: vi.fn(), release: vi.fn() };
  const session = new OperationSession(
    {} as any,
    { routes } as any,
    lease as any,
    radio as any,
  );
  return { radio, session, lease };
}
test("orders are opt-in for this muted join only; no mic or duplicate commander connection", async () => {
  const crew = fixture();
  await crew.session.join();
  expect(crew.radio.join).toHaveBeenCalledTimes(1);
  expect(crew.session.monitoring).toBe(false);
  const pilot = fixture();
  await pilot.session.join(true);
  expect(pilot.radio.join).toHaveBeenCalledTimes(2);
  expect(pilot.session.monitoring).toBe(true);
  const lead = fixture(true);
  await lead.session.join(true);
  expect(lead.radio.join).toHaveBeenCalledTimes(2);
  expect(lead.session.monitoring).toBe(false);
  for (const { session, lease } of [crew, pilot, lead]) {
    expect(lease.capture).not.toHaveBeenCalled();
    expect(session.muted).toBe(true);
    expect(session.ready).toBe(true);
  }
});
test("a late orders join after leaving cannot mark the station ready", async () => {
  const { radio, session } = fixture();
  let finish!: () => void;
  radio.join
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => new Promise<void>((r) => (finish = r)));
  const pending = session.join(true);
  await vi.waitFor(() => expect(radio.join).toHaveBeenCalledTimes(2));
  expect(session.ready).toBe(false);
  expect(session.monitoring).toBe(false);
  session.close();
  finish();
  await pending;
  expect(session.ready).toBe(false);
  expect(session.monitoring).toBe(false);
});
