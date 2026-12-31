export type InviteUpdate = {
  room: string;
  state: "sending" | "sent" | "waiting" | "limited" | "unconfirmed" | "withdrawn";
  initialLeave?: string | null;
  until?: number;
};
export type InviteOptions = {
  signal?: AbortSignal;
  confirmed?: ReadonlySet<string>;
  cooldownUntil?: () => number | undefined;
  progress?: (update: InviteUpdate) => void;
};

// Only retry a rejected invite, never an uncertain POST. A single Synapse
// invitee bucket can take more than five minutes to refill.
export function inviteDelay(error: unknown, attempt: number): number | undefined {
  const e = error as {
    httpStatus?: number;
    errcode?: string;
    getRetryAfterMs?: () => number | null;
    data?: { retry_after_ms?: number };
  };
  if (e?.httpStatus === 429) {
    if (e.errcode && !["M_LIMIT_EXCEEDED", "M_UNKNOWN"].includes(e.errcode)) return;
  } else if (e?.httpStatus !== undefined || e?.errcode !== "M_LIMIT_EXCEEDED") return;

  try {
    // The SDK prefers Retry-After (whole seconds), which can round down.
    const header = e.getRetryAfterMs?.() ?? 0;
    const body = e.data?.retry_after_ms ?? 0;
    if (![header, body].every(n => Number.isSafeInteger(n) && n >= 0)) return;
    if (!header && !body) return 5000 * 2 ** attempt;
    return Math.max(header, body, 1000) + 250;
  } catch {
    // Malformed Retry-After. Don't guess how long to wait.
    return;
  }
}

export function waitForInvite(delay: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, delay);
    function cancel() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", cancel, { once: true });
  });
}
