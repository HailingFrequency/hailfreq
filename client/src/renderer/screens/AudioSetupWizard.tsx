import { useEffect, useState } from "react";
import { Button } from "../components/Button";
import { getVoicePrefs, saveVoicePrefs } from "../voice/voicePrefs";
import { playTestTone } from "../audio/testTone";
import { PttStep, type SetupChoice } from "./audioSetup/PttStep";

type ApplyDevices = (devices: { inputDeviceId?: string; outputDeviceId?: string }) => void | Promise<void>;

export async function finishAudioSetup(input: string, output: string, choice?: SetupChoice, apply?: ApplyDevices) {
  if (choice) saveVoicePrefs({ ...getVoicePrefs(), ...choice });
  const devices = { inputDeviceId: input || undefined, outputDeviceId: output || undefined };
  if (apply) await apply(devices);
  else await window.hailfreq.invoke("settings:setAudioDevices", devices);
  await window.hailfreq.invoke("settings:setAudioSetupComplete", { value: true });
}

export function AudioSetupWizard({ onComplete, apply }: { onComplete: () => void; apply?: ApplyDevices }) {
  const [step, setStep] = useState<"input" | "output" | "ptt">("input");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  // The old InputStep requests permission and starts a live meter on mount.
  // Keep first run passive, even if the browser withholds names until permission.
  useEffect(() => {
    void navigator.mediaDevices?.enumerateDevices().then(devices => {
      setDevices(devices.filter(d => d.deviceId && d.deviceId !== "default"));
    }).catch(() => setDevices([]));
  }, []);

  async function finish(choice?: SetupChoice) {
    setSaving(true);
    setFailed(false);
    try {
      await finishAudioSetup(input, output, choice, apply);
      onComplete();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }
  const skip = () => void finish();
  const isInput = step === "input";
  const available = devices.filter(d => d.kind === (isInput ? "audioinput" : "audiooutput"));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <fieldset disabled={saving} className="max-h-full min-w-0 w-full max-w-2xl overflow-auto rounded border border-slate-700 bg-slate-900 p-5">
        {step !== "ptt" && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold">{isInput ? "Step 1 of 3 — Microphone" : "Step 2 of 3 — Output"}</h2>
            <p className="text-sm text-slate-400">{isInput
              ? "Setup doesn’t open your microphone. If devices aren’t listed, choose one later in Personal settings → Audio devices."
              : "Choose where you want to hear other people. Test tone plays a short beep."}</p>
            <label className="block text-sm">{isInput ? "Input device" : "Output device"}
              <select className="mt-1 w-full rounded border border-slate-700 bg-slate-900 p-2"
                value={isInput ? input : output} onChange={e => (isInput ? setInput : setOutput)(e.target.value)}>
                <option value="">System default</option>
                {available.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Device ${i + 1}`}</option>)}
              </select>
            </label>
            {!isInput && <Button onClick={() => void playTestTone(output)}>Test tone</Button>}
            <div className="flex flex-wrap justify-between gap-2">
              {!isInput && <Button variant="ghost" onClick={() => setStep("input")}>← Back</Button>}
              <Button variant="ghost" onClick={skip}>Skip setup</Button>
              <Button onClick={() => setStep(isInput ? "output" : "ptt")}>Next →</Button>
            </div>
          </div>
        )}
        {step === "ptt" && (
          <PttStep onFinish={choice => void finish(choice)} onBack={() => setStep("output")} onSkip={skip} />
        )}
        {failed && <p role="alert" className="mt-3 text-amber-200">Couldn’t finish audio setup. Check your shortcuts and local storage, then retry.</p>}
      </fieldset>
    </div>
  );
}