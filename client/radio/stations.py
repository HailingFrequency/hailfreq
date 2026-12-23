"""Local multi-process harness. Only this trusted launcher sees the full exercise."""

import asyncio
import os
import secrets
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack


def provision(plans):
    keys = {
        net: list(secrets.token_bytes(32))
        for net in {r["net"] for p in plans.values() for r in p["routes"]}
    }
    return {
        identity: {
            "identity": identity,
            "primary": plan["primary"],
            "routes": [
                {**route, "key": keys[route["net"]]} for route in plan["routes"]
            ],
        }
        for identity, plan in plans.items()
    }


async def drop_station(secret, name, nets):
    # A killed window cannot reliably finish the SDK's asynchronous pagehide leave.
    # Only the launcher owns this exercise's fixed identities. This is not key revocation.
    from livekit import api

    async with (
        asyncio.timeout(5),
        api.LiveKitAPI("http://127.0.0.1:7880", "localhf", secret) as service,
    ):
        for net in nets:
            try:
                await service.room.remove_participant(
                    api.RoomParticipantIdentity(room=net, identity=name)
                )
            except api.TwirpError as error:
                if error.code != "not_found":
                    raise


def run_stations(
    pw, chrome, flags, origin, plans, secret, *, headless, testing, audio, phone=None
):
    pages = {}
    sinks = {}
    errors = []
    with ThreadPoolExecutor(max_workers=2) as pool, ExitStack() as stack:
        closing = []

        def closed(name):
            nets = [route["net"] for route in plans[name]["routes"]]
            closing.append(pool.submit(asyncio.run, drop_station(secret, name, nets)))

        def finish():
            for task in closing:
                task.result()

        stack.callback(finish)
        seats = provision(plans)
        if phone:
            from phone import bridge

            pilot = seats.pop("pilot")
            del seats["engineer"]
        for name, config in seats.items():
            env = None
            if audio:
                from soundcheck import virtual_output

                sinks[name] = stack.enter_context(virtual_output())
                env = {**os.environ, "PULSE_SINK": sinks[name]}
            browser = pw.chromium.launch(
                headless=headless, executable_path=chrome, args=flags, env=env
            )
            stack.callback(browser.close)
            page = browser.new_page(
                no_viewport=not headless,
                viewport={"width": 610, "height": 660} if headless else None,
                permissions=["microphone"] if testing else None,
            )
            page.on("pageerror", lambda e, n=name: errors.append((n, e.name)))
            page.once("close", lambda _, n=name: closed(n))
            pages[name] = page
            # The static server never serves grants. Only bootstrap this top-level local document.
            url = origin + "/station"
            response = page.goto(url)
            if not response or not response.ok or page.url != url:
                raise RuntimeError("Station page unavailable")
            page.evaluate("plan=>window.startStation(plan)", config)
            page.click("#join", timeout=5000)
        if phone:
            gunner = pages["gunner"]
            gunner.click("#speaker", timeout=10000)
            stack.enter_context(bridge(phone, pilot, gunner))
            if testing:
                from check_phone import verify_phone

                if not __debug__:
                    raise RuntimeError("Assertions required")
                verify_phone(pw, chrome, flags, pages, lambda: closed("pilot"))
                assert not errors, errors
                return
            gunner.bring_to_front()
            if os.environ.get("HF_LAN_IP"):
                print(
                    "Wi-Fi pilot: start the paired Wi-Fi Link app, then open Chrome. Code in gunner. Close gunner to stop.",
                    flush=True,
                )
            else:
                print(
                    "USB pilot: open http://127.0.0.1:8787/phone in Chrome. Code in the gunner window. Close gunner to stop.",
                    flush=True,
                )
            gunner.wait_for_event("close", timeout=0)
            return
        if testing:
            from check_stations import verify_stations

            if not __debug__:
                raise RuntimeError("Assertions required")
            try:
                verify_stations(pages, secret, sinks)
                assert not errors, errors
            except Exception:
                for name, p in pages.items():
                    if not p.is_closed():
                        print(
                            name, p.evaluate("window.stationSnapshot?.()"), flush=True
                        )
                raise
            return
        pages["pilot"].bring_to_front()
        print(
            "Four local windows. Pilot playback on; other speakers off. Close all windows or press Ctrl+C to exit.",
            flush=True,
        )
        while live := [p for p in pages.values() if not p.is_closed()]:
            # Playwright dispatches close events while waiting, including user window closes.
            try:
                live[0].wait_for_event("close", timeout=0)
            except Exception:
                if not live[0].is_closed():
                    raise
