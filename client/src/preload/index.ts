import { contextBridge, ipcRenderer } from "electron";
import type { IpcChannelName, IpcChannels, LoungeKeyEvent, StationKeyEvent } from "../shared/ipc";

const api = {
  invoke: <K extends IpcChannelName>(
    channel: K,
    ...args: IpcChannels[K]["args"]
  ): Promise<IpcChannels[K]["result"]> => ipcRenderer.invoke(channel, ...args),
  onHotkey: (cb: (e: { id: string; accelerator: string }) => void) => {
    const pressedHandler = (_event: unknown, payload: { id: string; accelerator: string }) => cb(payload);
    ipcRenderer.on("hotkey:pressed", pressedHandler);
    return () => ipcRenderer.off("hotkey:pressed", pressedHandler);
  },
  onHudClosed: (cb: (id: string) => void) => {
    const handler = (_event: unknown, id: string) => cb(id);
    ipcRenderer.on("station:hudClosed", handler);
    return () => { ipcRenderer.off("station:hudClosed", handler); };
  },
  onVoiceSuspend: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on("voice:suspend", handler);
    return () => { ipcRenderer.off("voice:suspend", handler); };
  },
  onLoungeKey: (cb: (event: LoungeKeyEvent) => void) => {
    const handler = (_event: unknown, payload: LoungeKeyEvent) => cb(payload);
    ipcRenderer.on("lounge:key", handler);
    return () => { ipcRenderer.off("lounge:key", handler); };
  },
  onStationKey: (cb: (event: StationKeyEvent) => void) => {
    const handler = (_event: unknown, payload: StationKeyEvent) => cb(payload);
    ipcRenderer.on("station:key", handler);
    return () => { ipcRenderer.off("station:key", handler); };
  },
  onNativeHotkey: (
    cb: (e: { id: string; accelerator: string; direction: "down" | "up" }) => void,
  ) => {
    const downHandler = (_e: unknown, p: { id: string; accelerator: string }) =>
      cb({ ...p, direction: "down" });
    const upHandler = (_e: unknown, p: { id: string; accelerator: string }) =>
      cb({ ...p, direction: "up" });
    ipcRenderer.on("nativeHotkey:down", downHandler);
    ipcRenderer.on("nativeHotkey:up", upHandler);
    return () => {
      ipcRenderer.off("nativeHotkey:down", downHandler);
      ipcRenderer.off("nativeHotkey:up", upHandler);
    };
  },
  onNotifyClicked: (cb: (payload: { serverId?: string }) => void) => {
    const handler = (_e: unknown, payload: { serverId?: string }) => cb(payload);
    ipcRenderer.on("notify:clicked", handler);
    return () => ipcRenderer.off("notify:clicked", handler);
  },
  onScLogLine: (cb: (payload: { line: string }) => void) => {
    const handler = (_e: unknown, payload: { line: string }) => cb(payload);
    ipcRenderer.on("sc:logLine", handler);
    return () => ipcRenderer.off("sc:logLine", handler);
  },
  onScTailerReplaced: (cb: (payload: { oldPath: string; newPath: string }) => void) => {
    const handler = (_e: unknown, payload: { oldPath: string; newPath: string }) => cb(payload);
    ipcRenderer.on("sc:tailerReplaced", handler);
    return () => ipcRenderer.off("sc:tailerReplaced", handler);
  },
};

contextBridge.exposeInMainWorld("hailfreq", api satisfies Window["hailfreq"]);
