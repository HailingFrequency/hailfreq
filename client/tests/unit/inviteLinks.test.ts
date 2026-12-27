import { afterEach, expect, it, vi } from "vitest";
import { parseInvite, inviteURL } from "../../src/renderer/matrix/inviteLinks";
import { registration } from "../../src/renderer/matrix/registration";
const code = "HF2-" + "Ab_C-0".repeat(4),
  url = "https://guild.test";
afterEach(() => vi.unstubAllGlobals());
it("rejects credential-shaped hostname labels before a server probe", () => {
  for (const secret of ["HF2-" + "a".repeat(24), "K".repeat(43)]) {
    for (const raw of [
      `${secret}/`,
      `https://${secret}:443/`,
      `https://${secret.toLowerCase()}.test/`,
      `https://sub.${secret}.`,
    ]) {
      expect(() => parseInvite(raw)).toThrow();
    }
  }
});
it.each(["x", "9pilot", "a".repeat(65), "legacy=user"])(
  "keeps authenticated localpart %s and claim reference distinct from signup",
  async (username) => {
    const link = {
      id: "a".repeat(32),
      issuer: "@owner:g.test",
      created: 1,
      expires: 0,
      used: 1,
      limit: 1,
      role: "Guest",
      review: true,
      revoked: false,
      rooms: [],
    };
    const id = "b".repeat(32);
    const entry = {
      id,
      username,
      display: "",
      note: "",
      at: 1,
      expires: 2,
      existing: true,
      source: link,
    };
    const audit = [
      { username, actor: "applicant", at: 1, action: "requested" },
    ];
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ username, id, state: "pending" }))
      .mockResolvedValueOnce(Response.json({ requests: [entry], audit }))
      .mockResolvedValueOnce(
        Response.json({
          roles: [],
          claims: [
            {
              id: link.id,
              requestId: id,
              state: "pending",
              delivery: "waiting",
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id,
          username,
          state: "pending",
          expires: 2,
          receipt: "a".repeat(43),
        }),
      );
    vi.stubGlobal("fetch", send);
    const server = { url, token: () => "exercise" };
    const claim = await registration(server, { action: "redeem", code });
    const review = await registration(server, { action: "queue" });
    const mine = await registration(server, { action: "mine" });
    expect(review.requests[0].id).toBe(claim.id);
    expect(mine.claims[0].requestId).toBe(claim.id);
    await expect(
      registration(server, {
        action: "apply",
        username,
        display: "",
        note: "",
      }),
    ).rejects.toThrow();
  },
);
it("parses a share link or server plus code and never includes code in the saved origin", () => {
  expect(inviteURL(url, code)).toBe(`${url}/invite#${code}`);
  for (const raw of [`${url}/invite#${code}`, `${url}/invite/${code}`])
    expect(parseInvite(raw)).toEqual({ url, code });
  expect(parseInvite("guild.test/", code)).toEqual({ url, code });
  expect(parseInvite("guild.test", inviteURL(url, code))).toEqual({
    url,
    code,
  });
  expect(parseInvite("guild.test")).toEqual({ url, code: "" });
});
it("rejects ambiguous links, untrusted redirects and private receipts", () => {
  for (const raw of [
    `http://example.com/invite#${code}`,
    `https://elsewhere.test@guild.test/invite#${code}`,
    `${url}/invite?code=${code}`,
    `${url}/../invite#${code}`,
    `${url}/invite#${code}x`,
    `${url}/invite#${"a".repeat(43)}`,
    code,
    "a".repeat(43),
    `https://guild.test\\@evil.test/invite#${code}`,
  ])
    expect(() => parseInvite(raw)).toThrow();
  expect(() =>
    parseInvite(url, inviteURL("https://other.test", code)),
  ).toThrow();
  expect(() => parseInvite(inviteURL(url, code), code)).toThrow();
});
it("sends a code only in a body; preview never authenticates, issuance requires auth", async () => {
  const preview = {
    id: "f".repeat(32),
    issuer: "@admin:g.test",
    created: 1,
    expires: 0,
    role: "Recruit",
    rooms: [],
    review: true,
    limit: 1,
    used: 0,
    revoked: false,
  };
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json(preview))
    .mockResolvedValueOnce(Response.json({ ...preview, role: "Owner" }));
  vi.stubGlobal("fetch", send);
  const server = { url, token: () => "exercise" };
  expect(await registration(server, { action: "preview", code })).toEqual(
    preview,
  );
  const [endpoint, opts] = send.mock.calls[0];
  expect(endpoint).toBe(url + "/_hailfreq/registration");
  expect(opts.headers.Authorization).toBeUndefined();
  expect(JSON.parse(opts.body).code).toBe(code);
  await expect(
    registration(server, { action: "preview", code }),
  ).rejects.toThrow();
  await expect(registration({ url }, { action: "links" })).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
});
