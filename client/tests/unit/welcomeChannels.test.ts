import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { LinkManager } from "../../src/renderer/components/InviteLinks";
import { ChannelOrganizer } from "../../src/renderer/components/ChannelOrganizer";
import type { RoleState } from "../../src/renderer/matrix/communityRoles";
import type { Category, LayoutState, Rules } from "../../src/renderer/matrix/layoutTypes";
import * as access from "../../src/renderer/matrix/channelAccess";

const roles: RoleState = {
  actor: "@host:test", owner: true, revision: 3, roleKinds: true,
  members: [], access: [], own: [], rank: 0, initialized: true, canSetup: false, audit: [],
  roles: ["@everyone", "Guest", "Recruit", "Member", "crew", "badge"].map(id => ({
    id, name: id, kind: id === "badge" ? "vanity" : "legacy", permissions: [], color: "#887722", icon: "", separate: false,
  })),
};
const deny: Rules = { "@everyone": { view: false }, crew: { view: true } };
const cat: Category = { id: "a", name: "Public", rules: {}, channels: [
  ...Array.from({length:7}, (_, i) => ({id:`r${i}`,name:`Room ${i}`,kind:"text" as const,rules:{},synced:true})),
  {id:"crew",name:"Private",kind:"voice",rules:deny,synced:false},
  {id:"old",name:"Old",kind:"text",rules:{},synced:true},
] };
const locked: Category = { id:"b",name:"Leadership",rules:deny,channels:[
  {id:"plan",name:"Plan",kind:"text",rules:{"@everyone":{view:true}},synced:false},
] };
const state: LayoutState = { actor: roles.actor, revision: 3, owner:true, categories:[cat,locked],
  channelAccess:{published:[],archived:["old"]} };

it("drafts only the chosen category's eligible channels beyond five without an invitation or grant",()=>{
  const model = access.welcomeChannels(state,roles,"@everyone")!;
  expect(model).toMatchObject({listed:0,unlisted:7,blocked:2});
  const next=access.draftWelcome(state,roles,"@everyone","a");
  expect(next).toEqual({ published:["a","r0","r1","r2","r3","r4","r5","r6"],archived:["old"] });
  expect(state.channelAccess?.published).toEqual([]);
  expect(access.draftWelcome(state,roles,"@everyone","b")).toBeNull();
  expect(access.welcomeChannels({...state,channelAccess:next!},roles,"@everyone")).toMatchObject({listed:7,unlisted:0,blocked:2});
});
it("respects role restrictions, existing unrelated listings and independently denied children",()=>{
  const snapshot={...state,channelAccess:{published:["b"],archived:["old"]}};
  expect(access.draftWelcome(snapshot,roles,"crew","a")?.published).toEqual(["b","a","r0","r1","r2","r3","r4","r5","r6","crew"]);
  expect(access.draftWelcome(snapshot,roles,"crew","b")?.published).toEqual(["b","plan"]);
  expect(access.draftWelcome(state,roles,"Member","a")).toBeNull();
  expect(access.draftWelcome(state,roles,"badge","a")).toBeNull();
});
it("does not infer eligibility when owner, revision or access capability does not match",()=>{
  for(const snapshot of [{...state,owner:false},{...state,revision:2},{...state,actor:"@wrong:test"},{...state,channelAccess:undefined}]){
    expect(access.welcomeChannels(snapshot,roles,"@everyone")).toBeNull();
    expect(access.draftWelcome(snapshot,roles,"@everyone","a")).toBeNull();
  }
});
it("lets an owner see a zero-directory problem before saving, without any automatic publication",()=>{
  const saveAccess=vi.fn();
  const html=renderToStaticMarkup(createElement(ChannelOrganizer,{roles,state,roleSidebar:true,saveAccess,saveOrder:vi.fn(),dirty:vi.fn(),busy:false}));
  expect(html).toContain("New member preview");
  expect(html).toContain("7 invite-only");
  expect(html).toContain("2 blocked");
  expect(html).toContain("Draft 7 listings");
  expect(html).not.toContain('value="badge"');
  expect(saveAccess).not.toHaveBeenCalled();
});
it("offers a community-only link, warns on no listings and never shows private names in that summary",()=>{
  const html=renderToStaticMarkup(createElement(LinkManager,{server:{url:"https://example.test"},nodes:[],busy:false,setBusy:vi.fn(),back:vi.fn(),close:vi.fn(),listedChannels:0}));
  expect(html).toContain("Browse channels");
  expect(html).toContain("No channels listed");
  expect(html).not.toContain("Leadership");
});
it("shows what an independent role actually unlocks, without borrowing the owner's privileges", () => {
  const limited: Category = { ...cat, channels: [
    {id:"need", name:"Requires a level",kind:"voice",synced:false,rules:{"!hf.minimum:level":{view:true}}},
    {id:"never", name:"Denied",kind:"text",synced:false,rules:{"@everyone":{view:false}}},
  ] };
  const state2 = {...state,categories:[limited]};
  const withLevel:RoleState={...roles,roles:[{...roles.roles[0],id:"level",kind:"membership",name:"Regular"},...roles.roles]};
  expect(access.welcomeChannels(state2,withLevel,"@everyone")).toMatchObject({unlisted:0,blocked:2});
  expect(access.draftWelcome(state2,withLevel,"level","a")?.published).toEqual(["a","need"]);
  expect(access.draftWelcome(state2,roles,"@everyone","a")).toBeNull();
});
