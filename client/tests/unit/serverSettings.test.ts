import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ServerSettingsView } from "../../src/renderer/components/ServerSettings";
import { CommunityNav } from "../../src/renderer/components/Community";
import { roleLanding } from "../../src/renderer/components/CommunityRoles";

const actor = "@pilot:guild.test";
const member = { actor, owner: false, initialized: true, canSetup: false, access: [] };
const policy = { layouts: true, invitations: true };
const noop = () => {};
function view(props: Partial<ComponentProps<typeof ServerSettingsView>> = {}) {
  return renderToStaticMarkup(createElement(ServerSettingsView, {
    server: { url: "https://guild.test" }, name: "Sky group", actor,
    access: { roles: member, policy }, netAdmin: false, inVoice: false,
    close: noop, members: noop, roles: noop, layout: noop, admin: noop,
    invitations: noop, guide: noop, ...props,
  }));
}

it("gives the setup administrator an explicit first-owner path even with no nets or registration access", () => {
  const html = view({ access: { roles: { ...member, initialized: false, canSetup: true }, policy } });
  expect(html).toContain('aria-label="Server settings"');
  expect(html).toContain("Sky group");
  expect(html).toContain(actor);
  expect(html).toContain("Choose a community owner");
  expect(html).not.toMatch(/>Import from Discord<|>Permissions<|>Invite links<|>Admin board</);
});

it("keeps a personal member view separate from role delegation, ownership and registration", () => {
  const html = view();
  expect(html).toContain("Server members");
  expect(html).toContain("Your rank only");
  expect(html).toContain("Community roles");
  expect(html).toContain("Community invitations");
  expect(html).not.toMatch(/Role history|Role assignments|Ownership|Channel settings|Invite links|Registration requests|Admin board/);
});

it("shows delegated directory and audit routes without promoting the reviewer", () => {
  const html = view({ access: { roles: { ...member, access: ["directory", "audit"] }, policy } });
  expect(html).toContain("Role history");
  expect(html).toContain("Role assignments");
  expect(html).not.toMatch(/Your rank only|Ownership|Permissions|Registration history/);
});

it("allows a pending recipient to reach ownership without owner tools", () => {
  const owner = "@owner:guild.test";
  const ownership = { owner, canRecover: false, candidates: [],
    pending: { recipient: actor, proposer: owner, expires: 99999 } };
  const html = view({ access: { roles: { ...member, ownership }, policy } });
  expect(html).toContain("Ownership");
  expect(html).not.toMatch(/Permissions|Moderation|Choose a community owner/);
});

it("revalidates a role shortcut against the destination's fresh snapshot", () => {
  expect(roleLanding({ ...member, access: ["audit"] }, "History")).toBe("History");
  expect(roleLanding(member, "History")).toBe("Roles");
  expect(roleLanding(member, "Ownership")).toBe("Roles");
  expect(roleLanding(member, "Members")).toBe("Roles");
});

it("exposes the layout tools to the current owner only on layout-enabled servers", () => {
  const roles = { ...member, owner: true };
  const html = view({ access: { roles, policy } });
  for (const label of ["Channel settings", "Permissions", "Moderation", "Import from Discord", "Layout backup &amp; restore"]) {
    expect(html).toContain(`aria-label="${label}"`);
  }
  expect(html).not.toMatch(/Invite links|Registration requests|Admin board|Bridges|Ownership/);
  expect(view({ access: { roles, policy: {} } })).not.toContain("Channel settings");
  expect(view({ access: { roles: { ...roles, actor: "@other:guild.test" }, policy } }))
    .not.toMatch(/Channel settings|Server members|Community roles<\/span>/);
});

it("uses confirmed queue access, not community rights, for signup and invitation management", () => {
  const html = view({ queue: noop });
  expect(html).toContain("Registration requests");
  expect(html).toContain("Registration history");
  expect(html).toContain("Invite links");
  expect(html).not.toMatch(/Admin board|Channel settings|Ownership/);
  const paused = view({ queue: noop, access: { roles: member, policy: { ...policy, signup: false } } });
  expect(paused).not.toMatch(/Registration requests|Registration history|Invite links|Community invitations/);
  const legacy = view({ queue: noop, access: { policy: {} } });
  expect(legacy).toContain("Registration requests");
  expect(legacy).not.toContain("Invite links");
});

it("keeps net administration independent of optional modules and disables both routes during voice", () => {
  const html = view({ netAdmin: true, inVoice: true, access: {} });
  for (const label of ["Admin board", "Bridges"]) {
    expect(html).toContain(`aria-label="${label}" disabled=""`);
  }
  expect(html).toContain("Leave voice");
  expect(html).not.toMatch(/Registration requests|Channel settings|Invite links/);
  expect(view({ netAdmin: true, access: {} })).not.toContain("disabled");
});

