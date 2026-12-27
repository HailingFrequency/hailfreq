import { describe, expect, it } from "vitest";
import type { Layout, LayoutRole } from "../../src/renderer/matrix/layoutTypes";
import { discordCode, exportLayout, parseLayout } from "../../src/renderer/matrix/layoutImport";

describe("Discord template input", () => {
  it("extracts only a code, never an arbitrary URL", () => {
    for (const input of ["hgM48av5Q69A", " https://discord.new/hgM48av5Q69A/ ",
      "https://discord.com/template/hgM48av5Q69A"]) {
      expect(discordCode(input)).toBe("hgM48av5Q69A");
    }
    for (const input of ["", "a", "x".repeat(97), "x".repeat(43), "HF2-"+"x".repeat(24), "https://discord.new/x", "http://discord.new/example", "https://discord.gg/example",
      "https://discord.new.evil/example", "https://***@evil/example", "https://discord.new/%2f",
      "https://discord.new/../example", "https://discord.new/example?redirect=evil", "a/b", "a\nb"]) {
      expect(() => discordCode(input)).toThrow();
    }
  });
});

// https://docs.discord.com/developers/resources/guild-template.md
// Friends & Family example. Creator and source identifiers replaced with sentinels.
const example = {
  code: "hgM48av5Q69A", name: "Friends & Family", description: "", usage_count: 49605,
  creator_id: "987654321", creator: { id: "987654321", username: "never-copy" },
  source_guild_id: "123456789", is_dirty: null,
  serialized_source_guild: {
    name: "Friends & Family", description: null, region: "us-west", verification_level: 0,
    default_message_notifications: 0, explicit_content_filter: 0, preferred_locale: "en-US", afk_timeout: 300,
    roles: [{id: 0, name: "@everyone", permissions: 104324689, color: 0, hoist: false, mentionable: false}],
    channels: [
      {name: "Text Channels", position: 1, topic: null, bitrate: 64000, user_limit: 0, nsfw: false,
        rate_limit_per_user: 0, parent_id: null, permission_overwrites: [], id: 1, type: 4},
      {name: "general", position: 1, topic: null, bitrate: 64000, user_limit: 0, nsfw: false,
        rate_limit_per_user: 0, parent_id: 1, permission_overwrites: [], id: 2, type: 0},
    ],
    afk_channel_id: null, system_channel_id: 2, system_channel_flags: 0, icon_hash: null,
  },
};
const guild = example.serialized_source_guild;
it('accepts the current Discord API nullable colors and decimal string permissions', () => {
  const sample={...guild,roles:[{...guild.roles[0],colors:null,permissions:'2248329584434769'}]};
  expect(parseLayout(JSON.stringify({serialized_source_guild:sample})).layout.categories[0].channels[0].name).toBe('general');
});
const preview = (changes: object = {}) => parseLayout(JSON.stringify({
  ...example, serialized_source_guild: { ...guild, ...changes },
}));
const baseline = { view: true, send: true, invite: true, connect: true, speak: true, listen: true };

it("reads the official integer-placeholder example without creator, guild, or template data", () => {
  const result = preview();
  expect(result.source).toBe("discord");
  expect(result.layout).toEqual({version: 1, name: "Friends & Family", roles: [], categories: [{
    id: "c1", name: "Text Channels", rules: {"@everyone": baseline},
    channels: [{id: "h1", name: "general", kind: "text", synced: true, rules: {}}],
  }]});
  expect(JSON.stringify(result)).not.toMatch(/never-copy|987654321|123456789|hgM48av5Q69A/);
  expect(result.warnings.join(" ")).toMatch(/unsupported/i);
});

const everyone = {id: 0, name: "@everyone", permissions: "1025"}; // view + invite
const crew = {id: "123456789123456789", name: "Crew", permissions: "2048", color: 0x0123ff, hoist: true};
const denyView = {id: "0", type: 0, deny: "1024", allow: "0"};
const allowCrew = {id: crew.id, type: 0, deny: "1", allow: "1024"};
const [group, general] = guild.channels;

