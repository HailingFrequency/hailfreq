"""Test-only pilot in another network namespace, not an Android device."""

import os
import subprocess as sp
import time
from pathlib import Path


def start_link():
    cert = Path(os.environ["HF_USB_DIR"]) / "tls/cert.pem"
    ip = os.environ["HF_LAN_IP"]
    peer = ["nsenter", "-t", os.environ["HF_TEST_PEER"], "-n"]
    # Run the Android helper's actual TLS transport, not its Activity or Android Wi-Fi API.
    classes = cert.parent / "classes"
    sp.run(
        ["javac", "--release", "11", "-d", classes, "radio/android/Link.java"],
        check=True,
    )
    # Keep sockets in AF_INET like the IPv4-only test link and fault injector.
    link = sp.Popen(
        [
            *peer,
            "java",
            "-Djava.net.preferIPv4Stack=true",
            "-cp",
            classes,
            "radio.Link",
            ip,
            cert,
        ]
    )
    for _ in range(100):
        if link.poll() is not None:
            raise RuntimeError("Pilot link failed")
        if sp.check_output([*peer, "ss", "-Hlt", "sport = :18787"]):
            return link
        time.sleep(0.05)
    raise RuntimeError("Pilot link not listening")


def interrupt(path):
    peer = ["nsenter", "-t", os.environ["HF_TEST_PEER"], "-n"]
    assert not sp.check_output([*peer, "ip", "route", "show", "default"])
    assert b"192.168.71.2/24" in sp.check_output(
        [*peer, "ip", "-4", "addr", "show", "dev", "wlan0"]
    )
    port = "7881" if path == "media" else "9443"
    cut = sp.check_output(
        [*peer, "ss", "-KntH4", "dst", "192.168.71.1", "dport", "=", ":" + port]
    )
    assert cut, path
    print("Interrupted isolated pilot", path, flush=True)
