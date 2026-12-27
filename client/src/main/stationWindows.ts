import { spawn } from "node:child_process";
import { platform } from "node:os";
import { win32 } from "node:path";

type Route = "crew" | "orders";
type Bindings = Partial<Record<Route, string>>;
const keys = new Map([["Mouse4", 0x05], ["Mouse5", 0x06]]); // VK_XBUTTON1/2
for (let i = 0; i < 24; i++) keys.set(`F${i + 1}`, 0x70 + i);

// WinKeyServer 0.3.0 hooks all input, waits for suppression decisions and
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
        var desktop = GetThreadDesktop(GetCurrentThreadId());
        var output = Console.OpenStandardOutput();
        int last = -1, tick = 0;
        using (var parent = Process.GetProcessById(parentId)) {
            while (!parent.HasExited) {
                int active, needed;
                // UOI_IO: inactive / secure desktop is not an all-keys-up sample.
                if (!GetUserObjectInformationW(desktop, 6, out active, 4, out needed) || active == 0) return;
                int mask = (Down(crew) ? 1 : 0) | (Down(orders) ? 2 : 0);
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
  const root = process.env.SystemRoot;
  const invalid = labels.crew === labels.orders || Object.entries(labels).some(
    ([route, key]) => (route !== "crew" && route !== "orders") || !keys.has(key),
  );
  if (invalid || platform() !== "win32" || !root || !/^[A-Za-z]:\\/.test(root)) {
    return { ready: Promise.reject(unavailable), stop() {} };
  }
  const crew = keys.get(labels.crew ?? "") ?? 0;
  const orders = keys.get(labels.orders ?? "") ?? 0;
  const exe = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  let child;
  try {
    child = spawn(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
      `${helper}[StationHold]::Run(${process.pid}, ${crew}, ${orders})`],
      { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return { ready: Promise.reject(unavailable), stop() {} };
  }

  let stop!: () => void;
  const ready = new Promise<Bindings>((resolve, reject) => {
    let stopped = false;
    let previous: number | undefined;
    let blocked = 0;
    let waitForClear = false;
    const fail = () => {
      if (stopped) return;
      stop();
      if (previous !== undefined) lost();
    };
    const assigned = (crew ? 1 : 0) | (orders ? 2 : 0);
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
      // A live helper repeats the two-bit state even when nothing changes.
      clearTimeout(timer);
      timer = setTimeout(fail, 2_000);
      if (previous === undefined) {
        // Don't replay startup activity. Require release before a new press.
        blocked = samples[samples.length - 1];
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
        else if (previous && !(previous & mask)) waitForClear = true;
        const current = waitForClear ? 0 : mask & ~blocked;
        const changed = previous ^ current;
        previous = current;
        if (changed & 1) emit("crew", !!(current & 1));
        if (!stopped && (changed & 2)) emit("orders", !!(current & 2));
      }
    });
  });
  return { ready, stop };
}
