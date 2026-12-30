import { afterEach, expect, it, vi } from "vitest";
import { AudioSetupWizard } from "../../src/renderer/screens/AudioSetupWizard";
import { VoiceSettings } from "../../src/renderer/screens/settings/VoiceSettings";
import { Shortcut } from "../../src/renderer/screens/settings/VoiceControls";
import { getVoicePrefs, type VoicePrefs } from "../../src/renderer/voice/voicePrefs";

// Like the other Node-only dialog tests, rerender the actual handlers with local hook slots.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], index: 0, effects: [] as (() => void | (() => void))[] }));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useState(initial: unknown) {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === "function" ? initial() : initial;
    return [hooks.slots[i], (value: unknown) => { hooks.slots[i] = value; }];
  },
  useEffect(effect: () => void | (() => void)) { hooks.effects.push(effect); },
}));
function controls(draw: () => unknown) {
  hooks.index = 0;
  hooks.effects = [];
  const nodes: any[] = [];
  function walk(node: any) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node?.props) return;
    nodes.push(node.props);
    walk(node.props.children);
  }
  walk(draw());
  return {
    button: (text: string) => nodes.find(n => n.onClick && n.children === text),
    checkboxes: nodes.filter(n => n.type === "checkbox"),
    room: nodes.find(n => n.room),
    alert: nodes.find(n => n.role === "alert")?.children,
    options: nodes.filter(n => n.value === "" && n.children === "System default"),
  };
}
afterEach(() => { hooks.slots = []; vi.unstubAllGlobals(); });

it("allows reaching voice mode selection when no output device IDs are exposed before permission", () => {
  const draw = () => controls(() => AudioSetupWizard({ onComplete: vi.fn() }));
  draw().button("Next →").onClick();
  expect(draw().options).toHaveLength(1);
  expect(draw().button("Next →").disabled).not.toBe(true);
});

it("keeps room edits pending through storage failure, saves on retry and removes just this override", () => {
  let data = "";
  const setItem = vi.fn((_name: string, value: string) => { data = value; });
  vi.stubGlobal("localStorage", { getItem: () => data || null, setItem });
  let draft: VoicePrefs | null = null;
  const draw = () => controls(() => VoiceSettings({
    draft, setDraft: next => { draft = next; }, talkRoom: { scope: "here", label: "Lounge" },
  }));
  draw().checkboxes[0].onChange({ target: { checked: true } });
  draw().room.update({ key: "F7", mode: "voice", threshold: -40, automatic: false });
  expect(setItem).not.toHaveBeenCalled();
  setItem.mockImplementationOnce(() => { throw new DOMException("Invalid", "QuotaExceededError"); });
  draw().button("Save voice settings").onClick();
  expect(draw().alert).toContain("local storage");
  expect(draw().room.value.key).toBe("F7");
  draw().button("Save voice settings").onClick();
  expect(getVoicePrefs().overrides.here).toEqual({ key: "F7", mode: "voice", threshold: -40, automatic: false });
  expect(getVoicePrefs().mode).toBe("hold");
  draw().checkboxes[0].onChange({ target: { checked: false } });
  draw().button("Save voice settings").onClick();
  expect(getVoicePrefs().overrides).toEqual({});
});

it.each([
  ["keydown", { code: "KeyV", ctrlKey: true, shiftKey: true }, "Ctrl+Shift+V"],
  ["mousedown", { button: 3 }, "Mouse4"],
  ["mousedown", { button: 4 }, "Mouse5"],
] as const)("captures %s as %s only when requested and clears", (type, fields, result) => {
  const target = new EventTarget();
  vi.stubGlobal("window", target);
  const onChange = vi.fn();
  const draw = () => controls(() => Shortcut({ label: "PTT", value: "F8", onChange }));
  draw().button("Capture").onClick();
  draw();
  const cleanup = hooks.effects[0]();
  target.dispatchEvent(Object.assign(new Event(type), fields));
  expect(onChange).toHaveBeenCalledWith(result);
  cleanup?.();
  target.dispatchEvent(Object.assign(new Event(type), fields));
  expect(onChange).toHaveBeenCalledOnce();
  draw().button("Clear").onClick();
  expect(onChange).toHaveBeenLastCalledWith("");
});
