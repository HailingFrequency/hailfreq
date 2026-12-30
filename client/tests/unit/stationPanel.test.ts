import { MatrixEvent } from "matrix-js-sdk";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import {
  handleTalkPointerDown,
  StationPanel,
  stationStateChanged,
} from "../../src/renderer/components/StationPanel";
import { StationInvites } from "../../src/renderer/components/StationSetup";
import type { Assignment } from "../../src/renderer/voice/operationRadio";

test("Matrix invitations are visible before selecting an operation", () => {
  const client = {
    getUserId: () => "@pilot:test",
    getRooms: () =>
      ["invite", "space", "join", "direct", "flag", "unsynced", "missing"].map((name) => {
        const membership = name === "join" ? "join" : "invite";
        const type = name === "space" ? "m.space" : name === "direct" ? "org.hailfreq.direct" : undefined;
        return {
          roomId: "!" + name + ":test",
          name,
          getMyMembership: () => membership,
          isSpaceRoom: () => type === "m.space",
          currentState: { getStateEvents: (event: string, key: string) => {
            const content = event === "m.room.create" && name !== "unsynced"
              ? { room_version: "12", type }
              : event === "m.room.member" && key === "@pilot:test" && name !== "missing"
                ? { membership, is_direct: name === "flag" }
                : null;
            return content && { event: { content }, getContent: () => content, getSender: () => "@lead:test" };
          } },
        };
      }),
  };
  const html = renderToStaticMarkup(
    createElement(StationInvites, { client: client as any }),
  );
  expect(html).toContain("Accept invite");
  expect(html).toContain("@lead:test");
  expect(html).toContain("!invite:test");
  expect(html).toContain("!space:test");
  for (const name of ["join", "direct", "flag", "unsynced", "missing"])
    expect(html.includes(`!${name}:test`)).toBe(false);
});

test("ship station starts disconnected with no talk control and commander-only assignment controls", () => {
  const client = {
    getUserId: () => "@captain:test",
    getRoom: () => null,
    getRooms: () => [],
  };
  const view = (commanderId: string) =>
    renderToStaticMarkup(
      createElement(StationPanel, {
        client,
        engine: {},
        operation: { id: "!op:test", name: "Nightfall", commanderId },
      } as any),
    );
  const commander = view("@captain:test");
  expect(commander).toContain("Check assignment");
  expect(commander).toContain("Assign crew");
  expect(commander).not.toContain("Hold to talk");
  expect(view("@other:test")).not.toContain("Assign crew");
});

test("switching from crew to orders does not release the new mouse press", () => {
  let focused = "crew";
  let held: number | null = null;
  const orders = {
    setPointerCapture() {},
    focus() {
      if (focused === "crew") held = null; // Crew's onBlur releases PTT.
      focused = "orders";
    },
  };
  handleTalkPointerDown(
    { button: 0, pointerId: 1, currentTarget: orders } as any,
    (pointer) => (held = pointer),
  );
  orders.focus(); // The browser normally transfers focus after pointerdown.
  expect(held).toBe(1);
});

test("only station-related member events interrupt the radio immediately", () => {
  const me = "@me:test",
    commander = "@commander:test",
    peer = "@peer:test";
  const crew = {
    kind: "crew" as const,
    circuitId: "!crew:test",
    members: [me, peer],
    authority: me,
    net: "hf/station/crew",
    publish: true,
    receiveFrom: [peer],
    audience: [peer],
    token: "",
  };
  const plan: Assignment = {
    identity: me,
    operationId: "!op:test",
    organizationId: "!org:test",
    ship: "Alpha",
    url: "ws://localhost",
    routes: [crew],
  };
  const interrupts = (roomId: string, user: string) =>
    stationStateChanged(
      plan,
      commander,
      new MatrixEvent({
        type: "m.room.member",
        room_id: roomId,
        state_key: user,
        sender: commander,
        content: { membership: "leave" },
      }),
    );
  for (const room of [plan.organizationId, plan.operationId]) {
    expect(interrupts(room, "@other:test")).toBe(false);
    expect(interrupts(room, peer)).toBe(true);
    expect(interrupts(room, me)).toBe(true);
    expect(interrupts(room, commander)).toBe(true);
  }
  expect(interrupts(crew.circuitId, "@other:test")).toBe(true);
  expect(interrupts("!elsewhere:test", me)).toBe(false);
  plan.routes.push({
    ...crew,
    kind: "orders",
    circuitId: "!orders:test",
    net: "hf/station/orders",
    members: [me, commander, "@listener:test"],
    publish: false,
    receiveFrom: [commander],
    audience: [],
  });
  expect(interrupts(plan.operationId, "@listener:test")).toBe(true);
});
