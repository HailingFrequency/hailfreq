"""Outside the relay namespace: map only the USB Pixel to private Unix sockets."""

import os
import shutil
import subprocess as sp
import sys
import tempfile
from contextlib import ExitStack, contextmanager

PORTS = (8787, 7880, 7881)  # page, signaling, ICE-TCP


def transport(devices):
    matches = []
    for line in devices.splitlines():
        fields = line.split()
        if (
            len(fields) < 3
            or fields[1] != "device"
            or "model:Pixel_9_Pro_XL" not in fields
            or not any(f.startswith("usb:") for f in fields)
        ):
            continue
        matches.extend(
            f.split(":")[1]
            for f in fields
            if f.startswith("transport_id:") and f.split(":")[1].isdigit()
        )
    if len(matches) != 1:
        raise SystemExit(
            "Need exactly one authorized USB Pixel 9 Pro XL. Connect a data cable, enable USB debugging and approve this PC on the unlocked phone. No mappings changed."
        )
    return matches[0]


def adb(*args):
    result = sp.run(
        ["adb", *args], capture_output=True, text=True, timeout=10, check=False
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "ADB failed")
    return result.stdout


@contextmanager
def mappings(target, directory):
    base = ("-t", target, "reverse")

    def remove(remote):
        try:
            adb(*base, "--remove", remote)
        except (RuntimeError, sp.TimeoutExpired):
            print(f"Could not remove {remote}; check USB connection.", file=sys.stderr)

    with ExitStack() as stack:
        for port in PORTS:
            remote = f"tcp:{port}"
            adb(*base, "--no-rebind", remote, f"localfilesystem:{directory}/{port}")
            stack.callback(remove, remote)
        yield


def main(args):
    if args not in (["--phone"], ["--phone", "--test"], ["--test", "--phone"]):
        raise SystemExit("Use --phone alone or with --test.")
    if not shutil.which("socat"):
        raise SystemExit("USB mode requires socat.")
    with tempfile.TemporaryDirectory(prefix="hf-") as directory, ExitStack() as stack:
        if len(os.fsencode(directory)) > 96 or "," in directory:
            raise SystemExit("Use a shorter TMPDIR without commas for USB sockets.")
        if "--test" not in args:
            if not shutil.which("adb"):
                raise SystemExit("Install Android platform-tools (adb) first.")
            target = transport(adb("devices", "-l"))
            stack.enter_context(mappings(target, directory))
            listed = adb("-t", target, "reverse", "--list").splitlines()
            for port in PORTS:
                if not any(
                    l.split()[-2:]
                    == [f"tcp:{port}", f"localfilesystem:{directory}/{port}"]
                    for l in listed
                ):
                    raise SystemExit(f"Could not verify USB mapping {port}.")
        return sp.call(
            # A killed launcher must not leave behind the SFU or bridge children.
            [
                "unshare",
                "-Urnpf",
                "--kill-child",
                "sh",
                "radio/isolated.sh",
                sys.executable,
                *args,
            ],
            env={**os.environ, "HF_USB_DIR": directory},
        )


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (RuntimeError, sp.TimeoutExpired) as error:
        sys.exit(str(error))
    except KeyboardInterrupt:
        sys.exit(130)
