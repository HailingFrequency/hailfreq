import { isDirectRoom } from "../matrix/directMessages";
import { useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import { canAddChannel } from "../matrix/loungeSetup";
import { LoungeDialog } from "./LoungeDialog";
import type { ChannelKind } from "./CreateChannelDialog";
import { Button } from "./Button";

interface GuideProps {
  client: MatrixClient;
  nodes: HierarchyNode[];
  selected?: string;
  memberChannels?: {count: number; browse: () => void};
  close?: () => void;
  invite: (net: HierarchyNode) => void;
  setup: (starter: boolean) => void;
  add: (net: HierarchyNode, kind: ChannelKind) => void;
  openText: (net: string, id: string) => void;
  operations?: () => void;
}
export function LoungeGuide({
  client,
  nodes,
  selected,
  memberChannels,
  close,
  setup,
  invite,
  add,
  openText,
  operations,
}: GuideProps) {
  const [choice, choose] = useState(selected);
  const net = nodes.find((n) => n.id === choice) ?? nodes[0];
  const text =
    net?.children.find((c) => c.type === "text" && c.name === "general") ??
    net?.children.find((c) => c.type === "text");
  const voice = net?.children.find((c) => c.type === "voice");
  const manager = !!net && canAddChannel(client, net.id);
  const invited = client
    .getRooms()
    .some((r) => r.getMyMembership() === "invite" && !isDirectRoom(client, r));
  const body = (
    <div className="lg-stack">
      {!net && memberChannels ? (
        <section className="lg-starter">
          <div className="lg-kicker">YOUR COMMUNITY</div>
          <h3>{memberChannels.count ? "Choose a channel" : "No channels listed for your roles yet"}</h3>
          {memberChannels.count ? (
            <p>Look in the channel list. Join both adds the category and just the room you choose. Joining a voice room does not start a call or activate your microphone.</p>
          ) : (
            <p>Ask the owner to check your server roles and whether the rooms are listed. Private invitations are separate.</p>
          )}
          {invited && <p>Review your pending invitations in the sidebar.</p>}
          <div className="lg-actions">
            <Button onClick={memberChannels.browse}>Find a channel</Button>
          </div>
        </section>
      ) : !net ? (
        <>
          <p>
            A <strong>net</strong> is a group of text and voice channels. If
            someone else runs your group,{" "}
            {invited
              ? "check Invitations in the left sidebar. Verify the sender and accept each room you want to join."
              : "ask for an invite. You don’t need to create a net to join one."}
          </p>
          {!invited && (
            <section className="lg-starter">
              <div className="lg-kicker">FOR ORGANIZERS</div>
              <h3>Start with General</h3>
              <div className="lg-pair">
                <span>
                  <b>#</b> general
                </span>
                <span>
                  <b aria-hidden="true">◖))</b> General Voice
                </span>
              </div>
              <p>
                Set up both channels once for your group. They’re invite-only.
                You’ll land in text chat, not a live call.
              </p>
              <div className="lg-actions">
                <Button onClick={() => setup(true)}>Set up General</Button>
                <Button variant="ghost" onClick={() => setup(false)}>
                  Create a custom net
                </Button>
              </div>
            </section>
          )}
        </>
      ) : (
        <>
          {nodes.length > 1 ? (
            <label className="lg-net">
              Choose a net
              <select value={net.id} onChange={(e) => choose(e.target.value)}>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                    {nodes.filter((x) => x.name === n.name).length > 1
                      ? ` · ${n.id}`
                      : ""}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>
              In <strong>{net.name}</strong> · A net groups text and voice
              channels together.
            </p>
          )}
          <div className="lg-actions">
            {text && (
              <Button onClick={() => openText(net.id, text.id)}>
                Open #{text.name}
              </Button>
            )}
            {manager && (
              <Button variant="ghost" onClick={() => invite(net)}>
                Invite to net
              </Button>
            )}
          </div>
          {manager && (
            <p>
              For an imported call, the owner can use Server settings → Channels → Voice setup, even alone. For new members, disconnect from voice, open
              Invite to net, and select the same account and rooms. Existing
              invites and memberships are skipped. After all are joined, choose
              Finish voice setup.
            </p>
          )}
        </>
      )}
      <ol className="lg-steps">
        <li>
          <strong>Text chat</strong>
          <p>
            {!net && memberChannels
              ? "Choose a listed text channel or accept a room invitation to start chatting."
              : !net
              ? "Set up a net, then choose + Channel beside its name. Select Text, name it and choose Create text channel."
              : manager
                ? "Choose + Channel beside your net, select Text and give it a name. Open a # channel and press Enter to send."
                : "Open a # channel and press Enter to send a message. Ask a net manager to add more channels."}
          </p>
          {manager && (
            <button onClick={() => add(net, "text")}>
              Create a text channel
            </button>
          )}
        </li>
        <li>
          <strong>Voice channels</strong>
          <p>
            {(!net && !memberChannels) || manager
              ? "Choose + Channel → Voice, name the room and choose Create voice channel. "
              : ""}
            Beside {voice ? <bdi>{voice.name}</bdi> : "a voice room"}, choose Talk, then Unmute. Hold to talk and release to stop. Listen adds a room without changing where you talk. Leave disconnects all Lounge audio.
          </p>
          {manager && (
            <button onClick={() => add(net, "voice")}>
              Create a voice channel
            </button>
          )}
        </li>
      </ol>
      {operations && <div className="lg-foot">
        Planning a fleet event?{" "}
        <button onClick={operations}>Open Operations →</button>
      </div>}
      {close && (
        <div>
          <Button variant="ghost" onClick={close}>
            Close guide
          </Button>
        </div>
      )}
    </div>
  );
  return close ? (
    <LoungeDialog title="Channel guide" close={close}>
      {body}
    </LoungeDialog>
  ) : (
    <div className="lg-scroll">
      <section className="lg-welcome">
        <div className="lg-kicker">
          HAILING FREQUENCY · <bdi>{client.getDomain()}</bdi>
        </div>
        <h2>{net ? "Pick a channel" : "Welcome to the Lounge"}</h2>
        {body}
      </section>
    </div>
  );
}
