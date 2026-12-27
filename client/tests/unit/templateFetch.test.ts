import { it, expect, vi, afterEach } from "vitest";
import { readDiscordTemplate } from "../../src/main/templateFetch";
it("will not disclose Hailing Frequency invite or receipt shaped values to Discord", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  for (const text of ["x".repeat(43), "HF2-" + "x".repeat(24)])
    await expect(readDiscordTemplate(text)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
afterEach(() => vi.unstubAllGlobals());
it("only contacts the fixed public Discord template endpoint on explicit code", async () => {
  const send = vi
    .fn()
    .mockResolvedValue(
      Response.json({ serialized_source_guild: { name: "Test" } }),
    );
  vi.stubGlobal("fetch", send);
  for (const v of [
    "../x",
    "https://other.example",
    "test?x",
    "a/b",
    "a#xx",
    null,
    "a".repeat(200),
  ])
    await expect(readDiscordTemplate(v)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  await readDiscordTemplate("abC_45");
  expect(send).toHaveBeenCalledOnce();
  const [url, options] = send.mock.calls[0];
  expect(url).toBe("https://discord.com/api/v10/guilds/templates/abC_45");
  expect(options.credentials).toBe("omit");
  expect(options.redirect).toBe("error");
  expect(options.headers?.Authorization).toBeUndefined();
});
it("bounds response and never propagates a URL from failed I/O", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(new Response("x".repeat(1048577)))
    .mockRejectedValueOnce(Error("private_code"));
  vi.stubGlobal("fetch", send);
  await expect(readDiscordTemplate("abcde")).rejects.toThrow(/large/);
  await expect(readDiscordTemplate("abcde")).rejects.toThrow(
    /fetch the template/,
  );
});
