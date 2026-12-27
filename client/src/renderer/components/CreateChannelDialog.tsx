import { useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { Button } from "./Button";
import { Input } from "./Input";
import { createTextChannel, createVoiceChannel } from "../matrix/channels";
import { canAddChannel, prepareVoice } from "../matrix/loungeSetup";
import { LoungeDialog } from "./LoungeDialog";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
export type ChannelKind = "text" | "voice";
export function CreateChannelDialog({
  client,
  net,
  initial,
  onCreated,
  onClose,
}: {
  client: MatrixClient;
  net: HierarchyNode;
  initial: ChannelKind;
  onCreated: (id: string, kind: ChannelKind) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState(initial);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [voiceId, remember] = useState("");
  const voice = kind === "voice";
  const locked = busy || !!voiceId;
  const duplicate = net.children.some(
    (c) =>
      c.type === kind &&
      c.name.trim().toLowerCase() === name.trim().toLowerCase(),
  );
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !name.trim() || (!voiceId && duplicate)) return;
    if (!canAddChannel(client, net.id)) {
      setError("Only a net manager can add a channel here.");
      return;
    }
    setBusy(true);
    setError("");
    let id = voiceId;
    try {
      if (!id) {
        const room = voice
          ? await createVoiceChannel(client, net.id, name.trim(), true)
          : await createTextChannel(
              client,
              net.id,
              name.trim(),
              topic.trim() || undefined,
            );
        id = room.id;
      }
      if (voice) {
        remember(id);
        await prepareVoice(client, id);
      }
      onCreated(id, kind);
      onClose();
    } catch (err) {
      setError(
        id
          ? "Channel created. Retry voice setup to finish without creating another room."
          : (err as { roomId?: string })?.roomId
            ? "Room created but not linked. Ask a net manager for help before trying again."
            : "Could not confirm channel creation. Check the list before retrying.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <LoungeDialog title="Add a channel" busy={busy} close={onClose}>
      <form onSubmit={submit} className="lg-stack">
        <p>
          In <strong>{net.name}</strong> · Invite-only
        </p>
        <div className="lg-choice" role="group" aria-label="Channel type">
          {(["text", "voice"] as const).map((k) => (
            <button
              key={k}
              type="button"
              disabled={locked}
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                setError("");
              }}
            >
              {k === "text" ? "Text" : "Voice"}
            </button>
          ))}
        </div>
        <p>
          {voice
            ? "A separate call with its own audience. Creating this room won't connect you. Choose Talk or Listen beside it when you're ready."
            : "A place to write messages. Invite people to the room before they can read or reply."}
        </p>
        <Input
          data-initial=""
          label="Channel name"
          placeholder={voice ? "Briefing room" : "announcements"}
          required
          maxLength={80}
          value={name}
          disabled={locked}
          onChange={(e) => setName(e.target.value)}
        />
        {!voice && (
          <Input
            label="Topic (optional)"
            value={topic}
            disabled={busy}
            onChange={(e) => setTopic(e.target.value)}
          />
        )}
        {duplicate && !voiceId && (
          <p role="alert">That name is already in use here.</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="lg-actions">
          <Button
            type="submit"
            disabled={busy || !name.trim() || (!voiceId && duplicate)}
          >
            {busy
              ? "Creating…"
              : voiceId
                ? "Retry voice setup"
                : voice
                  ? "Create voice channel"
                  : "Create text channel"}
          </Button>
          <Button
            type="button"
            variant="ghost"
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