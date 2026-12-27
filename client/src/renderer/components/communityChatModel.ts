import { MatrixEventEvent, RoomEvent, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import type { ChatMessage } from "../matrix/messages";

export function filterMessages(messages: ChatMessage[], query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return messages;
  return messages.filter(({ senderName, senderId, body }) =>
    [senderName, senderId, body].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  );
}

export function initials(name: string, id: string) {
  const label = name.trim() && name !== id ? name.trim() : id.slice(1).split(":")[0];
  const words = (label || "?").split(/\s+/);
  return (words.length > 1
    ? Array.from(words[0])[0] + Array.from(words.at(-1)!)[0]
    : Array.from(words[0]).slice(0, 2).join("")
  ).toUpperCase();
}

export function watchChat(client: MatrixClient, roomId: string, refresh: () => void) {
  const changed = (room?: Room) => {
    if (room?.roomId === roomId) refresh();
  };
  const timeline = (_event: MatrixEvent, room?: Room) => changed(room);
  const decrypted = (event: MatrixEvent) => {
    if (event.getRoomId() === roomId) refresh();
  };
  client.on(RoomEvent.Timeline, timeline);
  client.on(RoomEvent.LocalEchoUpdated, timeline);
  client.on(RoomEvent.Redaction, timeline);
  client.on(RoomEvent.TimelineReset, changed);
  client.on(RoomEvent.MyMembership, changed);
  client.on(MatrixEventEvent.Decrypted, decrypted);
  refresh(); // Include anything received between render and subscription.
  return () => {
    client.off(RoomEvent.Timeline, timeline);
    client.off(RoomEvent.LocalEchoUpdated, timeline);
    client.off(RoomEvent.Redaction, timeline);
    client.off(RoomEvent.TimelineReset, changed);
    client.off(RoomEvent.MyMembership, changed);
    client.off(MatrixEventEvent.Decrypted, decrypted);
  };
}