it("keeps role identity and priority separate from reserved or duplicate labels; never imports admin", () => {
  const roles = [everyone, {...crew, position: 1},
    {id: 2, name: "Community Owner", position: 2, permissions: String((1n << 59n) | 8n)},
    {id: 3, name: "ＣＲＥＷ", position: 3, permissions: "0"},
    ...["Member", "recruit", "guest", "Members", "owner", "Server Administrator", "Unranked"].map(
      (name, n) => ({id: n + 4, name, permissions: "0", position: n + 4})),
  ];
  const {layout, warnings} = preview({roles});
  expect(layout.roles).toHaveLength(roles.length - 1);
  const names = layout.roles.map(r => r.name.normalize("NFKC").toLowerCase());
  expect(new Set(names).size).toBe(names.length);
  for (const role of roles.slice(2).filter(r => r.id !== 3)) expect(names).not.toContain(role.name.toLowerCase());
  expect(layout.roles.at(-1)).toMatchObject({id: "r10", color: "#0123ff", separate: true});
  expect(layout.roles.every(r => !r.permissions.length)).toBe(true);
  expect(layout.categories[0].rules).toEqual({"@everyone": {
    ...baseline, send: false, connect: false, listen: false, speak: false,
  }, r10: {send: true}});
  expect(warnings.join(" ")).toMatch(/admin/i);
  expect(warnings.join(" ")).toMatch(/renamed/i);
});

it("compares exact overwrites independent of order; unsynced replaces, not merges with, category", () => {
  const {layout} = preview({roles: [everyone, crew], channels: [
    {...general, id: 4, position: 3, name: "independent"},
    {...general, id: 3, position: 2, name: "read-only", permission_overwrites: [
      {...denyView, deny: "2048"}, {...allowCrew, allow: String(1n << 20n)},
    ]},
    {...general, permission_overwrites: [allowCrew, denyView]},
    {...group, permission_overwrites: [denyView, allowCrew]},
  ]});
  const cat = layout.categories[0];
  expect(cat.rules).toEqual({"@everyone": {view: false, invite: true, send: false, connect: false, speak: false, listen: false},
    r1: {view: true, invite: false, send: true}});
  const [sync, ro, independent] = cat.channels;
  expect(sync).toMatchObject({name: "general", synced: true, rules: {}});
  expect(ro).toMatchObject({name: "read-only", synced: false});
  expect(ro.rules).toEqual({"@everyone": {...cat.rules["@everyone"], view: true},
    r1: {invite: false, connect: true, listen: true}});
  expect(independent).toMatchObject({name: "independent", synced: false});
  expect(independent.rules).toEqual({"@everyone": {...cat.rules["@everyone"], view: true}, r1: {send: true}});
});

it("groups orphan-free top-level channels first, orders by position and resolves parent zero", () => {
  const {layout, warnings} = preview({roles: [{...everyone, id: "123456789123456788"}], channels: [
    {...group, position: 9}, {...general, parent_id: "0", type: 2},
    {...general, id: 3, name: "lobby", parent_id: null},
    {...group, id: 0, name: "Main", position: 0},
    {...general, id: 4, name: "forum", type: 15},
    {...general, id: 5, name: "adults", nsfw: true},
  ]});
  expect(layout.categories.map(c => c.name)).toEqual(["Uncategorized", "Main", "Text Channels"]);
  expect(layout.categories.flatMap(c => c.channels.map(h => [h.id, h.name, h.kind]))).toEqual([
    ["h1", "lobby", "text"], ["h2", "general", "voice"],
  ]);
  expect(warnings.join(" ")).toMatch(/unsupported/i);
  expect(warnings.join(" ")).toMatch(/age|NSFW/i);
});

