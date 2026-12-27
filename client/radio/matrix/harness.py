"""Disposable loopback Synapse for the isolated Matrix radio test."""

import contextlib
import ctypes as ct
import errno
import http.client
import json
import os
import secrets
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HOST = "127.0.0.1"


def _no_egress():
    # Linux seccomp on the child before importing Synapse. Accept/reply on TCP
    # is allowed; deny new connections and addressed sends (including DNS).
    sc = ct.CDLL("libseccomp.so.2")
    sc.seccomp_init.restype = ct.c_void_p
    ctx = ct.c_void_p(sc.seccomp_init(0x7FFF0000))  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError("seccomp init failed")

    class Comparison(ct.Structure):
        _fields_ = [
            ("arg", ct.c_uint),
            ("op", ct.c_int),
            ("a", ct.c_uint64),
            ("b", ct.c_uint64),
        ]

    try:
        for name in (b"connect", b"sendto", b"sendmsg", b"sendmmsg", b"io_uring_setup"):
            nr = sc.seccomp_syscall_resolve_name(name)
            # send() on an accepted socket uses sendto(..., NULL, 0).
            cmp = (
                ct.byref(Comparison(4, 1, 0, 0)) if name == b"sendto" else None
            )  # SCMP_CMP_NE
            if nr < 0 or sc.seccomp_rule_add_array(
                ctx, 0x50000 | errno.EPERM, nr, int(cmp is not None), cmp
            ):
                raise RuntimeError("cannot install network restrictions")
        if sc.seccomp_load(ctx):
            raise RuntimeError("cannot load network restrictions")
    finally:
        sc.seccomp_release(ctx)


def _serve():
    _no_egress()
    from signedjson.key import encode_signing_key_base64, generate_signing_key
    from synapse.app.homeserver import main

    key = generate_signing_key("local")
    config = {
        "server_name": "hf.test",
        "report_stats": False,
        "enable_metrics": False,
        "listeners": [
            {
                "port": 0,
                "bind_addresses": [HOST],
                "type": "http",
                "tls": False,
                "x_forwarded": False,
                "resources": [{"names": ["client"]}],
            }
        ],
        "database": {"name": "sqlite3", "args": {"database": "homeserver.db"}},
        # The disposable exercise compresses two full deployments into seconds.
        "rc_message": {"per_second": 5, "burst_count": 40},
        "enable_registration": True,
        "enable_registration_without_verification": True,
        "federation_domain_whitelist": [],
        "trusted_key_servers": [],
        "ip_range_blacklist": ["0.0.0.0/0", "::/0"],
        "url_preview_enabled": False,
        "signing_key": "ed25519 local " + encode_signing_key_base64(key),
        "macaroon_secret_key": secrets.token_hex(32),
        "form_secret": secrets.token_hex(32),
    }
    if "--layout-practice" in sys.argv:
        # Only the disposable layout exercise accelerates the refill. Preserve
        # the real 10-room burst to exercise the importer's HTTP 429 handling.
        config["rc_room_creation"] = {"per_second": 0.4, "burst_count": 10}
    if "--applications" in sys.argv:
        module_dir = Path(__file__).resolve().parents[3] / "server" / "bridge"
        sys.path.insert(0, str(module_dir))
        config["enable_registration"] = False
        config.pop("enable_registration_without_verification")
        config["registration_shared_secret"] = os.environ.pop("LAB_BOOTSTRAP")
        Path("test-guard").write_text(config["registration_shared_secret"])
        config["modules"] = [
            {
                "module": "hail_registration.Registration",
                "config": {"mode": "approval", "voice_guard_file": "test-guard"},
            }
        ]
    Path("homeserver.yaml").write_text(json.dumps(config))
    sys.argv[1:] = ["--config-path", "homeserver.yaml"]
    main()


def _listener(pid):
    # Let Synapse bind port zero itself; avoid racing another process for a port.
    proc = Path("/proc") / str(pid)
    fds = set()
    for fd in (proc / "fd").iterdir():
        with contextlib.suppress(FileNotFoundError):
            fds.add(os.readlink(fd))
    for line in (proc / "net/tcp").read_text().splitlines()[1:]:
        fields = line.split()
        if fields[3] == "0A" and f"socket:[{fields[9]}]" in fds:
            addr, port = fields[1].split(":")
            if addr != "0100007F":
                raise RuntimeError("non-loopback listener")
            return int(port, 16)


def _ready(child):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise RuntimeError(f"Synapse failed to start (exit {child.returncode})")
        try:
            port = _listener(child.pid)
            if port:
                with contextlib.closing(
                    http.client.HTTPConnection(HOST, port, timeout=1)
                ) as conn:
                    conn.request("GET", "/_matrix/client/versions")
                    response = conn.getresponse()
                    if response.status == 200 and json.loads(response.read()).get(
                        "versions"
                    ):
                        return f"http://{HOST}:{port}"
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.1)
    raise TimeoutError("Synapse startup exceeded 30s")


@contextlib.contextmanager
def homeserver(bootstrap=None, *, layout_practice=False):
    """Yield an HTTP origin; stop the child and erase its data even on error."""
    with tempfile.TemporaryDirectory(prefix="hf-synapse-") as data:
        child = subprocess.Popen(
            [
                sys.executable,
                "-I",
                "-B",
                Path(__file__).resolve(),
                "--child",
                *(["--applications"] if bootstrap else []),
                *(["--layout-practice"] if layout_practice else []),
            ],
            cwd=data,
            env={
                "HOME": data,
                "TMPDIR": data,
                "PATH": "/usr/bin:/bin",
                "LANG": "C.UTF-8",
                **({"LAB_BOOTSTRAP": bootstrap} if bootstrap else {}),
            },
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            umask=0o077,
        )
        try:
            yield _ready(child)
        finally:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


if __name__ == "__main__" and sys.argv[1:2] == ["--child"]:
    _serve()
