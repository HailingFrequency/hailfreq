import { useState } from "react";
import { Button } from "../../components/Button";
import { getVoicePrefs, type TalkOptions } from "../../voice/voicePrefs";
import { ModePicker, Shortcut, shortcutConflict } from "../settings/VoiceControls";

export type SetupChoice = Pick<TalkOptions, "mode" | "key">;
interface Props {
  onFinish: (config: SetupChoice) => void;
  onBack: () => void;
  onSkip: () => void;
}

export function PttStep({ onFinish, onBack, onSkip }: Props) {
  const [prefs] = useState(getVoicePrefs);
  const [mode, setMode] = useState(prefs.mode);
  const [key, setKey] = useState(prefs.key);
  const conflict = shortcutConflict({ ...prefs, key });
  return (
    <div className="hf-voice-settings">
      <h2 className="text-lg font-semibold">Step 3 of 3 — Lounge voice</h2>
      <p>You always join muted. Change these defaults later in Personal settings → Voice &amp; Audio.</p>
      <ModePicker mode={mode} onChange={setMode} />
      <Shortcut label="PTT" value={key} onChange={setKey} />
      <p>Optional. Shortcuts work while Hailfreq is in focus. Saving doesn’t enable global shortcuts.</p>
      {conflict && <p role="alert">{conflict}</p>}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" onClick={onBack}>← Back</Button>
        <Button variant="ghost" onClick={onSkip}>Skip setup</Button>
        <Button disabled={!!conflict} onClick={() => onFinish({ mode, key })}>Finish</Button>
      </div>
    </div>
  );
}
