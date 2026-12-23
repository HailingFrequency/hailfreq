"""Exercise separate Chromium processes over the local relay, never a physical microphone."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from check import inspect_rooms


def verify_stations(pages, secret, sinks):
    pilot, gunner, captain, engineer = (
        pages[name] for name in ["pilot", "gunner", "captain", "engineer"]
    )
    assert len({p.context.browser for p in pages.values()}) == 4
    freq = {"captain": 660, "engineer": 440, "pilot": 880, "gunner": 1100}

    def state(p):
        return p.evaluate("window.stationSnapshot()")

    def wait(p, expr):
        p.wait_for_function(
            "()=>{const s=window.stationSnapshot();return " + expr + "}",
            timeout=14000,
            polling=75,
        )

    def rx(p, *sources):
        wait(
            p,
            "s.rx.length === "
            + str(len(sources))
            + "".join(
                f' && s.rx.some(t=>t.from==="{name}" && t.encrypted && t.bytes>0 && Math.abs(t.hz-{freq[name]})<30)'
                for name in sources
            ),
        )

    def membership():
        with ThreadPoolExecutor(1) as pool:
            return pool.submit(asyncio.run, inspect_rooms(secret)).result()

    def levels(name, expected):
        if not sinks:
            return
        from soundcheck import measure

        pages[name].wait_for_timeout(500)
        measured = measure(sinks[name])
        print("Output", name, measured, flush=True)
        assert {hz for hz, n in measured.items() if n > 65} == set(expected)

    def click(p, selector):
        p.locator(selector).click(timeout=5000)

    for name, p in pages.items():
        wait(p, "s.ready")
        assert (
            state(p)["identity"] == name and state(p)["muted"] and not state(p)["mic"]
        )
        assert p.evaluate("!window.radioPlans && !window.startStation")
        assert state(p)["speaker"] == (name == "pilot")
        if name != "captain":
            assert not p.is_visible("#cast")
        if name != "pilot":
            assert not p.is_visible("#monitor")
        p.keyboard.press("v")
        assert not state(p)["tx"]
    print("PASS: four independent browser sessions, muted on entry", flush=True)
    click(captain, "#castTone")
    click(gunner, "#crewTone")
    click(pilot, "#crewTone")
    click(engineer, "#crewTone")
    rx(pilot, "gunner")
    rx(captain, "engineer")
    rx(gunner, "pilot")
    rx(engineer)
    assert set(membership()["cast/orders"]) == {"captain"}
    click(pilot, "#monitor")
    rx(pilot, "captain", "gunner")
    rx(gunner, "pilot")
    rx(engineer)
    rx(captain, "engineer")
    rooms = membership()
    assert rooms["cast/orders"] == {
        "captain": (True, False, ["GCM"]),
        "pilot": (False, True, []),
    }
    assert set(rooms["crew/idris"]) == {"captain", "engineer"} and set(
        rooms["crew/hammerhead"]
    ) == {"pilot", "gunner"}
    wait(pilot, "document.querySelector('#rx').textContent.includes('Idris captain')")
    assert len(pilot.inner_text("#rx").splitlines()) == 2, (
        "Show one line per incoming signal"
    )
    for name, p in pages.items():
        w, h, sw, sh = p.evaluate(
            "[innerWidth,innerHeight,document.documentElement.scrollWidth,document.documentElement.scrollHeight]"
        )
        if w >= 600 and h >= 620:
            assert sw <= w and sh <= h, (name, w, h, sw, sh)
        print(
            name,
            state(p)["nets"],
            [(t["from"], t["hz"], t["bytes"]) for t in state(p)["rx"]],
            flush=True,
        )
        p.screenshot(path=Path("radio/build") / f"station-{name}.png")
    levels("pilot", [660, 1100])
    levels("gunner", [])
    click(gunner, "#speaker")
    levels("gunner", [880])
    click(engineer, "#speaker")
    levels("engineer", [])
    click(captain, "#speaker")
    levels("captain", [440])
    click(pilot, "#monitor")
    rx(pilot, "gunner")
    rx(gunner, "pilot")
    levels("pilot", [1100])
    click(pilot, "#monitor")
    rx(pilot, "captain", "gunner")
    click(captain, "#castTone")
    rx(pilot, "gunner")
    click(captain, "#crewTone")
    rx(engineer, "captain")
    rx(pilot, "gunner")
    levels("engineer", [660])
    levels("pilot", [1100])
    for p in pages.values():
        click(p, "#stop")
    for p in pages.values():
        rx(p)
        assert not state(p)["tx"]
    click(captain, "#mute")
    captain.keyboard.down("b")
    rx(pilot, "captain")
    rx(engineer)
    captain.keyboard.press("v")
    assert state(captain)["tx"] == "nightfall/cast/orders"
    captain.keyboard.up("b")
    rx(pilot)
    captain.keyboard.down("v")
    rx(engineer, "captain")
    rx(pilot)
    captain.evaluate('window.dispatchEvent(new Event("blur"))')
    captain.keyboard.up("v")
    rx(engineer)
    assert state(captain)["muted"] and not state(captain)["tx"]
    click(pilot, "#mute")
    pilot.keyboard.down("v")
    rx(gunner, "pilot")
    rx(captain)
    click(pilot, "#mute")
    pilot.keyboard.up("v")
    rx(gunner)
    click(pilot, "#mic")
    wait(pilot, "s.mic")
    assert state(pilot)["muted"]
    assert pilot.is_disabled("#crewTone")
    click(pilot, "#mute")
    pilot.keyboard.down("v")
    wait(gunner, 's.rx.some(t=>t.from==="pilot" && t.encrypted && t.bytes>0)')
    click(pilot, "#leave")
    pilot.keyboard.up("v")
    wait(pilot, "!s.mic && !s.tx && s.nets.length===0")
    rx(gunner)
    click(pilot, "#join")
    wait(pilot, "s.ready")
    assert state(pilot)["muted"] and len(state(pilot)["nets"]) == 1
    click(gunner, "#mute")
    gunner.locator("#crew").hover()
    gunner.mouse.down()
    rx(pilot, "gunner")
    gunner.mouse.up()
    rx(pilot)
    click(captain, "#castTone")
    click(pilot, "#monitor")
    rx(pilot, "captain")
    captain.close()
    rx(pilot)
    click(gunner, "#crewTone")
    rx(pilot, "gunner")
    rooms = membership()
    assert (
        "captain" not in rooms["cast/orders"] and "captain" not in rooms["crew/idris"]
    )
    print("PASS: closing captain does not interrupt crew; pointer PTT releases")
    print(
        "PASS: separate station routing, opt-in orders, intercom isolation, held-key exclusion, mute, blur, synthetic mic, muted rejoin",
        flush=True,
    )
