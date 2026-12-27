"""Touch Chromium in a separate namespace: USB stand-in or isolated virtual LAN."""

import os
import time
from pathlib import Path


def verify_phone(pw, chrome, flags, pages, disconnect_pilot):
    gunner, captain = pages["gunner"], pages["captain"]

    def wait(p, expression):
        p.wait_for_function(
            "()=>{const s=window.stationSnapshot?.();return s && " + expression + "}",
            timeout=13000,
        )

    def rx(p, *sources):
        wait(
            p,
            f"s.rx.length==={len(sources)}"
            + "".join(
                f' && s.rx.some(t=>t.encrypted && t.bytes>0 && t.from==="{name}" && Math.abs(t.hz-{hz})<30)'
                for name, hz in sources
            ),
        )

    wait(gunner, "s.ready && s.muted && s.speaker")
    wait(captain, "s.ready && s.muted")
    lan = bool(os.environ.get("HF_LAN_IP"))
    if lan:
        from check_lan import start_link

        link = start_link()
    browser = pw.chromium.launch(
        executable_path=Path("radio/phone_browser.sh").resolve(),
        headless=True,
        args=flags,
        env={
            **os.environ,
            "HF_TEST_CHROME": str(chrome or pw.chromium.executable_path),
        },
    )
    try:
        p = browser.new_page(
            viewport={"width": 412, "height": 824},
            is_mobile=True,
            has_touch=True,
            permissions=["microphone"],
        )
        p.set_default_timeout(7500)

        p.goto("http://127.0.0.1:18787/phone" if lan else "http://127.0.0.1:8787/phone")
        if lan:
            assert "Wi-Fi radio" in p.locator("#pairing").text_content()
            assert "data:image/png" in gunner.locator(
                'img[alt="Pilot page QR"]'
            ).get_attribute("src")
            assert p.evaluate(
                "async()=>!(await (await fetch('/station.css')).text()).includes('webp')"
            )
        assert p.evaluate("isSecureContext && !!navigator.mediaDevices?.getUserMedia")
        assert not p.evaluate("!!window.stationSnapshot")
        code = gunner.locator("#phoneCode").text_content()
        assert len(code) == 8 and code.isdigit()

        def claim(value):
            return p.evaluate(
                'v=>fetch("/pair",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(v)}).then(r=>r.status)',
                value,
            )

        assert claim("11111111" if code != "11111111" else "22222222") == 403
        p.fill("#code", code)
        p.tap("#pair")
        if lan:
            # Remove only this test's private media socket. Keep real signaling up.
            media = Path(os.environ["HF_USB_DIR"]) / "7881"
            blocked = media.rename(media.with_name("blocked"))
            try:
                p.tap("#join")
                p.wait_for_selector('main[data-state="idle"]', timeout=24000)
            finally:
                blocked.rename(media)
            status = p.locator("#status").text_content()
            assert "Signaling connected, voice path failed" in status, status
            wait(p, "!s.ready && s.muted && !s.tx && !s.mic")

            print(
                "PASS: blocked initial voice path diagnosed without opening the mic",
                flush=True,
            )
        p.tap("#join")
        wait(p, 's.ready && s.identity==="pilot" && s.speaker && s.muted && !s.mic')
        assert claim(code) == 403 and p.evaluate(
            "!window.startStation && !window.radioPlans"
        )
        assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
        print(
            "PASS: separate network namespace, secure context, one-use pilot pairing, muted touch join",
            flush=True,
        )
        gunner.click("#crewTone")
        captain.click("#castTone")
        crew = ("gunner", 1100)
        rx(p, crew)
        p.tap("#monitor")
        rx(p, crew, ("captain", 660))
        if lan:
            assert p.evaluate("stationSnapshot().rx.every(t=>!t.quality)")
            p.tap("#diagnostics summary")
            wait(
                p,
                "s.rx.every(t=>Number.isFinite(t.quality?.jitterMs) && Number.isFinite(t.quality?.lossPct))",
            )
            p.wait_for_function(
                "()=>document.querySelector('#quality').textContent.split('Loss ').length===3 && !document.querySelector('#quality').textContent.includes('Loss —')",
                timeout=3000,
            )
            print(
                "Measured virtual LAN:",
                p.locator("#quality").text_content(),
                flush=True,
            )
        p.tap("#monitor")
        rx(p, crew)
        if lan:
            p.wait_for_function(
                "()=>!document.querySelector('#quality').textContent.includes('captain')"
            )
            p.tap("#diagnostics summary")
            wait(p, "s.rx.every(t=>!t.quality)")
        p.tap("#crewTone")
        rx(gunner, ("pilot", 880))
        p.tap("#stop")
        rx(gunner)
        print(
            "PASS: encrypted two-way crew and selective orders across TCP-only bridge",
            flush=True,
        )
        p.tap("#mic")
        wait(p, "s.mic && s.muted")
        p.tap("#mute")
        client = p.context.new_cdp_session(p)
        button = p.locator("#crew")
        button.scroll_into_view_if_needed()
        box = button.bounding_box()
        client.send(
            "Input.dispatchTouchEvent",
            {
                "type": "touchStart",
                "touchPoints": [{"x": box["x"] + 10, "y": box["y"] + 10}],
            },
        )
        wait(gunner, 's.rx.some(t=>t.from==="pilot" && t.encrypted && t.bytes>0)')
        client.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        rx(gunner)
        wait(p, "!s.tx")
        # Browser offline notification while a real PTT gesture is still down.
        p.keyboard.down("v")
        wait(gunner, 's.rx.some(t=>t.from==="pilot" && t.encrypted && t.bytes>0)')
        p.evaluate("window.dispatchEvent(new Event('offline'))")
        wait(p, "!s.ready && s.muted && !s.mic && !s.tx")
        p.wait_for_selector('main[data-state="idle"]')
        rx(gunner)
        p.tap("#join")
        wait(p, "s.ready && s.muted && !s.mic && !s.tx && s.rejoinMs>0")
        p.keyboard.up("v")
        rx(p, crew)
        rx(gunner)
        print(
            "PASS: offline notification during PTT, deliberate muted rejoin and no replay",
            flush=True,
        )
        p.tap("#leave")
        p.tap("#join")
        wait(p, "s.ready && s.muted && !s.mic")
        rx(p, crew)
        print(
            "PASS: synthetic mic, held touch, release and muted rejoin; no Android device used",
            flush=True,
        )
        if lan:
            from check_lan import interrupt

            # A phone can retain cellular data and never emit browser 'offline'.
            # Lose the test companion, try PTT, then retry Join before it returns.
            p.tap("#mic")
            wait(p, "s.mic && s.muted")
            p.tap("#mute")
            link.terminate()
            link.wait(timeout=5)
            p.keyboard.down("v")
            wait(p, "!s.ready && s.muted && !s.mic && !s.tx")
            p.wait_for_selector('main[data-state="idle"]', timeout=4500)
            assert p.locator("#join").is_enabled()
            worker_requests = []

            def observe_worker(req):
                if req.url.endswith("/worker.js"):
                    worker_requests.append(True)

            p.on("request", observe_worker)
            p.tap("#join")
            p.wait_for_selector('main[data-state="idle"]', timeout=4500)
            status = p.locator("#status").text_content()
            assert "Wi-Fi" in status and "tap Join" in status, status
            assert not worker_requests, "Tried loading a worker without the companion"
            wait(p, "!s.ready && s.muted && !s.mic && !s.tx")
            link = start_link()
            p.tap("#join")
            wait(p, "s.ready && s.muted && !s.mic && !s.tx && s.rejoinMs>0")
            assert worker_requests, "Expected a fresh encryption worker on Join"
            p.remove_listener("request", observe_worker)
            p.keyboard.up("v")
            rx(p, crew)
            rx(gunner)
            print(
                "PASS: unavailable companion, early retry and muted recovery",
                flush=True,
            )

            for path in ("media", "signaling"):
                p.tap("#mic")
                wait(p, "s.mic && s.muted")
                p.tap("#mute")
                p.keyboard.down("v")
                wait(
                    gunner, 's.rx.some(t=>t.from==="pilot" && t.encrypted && t.bytes>0)'
                )
                start = time.monotonic()
                interrupt(path)
                wait(p, "!s.ready && s.muted && !s.mic && !s.tx")
                elapsed = round((time.monotonic() - start) * 1000)
                print("Cut to observed mic release (ms):", elapsed, flush=True)
                assert elapsed < 3500, "Wireless microphone stayed active too long"
                p.wait_for_selector('main[data-state="idle"]')
                wait(gunner, "s.ready && !!s.tx")
                wait(captain, "s.ready && !!s.tx")
                p.tap("#join")
                wait(p, "s.ready && s.muted && !s.mic && !s.tx && s.rejoinMs>0")
                p.keyboard.up("v")
                rx(p, crew)
                rx(gunner)
                print(
                    "PASS:",
                    path,
                    "cut mid-PTT, desktop stayed up; muted Join to ready (ms):",
                    p.evaluate("stationSnapshot().rejoinMs"),
                    flush=True,
                )
        disconnect_pilot()
        wait(p, "!s.ready && !s.mic && s.muted && !s.tx")
        p.wait_for_selector('main[data-state="idle"]')
        status = p.locator("#status").text_content()
        assert "PARTICIPANT_REMOVED" in status, status
        print("PASS: safe disconnect reason and muted teardown", flush=True)
    finally:
        browser.close()
        if lan:
            link.terminate()
            link.wait(timeout=5)
