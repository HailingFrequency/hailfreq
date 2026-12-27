import fs from "node:fs";
import { joinedActor, voiceAccess, VoiceGuard, voiceRoom } from "./voice.js";
import { StationGuard } from "./guard.js";
import { authorizeStation, Denied, issueStation, validId } from "./station.js";
import express, { type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { AccessToken, RoomServiceClient } from "livekit-server-sdk";

/**
 * Read a secret value, preferring /run/secrets/<name> if it exists
 * (Plan 10 secrets-volume pattern), falling back to environment variable.
 * Throws if neither source provides the secret.
 */
function readSecret(secretName: string, envFallbackName: string): string {
  const filePath = `/run/secrets/${secretName}`;
  if (fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, "utf-8").trim();
  }
  const env = process.env[envFallbackName];
  if (env) return env;
  throw new Error(
    `Secret '${secretName}' not available — checked ${filePath} and env var ${envFallbackName}`,
  );
}

const PORT = parseInt(process.env.PORT || "8088", 10);
const SYNAPSE_URL = mustEnv("SYNAPSE_URL");
const approval = process.env.HAILFREQ_REGISTRATION === "approval" || fs.existsSync('/run/secrets/hail_policy_enabled');
const LIVEKIT_URL = mustEnv("LIVEKIT_URL");
const LIVEKIT_API_KEY = readSecret("livekit_api_key", "LIVEKIT_API_KEY");
const LIVEKIT_API_SECRET = readSecret("livekit_api_secret", "LIVEKIT_API_SECRET");

// Bridge deployments keep the RoomService API off the public signaling route.
const roomService = new RoomServiceClient(
  process.env.LIVEKIT_API_URL || LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET,
);

const app = express();
// Behind Caddy: trust the first proxy hop so express-rate-limit keys on the
// real client IP (X-Forwarded-For) rather than the proxy's.
app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }));
// The default Express handler logs JSON syntax errors including body excerpts.
app.use((error: { status?: number }, _req: Request, res: Response, _next: express.NextFunction) => {
  res.status(error.status ?? 400).json({ error: "Invalid request body" });
});

// CORS (H4): the previous hardcoded wildcard let any origin read /token and
// /kick responses. It's now configurable via LK_AUTH_CORS_ORIGIN. NOTE: the
// Electron client loads from a file:// origin (sent as "null"), so locking this
// down requires the client to use a fixed app:// origin; until then operators
// who run only the Electron client can leave the default. Bearer tokens (not
// cookies) carry auth, so a wildcard is not a CSRF vector, but it is needless
// cross-origin exposure.
const CORS_ORIGIN = process.env.LK_AUTH_CORS_ORIGIN || "*";
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Rate limiting (H3): /token and /kick trigger multiple Synapse calls plus a
// JWT signature or a LiveKit admin operation. Cap per-IP to blunt amplification.
const tokenLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "rate limit exceeded" },
});
const kickLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "rate limit exceeded" },
});

app.get("/health", (_req, res) => res.json({ ok: true }));

if (approval) {
  const guardKey = readSecret('hail_voice_guard', 'HAIL_VOICE_GUARD');
  if (!/^[a-f0-9]{64}$/.test(guardKey)) throw Error('Invalid internal voice guard configuration');
  const voiceGuard = new VoiceGuard(roomService, SYNAPSE_URL, guardKey);
  setInterval(() => {
    voiceGuard.sweep().then(failures => {
      if (failures) console.warn("Voice sweep: failed requests:", failures);
    }).catch(() => console.warn("Voice sweep failed"));
  }, 5000).unref();
}

const guard = new StationGuard(roomService);
setInterval(() => {
  guard.revalidate().catch(() => console.warn("Station revalidation failed"));
}, 5000).unref();
setInterval(() => {
  guard.sweep().then(failures => {
    if (failures) console.warn("Station sweep: failed LiveKit requests:", failures);
  }).catch(() => console.warn("Station sweep failed"));
}, 3000).unref();

async function resolveStation(matrixAccessToken: string, operationId: string) {
  const signal = AbortSignal.timeout(8000);
  async function get(path: string) {
    const response = await fetch(`${SYNAPSE_URL}/_matrix/client/v3/${path}`, {
      headers: { Authorization: `Bearer ${matrixAccessToken}` }, signal, redirect: "error",
    });
    if ([401,403,404].includes(response.status)) throw new Denied();
    if (!response.ok) throw Error("Matrix service unavailable");
    return response.json();
  }
  const [{ user_id }, { joined_rooms }] = await Promise.all([get("account/whoami"), get("joined_rooms")]);
  // /state by itself can return a historical snapshot for a former member.
  return authorizeStation(user_id, operationId, async id => {
    if (!Array.isArray(joined_rooms) || !joined_rooms.includes(id)) throw new Denied();
    return get(`rooms/${encodeURIComponent(id)}/state`);
  });
}

