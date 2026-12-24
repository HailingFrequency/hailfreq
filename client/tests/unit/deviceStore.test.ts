import { describe, it, expect, vi, afterEach } from "vitest";
import {
  devicePrefix,
  validateDevice,
} from "../../src/renderer/matrix/deviceStore";

const record = {
  homeserverUrl: "https://hs.example",
  userId: "@test:example",
  deviceId: "AB",
  accessToken: crypto.randomUUID(),
  localDevice: { key: crypto.randomUUID(), fingerprint: "example" },
};
afterEach(() => vi.unstubAllGlobals());

describe("saved Matrix device", () => {
  it("scopes the store to homeserver, account and device, not the current token", async () => {
    const prefix = await devicePrefix(record);
    expect(prefix).toMatch(/^hf-v1-[a-f0-9]{64}$/);
    expect(
      await devicePrefix({ ...record, accessToken: crypto.randomUUID() }),
    ).toBe(prefix);
    for (const field of ["homeserverUrl", "userId", "deviceId"] as const) {
      expect(
        await devicePrefix({ ...record, [field]: record[field] + "2" }),
      ).not.toBe(prefix);
      await expect(devicePrefix({ ...record, [field]: "" })).rejects.toThrow();
    }
  });
  it("requires an exact current Matrix account and device before reopening", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      validateDevice({ ...record, localDevice: undefined }),
    ).rejects.toThrow(/sign in/i);
    await expect(
      validateDevice({ ...record, setupPending: true }),
    ).rejects.toThrow(/incomplete/i);
    expect(fetch).not.toHaveBeenCalled();
    const valid = { user_id: record.userId, device_id: record.deviceId };
    for (const body of [
      { ...valid, device_id: "other" },
      { ...valid, user_id: "@other:example" },
      {},
    ]) {
      fetch.mockResolvedValueOnce(Response.json(body));
      await expect(validateDevice(record)).rejects.toThrow();
    }
    fetch.mockResolvedValueOnce(Response.json(valid));
    await validateDevice(record);
    expect(fetch).toHaveBeenLastCalledWith(
      record.homeserverUrl + "/_matrix/client/v3/account/whoami",
      expect.objectContaining({ redirect: "error", cache: "no-store" }),
    );
  });
  it("distinguishes a service outage from an expired login", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 401 })),
    );
    await expect(validateDevice(record)).rejects.toThrow(/retry/i);
    await expect(validateDevice(record)).rejects.toThrow(/sign in/i);
  });
});
