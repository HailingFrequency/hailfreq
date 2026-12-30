import { expect, it, vi } from "vitest";
import { LoungeRoutes, type LoungeState } from "@/renderer/voice/loungeRoutes";
import { defaultVoicePrefs } from "@/renderer/voice/voicePrefs";
function setup() {
 let last!: LoungeState, allow = true, meter = (_:number)=>{};
 const engine = {
  monitorNet:vi.fn(async()=>{}),unmonitorNet:vi.fn(async()=>{}),startPtt:vi.fn(async (_:string)=>{}),stopPtt:vi.fn(async()=>{}),
  getMicSource:vi.fn(async()=>({} as MediaStreamAudioSourceNode)),releaseVoiceInput:vi.fn(),setDeafened:vi.fn(),
  subscribeMicLevel:vi.fn((fn:(v:number)=>void)=>{meter=fn;return ()=>{meter=()=>{};};}),
 };
 const routes = new LoungeRoutes(engine,s=>{last=s;},()=>allow);
 return {routes,engine,state:()=>last,level:(v:number)=>meter(v),deny:()=>{allow=false;}};
}
const open={...defaultVoicePrefs(),mode:"open" as const};
const vad={...defaultVoicePrefs(),mode:"voice" as const,automatic:false,threshold:-35};
it("never starts on join or listener, starts open mic on explicit unmute only", async()=>{
 const {routes,engine,state}=setup();await routes.listen("b",1);await routes.toggleMute(open);await routes.talk("a",1);
 expect(engine.startPtt).not.toHaveBeenCalled();await routes.toggleMute(open);expect(engine.startPtt).toHaveBeenCalledWith("a");
 await routes.listen("c",1); expect(engine.stopPtt).not.toHaveBeenCalled();
 await routes.talk("b",1);expect(engine.stopPtt).toHaveBeenCalledOnce();expect(state().muted).toBe(true);
 expect(engine.startPtt).toHaveBeenCalledOnce();
});
it("deafen silences capture and never reopens it on undeafen",async()=>{
 const {routes,engine,state}=setup();await routes.talk("a",1);await routes.toggleMute(open);
 routes.deafen();expect(engine.setDeafened).toHaveBeenCalledWith(true);expect(engine.stopPtt).toHaveBeenCalledOnce();
 await routes.toggleMute(open);expect(state().muted).toBe(true);routes.deafen();expect(engine.setDeafened).toHaveBeenLastCalledWith(false);
 expect(engine.startPtt).toHaveBeenCalledOnce();expect(state().muted).toBe(true);
});
it("gates processed samples, waits through pauses and cancels monitoring on revocation",async()=>{
 const {routes,engine,level,deny,state}=setup();await routes.talk("a",1);await routes.toggleMute(vad);
 expect(engine.getMicSource).toHaveBeenCalledWith("voice");
 for(let i=0;i<20;i++)level(.002);expect(engine.startPtt).not.toHaveBeenCalled();
 level(.3);level(.3);await Promise.resolve();expect(engine.startPtt).toHaveBeenCalledWith("a");level(0);expect(engine.stopPtt).not.toHaveBeenCalled();
 for(let i=0;i<18;i++)level(0);await Promise.resolve();expect(engine.stopPtt).toHaveBeenCalledOnce();
 deny();await routes.reconcile();expect(engine.releaseVoiceInput).toHaveBeenCalled();expect(state().primary).toBeNull();
 level(.7);level(.7);expect(engine.startPtt).toHaveBeenCalledOnce();
});
it("a late mic grant cannot arm a new Talk route",async()=>{
 const {routes,engine,state}=setup();let finish!:()=>void;engine.getMicSource.mockImplementationOnce(()=>new Promise(resolve=>{finish=()=>resolve({} as MediaStreamAudioSourceNode);}));
 await routes.talk("a",1);const pending=routes.toggleMute(vad);await routes.talk("b",1);finish();await pending;
 expect(engine.releaseVoiceInput).toHaveBeenCalled();expect(engine.subscribeMicLevel).not.toHaveBeenCalled();expect(state().muted).toBe(true);
});
it("automatic sensitivity rejects stationary low fan noise and opens for a louder phrase",async()=>{
 const {routes,engine,level}=setup();await routes.talk("a",1);await routes.toggleMute({...vad,automatic:true});
 for(let i=0;i<25;i++)level(.015);expect(engine.startPtt).not.toHaveBeenCalled();
 for(let i=0;i<4;i++)level(.2);expect(engine.startPtt).toHaveBeenCalledOnce();routes.suspend();expect(engine.releaseVoiceInput).toHaveBeenCalled();
});
it("manual toggle presses alternate and overlay stops without resuming",async()=>{
 const {routes,engine}=setup();await routes.talk("a",1);await routes.toggleMute();await routes.togglePress();await routes.togglePress();
 expect(engine.startPtt).toHaveBeenCalledOnce();expect(engine.stopPtt).toHaveBeenCalledOnce();await routes.togglePress();routes.suspend();expect(engine.stopPtt).toHaveBeenCalledTimes(2);
});
it("fails muted and releases the voice input if startup fails",async()=>{
 const {routes,engine,state}=setup();engine.getMicSource.mockRejectedValueOnce(Error('secret'));await routes.talk("a",1);await routes.toggleMute(vad);
 expect(state().muted).toBe(true);expect(engine.releaseVoiceInput).toHaveBeenCalledOnce();expect(state().error).not.toContain('secret');
});
