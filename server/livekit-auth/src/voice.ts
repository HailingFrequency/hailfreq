import type { RoomServiceClient } from "livekit-server-sdk";
import { validId } from "./station.js";

interface VoiceAccess {
  allowed?: boolean;
  managed: boolean;
  connect: boolean;
  speak: boolean;
  listen: boolean;
}

// Keep the complete Matrix ID, including its domain, in a reserved namespace.
// No station or legacy room (whose localpart cannot contain '/') can alias it.
const MANAGED_PREFIX = "hf/voice/";
export function voiceRoom(roomId: string, access?: VoiceAccess) {
  if (!access) return roomId.slice(1).split(":", 1)[0];
  const prefix = access.managed ? MANAGED_PREFIX : "hf/open/";
  return prefix + Buffer.from(roomId).toString("base64url");
}

export async function joinedActor(synapse: string, token: string, roomId: string) {
  const options = {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000), redirect: "error" as const,
  };
  const api = `${synapse}/_matrix/client/v3`;
  const who = await fetch(`${api}/account/whoami`, options);
  if (!who.ok) return { status: 401 } as const;
  const { user_id: actor } = await who.json();
  if (!validId(actor, "@")) return { status: 401 } as const;
  // A former member can still see a historical /state snapshot.
  const joined = await fetch(`${api}/joined_rooms`, options);
  const rooms = joined.ok && (await joined.json()).joined_rooms;
  if (!Array.isArray(rooms) || !rooms.includes(roomId)) return { status: 403 } as const;
  return { status: 200, actor } as const;
}

export async function voiceAccess(
  synapse: string, roomId: string, request: { token: string; target?:string } | { actor: string; guardKey: string },
): Promise<VoiceAccess> {
  const issuing = "token" in request;
  const path = issuing ? "/_hailfreq/registration" : "/_hailfreq/voice-check";
  const headers = new Headers({ "Content-Type": "application/json" });
  headers.set("Authorization", `Bearer ${issuing ? request.token : request.guardKey}`);
  const response = await fetch(new URL(path, synapse), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(3000), headers,
    body: JSON.stringify(issuing ? (request.target ? {action:'voiceKick',roomId,target:request.target} : { action: "voiceAccess", roomId }) : { actor: request.actor, roomId }),
  });
  if (!response.ok) throw Error("Voice policy unavailable");
  const policy = await response.json();
  if (typeof policy?.managed !== "boolean" || typeof policy.connect !== "boolean" ||
      typeof policy.speak !== "boolean" || typeof policy.listen !== "boolean") {
    throw Error("Invalid voice policy");
  }
  return policy;
}

type LiveKit = Pick<RoomServiceClient, "listRooms" | "listParticipants" | "removeParticipant">;

// No local join registry: every scan also covers silent sessions surviving a
// restart and participants reconnecting with an older or refreshed LiveKit JWT.
export class VoiceGuard {
  private scanning = false;

  constructor(private readonly livekit: LiveKit, private readonly synapse: string, private readonly guardKey: string) {}

  async sweep() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      let failures = 0;
      for (const { name } of await this.livekit.listRooms()) {
        const prefix = name.startsWith(MANAGED_PREFIX) ? MANAGED_PREFIX : 'hf/open/';
        if (!name.startsWith(prefix)) continue;
        const encoded = name.slice(prefix.length);
        const roomId = Buffer.from(encoded, "base64url").toString();
        // Buffer accepts alternate encodings. Only inspect names we could issue.
        if (!validId(roomId, "!") || Buffer.from(roomId).toString("base64url") !== encoded) continue;
        const participants = await this.livekit.listParticipants(name).catch(() => {
          failures++;
          return [];
        });
        const pending = participants.values();
        await Promise.all(Array.from({ length: Math.min(8, participants.length) }, async () => {
          for (const { identity, permission } of pending) {
            // Never infer an identity from participant names or writable metadata.
            if (validId(identity, "@") && permission) {
              const access = await voiceAccess(this.synapse, roomId, { actor: identity, guardKey: this.guardKey }).catch(() => {
                failures++;
                return null;
              });
              // LiveKit source-specific grants can supersede canPublish.
              const publishing = permission.canPublish || permission.canPublishSources?.length;
              if (access && access.managed === (prefix===MANAGED_PREFIX) && access.connect && !permission.canPublishData &&
                  (!publishing || access.speak) && (!permission.canSubscribe || access.listen)) continue;
            }
            await this.livekit.removeParticipant(name, identity).catch(() => { failures++; });
          }
        }));
      }
      return failures;
    } finally {
      this.scanning = false;
    }
  }
}
