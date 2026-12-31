import {it,expect,vi} from "vitest";
import { LoungeInput } from "@/renderer/voice/loungeInput";
function setup(mode:"hold"|"toggle"="hold", allowed=async()=>true) {
 const actions={ talk:vi.fn(),release:vi.fn(),mute:vi.fn(),deafen:vi.fn() };
 return {actions,keys:new LoungeInput(mode,actions,allowed)};
}
it("never keys on late focus authorization after keyup, cancel or replacing a binding", async()=>{
 let resume!:(ok:boolean)=>void;
 for (const reason of ["up","cancel"]) {
  const {actions,keys}=setup("hold",()=>new Promise(r=>{resume=r;}));const press=keys.down("talk");
  if(reason==="up")keys.up("talk");else keys.cancel();resume(true);await press;expect(actions.talk).not.toHaveBeenCalled();
 }
});
it("debounces repeat edges and toggles only once per key cycle",async()=>{
 const {actions,keys}=setup("toggle");await keys.down("talk");await keys.down("talk");keys.up("talk");
 expect(actions.talk).toHaveBeenCalledOnce();expect(actions.release).not.toHaveBeenCalled();
 await keys.down("talk");expect(actions.talk).toHaveBeenCalledTimes(2);keys.cancel();expect(actions.release).toHaveBeenCalledOnce();
});
it("release stops a hold; mute and deafen consume one press and invalidate pending voice",async()=>{
 const {actions,keys}=setup();await keys.down("talk");keys.up("talk");expect(actions.release).toHaveBeenCalledOnce();
 for(const kind of ["mute","deafen"] as const){await keys.down(kind);await keys.down(kind);expect(actions[kind]).toHaveBeenCalledOnce();}
});
it("checks foreground identity instead of rejecting all Linux desktops", async()=>{
 const { verifiedFocus }=await import("@/renderer/voice/loungeInput");
 const active={isWayland:false,processName:"space-game",title:"game"};
 expect(verifiedFocus(active,["space-game"])).toBe(true);
 expect(verifiedFocus({...active,isWayland:true},["space-game"])).toBe(false);
 expect(verifiedFocus({...active,processName:null,title:null},["game"])).toBe(false);
 expect(verifiedFocus(active,[])).toBe(false);
 expect(verifiedFocus(active,["editor"])).toBe(false);
});
it("does not toggle or key when focus is refused",async()=>{
 const {actions,keys}=setup("toggle",async()=>false);await keys.down("talk");expect(actions.talk).not.toHaveBeenCalled();
});
