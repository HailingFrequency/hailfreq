import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JoinBrief } from "../../src/renderer/components/StationBrief";
import { expect, test } from "vitest";
import type { Assignment } from "../../src/renderer/voice/operationRadio";
import {
  draftBrief,
  verifiedBrief,
  sameReview,
} from "../../src/renderer/voice/stationBrief";
const lead = "@fleet:one",
  pilot = "@pilot:one",
  gunner = "@gunner:one",
  other = "@other:one";
const seats = [lead, pilot, gunner, other].map((userId, i) => ({
  userId,
  shipId: ["Polaris", "Galaxy", "Galaxy", ""][i],
  role: "Squad lead",
  orders: i === 1 || i === 3,
  circuitId: "!private:one",
}));
test("draft briefing separates intercom, broadcast and listener; standby has no seat", () => {
  const view = (id: string) => draftBrief(seats, lead, id);
  expect(view(lead)).toEqual({
    identity: lead,
    ship: "Polaris",
    role: "Squad lead",
    crew: [],
    orders: { publish: true, peers: [pilot] },
  });
  expect(view(pilot)).toMatchObject({
    crew: [gunner],
    orders: { publish: false, peers: [lead] },
  });
  expect(view(gunner)).toEqual({
    identity: gunner,
    ship: "Galaxy",
    role: "Squad lead",
    crew: [pilot],
  });
  expect(view(other)).toBeUndefined();
  expect(draftBrief(seats.slice(1), lead, pilot)?.orders).toBeUndefined();
});
const plan = {
  identity: pilot,
  operationId: "!op",
  organizationId: "!org",
  url: "wss://test",
  ship: "Galaxy",
  routes: [
    {
      kind: "crew",
      net: "crew1",
      publish: true,
      authority: pilot,
      token: "private",
      circuitId: "!a",
      members: [pilot, gunner],
      audience: [gunner],
      receiveFrom: [gunner],
    },
    {
      kind: "orders",
      net: "cmd1",
      publish: false,
      authority: lead,
      token: "secret",
      circuitId: "!b",
      members: [pilot, lead],
      audience: [],
      receiveFrom: [lead],
    },
  ],
} as Assignment;
test("real briefing follows server routes, not local draft, labels or previous assignments", () => {
  const old = [
    { userId: pilot, shipId: "Old", role: "Admiral", status: "assigned" },
  ];
  const brief = verifiedBrief(plan, old as any);
  expect(brief).toEqual({
    identity: pilot,
    ship: "Galaxy",
    role: "",
    crew: [gunner],
    orders: { publish: false, peers: [lead] },
  });
  const crewOnly = { ...plan, routes: plan.routes.slice(0, 1) };
  expect(
    verifiedBrief(crewOnly, [
      { ...old[0], shipId: "Galaxy", orders: true },
    ] as any),
  ).toEqual({
    identity: pilot,
    ship: "Galaxy",
    role: "Admiral",
    crew: [gunner],
  });
});
test("refreshing only tokens preserves consent; changed directions, recipients, ship, authority or room require a fresh review", () => {
  const updated = structuredClone(plan);
  updated.routes[0].token = "renewed";
  expect(sameReview(plan, updated)).toBe(true);
  for (const change of [
    { publish: true },
    { authority: other },
    { circuitId: "!new" },
    { audience: [other] },
    { receiveFrom: [other] },
    { members: [pilot, other] },
    { net: "changed" },
    { kind: "crew" },
  ]) {
    const next = structuredClone(plan);
    Object.assign(next.routes[1], change);
    expect(sameReview(plan, next)).toBe(false);
  }
  expect(sameReview(plan, { ...plan, ship: "Polaris" })).toBe(false);
  expect(sameReview(plan, { ...plan, routes: plan.routes.slice(0, 1) })).toBe(
    false,
  );
});
test("only a verified listener can opt in on entry, never a crew-only seat or commander", () => {
  const render = (assignment: Assignment) =>
    renderToStaticMarkup(
      createElement(JoinBrief, {
        plan: assignment,
        roster: [],
        busy: false,
        listen: false,
        onListen: () => {},
        issue: () => {},
      }),
    );
  const html = render(plan);
  expect(html).toContain("Listen to orders on join");
  expect(html).not.toContain("checked");
  expect(html).toContain("Issue new crew key");
  expect(html).not.toContain("Issue new orders key");
  expect(html).not.toContain("secret");
  expect(html).not.toContain("!a");
  expect(render({ ...plan, routes: plan.routes.slice(0, 1) })).not.toContain(
    "Listen to orders on join",
  );
  const commander = render({
    ...plan,
    routes: [
      plan.routes[0],
      {
        ...plan.routes[1],
        publish: true,
        authority: pilot,
        receiveFrom: [],
        audience: [lead],
      },
    ],
  });
  expect(commander).toContain("Broadcast to");
  expect(commander).toContain("Issue new orders key");
  expect(commander).not.toContain("Listen to orders on join");
});
