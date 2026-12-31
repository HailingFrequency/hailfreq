import { Children, isValidElement, type ComponentProps, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CommunityLayout } from "../../src/renderer/components/CommunityLayout";
import { LayoutEditor } from "../../src/renderer/components/LayoutEditor";
import { ChannelOrganizer } from "../../src/renderer/components/ChannelOrganizer";
import { rights } from "../../src/renderer/matrix/communityRoles";

// Shallow render the owner dialog with its real loader and registration validators.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[], index: 0, effects: [] as (() => void | (() => void))[],
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState(initial: unknown) {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = initial;
    return [hooks.slots[i], (value: unknown) => { hooks.slots[i] = value; }];
  },
  useRef(current: unknown) { return hooks.slots[hooks.index++] ??= { current }; },
  useLayoutEffect(effect: () => void) { hooks.effects.push(effect); },
  useEffect(effect: () => void) { hooks.effects.push(effect); },
}));
const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).reverse().forEach(stop => stop());
  hooks.slots = [];
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Control = { onChange?:(e:{target:{value:string}})=>void; "aria-label"?:string; children?: ReactNode; roleSidebar?: boolean; onClick?: () => void };
function find(tree: ReactNode, target: string | typeof LayoutEditor | typeof ChannelOrganizer): Control | undefined {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<Control>(child)) continue;
    if (child.props["aria-label"] === target || child.type === target || (child.type === "button" && child.props.children === target)) return child.props;
    const nested = find(child.props.children, target);
    if (nested) return nested;
  }
}
const url = "https://guild.test";
const actor = "@owner:guild.test";
const info = (roleSidebar?: unknown) => Response.json({
  roleSidebar, layouts: true, mode: "approval", days: 1, requireNote: false,
});
async function mount(reply: () => Promise<Response>, connected = false) {
  vi.useFakeTimers();
  const owner = { owner: true, actor, revision: 1 };
  const requests = vi.fn(reply);
  const changed = vi.fn();
  const categories = [{id:"!p",name:"Team",rules:{},channels:[]}];
  let layout = { ...owner, categories, channelAccess: {published:[],archived:[]} };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    switch (JSON.parse(String(init.body)).action) {
      case "info": return requests();
      case "layoutState": return Response.json(layout);
      case "layoutSave": {
        layout={...layout,revision:2,categories:JSON.parse(String(init.body)).categories};
        return Response.json(layout);
      }
      case "roleState": return Response.json({
        ...owner, rank: -1, canSetup: false, initialized: true, access: rights, own: [], members: [], audit: [],
        roles: ["Member", "Recruit", "Guest", "@everyone"].map(id => ({
          id, name: id, icon: "", color: "#123456", separate: false, permissions: [],
        })),
      });
      default: throw Error("Unexpected request");
    }
  });
  const client = { getUserId: vi.fn(() => actor), getHomeserverUrl: vi.fn(() => url) };
  const props = {
    client, connected, changed, start: "Permissions", nodes: [], server: { url, token: () => "exercise" },
  } as unknown as ComponentProps<typeof CommunityLayout>;
  function render(overrides: Partial<typeof props> = {}) {
    hooks.index = 0;
    hooks.effects = [];
    return CommunityLayout({ ...props, ...overrides });
  }
  const dialog = render();
  dialog.props.ref.current = { showModal() {}, close() {} };
  for (const effect of hooks.effects) {
    const stop = effect();
    if (stop) cleanup.push(stop);
  }
  await vi.advanceTimersByTimeAsync(0);
  return { render, requests, client, changed };
}

it("uses confirmed support only for the matching client, server and account on both owner tabs", async () => {
  const { render, requests, client } = await mount(async () => info(true));
  expect(find(render(), LayoutEditor)?.roleSidebar).toBe(true);
  client.getUserId.mockReturnValueOnce("@other:guild.test");
  expect(find(render(), LayoutEditor)?.roleSidebar).toBe(false);
  client.getHomeserverUrl.mockReturnValueOnce("https://other.test");
  expect(find(render(), LayoutEditor)?.roleSidebar).toBe(false);
  expect(find(render({ server: { url: "https://other.test" } }), LayoutEditor)?.roleSidebar).not.toBe(true);
  const replacement = { getUserId: () => actor, getHomeserverUrl: () => url };
  expect(find(render({ client: replacement as ComponentProps<typeof CommunityLayout>["client"] }), LayoutEditor)?.roleSidebar).not.toBe(true);
  find(render(), "Channels")!.onClick!();
  expect(find(render(), ChannelOrganizer)?.roleSidebar).toBe(true);
  requests.mockRejectedValueOnce(Error("Unavailable"));
  find(render(), "Refresh")!.onClick!();
  await vi.advanceTimersByTimeAsync(0);
  expect(find(render(), ChannelOrganizer)?.roleSidebar).toBe(false);
});

