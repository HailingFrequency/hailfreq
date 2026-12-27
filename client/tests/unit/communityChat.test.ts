import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../src/renderer/matrix/messages";
import { EventEmitter } from "node:events";
import type { MatrixClient } from "matrix-js-sdk";
import { filterMessages, initials, watchChat } from "../../src/renderer/components/communityChatModel";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CommunityChat } from "../../src/renderer/components/CommunityChat";
import { ChannelType } from "../../src/renderer/matrix/channelTypes";
import { OperationState, type Operation } from "../../src/renderer/matrix/operationTypes";

const message: ChatMessage = {
  eventId: "$one",
  senderId: "@pilot:local",
  senderName: "Vega North",
  timestamp: 1700000000000,
  body: "Meet at hangar 7",
  isOwn: false,
};

function chat({ body, operation = null, joined = true, type = ChannelType.TEXT }: {
  body?: string;
  operation?: Operation | null;
  joined?: boolean;
  type?: ChannelType;
} = {}) {
  const event = {
    getId: () => message.eventId,
    getType: () => "m.room.message",
    getSender: () => message.senderId,
    getTs: () => message.timestamp,
    getContent: () => ({ msgtype: "m.text", body }),
    isRedacted: () => false,
  };
  const room = {
    roomId: "!general",
    getMyMembership: () => joined ? "join" : "leave",
    getLiveTimeline: () => ({ getEvents: () => body ? [event] : [] }),
    getMember: () => ({ name: message.senderName }),
  };
  const client = {
    getUserId: () => "@reader:local",
    getRoom: (id: string) => id === room.roomId ? room : null,
  } as unknown as MatrixClient;
  const unexpected = () => { throw new Error("Unexpected navigation"); };
  return renderToStaticMarkup(createElement(CommunityChat, {
    client,
    channel: { id: room.roomId, name: "general", type, netId: "!net", encrypted: true },
    netName: "Home base",
    operation,
    open: unexpected,
    calendar: unexpected,
    members: unexpected,
  }));
}

describe("Community chat", () => {
  it("searches only the supplied messages by sender, Matrix ID or literal body in timeline order", () => {
    const second = { ...message, eventId: "$two", body: "Departing" };
    const loaded = [message, second];
    expect(filterMessages(loaded, " HaNGar ")).toEqual([message]);
    expect(filterMessages(loaded, "VEGA")).toEqual(loaded);
    expect(filterMessages(loaded, "@pilot:")).toEqual(loaded);
    expect(filterMessages(loaded, ".*")).toEqual([]);
    expect(filterMessages(loaded, "  ")).toEqual(loaded);
  });

  it("uses display initials or the Matrix localpart, not the homeserver", () => {
    expect(initials("Vega North", message.senderId)).toBe("VN");
    expect(initials("  orbit  ", message.senderId)).toBe("OR");
    expect(initials(message.senderId, message.senderId)).toBe("PI");
    expect(initials("", "@x:local")).toBe("X");
  });

  it("refreshes only the selected room, including decryption, redaction and access loss, until unmounted", () => {
    const events = new EventEmitter();
    const room = { roomId: "!lounge" };
    let updates = 0;
    const stop = watchChat(events as unknown as MatrixClient, room.roomId, () => updates++);
    const initial = updates;
    events.emit("Room.timeline", {}, { roomId: "!other" });
    events.emit("Event.decrypted", { getRoomId: () => "!other" });
    expect(updates).toBe(initial);
    events.emit("Room.timeline", {}, room);
    events.emit("Event.decrypted", { getRoomId: () => room.roomId });
    events.emit("Room.redaction", {}, room);
    events.emit("Room.myMembership", room, "leave");
    expect(updates).toBe(initial + 4);
    stop();
    expect(events.eventNames()).toEqual([]);
  });

  it("renders joined text from Matrix as plain text with a local timestamp and initials", () => {
    const html = chat({ body: "<b>hello</b>" });
    expect(html).toContain("&lt;b&gt;hello&lt;/b&gt;");
    expect(html).toContain("Vega North");
    expect(html).toContain(">VN<");
    expect(html).toContain(new Date(message.timestamp).toISOString());
    expect(html).toContain("Message #general");
    expect(html).not.toContain("Fleet signup");
  });

  it("keeps a real operation separate from an empty conversation and invents no availability", () => {
    const operation = {
      id: "!plan",
      name: "Expedition Auriga",
      state: OperationState.PLANNING,
      scheduledStart: "2027-01-09T01:00:00.000Z",
      commanderId: "@captain:local",
      description: "",
    };
    const html = chat({ operation });
    expect(html).toContain("No messages yet");
    expect(html).toContain(operation.name);
    expect(html).toContain(operation.scheduledStart);
    expect(html).toContain(operation.commanderId);
    expect(html).toContain("Fleet signup");
    expect(html).not.toMatch(/signups open|\d+ (assigned|open)/i);
    expect(chat({ operation: { ...operation, state: OperationState.ARCHIVED } }))
      .not.toContain("Fleet signup");
  });

  it("does not expose history or the composer for a voice channel or after leaving", () => {
    for (const html of [
      chat({ type: ChannelType.VOICE, body: message.body }),
      chat({ joined: false, body: message.body }),
    ]) {
      expect(html).not.toContain(message.body);
      expect(html).not.toContain("Message #general");
    }
  });
});
