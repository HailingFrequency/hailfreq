import { describe, it, expect } from "vitest";
import { listSframeKeys, fetchSframeKey } from "@/renderer/voice/sframeKeys";

const SFRAME_KEY_EVENT = "org.hailfreq.net.sframe-key";

function b64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes));
}

interface MockEventOpts {
  type?: string;
  sender: string;
  keyBytes?: number[];
  decryptFail?: boolean;
  id?: string;
  ts?: number;
}

function mockEvent(o: MockEventOpts) {
  return {
    getType: () => o.type ?? SFRAME_KEY_EVENT,
    getSender: () => o.sender,
    getContent: () => (o.keyBytes ? { key: b64(o.keyBytes), algorithm: "SFrame-AES-256" } : {}),
    isBeingDecrypted: () => false,
    isEncrypted: () => true,
    isDecryptionFailure: () => o.decryptFail ?? false,
    getId: () => o.id ?? "evt",
    getTs: () => o.ts ?? 0,
  };
}

// members: userId -> powerLevel
function mockClient(events: ReturnType<typeof mockEvent>[], members: Record<string, number>) {
  const room = {
    getLiveTimeline: () => ({ getEvents: () => events }),
    getMember: (uid: string) => (uid in members ? { powerLevel: members[uid] } : null),
  };
  return { getRoom: () => room } as any;
}

describe("SFrame key sender authorization (C1)", () => {
  it("does not report a clear key as usable even during setup inspection", async () => {
    const clear = { ...mockEvent({ sender: "@mod:hs", keyBytes: Array(32).fill(1) }), isEncrypted: () => false };
    const client = mockClient([clear], { "@mod:hs": 50 });
    await expect(fetchSframeKey(client, "!room:hs").then(() => undefined)).rejects.toThrow(/verify/i);
  });

  it("asks Matrix to open a loaded, unattempted event before declaring voice unavailable", async () => {
    let opened = false;
    const delayed = {
      ...mockEvent({sender: "@mod:hs", keyBytes: [4, 2]}),
      getType: () => opened ? SFRAME_KEY_EVENT : "m.room.encrypted",
      shouldAttemptDecryption: () => !opened,
    };
    const client = mockClient([delayed], {"@mod:hs": 50});
    client.decryptEventIfNeeded = async (event: unknown) => {
      expect(event).toBe(delayed);
      opened = true;
    };
    expect(await fetchSframeKey(client, "!room:hs")).toEqual(new Uint8Array([4, 2]));
  });

  it("does not mistake an unresolved authorized event for an empty voice history", async () => {
    const event = {
      ...mockEvent({sender: "@mod:hs", type: "m.room.encrypted"}),
      shouldAttemptDecryption: () => true,
    };
    const client = mockClient([event], {"@mod:hs": 50});
    client.decryptEventIfNeeded = async () => {};
    await expect(fetchSframeKey(client, "!room:hs")).rejects.toThrow(/sync/i);
  });

  it("listSframeKeys ignores key events from senders with PL < 50", async () => {
    const client = mockClient(
      [
        mockEvent({ sender: "@mod:hs", keyBytes: Array(32).fill(1), id: "a" }),
        mockEvent({ sender: "@rando:hs", keyBytes: Array(32).fill(9), id: "b" }),
      ],
      { "@mod:hs": 50, "@rando:hs": 0 },
    );
    const keys = await listSframeKeys(client, "!room:hs");
    expect(keys).toHaveLength(1);
    expect(keys[0].eventId).toBe("a");
  });

  it("listSframeKeys skips decryption-failure events", async () => {
    const client = mockClient(
      [
        mockEvent({ sender: "@mod:hs", keyBytes: Array(32).fill(1), id: "good" }),
        mockEvent({ sender: "@mod:hs", keyBytes: Array(32).fill(2), decryptFail: true, id: "bad" }),
      ],
      { "@mod:hs": 50 },
    );
    const keys = await listSframeKeys(client, "!room:hs");
    expect(keys).toHaveLength(1);
    expect(keys[0].eventId).toBe("good");
  });

  it("fetchSframeKey returns null when only an unauthorized sender posted a key", async () => {
    const client = mockClient([mockEvent({ sender: "@rando:hs", keyBytes: [5, 5, 5] })], {
      "@rando:hs": 0,
    });
    expect(await fetchSframeKey(client, "!room:hs")).toBeNull();
  });

  it("fetchSframeKey ignores a later unauthorized key and returns the authorized one", async () => {
    const authorized = [7, 7, 7, 7];
    const client = mockClient(
      [
        mockEvent({ sender: "@mod:hs", keyBytes: authorized, id: "auth", ts: 1 }),
        mockEvent({ sender: "@rando:hs", keyBytes: [1, 1, 1], id: "evil", ts: 2 }),
      ],
      { "@mod:hs": 50, "@rando:hs": 0 },
    );
    const got = await fetchSframeKey(client, "!room:hs");
    expect(got).not.toBeNull();
    expect(Array.from(got!)).toEqual(authorized);
  });
});
