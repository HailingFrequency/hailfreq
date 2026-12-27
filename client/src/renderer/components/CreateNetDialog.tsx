import { useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { Button } from "./Button";
import { Input } from "./Input";
import { createNet } from "../matrix/nets";
import { prepareVoice } from "../matrix/loungeSetup";
import { LoungeDialog } from "./LoungeDialog";

interface CreateNetDialogProps {
  client: MatrixClient;
  starter?: boolean;
  onClose: () => void;
  onCreated: (matrixRoomId: string, textId: string) => void;
}
const PRESET_COLORS = [
  "#22d3ee",
  "#a78bfa",
  "#fb7185",
  "#fbbf24",
  "#34d399",
  "#f97316",
];
export function CreateNetDialog({
  client,
  starter = false,
  onClose,
  onCreated,
}: CreateNetDialogProps) {
  const [name, setName] = useState(starter ? "General" : "");
  const [priority, setPriority] = useState(50);
  const [color, setColor] = useState(PRESET_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, remember] = useState<{ id: string; text: string }>();
  const [blocked, block] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || blocked || !name.trim()) return;
    setBusy(true);
    setError("");
    let result = created;
    try {
      if (!result) {
        let text = "";
        const id = await createNet(
          client,
          { name: name.trim(), priority, color },
          {
            starter,
            textCreated: (id) => {
              text = id;
            },
          },
        );
        result = { id, text };
        remember(result);
      }
      await prepareVoice(client, result.id);
      onCreated(result.id, result.text);
      onClose();
    } catch (err) {
      if (result)
        setError(
          "Channels created. Voice isn’t ready. Retry voice setup here without making another net.",
        );
      else if (
        starter &&
        (err as { errcode?: string })?.errcode === "M_ROOM_IN_USE"
      ) {
        block(true);
        setError(
          "General is already set up on this server. Check Invitations or ask the organizer to invite you.",
        );
      } else {
        block(true);
        setError(
          "Setup didn’t finish. Check Your nets before trying again. Contact the organizer if a channel is missing.",
        );
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <LoungeDialog
      title={starter ? "Set up General" : "Create a net"}
      close={onClose}
      busy={busy}
    >
      <form onSubmit={submit} className="lg-stack">
        <p>
          {starter
            ? `Create the invite-only General net on ${client.getDomain()}. Only one organizer needs to do this.`
            : "A net groups related channels. You start with a text chat and a voice room, both invite-only."}
        </p>
        {!starter && (
          <Input
            label="Net name"
            data-initial=""
            placeholder="Flight crew"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={busy || !!created}
            required
            maxLength={80}
          />
        )}
        <div className="lg-pair">
          <span>
            <b>#</b> general
          </span>
          <span>
            <b aria-hidden="true">◖))</b> {starter ? "General Voice" : "voice"}
          </span>
        </div>
        <p>
          Opens text chat first. No microphone access or invitations until you
          choose.
        </p>
        {!starter && (
          <details>
            <summary>Priority and color</summary>
            <fieldset disabled={busy || !!created} className="lg-stack mt-3">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-300">
                  Priority: <span className="text-brand-400">{priority}</span>
                </span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                />
                <span className="text-xs text-slate-500">
                  Higher priority ducks lower-priority nets.
                </span>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-300">Color</span>
                <div className="flex gap-2">
                  {PRESET_COLORS.map((c) => (
                    <button
                      type="button"
                      key={c}
                      aria-label={`Net color ${c}`}
                      aria-pressed={color === c}
                      disabled={busy}
                      onClick={() => setColor(c)}
                      className={`h-7 w-7 rounded-full ${color === c ? "ring-2 ring-white" : ""}`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </label>
            </fieldset>
          </details>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="lg-actions">
          <Button type="submit" disabled={blocked || busy || !name.trim()}>
            {busy
              ? "Setting up…"
              : created
                ? "Retry voice setup"
                : starter
                  ? "Create both channels"
                  : "Create net"}
          </Button>
          <Button
            variant="ghost"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
        </div>
      </form>
    </LoungeDialog>
  );
}
