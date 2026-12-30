import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppearance } from "../../src/renderer/components/useAppearance";
import { CommunitySetup } from "../../src/renderer/components/CommunitySetup";
import { presets, themeStyle, ThemeStudio } from "../../src/renderer/themes";

// Re-render the hook between dialog actions, without a browser or live server.
const hooks = { slots: [] as unknown[], index: 0 };
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState(initial: unknown) {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === "function" ? initial() : initial;
    return [hooks.slots[i], (value: unknown) => { hooks.slots[i] = value; }];
  },
  useRef(current: unknown) { return hooks.slots[hooks.index++] ??= { current }; },
  useLayoutEffect() {},
  useEffect() {},
}));
const personal = { ...presets[2], name: "Private nickname" };
beforeEach(() => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => key === "theme.custom" ? JSON.stringify(personal) : "custom",
  });
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  hooks.slots = [];
  vi.unstubAllGlobals();
});
const actor = "@owner:guild.test";
const server = { url: "https://guild.test:8448", token: () => "fixture" };
function render() {
  hooks.index = 0;
  return useAppearance("theme", actor, server, undefined, () => {});
}

it("rejects a publication request without a saved community profile", () => {
  render().studio(8, null);
  expect(render().open).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it("starts community setup with only the hostname, never a local nickname", () => {
  render().customize(8, null);
  const { dialog } = render();
  expect(dialog?.type).toBe(CommunitySetup);
  expect(dialog?.props.initial).toEqual({
    name: "guild.test", welcome: "", question: "", events: true, hangar: true, fleet: true, theme: null,
  });
});

const profile = {
  name: "Library", welcome: "Welcome, readers", question: "Favourite genre?",
  events: true, hangar: false, fleet: false, theme: null,
};

it("never seeds first publication with the owner's private theme", () => {
  const owner = render();
  expect(owner.style).toEqual(themeStyle(personal));
  owner.studio(8, profile);
  const { dialog } = render();
  expect(dialog?.type).toBe(ThemeStudio);
  expect(dialog?.props.initial).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it("opens the existing community theme from the owner's settings snapshot", () => {
  render().studio(8, { ...profile, theme: presets[1] });
  expect(render().dialog?.props.initial).toEqual(presets[1]);
});

it("publishes only the reviewed theme and uses each confirmed revision without reopening", async () => {
  const first = { ...profile, theme: presets[1] };
  const second = { ...profile, theme: presets[3] };
  const request = vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ actor, revision: 9, profile: first }))
    .mockResolvedValueOnce(Response.json({ actor, revision: 10, profile: second }));
  render().studio(8, profile);
  await render().dialog!.props.onPublish(first.theme);
  const updated = render();
  expect(updated.dialog?.props.initial).toEqual(first.theme);
  await updated.dialog!.props.onPublish(second.theme);
  expect(request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { action: "communitySave", revision: 8, profile: first, levels: [] },
    { action: "communitySave", revision: 9, profile: second, levels: [] },
  ]);
  expect(render().profile).toEqual(second);
  expect(render().style).toEqual(themeStyle(personal));
});
