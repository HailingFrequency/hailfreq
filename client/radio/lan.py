"""Opt-in, private IPv4 gateway for the single pilot exercise."""

import argparse
import asyncio
import ipaddress
import json
import os
import signal
import ssl
import subprocess as sp
import sys
import tempfile
from contextlib import suppress
from pathlib import Path

from aiohttp import (
    ClientError,
    ClientSession,
    TraceConfig,
    UnixConnector,
    WSMsgType,
    web,
)


def private(value):
    address = ipaddress.IPv4Interface(value)
    if address.ip in (
        address.network.network_address,
        address.network.broadcast_address,
    ) or not any(
        address.network.subnet_of(ipaddress.IPv4Network(cidr))
        for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
    ):
        raise ValueError("Select a private LAN host address")
    return address


def interface(ip):
    devices = json.loads(sp.check_output(["ip", "-j", "-4", "addr", "show", "up"]))
    matches = [
        private(f"{ip}/{a['prefixlen']}")
        for dev in devices
        if dev["operstate"] == "UP"
        for a in dev["addr_info"]
        if a["local"] == ip
    ]
    if len(matches) != 1:
        raise ValueError("Select one active private IPv4 address on this PC")
    return matches[0]


def server_tls(base):
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_3
    ctx.load_cert_chain(base / "cert.pem", base / "key.pem")
    return ctx


def prepare(base: Path, ip: str):
    cert = base / "cert.pem"
    if not base.exists():
        base.mkdir(parents=True, mode=0o700)
        sp.run(
            [
                "openssl",
                "req",
                "-x509",
                "-newkey",
                "rsa:3072",
                "-noenc",
                "-days",
                "30",
                "-subj",
                "/CN=Hailing Frequency exercise",
                "-addext",
                f"subjectAltName=IP:{ip}",
                "-addext",
                "basicConstraints=critical,CA:FALSE",
                "-addext",
                "extendedKeyUsage=serverAuth",
                "-keyout",
                base / "key.pem",
                "-out",
                cert,
            ],
            check=True,
            stderr=sp.DEVNULL,
        )
    server_tls(base)
    return cert


HOST = "127.0.0.1:18787"
ORIGIN = "http://" + HOST
# Only these exact destinations exist on the two private upstream sockets.
RTC = {
    "/rtc": "ws://127.0.0.1:7880/rtc",
    "/rtc/v1": "ws://127.0.0.1:7880/rtc/v1",
}
HTTP_ROUTES = {
    ("GET", "/phone"): "http://127.0.0.1:8787/phone",
    ("GET", "/station.css"): "http://127.0.0.1:8787/station.css",
    ("GET", "/station.js"): "http://127.0.0.1:8787/station.js",
    ("GET", "/worker.js"): "http://127.0.0.1:8787/worker.js",
    ("POST", "/pair"): "http://127.0.0.1:8787/pair",
}


async def reject_redirect(session, context, params):
    # aiohttp.ws_connect has no allow_redirects argument. This callback runs
    # before the client issues the next request, even for a relative Location.
    params.response.close()
    raise ClientError("Signaling redirects are not allowed")


class Gate:
    def __init__(self, address):
        self.address = address
        self.peer = None
        self.epoch = 0
        self.media = 0
        self.signals = 0

    def allowed(self, peer, method, path, origin):
        if (
            not peer
            or ipaddress.ip_address(peer) not in self.address.network
            or origin not in (None, ORIGIN)
        ):
            return False
        if path == "/pair":
            return method == "POST" and origin == ORIGIN
        if method != "GET":
            return False
        if path == "/link":
            return peer == self.peer
        if path in RTC:
            return peer == self.peer and origin == ORIGIN
        return (method, path) in HTTP_ROUTES


async def duplex(forward, reverse):
    tasks = [asyncio.create_task(coro) for coro in (forward, reverse)]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def frames(reader, writer):
    async for msg in reader:
        if msg.type == WSMsgType.BINARY:
            await writer.send_bytes(msg.data)
        elif msg.type == WSMsgType.TEXT:
            await writer.send_str(msg.data)
        else:
            break


async def relay(reader, writer):
    while data := await reader.read(65536):
        writer.write(data)
        await writer.drain()


