"""Explicit Linux output regression. Only measure the test browser's temporary virtual sink."""

import array
import json
import math
import os
import secrets
import selectors
import subprocess as sp
import time
from contextlib import contextmanager


def pulse(*args):
    return sp.check_output(["pactl", *args], text=True, timeout=5).strip()


@contextmanager
def virtual_output():
    name = "hf_verify_" + secrets.token_hex(6)
    default = pulse("get-default-sink")
    module = pulse(
        "load-module",
        "module-null-sink",
        "sink_name=" + name,
        "rate=48000",
        "channels=2",
        "sink_properties=device.description=HF-private-check",
    )
    try:
        if default != pulse("get-default-sink"):
            raise RuntimeError("Refusing to use the desktop default sink")
        yield name
    finally:
        pulse("unload-module", module)


def measure(name):
    sink_index = next(
        int(row[0])
        for row in (line.split() for line in pulse("list", "short", "sinks").splitlines())
        if row[1] == name
    )
    streams = [
        s
        for s in json.loads(pulse("-f", "json", "list", "sink-inputs"))
        if s["sink"] == sink_index
    ]
    if any(
        "chrom" not in s["properties"].get("application.name", "").lower()
        for s in streams
    ):
        raise RuntimeError("Unexpected application on virtual output")
    # Explicit monitor only; never read a microphone or the system output mix.
    with sp.Popen(
        [
            "parec",
            "--device=" + name + ".monitor",
            "--raw",
            "--format=s16le",
            "--rate=48000",
            "--channels=1",
            "--latency-msec=30",
        ],
        stdout=sp.PIPE,
    ) as monitor:
        data = bytearray()
        assert monitor.stdout is not None
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(monitor.stdout, selectors.EVENT_READ)
                end = time.monotonic() + 3
                while len(data) < 48000 and time.monotonic() < end:
                    if selector.select(0.2):
                        part = os.read(monitor.stdout.fileno(), 8192)
                        if not part:
                            break
                        data.extend(part)
        finally:
            monitor.terminate()
    if len(data) < 48000:
        raise RuntimeError("Virtual output monitor unavailable")
    wave = array.array("h", data[-38400:])
    rate = 48000
    # Short windows tolerate transport jitter. No samples saved.
    levels = {}
    for hz in [440, 660, 880, 1100]:
        basis = [
            complex(
                math.cos(i * math.tau * hz / rate), math.sin(i * math.tau * hz / rate)
            )
            for i in range(2400)
        ]
        windows = [
            abs(sum(a * b for a, b in zip(wave[i : i + 2400], basis))) / 1200
            for i in range(0, len(wave), 2400)
        ]
        levels[hz] = round(sorted(windows)[len(windows) // 2])
    return levels


def verify_output(page, sink):
    def wait(expr):
        end = time.monotonic() + 25
        while not page.evaluate(expr):
            if time.monotonic() > end:
                raise AssertionError(expr)
            page.wait_for_timeout(60)

    def check(label, expected):
        page.wait_for_timeout(600)
        levels = measure(sink)
        print(label, page.input_value("#mix"), levels, flush=True)
        got = {hz for hz, level in levels.items() if level > 65}
        assert got == set(expected), (label, sorted(got), expected)

    page.click("#example")
    wait("window.radioSnapshot().pilot?.rx.length===2")
    check("Flight check defaults to pilot", [660, 1100])
    page.click("#stop")
    wait("Object.values(window.radioSnapshot()).every(s=>s.rx.length===0)")
    page.click("#send-gunner")
    wait('window.radioSnapshot().pilot.rx.some(t=>t.from==="gunner" && t.hz>1000)')
    check("After Stop all: gunner-only default playback", [1100])
    assert "Hammerhead pilot" in page.inner_text("#playing")
    page.select_option("#mix", "pilot")
    check("Gunner → pilot", [1100])
    page.select_option("#mix", "gunner")
    check("No sidetone", [])
    assert "Hammerhead pilot" in page.inner_text("#playing")
    page.select_option("#mix", "pilot")
    page.click("#send-captain")
    check("Orders + crew → pilot", [660, 1100])
    page.click("#monitor")
    check("Unsubscribe", [1100])
    page.click("#monitor")
    check("Resubscribe", [660, 1100])
    page.click("#stop")
    page.click("#send-engineer")
    page.select_option("#mix", "captain")
    check("Engineer → captain", [440])
    page.select_option("#mix", "pilot")
    check("Pilot excluded from Idris", [])
    page.select_option("#destination", "nightfall/crew/idris")
    page.click("#send-captain")
    page.select_option("#mix", "engineer")
    check("Captain → engineer", [660])
    page.select_option("#mix", "")
    check("Explicit off", [])
    page.click("#stop")
    page.click("#leave")
    wait('document.querySelector("main").dataset.state==="idle"')
    page.click("#join")
    wait('document.querySelector("main").dataset.state==="ready"')
    page.click("#send-gunner")
    check("Explicit off persists across reconnect", [])
    page.select_option("#mix", "auto")
    check("Gunner-only auto after reconnect", [1100])
    page.click("#stop")
    page.click("#send-engineer")
    check("Engineer-only default", [440])
    page.click("#stop")
    page.click("#send-captain")
    check("Captain-only default", [660])
    page.click("#stop")
    page.click("#send-pilot")
    check("Pilot-only default", [880])
    page.click("#stop")
    page.select_option("#destination", "nightfall/cast/orders")
    page.click("#send-captain")
    check("No pilot subscription", [])
    assert "Listen to captain" in page.inner_text("#playing")
    page.click("#monitor")
    check("Joined captain broadcast", [660])
    page.click("#stop")
    check("Stopped", [])
    page.click("#leave")
    print("PASS: receiver selection and Chromium output via virtual sink")
