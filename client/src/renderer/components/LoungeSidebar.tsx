import type { MatrixClient } from "matrix-js-sdk";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import { flattenForLounge } from "../matrix/hierarchyFlattener";
import { SidebarSectionHeader } from "./SidebarSectionHeader";
import { ChannelList } from "./ChannelList";
import { StationInvites } from "./StationSetup";
import { canAddChannel } from "../matrix/loungeSetup";

export interface LoungeSidebarProps {
  client: MatrixClient;
  nodes: HierarchyNode[];
  addChannel: (netId: string) => void;
  monitoredNetId?: string;
  selectedChannelId: string | null;
  expandedIds: Set<string>;
  onSelectChannel: (id: string) => void;
  onToggleExpand: (id: string) => void;
  /** Connected participants per net: netId → [matrixUserId, ...] */
  voiceParticipants?: ReadonlyMap<string, readonly string[]>;
  /** Active speakers per net: netId → Set<matrixUserId> */
  activeSpeakers?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Local Matrix user ID — shown as "you" in participant list */
  localUserId?: string;
  /** Display name resolver for participant sub-rows */
  resolveDisplayName?: (userId: string) => string;
  /** Called when a voice channel is left-clicked — passed through to ChannelList. */
  onVoiceChannelClick?: (netRoomId: string) => void;
  /** Called when a voice channel is right-clicked — passed through to ChannelList. */
  onVoiceChannelRightClick?: (netRoomId: string, x: number, y: number) => void;
  /** Net room ID of the currently connected channel — passed through to ChannelList. */
  connectedVoiceRoomId?: string;
}

/**
 * Presentational sidebar for Lounge mode.
 *
 * Renders three sections:
 *   SHIPS        — ship hierarchy nodes via ChannelList
 *   YOUR NETS    — monitored/joined nets via ChannelList
 *   INVITATIONS — room names, senders and IDs before accepting
 *
 * Each section is hidden when empty so the layout stays uncluttered.
 * All data derivation is delegated to flattenForLounge (pure, tested separately).
 */
export function LoungeSidebar({
  client,
  nodes,
  addChannel,
  monitoredNetId,
  selectedChannelId,
  expandedIds,
  onSelectChannel,
  onToggleExpand,
  voiceParticipants,
  activeSpeakers,
  localUserId,
  resolveDisplayName,
  onVoiceChannelClick,
  onVoiceChannelRightClick,
  connectedVoiceRoomId,
}: LoungeSidebarProps) {
  const { ships, yourNets } = flattenForLounge(nodes, monitoredNetId);
  const mayAdd = (id: string) => canAddChannel(client, id);
  return (
    <div className="flex flex-col gap-1 overflow-y-auto py-2">
      {/* SHIPS section */}
      {ships.length > 0 && (
        <section aria-label="Ships">
          <SidebarSectionHeader label="Ships" />
          <ChannelList
            nodes={ships}
            selectedChannelId={selectedChannelId}
            expandedIds={expandedIds}
            onSelectChannel={onSelectChannel}
            onToggleExpand={onToggleExpand}
            onAddChannel={addChannel}
            canAddChannel={mayAdd}
            voiceParticipants={voiceParticipants}
            activeSpeakers={activeSpeakers}
            localUserId={localUserId}
            resolveDisplayName={resolveDisplayName}
            onVoiceChannelClick={onVoiceChannelClick}
            onVoiceChannelRightClick={onVoiceChannelRightClick}
            connectedVoiceRoomId={connectedVoiceRoomId}
          />
        </section>
      )}

      {/* YOUR NETS section */}
      {yourNets.length > 0 && (
        <section aria-label="Your Nets">
          <SidebarSectionHeader label="Your Nets" />
          <ChannelList
            nodes={yourNets}
            selectedChannelId={selectedChannelId}
            expandedIds={expandedIds}
            onSelectChannel={onSelectChannel}
            onToggleExpand={onToggleExpand}
            onAddChannel={addChannel}
            canAddChannel={mayAdd}
            voiceParticipants={voiceParticipants}
            activeSpeakers={activeSpeakers}
            localUserId={localUserId}
            resolveDisplayName={resolveDisplayName}
            onVoiceChannelClick={onVoiceChannelClick}
            onVoiceChannelRightClick={onVoiceChannelRightClick}
            connectedVoiceRoomId={connectedVoiceRoomId}
          />
        </section>
      )}

      <StationInvites client={client} />
    </div>
  );
}
