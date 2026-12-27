import { describe, expect, it, vi, afterEach } from "vitest";
import {
  registration,
  type RegistrationServer,
} from "../../src/renderer/matrix/registration";
const testServer: RegistrationServer = {
  url: "https://guild.test",
  token: () => "exercise",
};
afterEach(() => vi.unstubAllGlobals());
describe("registration", () => {
  it("never sends a receipt or user session to http, another path, or a redirect", async () => {
    const send = vi.fn(async () => Response.json({ pending: 0 }));
    vi.stubGlobal("fetch", send);
    for (const url of [
      "http://test.invalid",
      "https://test.invalid/other",
      "https://user@test.invalid",
      "https://test.invalid/?token=1",
    ])
      await expect(
        registration({ ...testServer, url }, { action: "count" }),
      ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(await registration(testServer, { action: "count" })).toEqual({
      pending: 0,
    });
    expect(send).toHaveBeenCalledWith(
      "https://guild.test/_hailfreq/registration",
      expect.objectContaining({
        method: "POST",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        headers: expect.objectContaining({ Authorization: "Bearer exercise" }),
      }),
    );
  });
  it("fails closed on bogus queue, stale decision, or missing session", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ requests: [], audit: [null] }))
      .mockResolvedValueOnce(
        Response.json({ error: "untrusted text" }, { status: 409 }),
      );
    vi.stubGlobal("fetch", send);
    await expect(
      registration({ url: testServer.url }, { action: "queue" }),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await expect(
      registration(testServer, { action: "queue" }),
    ).rejects.toThrow();
    await expect(
      registration(testServer, {
        action: "decide",
        id: "a".repeat(32),
        decision: "approve",
      }),
    ).rejects.toThrow(/pending/);
  });
  it("keeps receipt out of URL, does not send admin token or accept invalid responses", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ state: "approved", username: "someone" }),
      );
    vi.stubGlobal("fetch", send);
    await expect(
      registration(testServer, { action: "status", receipt: "x".repeat(43) }),
    ).rejects.toThrow();
    const [url, options] = send.mock.calls[0];
    expect(url).toBe("https://guild.test/_hailfreq/registration");
    expect(options.headers.Authorization).toBeUndefined();
  });
});
