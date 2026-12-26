import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { StationRoster } from "../../src/renderer/components/StationRoster";

test("roster separates monitored routes and does not claim remote fleet presence", () => {
  const session = {
    monitoring: false,
    peerState: vi.fn(() => "Connected"),
    plan: {
      routes: [
        { kind: "crew", net: "a", receiveFrom: ["@bob:test"], publish: true },
        {
          kind: "orders",
          net: "b",
          receiveFrom: ["@lead:test"],
          publish: false,
        },
      ],
    },
  };
  const roster = [
    { userId: "@bob:test", role: "Ship lead" },
    { userId: "@other:test", role: "Gunner" },
  ];
  const render = () =>
    renderToStaticMarkup(
      createElement(StationRoster, { session, roster } as any),
    );
  const initial = render();
  expect(initial).toContain("Ship lead");
  expect(initial).toContain("Not monitoring");
  expect(initial).not.toContain("@other:test");
  expect(session.peerState).not.toHaveBeenCalledWith("b", "@lead:test");
  session.monitoring = true;
  session.peerState.mockReturnValue("Speaking");
  expect(render()).toContain("Speaking");
  expect(session.peerState).toHaveBeenCalledWith("b", "@lead:test");
});
