import { AutoDiscovery, AutoDiscoveryAction, createClient, MatrixClient } from "matrix-js-sdk";
import type { ISSOFlow } from "matrix-js-sdk/lib/@types/auth";
import type { Credentials } from "./types";
import type { StoredCredentials } from "@shared/ipc";
import { clearHangar } from "./hangar";
import { clearTemplates } from "./fleetTemplates";
import { clearMix } from "../audio/stationMix";
import { devicePrefix, claimDevice } from "./deviceStore";

export interface ClientHandle {
  client: MatrixClient;
  shutdown(logout?: boolean): Promise<void>;
}

/**
 * Resolve a user-typed server URL to the actual Matrix homeserver base URL
 * via the .well-known/matrix/client delegation mechanism.
 *
 * States handled:
 *   SUCCESS    — well-known present and valid; use the delegated base_url.
 *   IGNORE     — no well-known found (e.g. local dev); fall back to the typed URL.
 *   PROMPT     — partial/ambiguous well-known; fall back to the typed URL.
 *   FAIL_PROMPT — delegation failed but client may still try; fall back to typed URL.
 *   FAIL_ERROR  — delegation definitively failed; throw so the caller surfaces the error.
 */
export async function resolveHomeserverUrl(serverUrl: string): Promise<string> {
  const domain = serverUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const discovery = await AutoDiscovery.findClientConfig(domain);
  const hs = discovery["m.homeserver"];
  const state = hs?.state;

  if (state === AutoDiscovery.SUCCESS && hs.base_url) {
    return hs.base_url;
  } else if (
    state === AutoDiscoveryAction.IGNORE ||
    state === AutoDiscovery.PROMPT ||
    state === AutoDiscovery.FAIL_PROMPT
  ) {
    // No usable well-known — connect directly to the typed URL.
    return `https://${domain}`;
  } else {
    // FAIL_ERROR or unexpected state.
    throw new Error(
      `Matrix well-known discovery failed for ${domain}: ${state ?? "unknown"} (${hs?.error ?? "no detail"})`,
    );
  }
}

/** A fresh login must persist its new device before starting sync. A restart
 * must recover the original device instead, never manufacture a replacement. */
export async function startClient(
  creds: Credentials,
  save?: (record: StoredCredentials) => Promise<void>,
): Promise<ClientHandle> {
  const device = (creds as StoredCredentials).localDevice;
  if (!device && !save) throw Error("This session requires a fresh sign-in.");
  const prefix = await devicePrefix(creds);
  const release = await claimDevice(prefix);
  let client: MatrixClient | undefined;
  let unsavedStores = false;
  try {
    const names = new Set((await indexedDB.databases()).map(db => db.name));
    for (const suffix of ["::matrix-sdk-crypto", "::matrix-sdk-crypto-meta"]) {
      if (names.has(prefix + suffix) !== !!device) {
        throw Error("Local encryption store unavailable or already in use.");
      }
    }
    const storageKey = device
      ? Uint8Array.from(atob(device.key), ch => ch.charCodeAt(0))
      : crypto.getRandomValues(new Uint8Array(32));
    if (storageKey.length !== 32) throw Error("Invalid local encryption key.");
    const active = client = createClient({
      baseUrl: creds.homeserverUrl,
      userId: creds.userId,
      accessToken: creds.accessToken,
      deviceId: creds.deviceId,
      cryptoCallbacks: { getSecretStorageKey: async () => null },
    });
    try {
      // Both stores were absent under this lock on fresh login. Even a failed init can create one.
      unsavedStores = !device;
      await active.initRustCrypto({ useIndexedDB: true, cryptoDatabasePrefix: prefix, storageKey });
      const { ed25519 } = await active.getCrypto()!.getOwnDeviceKeys();
      if (device) {
        if (device.fingerprint !== ed25519) throw Error("Local Matrix device changed.");
      } else {
        await save!({ ...creds, localDevice: { key: btoa(String.fromCharCode(...storageKey)), fingerprint: ed25519 } });
        unsavedStores = false;
      }
    } finally {
      storageKey.fill(0);
    }
    await active.startClient({ initialSyncLimit: 10 });
    let stopped = false;
    return {
      client: active,
      async shutdown(logout = false) {
        if (stopped) return;
        stopped = true;
        try {
          active.stopClient();
          if (logout) {
            clearMix(creds.userId);
            clearTemplates(creds.userId);
            clearHangar(creds.userId);
            await active.logout(true).catch(() => undefined);
            await active.clearStores({ cryptoDatabasePrefix: prefix });
          }
        } finally {
          release();
        }
      },
    };
  } catch (error) {
    try {
      client?.stopClient();
      if (unsavedStores) await client?.clearStores({ cryptoDatabasePrefix: prefix });
    } finally {
      release();
    }
    throw error;
  }
}