// The client supplies only the selected operation. Resolve the identity, roster,
// current memberships and route permissions independently on every refresh.
const stationLimiter = rateLimit({ windowMs: 60_000, limit: 120, legacyHeaders: false });
app.post("/station", stationLimiter, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const { matrixAccessToken, operationId } = req.body ?? {};
  if (typeof matrixAccessToken !== "string" || !matrixAccessToken || typeof operationId !== "string" ||
      !validId(operationId, "!")) {
    return res.status(400).json({ error: "Matrix session and operation required" });
  }
  // Bind just these two strings, not the whole request/response or signed JWTs.
  const check = resolveStation.bind(null, matrixAccessToken, operationId);
  try {
    const plan = await check();
    const station = await issueStation(plan, LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
    guard.track(plan, check);
    return res.json({ ...station, url: LIVEKIT_URL });
  } catch (error) {
    return res.status(error instanceof Denied ? 403 : 503).json({ error: "Station not available" });
  }
});

// undefined is a legacy installation; null means approval could not be verified.
async function resolveAccess(roomId: string, token: string) {
  if (approval) return voiceAccess(SYNAPSE_URL, roomId, { token }).catch(() => null);
}

app.post("/token", tokenLimiter, async (req: Request, res: Response) => {
  try {
    const { matrixAccessToken, matrixRoomId } = req.body as {
      matrixAccessToken?: string;
      matrixRoomId?: string;
    };

    if (!matrixAccessToken || typeof matrixAccessToken !== "string") {
      return res.status(400).json({ error: "matrixAccessToken required" });
    }
    if (!validId(matrixRoomId, "!")) {
      return res.status(400).json({ error: "matrixRoomId required (Matrix room ID format)" });
    }
    const member = await joinedActor(SYNAPSE_URL, matrixAccessToken, matrixRoomId);
    if (member.status !== 200) return res.status(member.status).json({ error: "Matrix membership required" });
    const access = await resolveAccess(matrixRoomId, matrixAccessToken);
    if (access === null) return res.status(503).json({ error: "Voice policy unavailable" });
    if (access && !access.connect) return res.status(403).json({ error: "Voice access denied" });

    const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity: member.actor,
      // Shorten the replay window for a managed initial join. LiveKit can
      // refresh a connected participant's JWT, so expiry alone is not eviction.
      ttl: access?.managed ? 60 : 60 * 60,
    });
    at.addGrant({
      room: voiceRoom(matrixRoomId, access),
      roomJoin: true,
      canPublish: access?.speak ?? true,
      canSubscribe: access?.listen ?? true,
      canPublishData: false,
    });

    const token = await at.toJwt();
    return res.json({ token, url: LIVEKIT_URL });
  } catch {
    console.error("token mint failed");
    return res.status(500).json({ error: "internal error" });
  }
});

app.post("/kick", kickLimiter, async (req: Request, res: Response) => {
  try {
    const { matrixAccessToken, matrixRoomId, targetUserId } = req.body as {
      matrixAccessToken?: string;
      matrixRoomId?: string;
      targetUserId?: string;
    };

    if (typeof matrixAccessToken !== "string" || !matrixAccessToken ||
        !validId(matrixRoomId, "!") || !validId(targetUserId, "@")) {
      return res.status(400).json({ error: "matrixAccessToken, matrixRoomId, targetUserId required" });
    }
    const member = await joinedActor(SYNAPSE_URL, matrixAccessToken, matrixRoomId);
    if (member.status !== 200) return res.status(member.status).json({ error: "Matrix membership required" });

    // Verify requester is an admin (PL >= 100) in the room
    const plResp = await fetch(
      `${SYNAPSE_URL}/_matrix/client/v3/rooms/${encodeURIComponent(matrixRoomId)}/state/m.room.power_levels/`,
      { headers: { Authorization: `Bearer ${matrixAccessToken}` }, redirect: "error", signal: AbortSignal.timeout(8000) }
    );
    if (!plResp.ok) return res.status(403).json({ error: "cannot read room power levels" });
    const pl = (await plResp.json()) as {
      users?: Record<string, number>;
      users_default?: number;
    };
    const requesterPl = pl.users?.[member.actor] ?? pl.users_default ?? 0;
    if (!Number.isSafeInteger(requesterPl) || requesterPl < 100) {
      return res.status(403).json({ error: "admin power level required" });
    }

    // Additional restriction, never a replacement for Matrix admin power.
    const access = approval ? await voiceAccess(SYNAPSE_URL,matrixRoomId,{token:matrixAccessToken,target:targetUserId}).catch(()=>null) : undefined;
    if (access === null) return res.status(503).json({ error: "Voice policy unavailable" });
    if (access && access.allowed !== true) return res.status(403).json({error:'Voice removal denied'});
    const liveKitRoom = voiceRoom(matrixRoomId, access);

    // Kick from LiveKit (chat membership unaffected — Matrix kick is a separate action)
    try {
      await roomService.removeParticipant(liveKitRoom, targetUserId);
    } catch (kickErr) {
      // Treat "participant not found" as idempotent success — operator intent is satisfied
      // if the participant is already gone (e.g., disconnected before the kick was processed).
      const msg = String(kickErr instanceof Error ? kickErr.message : kickErr).toLowerCase();
      if (msg.includes("not found") || msg.includes("no participant")) {
        return res.json({ ok: true, alreadyGone: true });
      }
      throw kickErr;
    }

    return res.json({ ok: true });
  } catch {
    console.error("kick failed");
    return res.status(500).json({ error: "internal error" });
  }
});

app.listen(PORT, process.env.BIND_ADDRESS || "0.0.0.0", () => {
  console.log(`hailfreq-livekit-auth listening on :${PORT}`);
});

function mustEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} env var is required`);
  return v;
}