it.each([undefined, false, "true", "offline"])("keeps editing with no assurance for info %s", async value => {
  const { render, requests } = await mount(async () => {
    if (value === "offline") throw Error("Unavailable");
    return info(value);
  });
  expect(requests).toHaveBeenCalledOnce();
  expect(find(render(), LayoutEditor)?.roleSidebar).toBe(false);
});

it("does not wait for info or accept a late confirmation after refresh", async () => {
  let finish!: (reply: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const { render, requests } = await mount(() => pending);
  expect(find(render(), LayoutEditor)?.roleSidebar).toBe(false);
  requests.mockRejectedValueOnce(Error("Unavailable"));
  find(render(), "Refresh")!.onClick!();
  await vi.advanceTimersByTimeAsync(0);
  finish(info(true));
  await vi.advanceTimersByTimeAsync(0);
  expect(requests).toHaveBeenCalledTimes(2);
  expect(find(render(), LayoutEditor)?.roleSidebar).toBe(false);
});
async function createCall(connected: boolean) {
  const {render, client, changed} = await mount(async()=>info(true),connected);
  const createRoom = vi.fn(async()=>({room_id:"!voice"}));
  const getRoom = vi.fn((_id:string):unknown=>null);
  const sendEvent = vi.fn(async()=>{});
  const person={userId:actor,powerLevel:100};
  let ready=false;
  const room=(parent:boolean)=>({
    name:parent?"Team":"Briefing",getMyMembership:()=>"join",getMember:()=>person,
    currentState:{getStateEvents:(type:string)=>type==="m.room.tombstone"?null:({getContent:()=>({
      via:["guild.test"],value:"voice-room",join_rule:"invite",history_visibility:"joined",algorithm:"m.megolm.v1.aes-sha2",
    })})},getJoinedMembers:()=>[person],getJoinedMemberCount:()=>1,getInvitedMemberCount:()=>0,getMembersWithMembership:()=>[],
    getLiveTimeline:()=>({getEvents:()=>!ready?[]:[{getType:()=>"org.hailfreq.net.sframe-key",getSender:()=>actor,
       getContent:()=>({key:btoa("x".repeat(32))}),isBeingDecrypted:()=>false,isDecryptionFailure:()=>false}]}),
  });
  const sync=()=>getRoom.mockImplementation(id=>room(id==="!p"));
  sendEvent.mockImplementation(async()=>{ready=true;});
  Object.assign(client,{getDomain:()=>"guild.test",createRoom,sendStateEvent:vi.fn(),getRoom,sendEvent,
    getCrypto:()=>({isEncryptionEnabledInRoom:async()=>true})});
  find(render(),"Create")!.onClick!();
  function choose(index:number,value:string){
    find(render(),index===0?"Type":"Category")!.onChange!({target:{value}});
  }
  choose(0,"voice");choose(1,"!p");
  find(render(),"New room name")!.onChange!({target:{value:"Briefing"}});
  find(render(),"Review creation")!.onClick!();
  find(render(),"Confirm")!.onClick!();
  return {createRoom,sendEvent,sync,render,changed};
}

it("sets up a newly created private call even while connected elsewhere",async()=>{
  const {createRoom,sendEvent,sync,changed}=await createCall(true);
  sync();await vi.advanceTimersByTimeAsync(9000);
  expect(createRoom).toHaveBeenCalledOnce();expect(changed).toHaveBeenCalledOnce();
  expect(sendEvent).toHaveBeenCalledWith("!voice","org.hailfreq.net.sframe-key",expect.any(Object));
});
it("can finish a late room directly on Create without repeating its creation",async()=>{
  const {createRoom,sendEvent,sync,render,changed}=await createCall(false);
  await vi.advanceTimersByTimeAsync(9000);
  expect(changed).toHaveBeenCalledOnce();expect(sendEvent).not.toHaveBeenCalled();
  const retry=find(render(),"Finish encrypted setup");
  expect(retry).toBeDefined();
  sync();retry!.onClick!();await vi.advanceTimersByTimeAsync(100);
  expect(createRoom).toHaveBeenCalledOnce();expect(changed).toHaveBeenCalledOnce();
  expect(sendEvent).toHaveBeenCalledOnce();
  expect(find(render(),"Finish encrypted setup")).toBeUndefined();
});
