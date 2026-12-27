"""Exercise the renderer against a real SFU. Test only synthetic sources."""

import asyncio
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from livekit import api


async def inspect_rooms(secret):
    async with api.LiveKitAPI("http://127.0.0.1:7880", "localhf", secret) as service:
        result = {}
        for net in ("crew/idris", "crew/hammerhead", "cast/orders"):
            response = await service.room.list_participants(
                api.ListParticipantsRequest(room="nightfall/" + net)
            )
            result[net] = {
                p.identity: (
                    p.permission.can_publish,
                    p.permission.can_subscribe,
                    [api.Encryption.Type.Name(t.encryption) for t in p.tracks],
                )
                for p in response.participants
            }
        return result


def verify(page, secret):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)[:120]))
    page.set_default_timeout(10000)
    page.click("#join")

    def wait(expr, arg=None, timeout=10000):
        deadline = time.monotonic() + timeout / 1000
        while not page.evaluate(expr, arg):
            if time.monotonic() > deadline:
                raise AssertionError((expr, errors))
            page.wait_for_timeout(50)

    wait('document.querySelector("main").dataset.state!=="connecting"', timeout=30000)
    assert page.locator("main").get_attribute("data-state") == "ready", errors

    def snapshot():
        return page.evaluate("window.radioSnapshot()")

    def audible(receiver, source, hz):
        wait(
            """([name,source,hz])=>window.radioSnapshot()[name].rx.some(t=>
          t.from===source && Math.abs(t.hz-hz)<30 && t.encrypted && t.bytes>0)""",
            arg=[receiver, source, hz],
        )

    def silent():
        wait("Object.values(window.radioSnapshot()).every(s=>s.rx.length===0 && !s.tx)")

    def send(who):
        page.click("#send-" + who)

    def expect_edges(edges):
        data = snapshot()
        got = sorted((who, t["from"]) for who, r in data.items() for t in r["rx"])
        assert got == sorted(edges), (got, data)
        assert all(
            t["encrypted"] and t["bytes"] > 0 for r in data.values() for t in r["rx"]
        )
        print(json.dumps(data), flush=True)

    assert all(not r["tx"] for r in snapshot().values())
    assert len(snapshot()["gunner"]["nets"]) == 1
    assert len(snapshot()["pilot"]["nets"]) == 1
    page.click("#monitor")
    wait("window.radioSnapshot().pilot.nets.length===2")
    page.select_option("#destination", "nightfall/cast/orders")
    send("captain")
    send("pilot")
    send("gunner")
    audible("pilot", "captain", 660)
    audible("gunner", "pilot", 880)
    audible("pilot", "gunner", 1100)
    page.wait_for_timeout(250)
    expect_edges([("pilot", "captain"), ("gunner", "pilot"), ("pilot", "gunner")])
    with ThreadPoolExecutor(1) as pool:
        rooms = pool.submit(asyncio.run, inspect_rooms(secret)).result()
    print("LiveKit SFU:", rooms, flush=True)
    assert rooms == {
        "crew/idris": {"captain": (True, True, []), "engineer": (True, True, [])},
        "crew/hammerhead": {
            "pilot": (True, True, ["GCM"]),
            "gunner": (True, True, ["GCM"]),
        },
        "cast/orders": {"pilot": (False, True, []), "captain": (True, False, ["GCM"])},
    }
    # Changing the skin must leave live routes and the headset selection intact.
    local_art = all(
        Path(f"radio/rpk/{asset}.webp").is_file()
        for asset in ("mark", "hull", "rail", "bezel")
    )
    name = "RPK! skin" if local_art else "Tactical skin"
    skin = page.get_by_role("checkbox", name=name)
    assert skin.count() == 1 and skin.is_checked(), f"Expected {name} switch"
    for stylesheet in ("radio", "station"):
        css = Path(f"radio/build/{stylesheet}.css").read_text()
        assert ("data:image/webp" in css) == local_art
        assert '.webp"' not in css, "Unbundled artwork reference"
    page.evaluate("document.fonts.ready")
    title = page.locator("h1")
    font = "el => getComputedStyle(el).fontFamily"
    assert "Orbitron" in title.evaluate(font)
    assert page.evaluate("document.fonts.check('700 16px Orbitron')")
    mix = page.input_value("#mix")
    skin.uncheck()
    assert "Orbitron" not in title.evaluate(font)
    skin.check()
    assert page.input_value("#mix") == mix
    audible("pilot", "captain", 660)
    audible("gunner", "pilot", 880)
    audible("pilot", "gunner", 1100)
    page.screenshot(path="radio/build/routing.png")
    page.click("#monitor")
    wait(
        "window.radioSnapshot().pilot.nets.length===1 && window.radioSnapshot().pilot.rx.length===1"
    )
    audible("gunner", "pilot", 880)
    audible("pilot", "gunner", 1100)
    expect_edges([("gunner", "pilot"), ("pilot", "gunner")])
    page.click("#monitor")
    audible("pilot", "captain", 660)
    page.click("#stop")
    silent()
    page.select_option("#destination", "nightfall/crew/idris")
    send("captain")
    send("engineer")
    audible("engineer", "captain", 660)
    audible("captain", "engineer", 440)
    expect_edges([("captain", "engineer"), ("engineer", "captain")])
    page.click("#stop")
    silent()
    page.click("#mute")
    page.keyboard.down("v")
    audible("gunner", "pilot", 880)
    page.keyboard.up("v")
    silent()
    page.keyboard.down("v")
    page.keyboard.up("v")
    page.wait_for_timeout(550)
    silent()
    page.keyboard.down("v")
    audible("gunner", "pilot", 880)
    page.evaluate('window.dispatchEvent(new Event("blur"))')
    page.keyboard.up("v")
    silent()
    assert page.inner_text("#mute") == "Unmute"
    # Chromium fake input only. Never request a real device in automated runs.
    page.select_option("#source", "mic")
    wait(
        'document.querySelector("#status").innerText.startsWith("Microphone selected")'
    )
    page.click("#mute")
    page.keyboard.down("v")
    wait(
        'window.radioSnapshot().gunner.rx.some(t=>t.from==="pilot" && t.bytes>0 && t.hz>0)'
    )
    page.keyboard.up("v")
    silent()
    page.click("#stop")
    assert page.input_value("#source") == "tone"
    assert "Microphone selected" not in page.inner_text("#status")
    page.click("#mute")
    page.hover("#ptt")
    page.mouse.down()
    audible("gunner", "pilot", 880)
    page.mouse.up()
    silent()
    page.click("#leave")
    page.wait_for_selector('[data-state="idle"]')
    assert page.locator("#example").count() == 1, "Missing one-click fleet exercise"
    page.click("#example")
    wait('document.querySelector("main").dataset.state==="ready"', timeout=30000)
    audible("pilot", "captain", 660)
    audible("gunner", "pilot", 880)
    audible("pilot", "gunner", 1100)
    expect_edges([("pilot", "captain"), ("gunner", "pilot"), ("pilot", "gunner")])
    page.click("#leave")
    page.wait_for_selector('[data-state="idle"]')
    assert not errors, errors
    assert not page.evaluate("window.radioSnapshot()")
    print(
        "PASS: simultaneous command + two-way crew; SFU grants; monitor drop/rejoin; separate flagship; PTT, rapid release, blur, fake microphone, pointer, leave and one-click flight check"
    )
