import type { StoredCredentials } from "@shared/ipc";
import type { Credentials } from "./types";

export async function devicePrefix(creds: Credentials): Promise<string> {
  const scope = [creds.homeserverUrl, creds.userId, creds.deviceId];
  if (scope.some((value) => typeof value !== "string" || !value))
    throw Error("Missing Matrix device identity.");
  const data = new TextEncoder().encode(JSON.stringify(scope));
  const id = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return (
    "hf-v1-" +
    Array.from(id, (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

// The Rust SDK must never have two writers to the same database, even across windows.
export function claimDevice(prefix: string): Promise<() => void> {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(prefix, { ifAvailable: true }, (lock) => {
        if (!lock) throw Error("Matrix device already open.");
        return new Promise<void>((release) => resolve(release));
      })
      .catch(reject);
  });
}
export class DeviceError extends Error {}

export async function validateDevice(record: StoredCredentials) {
  if (record.setupPending)
    throw new DeviceError(
      "Encryption setup was incomplete. Sign in again to complete recovery.",
    );
  if (!record.localDevice)
    throw new DeviceError(
      "Older session. Sign in again to create a persistent device.",
    );
  const response = await fetch(
    `${record.homeserverUrl.replace(/\/$/, "")}/_matrix/client/v3/account/whoami`,
    {
      headers: { Authorization: `Bearer ${record.accessToken}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  if (response.status === 401)
    throw new DeviceError("Session expired. Sign in again.");
  if (!response.ok)
    throw new DeviceError("Homeserver unavailable. Retry when connected.");
  const identity = await response.json();
  if (
    identity.user_id !== record.userId ||
    identity.device_id !== record.deviceId
  ) {
    throw new DeviceError(
      "The saved account or device does not match this session.",
    );
  }
}
