import { useLayoutEffect, useRef, useState } from "react";
import { getVoicePrefs, saveVoicePrefs, type Processing, type TalkOptions, type VoicePrefs } from "../../voice/voicePrefs";
import { ModePicker, Shortcut, shortcutConflict } from "./VoiceControls";
import { startPreview, type PreviewState } from "./micPreview";

interface Devices {
  inputDeviceId?: string;
  outputDeviceId?: string;
}
interface Props extends Devices {
  draft: VoicePrefs | null;
  setDraft: (value: VoicePrefs | null) => void;
  talkRoom?: { scope: string; label: string };
  voiceLocked?: boolean;
}

function TalkFields({ value, update, room = false }: {
  value: TalkOptions;
  update: (change: Partial<TalkOptions>) => void;
  room?: boolean;
}) {
  return (
    <>
      <ModePicker mode={value.mode} onChange={mode => update({ mode })} />
      {value.mode === "voice" && (
        <div className="vs-sensitivity">
          <label><input type="checkbox" checked={value.automatic}
            onChange={e => update({ automatic: e.target.checked })} /> Automatic sensitivity</label>
          {!value.automatic && (
            <label>Activation threshold · {value.threshold} dB
              <input type="range" min={-70} max={-20} step={1} value={value.threshold}
                aria-label={room ? "Room activation threshold" : "Activation threshold"}
                aria-valuetext={`${value.threshold} dB`} onChange={e => update({ threshold: e.target.valueAsNumber })} />
              <small>Lower for quiet speech. Raise to filter out background sounds.</small>
            </label>
          )}
        </div>
      )}
      <Shortcut label={room ? "Room PTT" : "PTT"} value={value.key} onChange={key => update({ key })} />
    </>
  );
}

const messages = {
  starting: "Waiting for microphone access…",
  recording: "Recording for 3 seconds. Speak now…",
  playing: "Playing back on your selected output…",
  complete: "Test complete. Recording discarded.",
  failed: "Test failed. Check microphone permission, audio devices and noise suppression, then try again.",
};

function MicTest({ inputDeviceId, outputDeviceId, processing }: Devices & { processing: Processing }) {
  const cancel = useRef<(() => void) | undefined>(undefined);
  const [status, setStatus] = useState<PreviewState>();
  const [db, setDb] = useState(-70);
  const busy = status === "starting" || status === "recording" || status === "playing";
  useLayoutEffect(() => () => cancel.current?.(), []);

  function toggle() {
    cancel.current?.();
    setDb(-70);
    if (busy) {
      setStatus(undefined);
      return;
    }
    cancel.current = startPreview(inputDeviceId, outputDeviceId, processing, setStatus, setDb);
  }
  return (
    <section aria-label="Microphone test">
      <h3>Microphone test</h3>
      <p>Wear headphones. Record 3 seconds with these settings, then listen on the output selected in Audio devices. Nothing is saved or sent.</p>
      <meter aria-label="Processed microphone level" min={-70} max={0} value={status === "recording" ? db : -70} />
      <button type="button" className="vs-button" onClick={toggle}>{busy ? "Stop test" : "Test microphone"}</button>
      {status && <p role={status === "failed" ? "alert" : "status"}>{messages[status]}</p>}
    </section>
  );
}

export function VoiceSettings({ draft, setDraft, talkRoom, voiceLocked, inputDeviceId, outputDeviceId }: Props) {
  const [saved, setSaved] = useState(getVoicePrefs);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const prefs = draft ?? saved;
  const { processing, overrides } = prefs;
  const scope = talkRoom?.scope;
  const override = scope ? overrides[scope] : undefined;
  const conflict = shortcutConflict(prefs);

  function edit(change: Partial<VoicePrefs>) {
    setDraft({ ...prefs, ...change });
    setError("");
    setConfirmed(false);
  }
  function editRoom(value?: TalkOptions) {
    if (!scope) return;
    const next = { ...overrides };
    if (value) next[scope] = value;
    else delete next[scope];
    edit({ overrides: next });
  }
  function save() {
    if (conflict) return;
    try {
      saveVoicePrefs(prefs);
      setSaved(prefs);
      setDraft(null);
      setError("");
      setConfirmed(true);
    } catch (err) {
      setError(err instanceof Error && err.name === "Error" ? err.message : "Couldn’t save voice settings. Check local storage and retry.");
    }
  }

  return (
    <div className="hf-voice-settings vs-editor">
      <div className="vs-scroll">
        <section aria-label="Lounge defaults">
          <h3>Lounge defaults</h3>
          <p>You always join muted. Saving doesn’t unmute you. PTT shortcuts apply to hold and toggle modes.</p>
          <TalkFields value={prefs} update={edit} />
        </section>
        <section aria-label="Talk room override">
          <h3>Current Talk room</h3>
          {talkRoom ? (
            <label><input type="checkbox" checked={!!override} onChange={e => {
              const { mode, key, automatic, threshold } = prefs;
              editRoom(e.target.checked ? { mode, key, automatic, threshold } : undefined);
            }} /> Override defaults for <bdi>{talkRoom.label}</bdi></label>
          ) : <p>Choose Talk in a Lounge room to customize its mode, sensitivity and PTT shortcut.</p>}
          {override && <TalkFields room value={override} update={change => editRoom({ ...override, ...change })} />}
        </section>
        <section aria-label="Lounge shortcuts">
          <h3>Lounge shortcuts</h3>
          <Shortcut label="mute" value={prefs.muteKey} onChange={muteKey => edit({ muteKey })} />
          <Shortcut label="deafen" value={prefs.deafenKey} onChange={deafenKey => edit({ deafenKey })} />
          <p>Capture a key like F8, Ctrl+Shift+V or Mouse4 / Mouse5. These work while Hailfreq is in focus.</p>
          <p>For background use, choose <strong>Enable global shortcuts</strong> in the voice dock. On Linux, choose shortcuts separately in the system picker.</p>
        </section>
        <section aria-label="Shared microphone processing">
          <h3>Shared microphone processing</h3>
          <label>Noise suppression
            <select value={processing.suppression} onChange={e => edit({ processing: {
              ...processing, suppression: e.target.value as Processing["suppression"],
            } })}>
              <option value="off">Off</option>
              <option value="standard">Standard</option>
              <option value="enhanced">Enhanced (RNNoise)</option>
            </select>
          </label>
          <label><input type="checkbox" checked={processing.echoCancellation} onChange={e =>
            edit({ processing: { ...processing, echoCancellation: e.target.checked } })} /> Echo cancellation</label>
          <label><input type="checkbox" checked={processing.autoGainControl} onChange={e =>
            edit({ processing: { ...processing, autoGainControl: e.target.checked } })} /> Automatic gain control</label>
        </section>
        {voiceLocked ? <p>Microphone testing is unavailable. Leave the active voice session first.</p> : (
          <MicTest key={JSON.stringify([inputDeviceId, outputDeviceId, processing])}
            inputDeviceId={inputDeviceId} outputDeviceId={outputDeviceId} processing={processing} />
        )}
      </div>
      <footer>
        {conflict || error ? <p role="alert">{conflict || error}</p> : (
          <p role="status">{draft ? "Unsaved changes" : confirmed ? "Voice settings saved." : ""}</p>
        )}
        <button className="vs-button vs-save" type="button" disabled={!!conflict} onClick={save}>Save voice settings</button>
      </footer>
    </div>
  );
}
