import type { DirectThread } from "../matrix/directMessages";

/** Suppress both the inactive-server badge and the generic OS toast. */
export function privateAlert(
  thread: Pick<DirectThread, "peer" | "state" | "muted" | "blocked"> | undefined,
  sender: string | undefined,
  wireType: string,
): boolean {
  return !!thread && thread.state === "ready" && !thread.muted && !thread.blocked &&
    sender === thread.peer && wireType === "m.room.encrypted";
}
