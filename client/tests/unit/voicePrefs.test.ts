import { describe, it, expect, vi, afterEach } from "vitest";
import { captureKey, defaultVoicePrefs, getVoicePrefs, saveVoicePrefs, talkConfig, validKey, roomScope } from "../../src/renderer/voice/voicePrefs";
afterEach(() => vi.unstubAllGlobals());
describe("voice defaults",()=>{
 it("persists device preferences and isolates overrides by account, server and room",()=>{
  let saved="";
  vi.stubGlobal("localStorage",{getItem:()=>saved,setItem:(_:string,v:string)=>{saved=v;}});
  const p=defaultVoicePrefs(); expect(p.mode).toBe("hold"); expect(p.processing.suppression).toBe("standard");
  p.key="Mouse4"; p.muteKey="Ctrl+M"; p.processing.suppression="enhanced";
  const a=roomScope("one","u","a");p.overrides[a]={key:"",mode:"open",automatic:true,threshold:-46};saveVoicePrefs(p);
  expect(getVoicePrefs()).toEqual(p);
  expect(talkConfig(getVoicePrefs(),a).mode).toBe("open");
  for(const scope of [roomScope("one","v","a"),roomScope("two","u","a"),roomScope("one","u","aa")]) expect(talkConfig(getVoicePrefs(),scope).key).toBe("Mouse4");
  const old=saved; expect(()=>saveVoicePrefs({...p,deafenKey:"Ctrl+M"})).toThrow();expect(saved).toBe(old);
  expect(()=>saveVoicePrefs({...p,threshold:NaN})).toThrow();
  saved='{"mode":"open"}'; expect(getVoicePrefs().mode).toBe("hold");
 });
 it("accepts only the capture vocabulary",()=>{
  expect(captureKey({code:"KeyV",ctrlKey:true,shiftKey:true} as KeyboardEvent)).toBe("Ctrl+Shift+V");
  for(const k of ["Ctrl+Shift+V","Alt+F8","Mouse4","Mouse5","F12"])expect(validKey(k)).toBe(true);
  for(const k of ["ControlLeft","Escape","Mouse1","Ctrl+Ctrl+V","Shift","Ctrl+V+Z","F0","Ctrl+Alt+Delete"])expect(validKey(k)).toBe(false);
 });
});
