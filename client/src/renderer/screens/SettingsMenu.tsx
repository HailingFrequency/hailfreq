import { useState } from "react";
import type { FocusedAppPttSettings as FocusedAppPttSettingsType } from "@shared/types";
import type { VoicePrefs } from "../voice/voicePrefs";
import { VoiceSettings } from "./settings/VoiceSettings";
import { AudioDevicesSettings } from "./settings/AudioDevicesSettings";
import { FocusedAppPttSettingsContent } from "./FocusedAppPttSettings";
import { ScGameLogSettings } from "./settings/ScGameLogSettings";

const sections = {
  account: "Account",
  voice: "Voice & Audio",
  audio: "Audio devices",
  ptt: "PTT focus",
  sc: "Star Citizen",
};
type Section = keyof typeof sections;

export interface PersonalOptions {
  inputDeviceId?: string;
  outputDeviceId?: string;
  onChangeAudioDevices: (devices: {
    inputDeviceId?: string;
    outputDeviceId?: string;
  }) => void;
  scInstallPath?: string;
  enabledServerNames: string[];
  onChangeScInstallPath: (path: string | undefined) => Promise<void> | void;
  focusedAppPtt?: FocusedAppPttSettingsType;
  onSaveFocusedAppPtt: (value: FocusedAppPttSettingsType) => Promise<void>;
}

interface Props extends PersonalOptions {
  account?: React.ReactNode;
  voiceFirst?: boolean;
  talkRoom?: { scope: string; label: string };
  voiceLocked?: boolean;
  onClose: () => void;
}

export function SettingsMenu(props: Props) {
  const [section, setSection] = useState<Section>(
    props.voiceFirst ? "voice" : props.account ? "account" : "audio",
  );
  const [draft, setDraft] = useState<VoicePrefs | null>(null);
  return (
    <div
      className={
        props.account
          ? "hf-preferences"
          : "fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6"
      }
    >
      <div className="flex h-[32rem] w-full max-w-3xl overflow-hidden rounded border border-slate-700 bg-slate-900">
        <nav className="w-48 shrink-0 border-r border-slate-800 p-3">
          <div className="mb-2 px-2 text-xs uppercase tracking-wider text-slate-500">
            Settings
          </div>
          {(Object.keys(sections) as Section[])
            .filter((id) => id !== "account" || props.account)
            .map((id) => (
              <button
                key={id}
                aria-current={section === id ? "page" : undefined}
                onClick={() => setSection(id)}
                className={`block w-full rounded px-2 py-1.5 text-left text-sm ${section === id ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:bg-slate-800/50"}`}
              >
                {sections[id]}
              </button>
            ))}
        </nav>
        <div className="flex min-w-0 min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-slate-800 p-4">
            <h2 className="text-base font-semibold text-slate-100">
              {sections[section]}
            </h2>
            <button
              aria-label="Close settings"
              onClick={props.onClose}
              className="text-slate-400 hover:text-slate-200"
            >
              ✕
            </button>
          </div>
          <div key={section} className={section === "voice" ? "vs-pane" : "flex-1 overflow-auto p-4"}>
            {section === "voice" && (
              <VoiceSettings draft={draft} setDraft={setDraft} talkRoom={props.talkRoom}
                voiceLocked={props.voiceLocked} inputDeviceId={props.inputDeviceId} outputDeviceId={props.outputDeviceId} />
            )}
            {section === "account" && props.account}
            {section === "audio" && props.voiceLocked && <p>Leave the active voice session before testing audio devices.</p>}
            {section === "audio" && !props.voiceLocked && (
              <AudioDevicesSettings
                inputDeviceId={props.inputDeviceId}
                outputDeviceId={props.outputDeviceId}
                onChange={props.onChangeAudioDevices}
              />
            )}
            {section === "ptt" && (
              <FocusedAppPttSettingsContent
                focusedAppPtt={props.focusedAppPtt}
                onSave={props.onSaveFocusedAppPtt}
              />
            )}
            {section === "sc" && (
              <ScGameLogSettings
                scInstallPath={props.scInstallPath}
                enabledServerNames={props.enabledServerNames}
                onChange={props.onChangeScInstallPath}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