function role(id: string, name = id): LayoutRole {
  return {id, name, color: "#0123ff", icon: "★", separate: true, permissions: []};
}
const liveId = "0123456789abcdef12345678";
function live(): Layout {
  return {version: 1, name: "Our community", roles: [
    role(liveId, "Crew"), role("r1", "Pilots"), ...["Member", "Recruit", "Guest", "@everyone"].map(id => role(id)),
  ], categories: [
    {id: "!cat:private.invalid", name: "Communications", rules: {"@everyone": {view: false}, [liveId]: {view: true}},
      channels: [
        {id: "!text:private.invalid", name: "Briefing", kind: "text", synced: true, rules: {}},
        {id: "!newroom", name: "Chat", kind: "voice", synced: false, rules: {r1: {connect: true}, [liveId]: {speak: false}}},
      ]},
  ]};
}

describe("portable layout v1", () => {
  it("allowlists fields, remaps by ID without collisions, preserves order, and never mutates live roles or rules", () => {
    const input = {...live(), server: "private.invalid", actor: "@admin:private.invalid", members: ["never-copy"]};
    Object.assign(input.roles[0], {avatar: "never-copy"});
    Object.assign(input.categories[0].channels[1], {topic: "never-copy"});
    const saved = structuredClone(input);
    const text = exportLayout(input);
    expect(text).not.toMatch(/private.invalid|!newroom|0123456789abcdef12345678|Member|Recruit|Guest|never-copy/);
    expect(input).toEqual(saved);
    const result = parseLayout(text);
    expect(result.source).toBe("native");
    expect(result.layout.roles).toEqual([role("r1", "Crew"), role("r2", "Pilots")]);
    expect(result.layout.categories).toEqual([{
      id: "c1", name: "Communications", rules: {"@everyone": {view: false}, r1: {view: true}}, channels: [
        {id: "h1", name: "Briefing", kind: "text", synced: true, rules: {}},
        {id: "h2", name: "Chat", kind: "voice", synced: false, rules: {r2: {connect: true}, r1: {speak: false}}},
      ],
    }]);
    expect(exportLayout(result.layout)).toBe(text);
    const discord = preview({roles: [everyone, crew]}).layout;
    expect(parseLayout(exportLayout(discord)).layout).toEqual(discord);
  });

  it("never transfers community grants or channel management authority, and warns on restore", () => {
    const input = live();
    input.roles[0].permissions = ["assign", "roles", "audit", "missions"];
    input.categories[0].rules[liveId].manage = true;
    input.categories[0].channels[1].rules.r1.ban = true;
    const text = exportLayout(input);
    const {layout, warnings} = parseLayout(text);
    expect(layout.roles[0].permissions).toEqual([]);
    expect(layout.categories[0].rules.r1).toEqual({view: true});
    expect(layout.categories[0].channels[1].rules.r2).toEqual({connect: true});
    expect(warnings.join(" ")).toMatch(/privileg|moderation/i);
  });

  it("blocks member, fixed starter, and unknown subject rules instead of dropping denies or matching names", () => {
    for (const key of ["@alice:private.invalid", "Member", "Crew", "missing"]) {
      const input = live();
      input.categories[0].channels[1].rules[key] = {view: false};
      expect(() => exportLayout(input)).toThrow(/member|starter|unknown/i);
    }
  });
});

