import { useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { localAccount } from "../matrix/invitePeople";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import {
  inviteToLounge,
  voiceAccessTargets,
  prepareVoice,
} from "../matrix/loungeSetup";
import { LoungeDialog } from "./LoungeDialog";
import { Input } from "./Input";
import { Button } from "./Button";

export function LoungeInvite({
  client,
  net,
  close,
  connected,
}: {
  client: MatrixClient;
  net: HierarchyNode;
  close: () => void;
  connected: boolean;
}) {
  const [user, setUser] = useState("");
  const [selected, select] = useState(() =>
    net.children
      .filter((c) => c.name === "general" && c.type === "text")
      .slice(0, 1)
      .map((c) => c.id),
  );
  const [sent, setSent] = useState(false),
    [busy, setBusy] = useState(false),
    [error, fail] = useState(""),
    [done, finish] = useState(false);
  const id = localAccount(client, user);
  const children = net.children.filter(
    (c) => c.id !== `${net.id}#voice` && (c.type === "voice" || c.type === "text"),
  );
  // The original voice call belongs to the net. Its child only supplies a label.
  const channels = children
    .filter(
      (c) => (c.type === "voice" && !c.voiceRoomId) || selected.includes(c.id),
    )
    .map((c) => c.id);
  const joined =
    !!id &&
    [net.id, ...channels].every(
      (room) => client.getRoom(room)?.getMember(id)?.membership === "join",
    );
  async function send() {
    if (!id || busy) return;
    setBusy(true);
    fail("");
    try {
      if (!sent) {
        await inviteToLounge(client, net, id, channels);
        setSent(true);
      } else if (joined && !connected) {
        for (const room of voiceAccessTargets(client, net, id, channels)) {
          if (!voiceAccessTargets(client, net, id, channels).includes(room))
            throw Error("Room changed");
          await prepareVoice(client, room);
        }
        finish(true);
      }
    } catch {
      fail(
        sent
          ? "Could not refresh voice access. Check membership and try again."
          : "Not all invitations were confirmed. Check the username and room permissions. Retry to skip existing invites.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <LoungeDialog title={`Invite to ${net.name}`} close={close} busy={busy}>
      <div className="lg-stack">
        <p>
          Invite someone to this net, its main voice channel and any checked
          rooms. They accept each invitation in the Lounge. Then choose Finish
          voice setup here.
        </p>
        <Input
          label="Username"
          data-initial=""
          placeholder={`username on ${client.getDomain()}`}
          value={user}
          onChange={(e) => setUser(e.target.value)}
          disabled={busy || sent}
        />
        {user && !id && (
          <p role="alert">Enter another player’s username on this server.</p>
        )}
        <div className="space-y-2">
          <strong>{net.name} · main voice included</strong>
          {children.map((c) => {
            const required = c.type === "voice" && !c.voiceRoomId;
            return (
              <label className="flex gap-2 items-center" key={c.id}>
                <input
                  type="checkbox"
                  checked={required || selected.includes(c.id)}
                  disabled={required || busy || sent}
                  onChange={(e) =>
                    select(
                      e.target.checked
                        ? [...selected, c.id]
                        : selected.filter((x) => x !== c.id),
                    )
                  }
                />
                <bdi>
                  {c.type === "text" ? "# " : "Voice · "}
                  {c.name}
                </bdi>
              </label>
            );
          })}
        </div>
        {id && !sent && (
          <p>
            Check this account before sending: <bdi>{id}</bdi>
          </p>
        )}
        {sent && (
          <p role="status">
            {done
              ? "Voice access updated."
              : !joined
                ? "Waiting for all invitations to be accepted. You can come back later and enter the same username."
                : connected
                  ? "Disconnect from voice before finishing setup."
                  : "All rooms joined. Finish setup to refresh voice access for the joined members."}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="lg-actions">
          {!done && (
            <Button
              disabled={busy || !id || (sent && (!joined || connected))}
              onClick={send}
            >
              {busy
                ? "Working…"
                : sent
                  ? "Finish voice setup"
                  : id
                    ? `Invite ${id}`
                    : "Send invitations"}
            </Button>
          )}
          <Button disabled={busy} variant="ghost" onClick={close}>
            {sent ? "Done" : "Cancel"}
          </Button>
        </div>
      </div>
    </LoungeDialog>
  );
}
