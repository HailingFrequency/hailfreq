import { useEffect, useId, useState } from "react";
import { captureKey, validKey, type InputMode, type VoicePrefs } from "../../voice/voicePrefs";
import "./voiceSettings.css";

const modes = [
  ["hold", "Hold to talk", "Transmit while pressed."],
  ["toggle", "Toggle to talk", "Tap to start, tap again to stop."],
  ["voice", "Voice activation", "Transmit above a sound threshold."],
  ["open", "Open mic", "Transmit continuously when unmuted."],
] as const;

export function ModePicker({ mode, onChange }: { mode: InputMode; onChange: (mode: InputMode) => void }) {
  const name = useId();
  return (
    <fieldset className="vs-modes">
      <legend>Input mode</legend>
      <div>
        {modes.map(([value, label, hint]) => (
          <label key={value}>
            <input type="radio" name={name} value={value} checked={mode === value}
              aria-label={label} onChange={() => onChange(value)} />
            <span>{label}<small>{hint}</small></span>
          </label>
        ))}
      </div>
      {mode === "open" && <p role="alert">Open mic sends everything around you after you unmute, even when you’re not speaking.</p>}
    </fieldset>
  );
}

export function shortcutConflict(prefs: VoicePrefs): string | undefined {
  const { key, muteKey, deafenKey, overrides } = prefs;
  if (muteKey && muteKey === deafenKey) return "Mute and deafen need different shortcuts.";
  const keys = [key, ...Object.values(overrides).map(room => room.key)];
  for (const shortcut of keys) {
    if (shortcut && (shortcut === muteKey || shortcut === deafenKey)) {
      return `${shortcut} conflicts with a push-to-talk shortcut. Check the default and room shortcuts.`;
    }
  }
}

interface ShortcutProps {
  label: string;
  value: string;
  onChange: (key: string) => void;
}

export function Shortcut({ label, value, onChange }: ShortcutProps) {
  const [listening, setListening] = useState(false);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    if (!listening) return;
    const cancel = () => setListening(false);
    const accept = (key: string | null) => {
      if (!key || !validKey(key)) return setInvalid(true);
      onChange(key);
      cancel();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Tab") return cancel();
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") return cancel();
      if (event.repeat || ["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
      accept(captureKey(event));
    };
    const mouse = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      accept(event.button === 3 ? "Mouse4" : "Mouse5");
    };
    window.addEventListener("keydown", keyboard, { capture: true });
    window.addEventListener("mousedown", mouse, { capture: true });
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", keyboard, { capture: true });
      window.removeEventListener("mousedown", mouse, { capture: true });
      window.removeEventListener("blur", cancel);
    };
  }, [listening, onChange]);
  return (
    <div className="vs-shortcut">
      <span>{label}</span><kbd>{value || "Unbound"}</kbd>
      <button type="button" aria-label={`${listening ? "Cancel" : "Capture"} ${label} shortcut`}
        onBlur={() => setListening(false)}
        onClick={() => { setInvalid(false); setListening(!listening); }}>
        {listening ? "Cancel" : "Capture"}
      </button>
      <button type="button" aria-label={`Clear ${label} shortcut`} disabled={!value}
        onClick={() => onChange("")}>Clear</button>
      {listening && <small role="status">{invalid && "Unsupported shortcut. "}Press a key combination or Mouse4 / Mouse5. Esc cancels.</small>}
    </div>
  );
}