def gateway(gate, directory):
    # Only after a successful in-person claim. E2EE and ICE/DTLS are end to end;
    # being on the same subnet is not authentication.
    async def media(reader, writer):
        try:
            if writer.get_extra_info("peername")[0] != gate.peer:
                return
            source, target = await asyncio.open_unix_connection(directory / "7881")
            gate.media += 1
            try:
                await duplex(relay(reader, target), relay(source, writer))
            finally:
                gate.media -= 1
                if not gate.media:
                    gate.epoch += 1
                target.close()
        except OSError:
            pass
        finally:
            writer.close()

    async def request(req):
        path = req.rel_url.raw_path
        if (
            req.headers.getall("Host", []) != [HOST]
            or len(req.headers.getall("Origin", [])) > 1
            or not gate.allowed(req.remote, req.method, path, req.headers.get("Origin"))
        ):
            raise web.HTTPForbidden()
        try:
            if path == "/link" and not req.query_string:
                return web.json_response(
                    [gate.epoch, min(gate.media, gate.signals)],
                    headers={"Cache-Control": "no-store"},
                )
            if path in RTC:
                # Never forward an arbitrary URL, client headers, redirects or admin RPC.
                ws = web.WebSocketResponse(compress=False)
                if not ws.can_prepare(req).ok:
                    raise web.HTTPForbidden()
                trace = TraceConfig()
                trace.on_request_redirect.append(reject_redirect)
                async with (
                    ClientSession(
                        connector=UnixConnector(path=str(directory / "7880")),
                        trace_configs=[trace],
                    ) as session,
                    session.ws_connect(RTC[path], params=req.rel_url.query) as upstream,
                ):
                    await ws.prepare(req)
                    gate.signals += 1
                    try:
                        await duplex(frames(ws, upstream), frames(upstream, ws))
                    finally:
                        gate.signals -= 1
                        if not gate.signals:
                            gate.epoch += 1
                    return ws
            route = HTTP_ROUTES.get((req.method, path))
            if route is None or req.query_string or "Transfer-Encoding" in req.headers:
                raise web.HTTPForbidden()
            headers = {}
            data = None
            if path == "/pair":
                if (
                    req.content_length != 10
                    or req.headers.get("Content-Type") != "application/json"
                ):
                    raise web.HTTPForbidden()
                data = await asyncio.wait_for(req.read(), 4)
                headers = {
                    "Origin": "http://127.0.0.1:8787",
                    "Content-Type": "application/json",
                }
            async with (
                ClientSession(
                    connector=UnixConnector(path=str(directory / "8787"))
                ) as session,
                session.request(
                    req.method,
                    route,
                    headers=headers,
                    data=data,
                    allow_redirects=False,
                ) as resp,
            ):
                if resp.status != 200:
                    raise web.HTTPForbidden()
                if path == "/pair":
                    gate.peer = req.remote
                body = await resp.read()
                if path == "/station.css":
                    body = Path("radio/build/lan.css").read_bytes()
                    if b"webp" in body.lower():
                        raise web.HTTPForbidden()
                return web.Response(
                    body=body,
                    headers={
                        "Content-Type": resp.headers["Content-Type"],
                        "Cache-Control": "no-store",
                        "X-Content-Type-Options": "nosniff",
                        "Referrer-Policy": "no-referrer",
                        "Content-Security-Policy": resp.headers.get(
                            "Content-Security-Policy", "default-src 'none'"
                        ).replace("127.0.0.1:7880", HOST),
                    },
                )
        except (ClientError, OSError, TimeoutError):
            raise web.HTTPBadGateway() from None

    return request, media


async def serve(address, base, directory, testing):
    tls = server_tls(base)
    ip = str(address.ip)
    request, media = gateway(Gate(address), directory)
    app = web.Application(client_max_size=1024)
    app.router.add_route("*", "/{rest:.*}", request)
    runner = web.AppRunner(app, access_log=None, shutdown_timeout=1)
    await runner.setup()
    try:
        await web.TCPSite(runner, ip, 9443, ssl_context=tls).start()
        async with await asyncio.start_server(media, ip, 7881):
            # The real relay, API, desk and browser processes still have no route to the LAN.
            child = await asyncio.create_subprocess_exec(
                "unshare",
                "-n" if testing else "-Urnpf",
                *([] if testing else ["--kill-child"]),
                "sh",
                "radio/isolated.sh",
                sys.executable,
                "--lan",
                *(["--test"] if testing else []),
                env={**os.environ, "HF_LAN_IP": ip, "HF_USB_DIR": str(directory)},
            )
            try:
                return await child.wait()
            finally:
                if child.returncode is None:
                    with suppress(ProcessLookupError):
                        child.kill()
                    await child.wait()
    finally:
        await runner.cleanup()


def main():
    args = argparse.ArgumentParser(allow_abbrev=False)
    args.add_argument("--lan", nargs="?", const="", required=True, metavar="PRIVATE_IP")
    mode = args.add_mutually_exclusive_group()
    mode.add_argument("--test", action="store_true")
    mode.add_argument("--prepare", action="store_true")
    opt = args.parse_args()
    if opt.test:
        if (
            opt.lan
            or not os.environ.get("HF_TEST_PEER")
            or sp.check_output(["ip", "route", "show", "default"])
        ):
            args.error("Use ./ship-radio --lan --test inside the test launcher")
        address = interface("192.168.71.1")
    else:
        address = interface(opt.lan)
    ip = str(address.ip)
    base = Path.home() / ".local/share/hailfreq/lan" / ip
    if opt.prepare:
        cert = prepare(base, ip)
        sp.run(["bash", "radio/android/build.sh", ip, cert], check=True)
        return sp.call([sys.executable, "radio/android/verify.py", ip, cert])
    with tempfile.TemporaryDirectory(prefix="hf-") as folder:
        if len(os.fsencode(folder)) > 96 or "," in folder:
            args.error("Choose a shorter TMPDIR without commas")
        directory = Path(folder)
        if opt.test:
            base = directory / "tls"
            prepare(base, ip)
        if not (base / "cert.pem").exists():
            args.error("Run ./ship-radio --lan PRIVATE_IP --prepare first")
        return asyncio.run(serve(address, base, directory, opt.test))


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except (ValueError, OSError) as error:
        sys.exit(str(error))
