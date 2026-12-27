import { afterEach, expect, it, vi } from "vitest";
import { VoiceEngine } from "@/renderer/voice/VoiceEngine";
import { LoungeRoutes, type LoungeState } from "@/renderer/voice/loungeRoutes";
import { fetchLiveKitToken } from "@/renderer/voice/auth";

// Exercise the production join path up to authorization/key readiness, with no
// real network or audio. At neither failure may the UI publish a route.
afterEach(() => vi.unstubAllGlobals());
const sensitive = "private-data-not-for-display";
async function attempt(status: number, mode: "listen" | "talk") {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify(
            status === 200
              ? { token: sensitive, url: "wss://voice.invalid" }
              : { error: sensitive },
          ),
          { status },
        ),
    ),
  );
  const engine: VoiceEngine = Object.assign(
    Object.create(VoiceEngine.prototype),
    {
      nets: new Map(),
      joining: 0,
      ensureAudio: () => {},
      authBaseUrl: "https://voice.invalid",
      client: { getAccessToken: () => sensitive, getRoom: () => null },
    },
  );
  const seen: LoungeState[] = [];
  const routes = new LoungeRoutes(
    engine,
    (s) => seen.push(s),
    () => true,
  );
  await routes[mode](sensitive, 0);
  const last = seen.at(-1)!;
  expect(last.primary).toBeNull();
  expect(last.listeners).toEqual([]);
  expect(last.muted).toBe(true);
  expect(last.error).not.toContain(sensitive);
  return last.error;
}
it.each(["talk", "listen"] as const)(
  "distinguishes a missing voice key from denied %s access",
  async (mode) => {
    expect(await attempt(403, mode)).toMatch(/Connect permission/);
    expect(await attempt(200, mode)).toMatch(/Finish voice setup/);
  },
);
it("does not put arbitrary HTTP error bodies in exceptions", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(sensitive, { status: 403 })),
  );
  await expect(
    fetchLiveKitToken({
      matrixAccessToken: sensitive,
      matrixRoomId: sensitive,
      hailfreqAuthBaseUrl: "https://voice.invalid",
    }),
  ).rejects.not.toThrow(sensitive);
});
it.each([
  [401, /sign in/i],
  [429, /wait/i],
  [503, /service/i],
] as const)("reports a safe next step for HTTP %i", async (status, pattern) => {
  expect(await attempt(status, "listen")).toMatch(pattern);
});
