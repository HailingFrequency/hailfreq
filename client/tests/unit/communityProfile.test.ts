import { describe, it, expect, vi, afterEach } from "vitest";
import {
  communityFrom,
  template,
  confirmedProfile,
  levelNames,
} from "../../src/renderer/matrix/communityProfile";
import { registration } from "../../src/renderer/matrix/registration";
const actor = "@host:hf.test";
const profile = {
  name: "Book club",
  question: "What do you read?",
  welcome: "Welcome!",
  hangar: false,
  fleet: false,
  events: true,
  theme: null,
};
afterEach(() => vi.unstubAllGlobals());
describe("Community setup", () => {
  it("separates explicit empty profile from unsupported bridge, malformed input and nonmembers", () => {
    expect(communityFrom({ enrolled: true, profile: null })).toBeNull();
    expect(communityFrom({ enrolled: false, profile })).toBeUndefined();
    expect(communityFrom({ enrolled: true })).toBeUndefined();
    expect(communityFrom({ enrolled: true, profile })).toEqual(profile);
    for (const bad of [
      { name: "\u202eevil" },
      { theme: { css: "unsafe" } },
      { hangar: "false" },
      { welcome: "x".repeat(301) },
      { website: "https://invalid.test" },
    ])
      expect(communityFrom({ enrolled: true, profile: { ...profile, ...bad } })).toBeUndefined();
  });
  it("makes new community starter levels optional and unique without hardcoding a guild", () => {
    expect(template("Friends & family").levels).toEqual([]);
    expect(template("Work").hangar).toBe(false);
    expect(levelNames("Moderator\nRegular\nNewcomer")).toEqual([
      "Moderator",
      "Regular",
      "Newcomer",
    ]);
    expect(levelNames("Member")).toBeNull();
    expect(levelNames("A\na")).toBeNull();
    expect(levelNames("")).toEqual([]);
  });
  it("requires an authenticated exact readback of the settings and next revision", async () => {
    const reply = { actor, profile, revision: 3 };
    const mock = vi.fn(async () => Response.json(reply));
    vi.stubGlobal("fetch", mock);
    const req = { action: "communitySave" as const, profile, levels: [], revision: 2 };
    await expect(registration({ url: "https://hf.test" }, req)).rejects.toThrow();
    expect(mock).not.toHaveBeenCalled();
    const saved = await registration({ url: "https://hf.test", token: () => "fixture" }, req);
    expect(confirmedProfile(saved, actor, 2, profile)).toBe(true);
    for (const changes of [
      { actor: "@other:hf.test" },
      { revision: 4 },
      { profile: { ...profile, events: false } },
    ])
      expect(confirmedProfile({ ...reply, ...changes }, actor, 2, profile)).toBe(false);
  });
});