function navigation(owner: boolean, hasInvite = false) {
  return renderToStaticMarkup(createElement(CommunityNav, {
    client: { getRooms: () => [] }, server: "Sky group", operations: [], nodes: [],
    showSettings: noop, newNet: noop, layout: { owner }, hasInvite,
  } as unknown as ComponentProps<typeof CommunityNav>));
}

it("keeps owner import in server settings, never in the Lounge", () => {
  const html = navigation(true);
  expect(html).toContain('aria-label="Sky group — Server settings"');
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain("New net");
  expect(html).not.toContain("Import from Discord");
  expect(navigation(false)).not.toContain("Import from Discord");
  expect(html).not.toMatch(/Messages|Community roles|Community invitations|Channel settings|Server members/);
  expect(html).toMatch(/My hangar.*Fleet organizations.*Operations calendar/);
});

it("signals a pending invitation on the server name and keeps review in settings even while checking policy", () => {
  const html = navigation(false, true);
  expect(html).toContain('aria-description="Invitation pending"');
  expect(html).not.toContain("Review invitation");
  const pending = view({ hasInvite: true, access: undefined });
  expect(pending).toContain('aria-label="Community invitations"');
  expect(pending).toContain("Review invitation");
  expect(pending).not.toContain('aria-label="Invite links"');
});

it("distinguishes community ownership from net and signup administration in the overview", () => {
  const html = view({ access: { roles: { ...member, owner: true }, policy } });
  expect(html).toContain("Community owner");
  expect(html).not.toMatch(/Net administrator|Registration reviewer/);
  const admin = view({ queue: noop, netAdmin: true });
  expect(admin).toContain("Registration reviewer");
  expect(admin).toContain("Net administrator");
  expect(admin).not.toContain("Community owner");
});

it("shows the voice recovery shortcut only to the current layout owner", () => {
  const owner = { ...member, owner: true };
  expect(view({ access: { roles: owner, policy } })).toContain(">Voice setup<");
  expect(view()).not.toContain(">Voice setup<");
  expect(view({ access: { roles: owner, policy: {} } })).not.toContain(">Voice setup<");
  expect(view({ access: { roles: { ...owner, actor: "@other:guild.test" }, policy } })).not.toContain(">Voice setup<");
});

it("uses the local label until a community has a published name, regardless of host", () => {
  for (const url of ["https://community.example", "https://guild.test"]) {
    const local = { server: { url }, name: "My label" };
    expect(view(local)).toContain("<strong><bdi>My label</bdi></strong>");
    const named = view({ ...local, communityTitle: "Book club" });
    expect(named).toContain("<strong><bdi>Book club</bdi></strong>");
    expect(named).toContain("Local label: <bdi>My label</bdi>");
    expect(named).toContain(new URL(url).host);
  }
});

it("guides a new owner to save a profile before offering community publication", () => {
  const owner = { ...member, owner: true, revision: 8, enrolled: true, roleKinds: true, profile: null };
  const props = { customize: noop, studio: noop };
  const fresh = view({ ...props, access: { roles: owner, policy } });
  expect(fresh).toContain('aria-label="Community setup"');
  expect(fresh).not.toContain('aria-label="Theme Studio"');
  expect(fresh).toContain("Save a community profile here before publishing a theme.");

  const profile = { name: "Library", welcome: "", question: "", events: false, hangar: false, fleet: false, theme: null };
  const existing = view({ ...props, access: { roles: { ...owner, profile }, policy } });
  expect(existing).toContain('aria-label="Community setup"');
  expect(existing).toContain('aria-label="Theme Studio"');
  for (const roles of [{ ...member, owner: true }, { ...owner, profile: {} }, { ...owner, profile, owner: false }]) {
    expect(view({ ...props, access: { roles, policy } })).not.toMatch(/Community setup|Theme Studio/);
  }
  expect(view({ access: { roles: owner, policy } })).not.toContain("Community setup");
});

it('uses a nongaming Lounge without changing permissions or hiding setup',()=>{
 const html=renderToStaticMarkup(createElement(CommunityNav,{client:{getRooms:()=>[]},server:'Library',operations:[],nodes:[],showSettings:noop,newNet:noop,layout:{owner:true},profile:{events:false,hangar:false,fleet:false,welcome:'Read this first',question:'Favourite genre?'},chooseInterests:noop} as unknown as ComponentProps<typeof CommunityNav>));
 expect(html).not.toMatch(/My hangar|Fleet organizations|Operations calendar|Create an operation/);expect(html).toContain('Read this first');expect(html).toContain('Favourite genre?');expect(html).toContain('Server settings');
});
