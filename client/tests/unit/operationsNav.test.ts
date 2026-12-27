import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test, expect } from "vitest";
import { OperationsNav } from "@/renderer/components/OperationsNav";
import { OperationState } from "@/renderer/matrix/operationTypes";
const one = {
  name: "Nightfall",
  id: "!first:test",
  commanderId: "@rock:test",
  state: OperationState.ACTIVE,
  description: "",
};
const two = { ...one, id: "!second:test", state: OperationState.PLANNING };
const noop = () => {};
test("identical names stay distinguishable by ID and the selected operation stays explicit", () => {
  const html = renderToStaticMarkup(
    createElement(OperationsNav, {
      operations: [two, one],
      selected: two.id,
      onOpen: noop,
      calendar: noop,
      hangar: noop,
    }),
  );
  expect(html).toContain(one.id);
  expect(html).toContain(two.id);
  expect(html.indexOf(one.id)).toBeLessThan(html.indexOf(two.id));
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toContain("Operations calendar");
  expect(html).toContain("My hangar");
  expect(html).not.toContain("Fleet organizations");
});
test("labels the operation menu with its currently selected event on narrow layouts", () => {
  const html = renderToStaticMarkup(
    createElement(OperationsNav, {
      operations: [one],
      selected: one.id,
      onOpen: noop,
      calendar: noop,
      hangar: noop,
    }),
  );
  expect(html).toContain('aria-label="Open operations menu"');
  expect(html.split("</button>")[0]).toContain("Nightfall");
});