/**
 * Local-account password login. Returns a Credentials bundle the caller can persist.
 */
export async function loginWithPassword(
  homeserverUrl: string,
  username: string,
  password: string,
): Promise<Credentials> {
  const resolvedUrl = await resolveHomeserverUrl(homeserverUrl);
  const tmp = createClient({ baseUrl: resolvedUrl });
  const resp = await tmp.login("m.login.password", {
    identifier: { type: "m.id.user", user: username },
    password,
    initial_device_display_name: "Hailfreq Desktop",
  });
  return {
    userId: resp.user_id,
    accessToken: resp.access_token,
    deviceId: resp.device_id,
    homeserverUrl: resolvedUrl,
  };
}

/**
 * SSO token login (after OIDC flow completes). Returns a Credentials bundle the caller can persist.
 */
export async function loginWithToken(
  homeserverUrl: string,
  loginToken: string,
): Promise<Credentials> {
  const resolvedUrl = await resolveHomeserverUrl(homeserverUrl);
  const tmp = createClient({ baseUrl: resolvedUrl });
  const resp = await tmp.login("m.login.token", {
    token: loginToken,
    initial_device_display_name: "Hailfreq Desktop",
  });
  return {
    userId: resp.user_id,
    accessToken: resp.access_token,
    deviceId: resp.device_id,
    homeserverUrl: resolvedUrl,
  };
}

/**
 * Change the local-account password for a signed-in client. Uses Matrix
 * user-interactive auth: the current password is submitted inline as an
 * m.login.password stage, so the user re-confirms it. logoutDevices=false
 * keeps other sessions signed in.
 */
export async function changePassword(
  client: MatrixClient,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const userId = client.getUserId();
  if (!userId) throw new Error("Not signed in");
  await client.setPassword(
    { type: "m.login.password", identifier: { type: "m.id.user", user: userId }, password: currentPassword },
    newPassword,
    false,
  );
}

/**
 * Probe the homeserver for the list of supported login flows.
 * Used by the login screen to decide whether to show the CitizenID button
 * (only if `m.login.sso` with `org.matrix.msc3824.delegated_oidc_compatibility`
 * or just any `m.login.sso` is offered).
 */
export async function getLoginFlows(homeserverUrl: string): Promise<{
  supportsLocalPassword: boolean;
  supportsOidcSso: boolean;
  ssoIdentityProviders: { id: string; name: string; brand?: string }[];
}> {
  const resolvedUrl = await resolveHomeserverUrl(homeserverUrl);
  const tmp = createClient({ baseUrl: resolvedUrl });
  const resp = await tmp.loginFlows();
  const sso = resp.flows.find((f): f is ISSOFlow => f.type === "m.login.sso");
  return {
    supportsLocalPassword: resp.flows.some((f) => f.type === "m.login.password"),
    supportsOidcSso: !!sso,
    ssoIdentityProviders: sso?.identity_providers ?? [],
  };
}
