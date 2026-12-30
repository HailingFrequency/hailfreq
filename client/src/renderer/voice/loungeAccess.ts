import type { MatrixClient } from "matrix-js-sdk";
import { CHANNEL_TYPE_EVENT, INDEPENDENT_VOICE } from "../matrix/channels";
import { NET_PRIORITY_EVENT } from "../matrix/nets";
import type { Route } from "../components/communityModel";
import { VoiceJoinError } from "./voiceJoinError";

// A main call lives in the net itself. An independent call must still be a
// direct child of the selected net, not just a room under some joined net.
export function assertVoiceAccess(client: MatrixClient, id: string, net = id) {
  const parent = client.getRoom(net);
  const membership = parent?.getMyMembership();
  if (!parent || membership !== "join")
    throw new VoiceJoinError(membership === "invite" ? "netInvite" : "net");
  const room = id === net ? parent : client.getRoom(id);
  const channel = id === net ? membership : room?.getMyMembership();
  if (!room || channel !== "join")
    throw new VoiceJoinError(channel === "invite" ? "channelInvite" : "channel");
  const independent = room.currentState.getStateEvents(CHANNEL_TYPE_EVENT, "")?.getContent().value === INDEPENDENT_VOICE;
  if (independent !== (id !== net)) throw new VoiceJoinError("route");
  if (independent) {
    const via = parent.currentState.getStateEvents("m.space.child", id)?.getContent().via;
    if (!parent.currentState.getStateEvents(NET_PRIORITY_EVENT, "") || !Array.isArray(via) || !via.length)
      throw new VoiceJoinError("route");
  }
  if (room.currentState.getStateEvents("m.room.encryption", "")?.getContent().algorithm !== "m.megolm.v1.aes-sha2")
    throw new VoiceJoinError("roomEncryption");
}

export function loungeRoute(client: MatrixClient, routes: Pick<Route, "id" | "net">[], id: string) {
  const route = routes.find(r => r.id === id);
  if (!route) throw new VoiceJoinError("route");
  assertVoiceAccess(client, id, route.net);
  return route;
}