describe("untrusted input", () => {
  it("rejects member-specific Discord rules, even denies on categories; no ID in the error", () => {
    const restricted = {...group, permission_overwrites: [{...denyView, type: 1, id: "1223334444"}]};
    const load = () => preview({channels: [restricted, general]});
    expect(load).toThrow(/member/i);
    expect(load).not.toThrow(/1223334444/);
  });

  it("blocks malformed snapshots rather than silently opening a channel", () => {
    const override = (entry: object) => ({channels: [{...group, permission_overwrites: [entry]}, general]});
    for (const changes of [
      {roles: []}, {roles: [crew]}, {roles: [everyone, {...crew, id: "0"}]},
      {roles: [everyone, {...everyone, id: 2}]},
      ...[null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "", " 1", "1.0", "0x800", "1e3", String(1n << 64n)]
        .map(permissions => ({roles: [{...everyone, permissions}]})),
      {channels: [general]}, {channels: [group, {...group, id: "1"}]},
      {channels: [group, {...general, parent_id: 2}]}, {channels: [{...group, parent_id: 1}]},
      {channels: [group, {...general, permission_overwrites: undefined}]},
      {channels: [group, {...general, position: -1}]}, {channels: [group, {...general, nsfw: "no"}]},
      {channels: [{...group, permission_overwrites: [denyView, denyView]}]},
      override({...denyView, allow: "1024"}), override({...denyView, type: 2}),
      override({...denyView, id: 99}), override({...denyView, deny: null}),
    ]) expect(() => preview(changes)).toThrow();
  });

  it("rejects incomplete files, ambiguous objects and dangerous keys anywhere, including escaped spellings", () => {
    const text = JSON.stringify(example);
    for (const json of ["", "[]", "{}", "null", text.slice(0, -1), text + "{}",
      text.replace('"permissions":', '"permissions":0,"permissions":'),
      ...["__proto__", "prototype", "constructor", "\\u005f_proto__"].map(key =>
        text.replace('"creator":{', `"creator":{"${key}":{"polluted":true},`)),
    ]) expect(() => parseLayout(json)).toThrow();
    expect({}).not.toHaveProperty("polluted");
  });

  it("limits bytes, not JS characters, including ignored metadata", () => {
    const text = JSON.stringify({...example, description: "🌌".repeat(260000)});
    const atLimit = text + " ".repeat(1024 * 1024 - new TextEncoder().encode(text).length);
    expect(parseLayout(atLimit).layout).toEqual(preview().layout);
    expect(() => parseLayout(atLimit + " ")).toThrow(/1 MiB/);
  });

  it("validates names, color and hoist without truncation or control/ID leakage", () => {
    for (const name of ["", "  ", "A\u202eB", "\udfff", "A\u0000B", "a".repeat(81), "@alice:private.invalid", "!room:private.invalid", "<@123456789012345678>"]) {
      expect(() => preview({channels: [{...group, name}, general]})).toThrow();
      expect(() => preview({channels: [group, {...general, name}]})).toThrow();
      const layout = live();
      layout.categories[0].name = name;
      expect(() => exportLayout(layout)).toThrow();
    }
    for (const bad of [{color: 0x1000000}, {color: -1}, {hoist: "true"}, {name: "a".repeat(37)}]) {
      expect(() => preview({roles: [everyone, {...crew, ...bad}]})).toThrow();
    }
  });

  it("requires a strictly portable native schema, including references and sync state", () => {
    const layout: Layout = JSON.parse(exportLayout(live()));
    const [r] = layout.roles;
    const [c] = layout.categories;
    const [h] = c.channels;
    for (const bad of [
      {version: 2}, {members: []}, {categories: null}, {roles: [r, r]}, {categories: [c, c]},
      ...[{name: "a".repeat(37)}, {id: liveId}, {permissions: ["assign"]}, {color: "red"}, {icon: "a".repeat(9)}]
        .map(change => ({roles: [{...r, ...change}, layout.roles[1]]})),
      ...[{id: "!private"}, {kind: "forum"}, {synced: 1}, {rules: {r1: {view: false}}}, {rules: undefined}]
        .map(change => ({categories: [{...c, channels: [{...h, ...change}]}]})),
      ...[{r3: {view: true}}, {"@member:private.invalid": {view: false}}, {r1: {moderate: true}},
        {r1: {send: "false"}}, {r1: {unknown: false}}, {Member: {view: true}}, {Crew: {view: true}}]
        .map(rules => ({categories: [{...c, rules}]})),
    ]) expect(() => parseLayout(JSON.stringify({...layout, ...bad}))).toThrow();
  });
});

it("never lets a guild role grant defeat another role's explicit deny after flattening", () => {
  const denySend = {id: 2, type: 0, deny: "2048", allow: "0"};
  const {layout, warnings} = preview({roles: [everyone, {...crew, position: 10},
    {id: 2, name: "Quiet", permissions: "0", position: 5}], channels: [
      {...group, permission_overwrites: [denySend]},
      {...general, permission_overwrites: [denySend, {...allowCrew, allow: "2048", deny: "0"}]},
    ]});
  const [cat] = layout.categories;
  expect(cat.rules.r1?.send).not.toBe(true);
  expect(cat.rules.r2.send).toBe(false);
  expect(cat.channels[0].rules.r1.send).toBe(true); // explicit role allows do win
  expect(warnings.join(" ")).toMatch(/conflict/i);
});

