import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discordCode, exportLayout, parseLayout } from "../../src/renderer/matrix/layoutImport";
import { inviteURL, parseInvite } from "../../src/renderer/matrix/inviteLinks";
import { registration, validReceipt } from "../../src/renderer/matrix/registration";
import { validLayout } from "../../src/renderer/matrix/layoutApi";
import { channelRights } from "../../src/renderer/matrix/layoutTypes";

// Every input is generated locally. Replay a failure with the seed reported by fast-check.
const seed = process.env.HF_FUZZ_SEED;
if (seed !== undefined && (!/^-?\d+$/.test(seed) || !Number.isSafeInteger(Number(seed)))) {
  throw Error("Invalid HF_FUZZ_SEED");
}
const options = { numRuns: 128, ...(seed === undefined ? {} : { seed: Number(seed) }) };
const mask = fc.bigInt({ min: 0n, max: (1n << 64n) - 1n });
const origin = "https://crew.test";
const characters = fc.constantFrom(
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-",
);
const token = (n: number) =>
  fc.array(characters, { minLength: n, maxLength: n }).map((a) => a.join(""));

afterEach(() => vi.unstubAllGlobals());

describe("community boundary properties", () => {
  it("drops Discord administrative grants and preserves explicit visibility denies across backup", () => {
    fc.assert(
      fc.property(mask, mask, fc.boolean(), (everyone, role, voice) => {
        const template = {
          serialized_source_guild: {
            name: "Crew",
            roles: [
              { id: 0, name: "@everyone", permissions: String(everyone) },
              { id: 1, name: "Flight", permissions: String(role | 8n) },
            ],
            channels: [
              {
                id: 2,
                type: voice ? 2 : 0,
                name: "Briefing",
                permission_overwrites: [{ id: 0, type: 0, deny: "1024", allow: "0" }],
              },
            ],
          },
        };
        const { layout } = parseLayout(JSON.stringify(template));
        expect(layout.roles[0].permissions).toEqual([]);
        const group = layout.categories[0];
        const room = group.channels[0];
        expect(room.kind).toBe(voice ? "voice" : "text");
        expect(room.rules["@everyone"].view).toBe(false);
        expect(room.rules[layout.roles[0].id]?.view).not.toBe(true);
        // A portable backup must not need to strip any additional privileges.
        expect(parseLayout(exportLayout(layout)).layout).toEqual(layout);
      }),
      options,
    );
  });

  it("rejects malformed Discord permission fields without echoing the original JSON", () => {
    const invalidMask = fc.oneof(
      fc.boolean(),
      fc.constant(null),
      fc.integer({ max: -1 }),
      mask.map((n) => String(n + (1n << 64n))),
      fc.string().map((s) => `invalid:${s}`),
      fc.array(fc.jsonValue(), { maxLength: 3 }),
      fc.record({ invalid: fc.jsonValue() }),
    );
    fc.assert(
      fc.property(invalidMask, (permissions) => {
        const role = { id: 0, name: "@everyone", permissions };
        const text = JSON.stringify({
          serialized_source_guild: { name: "Crew", roles: [role], channels: [] },
        });
        expect(() => parseLayout(text)).toThrow(
          /^Invalid Discord ID or permission bits\. Use decimal strings for large values\.$/,
        );
      }),
      options,
    );
  });

  it("round-trips invitations at one origin without treating a private receipt as a link", () => {
    fc.assert(
      fc.property(token(24), token(43), (suffix, receipt) => {
        const code = `HF2-${suffix}`;
        const link = inviteURL(origin, code);
        expect(parseInvite(link)).toEqual({ url: origin, code });
        expect(() => parseInvite("https://other.test", link)).toThrow();
        expect(validReceipt(receipt)).toBe(true);
        expect(() => parseInvite(origin, receipt)).toThrow();
        expect(() => parseInvite(`https://${receipt}.test`)).toThrow();
        for (const input of [code, receipt]) {
          expect(() => discordCode(`https://discord.new/${input}`)).toThrow();
        }
      }),
      options,
    );
  });

  it("validates registration replies and never sends account credentials on public requests", async () => {
    const server = { url: origin, token: () => "test-only" };
    await fc.assert(
      fc.asyncProperty(
        token(43),
        fc.boolean(),
        fc.jsonValue(),
        async (receipt, approved, noise) => {
          // Shrinking a failing case must not inherit earlier calls or queued responses.
          const send = vi.fn<typeof fetch>();
          vi.stubGlobal("fetch", send);
          const body = { action: "apply" as const, username: "pilot", display: "Pilot", note: "" };
          const reply = {
            state: approved ? "approved" : "pending",
            id: "a".repeat(32),
            expires: 123456,
            username: body.username,
            receipt,
          };
          send.mockResolvedValueOnce(Response.json(reply));
          await expect(registration(server, body)).resolves.toEqual(reply);
          send.mockResolvedValueOnce(Response.json({ ...reply, receipt: [noise] }));
          await expect(registration(server, body)).rejects.toThrow(/Unexpected response/);
          expect(send).toHaveBeenCalledTimes(2);
          for (const [url, init] of send.mock.calls) {
            expect(url).toBe(`${origin}/_hailfreq/registration`);
            expect(init?.credentials).toBe("omit");
            expect(init?.redirect).toBe("error");
            expect(new Headers(init?.headers).has("Authorization")).toBe(false);
          }
        },
      ),
      options,
    );
  });

  it("requires owner-only boolean rules and forbids separate rules on synced channels", () => {
    const decision = fc.oneof(fc.boolean(), fc.integer(), fc.string(), fc.constant(null));
    fc.assert(
      fc.property(
        fc.constantFrom(...channelRights),
        decision,
        fc.boolean(),
        fc.boolean(),
        (key, value, owner, synced) => {
          const channel = {
            id: "!room",
            name: "Net",
            kind: "voice",
            synced,
            rules: { "@everyone": { [key]: value } },
          };
          const group = { id: "!group", name: "Crew", rules: {}, channels: [channel] };
          const snapshot = { revision: 1, actor: "@pilot:crew.test", owner, categories: [group] };
          expect(validLayout(snapshot)).toBe(owner && !synced && typeof value === "boolean");
        },
      ),
      options,
    );
  });
});
