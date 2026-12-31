import { createElement } from "react";
import { SettingsMenu } from "../../src/renderer/screens/SettingsMenu";
import { shortcutConflict } from "../../src/renderer/screens/settings/VoiceControls";
import type { VoicePrefs } from "../../src/renderer/voice/voicePrefs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { AudioSetupWizard, finishAudioSetup } from "../../src/renderer/screens/AudioSetupWizard";
import { PttStep } from "../../src/renderer/screens/audioSetup/PttStep";


const { getVoicePrefs, saveVoicePrefs } = vi.hoisted(() => ({
  getVoicePrefs: vi.fn((): VoicePrefs => ({
    mode: "hold", key: "F8", automatic: true, threshold: -45,
    muteKey: "F9", deafenKey: "", overrides: {},
    processing: { suppression: "standard", echoCancellation: true, autoGainControl: true },
  })),
  saveVoicePrefs: vi.fn(),
}));

vi.mock("../../src/renderer/voice/voicePrefs", () => ({ getVoicePrefs, saveVoicePrefs, validKey: () => true }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("starts with a passive device picker, and offers the current key and open mic warning at step 3", () => {
  const first = renderToStaticMarkup(createElement(AudioSetupWizard, { onComplete: vi.fn() }));
  expect(first).toContain("System default");
  expect(first).not.toContain("Mic level");
  const last = renderToStaticMarkup(createElement(PttStep, { onFinish: vi.fn(), onSkip: vi.fn(), onBack: vi.fn() }));
  expect(last).toContain("F8");
  expect(last).toContain("Open mic");
  expect(last).toContain("muted");
});

it("saves the actual choice without registering shortcuts, and never marks a failed save complete", async () => {

  const invoke = vi.fn();
  vi.stubGlobal("window", { hailfreq: { invoke } });
  const choice = { mode: "toggle" as const, key: "Ctrl+Shift+V" };
  await finishAudioSetup("in", "out", choice);
  expect(saveVoicePrefs).toHaveBeenCalledWith({ ...getVoicePrefs(), ...choice });
  expect(invoke.mock.calls).toEqual([
    ["settings:setAudioDevices", { inputDeviceId: "in", outputDeviceId: "out" }],
    ["settings:setAudioSetupComplete", { value: true }],
  ]);
  invoke.mockClear();
  vi.mocked(saveVoicePrefs).mockImplementationOnce(() => { throw Error("failed"); });
  await expect(finishAudioSetup("", "", choice)).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalledWith("settings:setAudioSetupComplete", expect.anything());
});

it("applies the wizard devices to live engines before marking setup complete", async () => {
  const invoke = vi.fn();
  const apply = vi.fn(async (_devices: unknown) => {});
  vi.stubGlobal("window", { hailfreq: { invoke } });
  await finishAudioSetup("headset", "phones", undefined, apply);
  expect(apply).toHaveBeenCalledWith({ inputDeviceId: "headset", outputDeviceId: "phones" });
  expect(invoke.mock.calls).toEqual([["settings:setAudioSetupComplete", { value: true }]]);
  invoke.mockClear();
  apply.mockRejectedValueOnce(Error("failed"));
  await expect(finishAudioSetup("", "", undefined, apply)).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

const settings = {
  account: "Account details", onClose: vi.fn(), enabledServerNames: [],
  onChangeAudioDevices: vi.fn(), onChangeScInstallPath: vi.fn(), onSaveFocusedAppPtt: vi.fn(),
};

it("keeps Account first and offers Voice & Audio without mounting device selection", () => {
  const html = renderToStaticMarkup(createElement(SettingsMenu, settings));
  expect(html).toContain("Account details");
  expect(html).toContain("Voice &amp; Audio");
  expect(html).toContain("Audio devices");
  expect(html).not.toContain("Test microphone");
});

it("opens the dock shortcut directly on voice, showing only the current room override", () => {
  const prefs = getVoicePrefs();
  getVoicePrefs.mockReturnValueOnce({ ...prefs, overrides: {
    here: { mode: "voice", automatic: false, threshold: -52, key: "Mouse4" },
    other: { mode: "hold", automatic: true, threshold: -42, key: "Mouse5" },
  } });
  const html = renderToStaticMarkup(createElement(SettingsMenu, {
    ...settings, voiceFirst: true, talkRoom: { scope: "here", label: "Flight deck" },
  }));
  for (const text of ["Flight deck", "<kbd>Mouse4</kbd>", "-52 dB", "Automatic sensitivity", "Capture PTT shortcut",
    "Clear mute shortcut", "Capture deafen shortcut", "Enhanced (RNNoise)", "Echo cancellation",
    "Automatic gain control", "Save voice settings", "Test microphone", "Enable global shortcuts"]) {
    expect(html).toContain(text);
  }
  expect(html).not.toContain("<kbd>Mouse5</kbd>");
  expect(html).not.toContain("Test tone");
  expect(saveVoicePrefs).not.toHaveBeenCalled();
});

it("warns on open mic and disallows previews when voice is locked", () => {
  getVoicePrefs.mockReturnValueOnce({ ...getVoicePrefs(), mode: "open" });
  const html = renderToStaticMarkup(createElement(SettingsMenu, { ...settings, voiceFirst: true, voiceLocked: true }));
  expect(html).toContain("Open mic sends everything");
  expect(html).toContain("join muted");
  expect(html).toContain("Microphone testing is unavailable");
  expect(html).not.toContain(">Test microphone<");
});

it("rejects collisions with any room, not repeated PTT bindings between distinct rooms", () => {
  const prefs = getVoicePrefs();
  prefs.overrides = { room: { mode: "hold", automatic: true, threshold: -35, key: "Mouse4" } };
  expect(shortcutConflict({ ...prefs, key: "Mouse4" })).toBeUndefined();
  expect(shortcutConflict({ ...prefs, muteKey: "Mouse4" })).toContain("conflicts");
  expect(shortcutConflict({ ...prefs, deafenKey: "F9" })).toContain("different");
});
