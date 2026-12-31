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

export class DeviceError extends Error {}
export class DeviceBusyError extends DeviceError {
  constructor() {
    super("This device is still in use. Check the Hailfreq tray icon for an open window. If another copy is closing, wait a moment and retry.");
  }
}

// The Rust SDK must never have two writers to the same database, even across windows.
export async function claimDevice(prefix: string): Promise<() => void> {
  // A closing renderer may still own the lock briefly. Retry only an explicit
  // busy response, never queue a late acquisition or take over another writer.
  for (let attempt = 0; attempt <= 10; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 100));
    const release = await new Promise<(() => void) | null>((resolve, reject) => {
      navigator.locks.request(prefix, { ifAvailable: true }, lock => {
        if (!lock) return resolve(null);
        return new Promise<void>(unlock => resolve(unlock));
      }).catch(reject);
    });
    if (release) return release;
  }
  throw new DeviceBusyError();
}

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
