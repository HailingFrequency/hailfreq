import { afterEach, expect, it, vi } from "vitest";
import { createClient, type MatrixClient } from "matrix-js-sdk";
import { startClient } from "../../src/renderer/matrix/client";
import { devicePrefix } from "../../src/renderer/matrix/deviceStore";
import type { StoredCredentials } from "../../src/shared/ipc";

vi.mock("matrix-js-sdk", () => ({ createClient: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

const creds = {
  homeserverUrl: "https://hs.example",
  userId: "@test:example",
  deviceId: "AB",
  accessToken: crypto.randomUUID(),
};

async function fixture() {
  const prefix = await devicePrefix(creds);
  const stores = [`${prefix}::matrix-sdk-crypto`, `${prefix}::matrix-sdk-crypto-meta`];
  const names = new Set<string>();
  const events: string[] = [];
  vi.stubGlobal("indexedDB", { databases: async () => [...names].map(name => ({ name })) });
  vi.stubGlobal("navigator", {
    locks: {
      async request(name: string, _options: unknown, hold: (lock: object) => Promise<void>) {
        events.push("lock");
        await hold({ name });
        events.push("release");
      },
    },
  });
  const sdk = {
    initRustCrypto: vi.fn(async () => { for (const store of stores) names.add(store); }),
    getCrypto: () => ({ getOwnDeviceKeys: async () => ({ ed25519: "example" }) }),
    startClient: vi.fn(async () => {}),
    stopClient: () => events.push("stop"),
    clearStores: async ({ cryptoDatabasePrefix }: { cryptoDatabasePrefix: string }) => {
      await new Promise(resolve => setTimeout(resolve, 0));
      names.delete(`${cryptoDatabasePrefix}::matrix-sdk-crypto`);
      names.delete(`${cryptoDatabasePrefix}::matrix-sdk-crypto-meta`);
      events.push("cleared");
    },
  };
  vi.mocked(createClient).mockReturnValue(sdk as unknown as MatrixClient);
  return { sdk, stores, names, events };
}

it("rolls back a rejected keyring save under lock but keeps a saved retry if sync fails", async () => {
  const { sdk, stores, names, events } = await fixture();
  const locked = Error("Keyring locked");
  await expect(startClient(creds, async () => { throw locked; })).rejects.toBe(locked);
  expect(events).toEqual(["lock", "stop", "cleared", "release"]);
  expect(sdk.startClient).not.toHaveBeenCalled();

  let saved: StoredCredentials | undefined;
  sdk.startClient.mockRejectedValueOnce(Error("Offline"));
  await expect(startClient(creds, async record => { saved = record; })).rejects.toThrow("Offline");
  expect([...names]).toEqual(stores);
  const restored = await startClient(saved!);
  await restored.shutdown();
});

it("removes partial initialization only for a fresh device, not an existing one", async () => {
  const { sdk, stores, names, events } = await fixture();
  let saved: StoredCredentials | undefined;
  const save = async (record: StoredCredentials) => { saved = record; };
  const failure = Error("Initialization failed");
  sdk.initRustCrypto.mockImplementationOnce(async () => {
    names.add(stores[1]);
    throw failure;
  });
  await expect(startClient(creds, save)).rejects.toBe(failure);
  expect(events).toEqual(["lock", "stop", "cleared", "release"]);
  expect(saved).toBeUndefined();

  const retry = await startClient(creds, save);
  await retry.shutdown();
  await expect(startClient(creds, save)).rejects.toThrow(/already in use/);
  expect([...names]).toEqual(stores);
  sdk.initRustCrypto.mockRejectedValueOnce(failure);
  await expect(startClient(saved!)).rejects.toBe(failure);
  expect([...names]).toEqual(stores);
});
