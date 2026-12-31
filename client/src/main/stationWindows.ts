import type { LoungeAction, LoungeBindings } from "../shared/ipc";
import { spawn } from "node:child_process";
import { platform } from "node:os";
import { win32 } from "node:path";

type Route = "crew" | "orders";
type Bindings = Partial<Record<Route, string>>;
const keys = new Map([["Mouse4", 0x05], ["Mouse5", 0x06]]); // VK_XBUTTON1/2
for (let i = 0; i < 24; i++) keys.set(`F${i + 1}`, 0x70 + i);

// The pinned WinKeyServer hooks all input, waits for suppression decisions and
// doesn't handle WM_XBUTTON*. Instead, query only the assigned virtual keys
// with inbox Windows PowerShell. No executable needs extracting from ASAR.
const helper = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class StationHold {
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(
        IntPtr handle, int index, out int value, int size, out int needed);

    static bool Down(int key) {
        return key != 0 && GetAsyncKeyState(key) < 0;
    }

    public static void Run(int parentId, int crew, int orders) {
        Run(parentId, crew, orders, 0, 0);
    }
    public static void Run(int parentId, int first, int second, int third, int modifiers) {
        var desktop = GetThreadDesktop(GetCurrentThreadId());
        var output = Console.OpenStandardOutput();
        int last = -1, tick = 0;
        using (var parent = Process.GetProcessById(parentId)) {
            while (!parent.HasExited) {
                int active, needed;
                // UOI_IO: inactive / secure desktop is not an all-keys-up sample.
                if (!GetUserObjectInformationW(desktop, 6, out active, 4, out needed) || active == 0) return;
                // Shared primaries must be sampled once, not on either side of an edge.
                bool a = Down(first);
                bool b = second == first ? a : Down(second);
                bool c = third == first ? a : third == second ? b : Down(third);
                int mask = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0);
                // Only check shortcut modifiers when an assigned primary is down.
                if (mask != 0 && modifiers != 0) {
                    if (Down(0x11)) mask |= 8;
                    if (Down(0x10)) mask |= 16;
                    if (Down(0x12)) mask |= 32;
                    if (Down(0x5b) || Down(0x5c)) mask |= 64;
                }
                if (mask != last || ++tick >= 16) {
                    output.WriteByte((byte)mask);
                    output.Flush();
                    last = mask;
                    tick = 0;
                }
                System.Threading.Thread.Sleep(10);
            }
        }
    }
}
'@
`;

export function startWindows(
  bindings: Bindings,
  emit: (route: Route, down: boolean) => void,
  lost: () => void,
): { ready: Promise<Bindings>; stop: () => void } {
  const unavailable = new Error("Windows shortcuts unavailable");
  const labels = { ...bindings };
  const invalid = labels.crew === labels.orders || Object.entries(labels).some(
    ([route, key]) => (route !== "crew" && route !== "orders") || !keys.has(key),
  );
  if (invalid) {
    return { ready: Promise.reject(unavailable), stop() {} };
  }
  const crew = keys.get(labels.crew ?? "") ?? 0;
  const orders = keys.get(labels.orders ?? "") ?? 0;
  return poll(labels, [crew, orders], 0, lost, (current, previous, stopped) => {
    const changed = current ^ previous;
    if (changed & 1) emit("crew", !!(current & 1));
    if (!stopped() && (changed & 2)) emit("orders", !!(current & 2));
  });
}

const actions: LoungeAction[] = ["talk", "mute", "deafen"];
const loungeKeys = new Map(keys);
loungeKeys.set("Space", 0x20);
for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") loungeKeys.set(letter, letter.charCodeAt(0));
for (let i = 0; i < 10; i++) loungeKeys.set(`Numpad${i}`, 0x60 + i);

export function startLoungeWindows(
  bindings: LoungeBindings,
  emit: (action: LoungeAction, down: boolean) => void,
  lost: () => void,
) {
  const unavailable = () => ({ ready: Promise.reject<LoungeBindings>(Error("Windows shortcuts unavailable")), stop() {} });
  const labels = { ...bindings };
  const primary = [0, 0, 0], required = [0, 0, 0];
  // Exact Ctrl, Shift, Alt and Windows state: Ctrl+C must not fire bare C.
  const modifiers = 8 | 16 | 32 | 64;
  for (const [name, value] of Object.entries(labels)) {
    const i = actions.indexOf(name as LoungeAction);
    if (i < 0 || typeof value !== "string" || value.length > 60) return unavailable();
    const chord = /^(Ctrl\+)?(Alt\+)?(Shift\+)?([a-zA-Z0-9]+)$/.exec(value);
    if (!chord) return unavailable();
    const vk = loungeKeys.get(chord[4]);
    if (!vk) return unavailable();
    required[i] = (chord[1] ? 8 : 0) | (chord[2] ? 32 : 0) | (chord[3] ? 16 : 0);
    if (primary.some((key, j) => key === vk && required[j] === required[i])) return unavailable();
    primary[i] = vk;
  }
  if (!primary.some(Boolean)) return unavailable();
  let active = 0;
  return poll(labels, primary, modifiers, lost, (mask, previous, stopped) => {
    for (const [i, action] of actions.entries()) {
      if (stopped()) return;
      const bit = 1 << i;
      const match = (mask & bit) && (mask & modifiers) === required[i];
      if (active & bit) {
        if (!match) {
          active &= ~bit;
          emit(action, false);
        }
      } else if (match && !(previous & bit)) {
        active |= bit;
        emit(action, true);
      }
    }
  });
}

function poll<T>(
  labels: T, primary: number[], modifiers: number, lost: () => void,
  sample: (current: number, previous: number, stopped: () => boolean) => void,
): { ready: Promise<T>; stop: () => void } {
  const unavailable = new Error("Windows shortcuts unavailable");
  const root = process.env.SystemRoot;
  if (platform() !== "win32" || !root || !/^[A-Za-z]:\\/.test(root)) {
    return { ready: Promise.reject(unavailable), stop() {} };
  }
  const station = primary.length === 2;
  const args = station ? primary : [...primary, modifiers];
  const exe = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  let child;
  try {
    child = spawn(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
      `${helper}[StationHold]::Run(${process.pid}, ${args.join(", ")})`],
      { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return { ready: Promise.reject(unavailable), stop() {} };
  }

  let stop!: () => void;
  const ready = new Promise<T>((resolve, reject) => {
    let stopped = false;
    let previous: number | undefined;
    let blocked = 0;
    let waitForClear = false;
    const fail = () => {
      if (stopped) return;
      stop();
      if (previous !== undefined) lost();
    };
    const assigned = primary.reduce((mask, vk, i) => mask | (vk ? 1 << i : 0), modifiers);
    let timer = setTimeout(fail, 8_000);
    stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      child.kill();
      if (previous === undefined) reject(unavailable);
    };
    child.on("error", fail);
    child.on("exit", fail);
    child.on("close", fail);
    child.stdout.on("error", fail);
    child.stdout.on("end", fail);
    child.stdout.on("close", fail);
    child.stdout.on("data", (samples: Buffer) => {
      if (stopped || !samples.length) return;
      if (samples.some(mask => mask & ~assigned)) return fail();
      // A live helper repeats the assigned state even when nothing changes.
      clearTimeout(timer);
      timer = setTimeout(fail, 2_000);
      if (previous === undefined) {
        // Don't replay startup activity. Require release before a new press.
        blocked = samples[samples.length - 1] & ~modifiers;
        previous = 0;
        resolve(labels);
        return;
      }
      for (const mask of samples) {
        if (stopped) return;
        blocked &= mask;
        // A direct swap may hide an overlap between polls. Release the old
        // route now, but accept no new press until both keys are up.
        if (mask === 0) waitForClear = false;
        else if (station && previous && !(previous & mask)) waitForClear = true;
        const current = waitForClear ? 0 : mask & ~blocked;
        sample(current, previous, () => stopped);
        previous = current;
      }
    });
  });
  return { ready, stop };
}