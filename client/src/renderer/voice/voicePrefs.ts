import { useSyncExternalStore } from "react";

export type InputMode = "hold" | "toggle" | "voice" | "open";
export type Processing = {
  suppression: "off" | "standard" | "enhanced";
  echoCancellation: boolean;
  autoGainControl: boolean;
};
export type TalkOptions = { mode: InputMode; key: string; automatic: boolean; threshold: number };
export type VoicePrefs = TalkOptions & {
  muteKey: string;
  deafenKey: string;
  processing: Processing;
  overrides: Record<string, TalkOptions>;
};
export function defaultVoicePrefs(): VoicePrefs {
  return {
    mode: "hold", key: "", muteKey: "", deafenKey: "", automatic: true, threshold: -45,
    processing: { suppression: "standard", echoCancellation: true, autoGainControl: false },
    overrides: {},
  };
}
export const roomScope = (server: string, user: string, room: string) => JSON.stringify([server, user, room]);
export function talkConfig(prefs: VoicePrefs, scope: string): TalkOptions {
  return prefs.overrides[scope] ?? prefs;
}
export function validKey(value: string): boolean {
  return typeof value === "string" && /^(?:Mouse[45]|(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Numpad[0-9]))$/.test(value);
}
export function captureKey(e: KeyboardEvent): string | null {
  if (e.metaKey || e.isComposing || e.repeat) return null;
  const key = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.code.replace(/^(?:Key|Digit)(?=[A-Z0-9]$)/, "")].filter(Boolean).join("+");
  return validKey(key) ? key : null;
}
function validate(p: VoicePrefs) {
  if (!p || !p.processing || !["standard","enhanced","off"].includes(p.processing.suppression)
    || typeof p.processing.echoCancellation !== "boolean" || typeof p.processing.autoGainControl !== "boolean"
    || !p.overrides || typeof p.overrides !== "object" || Array.isArray(p.overrides)) throw Error("Invalid audio settings.");
  for (const option of [p, ...Object.values(p.overrides)]) {
    if (!option || !["hold","toggle","voice","open"].includes(option.mode) || typeof option.automatic !== "boolean"
      || !Number.isFinite(option.threshold) || option.threshold < -70 || option.threshold > -20) throw Error("Check your voice mode and sensitivity.");
    const keys = [option.key, p.muteKey, p.deafenKey].filter(k => k !== "");
    if (!keys.every(validKey)) throw Error("Unsupported shortcut. Use a letter, number, F key, Space or mouse side button.");
    if (new Set(keys).size !== keys.length) throw Error("Use different keys for talk, mute and deafen. Check room overrides too.");
  }
}
// Never persist mic state, a portal token, or permission to capture on startup.
const store = "hf.audio.voice.v1";
const fallback = defaultVoicePrefs();
let last: string | null = null;
let cached = fallback;
const observers = new Set<() => void>();
function snapshot(): VoicePrefs {
  try {
    const value = localStorage.getItem(store);
    if (last === value) return cached;
    const parsed = value ? JSON.parse(value) as VoicePrefs : fallback;
    validate(parsed);
    last = value;
    return cached = parsed;
  } catch { return fallback; }
}
export function getVoicePrefs(): VoicePrefs { return structuredClone(snapshot()); }
export function saveVoicePrefs(prefs: VoicePrefs): void {
  validate(prefs);
  const value = JSON.stringify(prefs);
  localStorage.setItem(store, value);
  for (const notify of observers) notify();
}
function observe(cb: () => void) {
  observers.add(cb);
  window.addEventListener("storage", cb);
  return () => { observers.delete(cb); window.removeEventListener("storage", cb); };
}
export function useVoicePrefs() { return useSyncExternalStore(observe, snapshot, () => fallback); }
export function hasVoicePrefs() {
  try { return !!localStorage.getItem(store); } catch { return false; }
}
