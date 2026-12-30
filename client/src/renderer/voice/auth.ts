/**
 * Fetch a LiveKit JWT from the Hailfreq livekit-auth service.
 * The auth service validates the Matrix access token + membership and returns
 * a JWT scoped to the LiveKit room name derived from the Matrix room ID.
 */

import { VoiceJoinError } from "./voiceJoinError";

export interface LiveKitTokenResponse {
  token: string;
  url: string;
}

export async function fetchLiveKitToken(args: {
  hailfreqAuthBaseUrl: string;     // e.g., https://radio.guild.com/lk-auth
  matrixAccessToken: string;
  matrixRoomId: string;
}): Promise<LiveKitTokenResponse> {
  try {
    const resp = await fetch(`${args.hailfreqAuthBaseUrl}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        matrixAccessToken: args.matrixAccessToken,
        matrixRoomId: args.matrixRoomId,
      }),
    });
    if (resp.status === 401) throw new VoiceJoinError("session");
    if (resp.status === 403) {
      // /token uses 403 both for joined_rooms checks and Connect policy.
      // Treat only exact, known responses as evidence. Never echo the body.
      const reason = (await resp.json().catch(() => null))?.error;
      if (reason === "Matrix membership required") throw new VoiceJoinError("membership");
      if (reason === "Voice access denied") throw new VoiceJoinError("policy");
      throw new VoiceJoinError("denied");
    }
    if (resp.status === 429) throw new VoiceJoinError("limited");
    if (!resp.ok) throw new VoiceJoinError("service");
    const data = await resp.json();
    if (typeof data?.token !== "string" || !data.token || typeof data.url !== "string" || !data.url)
      throw new VoiceJoinError("service");
    return { token: data.token, url: data.url };
  } catch (error) {
    if (error instanceof VoiceJoinError) throw error;
    throw new VoiceJoinError("service");
  }
}

/** Derive the auth base URL from the Synapse homeserver URL. */
export function authBaseUrlFromHomeserver(homeserverUrl: string): string {
  return homeserverUrl.replace(/\/+$/, "") + "/lk-auth";
}

export async function kickFromVoice(args: {
  hailfreqAuthBaseUrl: string;
  matrixAccessToken: string;
  matrixRoomId: string;
  targetUserId: string;
}): Promise<void> {
  const resp = await fetch(`${args.hailfreqAuthBaseUrl}/kick`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      matrixAccessToken: args.matrixAccessToken,
      matrixRoomId: args.matrixRoomId,
      targetUserId: args.targetUserId,
    }),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`kick failed: ${resp.status} ${body}`);
  }
}
