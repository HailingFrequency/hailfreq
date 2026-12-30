import { expect, it } from "vitest";
import { privateAlert } from "@/renderer/components/inboxAlerts";

const thread = { peer: "@peer:hf.test", state: "ready", muted: false, blocked: false } as const;
it("requires an encrypted event from a known ready peer for a direct alert", () => {
  expect(privateAlert(thread, thread.peer, "m.room.encrypted")).toBe(true);
  expect(privateAlert(thread, thread.peer, "m.room.message")).toBe(false);
  expect(privateAlert(thread, "@other:hf.test", "m.room.encrypted")).toBe(false);
  expect(privateAlert(undefined, thread.peer, "m.room.encrypted")).toBe(false);
});
it("excludes blocked, muted and unaccepted senders from all alert counters", () => {
  for (const change of [{muted:true}, {blocked:true}, {state:"request"}, {state:"unsafe"}, {state:"waiting"}] as const) {
    expect(privateAlert({...thread, ...change}, thread.peer, "m.room.encrypted")).toBe(false);
  }
});
