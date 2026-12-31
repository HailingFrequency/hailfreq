import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  CommunityContext,
  CommunityConsole,
} from "../../src/renderer/components/Community";
import { SettingsMenu } from "../../src/renderer/screens/SettingsMenu";
import { LoungeRoutes, type LoungeState } from "../../src/renderer/voice/loungeRoutes";
import type { TxReading } from "../../src/renderer/voice/transmission";
import * as prefs from "../../src/renderer/components/LoungePanes";

afterEach(() => vi.unstubAllGlobals());
function details(members: boolean, operations: boolean) {
  return renderToStaticMarkup(
    createElement(CommunityContext, {
      info: { radio: { state: {} } },
      client: {
        getRoom: () => ({
          getJoinedMembers: () => [{ userId: "@other:lab", name: "Colleague" }],
        }),
      },
      channelId: "abc",
      panes: { members, operations },
    } as unknown as ComponentProps<typeof CommunityContext>),
  );
}
it("folds member rows independently, keeping the count and calendar", () => {
  const html = details(false, true);
  expect(html).not.toContain("Colleague");
  expect(html).toContain('aria-label="Room members" aria-expanded="false"');
  expect(html).toContain(">1</span>");
  expect(html).toContain("View calendar");
  expect(details(true, false)).toContain("Message @other:lab");
  expect(details(true, false)).not.toContain("View calendar");
});
it("persists independent per-profile choices; refuses corrupt, out-of-range and unavailable storage", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k),
    setItem: (k: string, v: string) => data.set(k, v),
  });
  const initial = {
    width: 320,
    members: true,
    operations: true,
    details: true,
  };
  expect(prefs.readPanes("a")).toEqual(initial);
  const wanted = { ...initial, width: 403, details: false, operations: false };
  expect(prefs.savePanes("a", wanted)).toBe(true);
  expect(prefs.readPanes("a")).toEqual(wanted);
  expect(prefs.readPanes("b")).toEqual(initial);
  const key = [...data.keys()][0];
  data.set(key, '{"width":90000,"details":"false"}');
  expect(prefs.readPanes("a")).toEqual(initial);
  data.set(key, "not JSON");
  expect(prefs.readPanes("a")).toEqual(initial);
  vi.stubGlobal("localStorage", undefined);
  expect(prefs.readPanes("a")).toEqual(initial);
  expect(prefs.savePanes("a", wanted)).toBe(false);
});
it("limits a wide preference only while chat needs space", () => {
  expect(prefs.paneWidth(450, 810)).toBe(390);
  expect(prefs.paneWidth(450, 1200)).toBe(450);
  expect(prefs.paneWidth(0, 810)).toBe(260);
  expect(prefs.paneWidth(900, 1400)).toBe(520);
});
function dock(primary?: string, listeners: string[] = []) {
  return renderToStaticMarkup(
    createElement(CommunityConsole, {
      info: {
        me: "@pilot:lab",
        display: () => "Pilot",
        rooms: [],
        radio: { state: { primary, listeners, muted: true } },
      },
      enabled: true,
      personal: () => {},
    } as unknown as ComponentProps<typeof CommunityConsole>),
  );
}
it("pins account controls, never showing transmit on a listening route", () => {
  expect(dock()).toContain('aria-label="Personal settings"');
  expect(dock()).toContain('aria-label="Voice guide"');
  expect(dock()).not.toContain("Hold to talk");
  expect(dock()).toContain('aria-label="Microphone off"');
  const monitor = dock(undefined, ["Monitor"]);
  expect(monitor).toContain('aria-label="In voice"');
  expect(monitor).toContain("Monitor");
  expect(monitor).not.toMatch(/Push to talk|Unmute microphone/);
  const call = dock("General", ["Monitor"]);
  expect(call).toContain('aria-label="Push to talk"');
  expect(call).toContain('aria-label="Unmute microphone"');
  expect(call).toContain('aria-label="Disconnect from channel"');
});
it("opens personal preferences without starting a microphone test", () => {
  const html = renderToStaticMarkup(
    createElement(SettingsMenu, {
      account: "My account and theme",
      onClose: vi.fn(),
      enabledServerNames: [],
      onChangeAudioDevices: vi.fn(),
      onChangeScInstallPath: vi.fn(),
      onSaveFocusedAppPtt: vi.fn(),
    } as ComponentProps<typeof SettingsMenu>),
  );
  expect(html).toContain("My account and theme");
  expect(html).toContain("Audio devices");
  expect(html).not.toContain(">Microphone<");
});
it.each([
  ["sending","Transmitting"], ["quiet","No mic signal"], ["failed","TX failed"],
  ["starting","Starting TX"], ["unknown","TX unverified"],
])("describes %s locally and ignores unrelated Talk rooms", (phase, label) => {
  const exercise = (room:string, muted=false) => renderToStaticMarkup(createElement(CommunityConsole, {
    info:{ me:"@pilot:lab", display:()=>"Pilot", tx:true,
      rooms:[{id:"voice", group:"Lobby",name:"Test"}],
      meter:{snapshot:()=>({phase,room,level:12,packets:true,encrypted:true,signal:phase==="sending"})},
      radio:{state:{primary:"voice",listeners:["other"],muted}} },
    enabled:true,
  } as unknown as ComponentProps<typeof CommunityConsole>));
  const html=exercise("voice");
  expect(html).toContain(`data-phase="${phase}"`);
  expect(html).toContain(label);
  expect(html).toContain('aria-label="Outgoing microphone level"');
  expect(html).toContain('role="tooltip"');
  expect(html).toContain('Lobby / Test');
  expect(html).toContain('Encryption');
  expect(html).toContain('Outgoing audio');
  expect(exercise("other")).toContain('data-phase="ready"');
  expect(exercise("voice",true)).toContain('data-phase="muted"');
});
it("keeps primary Talk evidence until release while a secondary Listen is pending", async () => {
  let finishListen!: () => void;
  const pending = new Promise<void>(resolve => { finishListen = resolve; });
  let state!: LoungeState;
  let sample: TxReading | null = null;
  const routes = new LoungeRoutes({
    async monitorNet({ matrixRoomId }) { if (matrixRoomId === "other") await pending; },
    async unmonitorNet() {},
    async startPtt(room) {
      sample = { room, phase: "sending", level: 12, signal: true, packets: true, encrypted: true };
    },
    async stopPtt() { sample = null; },
  }, next => { state = next; }, () => true);
  function render({ enabled = true, personal = false } = {}) {
    const info = {
      me: "me", display: (id: string) => id, tx: !!sample, rooms: [],
      meter: { snapshot: () => sample }, radio: { state },
      participants: new Map([["talk", ["me"]]]), speakers: new Map(),
    };
    return {
      dock: renderToStaticMarkup(createElement(CommunityConsole, {
        info, enabled, personal: personal ? () => {} : undefined,
      } as unknown as ComponentProps<typeof CommunityConsole>)),
      roster: renderToStaticMarkup(createElement(CommunityContext, {
        info, panes: { operations: false },
      } as unknown as ComponentProps<typeof CommunityContext>)),
    };
  }
  await routes.talk("talk", 1);
  await routes.toggleMute();
  await routes.press();
  expect(render({ enabled: false }).dock).toContain('data-phase="sending"');
  const joining = routes.listen("other", 2);
  expect(state).toMatchObject({ busy: true, primary: "talk", muted: false });
  const live = render({ personal: true });
  expect(live.roster).toContain('data-speaking="true" title="me"');
  expect(live.dock).toContain('data-phase="sending"');
  expect(live.dock).toContain("Transmitting");
  expect(live.dock).toContain("Updating voice");
  expect(render().dock).toContain("Updating voice");
  expect(live.dock).toMatch(/aria-label="Push to talk"[^>]*disabled/);
  expect(live.dock).toContain('aria-valuenow="12"');
  expect(live.dock).toContain("Mic signal</span><b>Detected");
  expect(live.dock).toContain("Outgoing audio</span><b>Sending");
  expect(live.dock).toContain("Encryption</span><b>Active");

  await routes.release();
  const released = render();
  expect(released.roster).toContain('data-speaking="false" title="me"');
  expect(released.dock).toContain('data-phase="busy"');
  expect(released.dock).toContain("Updating voice");
  expect(released.dock).toContain('aria-valuenow="0"');
  expect(released.dock).toContain("Outgoing audio</span><b>Idle");
  finishListen();
  await joining;
  expect(render().dock).toContain('data-phase="ready"');
});
it("does not show the local speaker animation for silence or another net",()=>{
  function roster(phase:string, room="talk") {
    return renderToStaticMarkup(createElement(CommunityContext, {
      info:{me:"me", display:(id:string)=>id, tx:true, rooms:[],
        meter:{snapshot:()=>({room,phase})},
        radio:{state:{primary:"talk", listeners:[],muted:false}},
        participants:new Map([["talk",["me","friend"]]]),
        speakers:new Map([["talk",new Set(["me","friend"])]]),
      }, panes:{operations:false},
    } as unknown as ComponentProps<typeof CommunityContext>));
  }
  expect(roster("quiet")).toContain('data-speaking="false" title="me"');
  expect(roster("sending","other")).toContain('data-speaking="false" title="me"');
  expect(roster("sending").match(/class="hf-speaking-bars"/g)).toHaveLength(2);
  expect(roster("quiet").match(/class="hf-speaking-bars"/g)).toHaveLength(1);
});