it("treats a difference in unsupported bits as an independent channel", () => {
  const unsupported = {...denyView, deny: String(1n << 60n)};
  const {layout} = preview({channels: [{...group, permission_overwrites: [unsupported]}, general]});
  const [cat] = layout.categories;
  expect(cat.channels[0]).toMatchObject({synced: false, rules: cat.rules});
});

it("does not transfer restrictions as unrestricted channels under age-restricted categories", () => {
  expect(() => preview({channels: [{...group, nsfw: true}, general]})).toThrow(/age|NSFW/i);
});

it("enforces counts before skipping unsupported channels and counts the synthesized category", () => {
  const roles = [everyone, ...Array.from({length: 64}, (_, i) => ({...crew, id: i + 1, name: `Crew ${i}`}))];
  const groups = Array.from({length: 50}, (_, i) => ({...group, id: i + 1}));
  const channels = Array.from({length: 200}, (_, i) => ({...general, id: i + 51, parent_id: i % 50 + 1}));
  const max = preview({roles, channels: [...groups, ...channels]}).layout;
  expect(parseLayout(exportLayout(max)).layout).toEqual(max);
  expect(() => preview({roles: [...roles, crew]})).toThrow(/64/);
  expect(() => preview({channels: [...groups, {...general, id: 51, parent_id: null}]})).toThrow(/50/);
  expect(() => preview({channels: [...groups, ...channels, {...general, type: 15, id: 251}]})).toThrow(/200/);
  const plus = {...max.roles[0], id: "r65"};
  expect(() => exportLayout({...max, roles: [...max.roles, plus]})).toThrow(/64/);
  expect(() => exportLayout({...max, categories: [...max.categories, {...max.categories[0], id: "c51"}]})).toThrow(/50/);
  max.categories[49].channels.push({...max.categories[0].channels[0], id: "h201"});
  expect(() => parseLayout(JSON.stringify(max))).toThrow(/200/);
});

it("refuses to write a portable file that would exceed the input byte limit", () => {
  const roles = Array.from({length: 64}, (_, i) => role(`r${i + 1}`, `Crew ${i}`));
  const rules = Object.fromEntries(roles.map(r => [r.id, {...baseline, invite: false, send: false, speak: false}]));
  const channels = Array.from({length: 200}, (_, i) => ({...live().categories[0].channels[1], id: `h${i + 1}`, rules}));
  const layout = {...live(), roles, categories: [{...live().categories[0], rules, channels}]};
  expect(JSON.stringify(layout).length).toBeGreaterThan(1024 * 1024);
  expect(() => exportLayout(layout)).toThrow(/1 MiB/);
});

it("places equal-position channels in ID order, without snowflake rounding", () => {
  const channels = [group, {...general, id: "123456789000000002", name: "B"},
    {...general, id: "123456789000000001", name: "A"}];
  expect(preview({channels}).layout.categories[0].channels.map(ch => ch.name)).toEqual(["A", "B"]);
});

it("uses the current Discord primary color, warns about untransferred styles and a stale snapshot", () => {
  const result = parseLayout(JSON.stringify({...example, is_dirty: true, serialized_source_guild: {
    ...guild, roles: [everyone, {...crew, color: undefined, colors: {primary_color: 0x0099dd, secondary_color: 0xabcdef}}],
  }}));
  expect(result.layout.roles[0].color).toBe("#0099dd");
  expect(result.warnings.join(" ")).toMatch(/color|style/i);
  expect(result.warnings.join(" ")).toMatch(/unsynced/i);
});

it("does not turn an impostor @everyone into the baseline or a server address into a backup name", () => {
  expect(() => preview({roles: [{...everyone, id: 1}, {...crew, id: 0}]})).toThrow(/everyone/i);
  const input = {...live(), name: "private.invalid:8448"};
  expect(exportLayout(input)).not.toContain("private.invalid");
});
