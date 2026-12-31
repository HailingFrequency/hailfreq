"""Private network for the packaged login and ship radio exercises."""

import contextlib
import datetime as dt
import ipaddress
import os
import secrets
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "matrix"))
from harness import homeserver


def issue(directory):
    # Independent per-run authority. The CA private key is never serialized.
    now = dt.datetime.now(dt.timezone.utc)
    root = ec.generate_private_key(ec.SECP256R1())
    key = ec.generate_private_key(ec.SECP256R1())
    issuer = x509.Name(
        [x509.NameAttribute(x509.NameOID.COMMON_NAME, "Disposable lab CA")]
    )
    leaf = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "127.0.0.1")])
    base = (
        x509.CertificateBuilder()
        .issuer_name(issuer)
        .not_valid_before(now - dt.timedelta(minutes=1))
        .not_valid_after(now + dt.timedelta(minutes=10))
    )
    ca = (
        base.subject_name(issuer)
        .public_key(root.public_key())
        .serial_number(x509.random_serial_number())
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .sign(root, hashes.SHA256())
    )
    cert = (
        base.subject_name(leaf)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.SubjectAlternativeName(
                [x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
            ),
            critical=False,
        )
        .add_extension(
            x509.ExtendedKeyUsage([x509.ExtendedKeyUsageOID.SERVER_AUTH]),
            critical=False,
        )
        .sign(root, hashes.SHA256())
    )
    pem = serialization.Encoding.PEM
    (directory / "root.crt").write_bytes(ca.public_bytes(pem))
    (directory / "server.crt").write_bytes(cert.public_bytes(pem))
    (directory / "server.key").write_bytes(
        key.private_bytes(
            pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
    )


def main():
    stage = "namespace"
    try:
        if os.readlink("/proc/self/ns/net") == sys.argv[1] or socket.if_nameindex() != [
            (1, "lo")
        ]:
            raise RuntimeError()
        subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
        stage = "synapse"
        secret = secrets.token_urlsafe(32) if sys.argv[2] == "--login" else None
        with (
            homeserver(secret) as origin,
            tempfile.TemporaryDirectory() as tls,
            contextlib.ExitStack() as stack,
        ):
            stage = "ephemeral TLS"
            issue(Path(tls))
            print("Isolated Synapse ready: loopback only, disposable TLS", flush=True)
            extra = []
            if secret:
                from registration import seed

                (Path(tls) / "seed").write_text(seed(origin, secret))
                # Existing local player without an invitation or role-directory entry.
                seed(origin, secret, "delta", False)
            if sys.argv[2] == "--radio":
                from exercise import station_services

                stage = "isolated LiveKit"
                for args in (
                    ("link", "add", "hf0", "type", "dummy"),
                    ("addr", "add", "10.55.0.1/24", "dev", "hf0"),
                    ("link", "set", "hf0", "up"),
                ):
                    subprocess.run(["ip", *args], check=True)
                stack.enter_context(station_services(origin, sys.argv[3], Path(tls)))
                extra = ["--setenv", "LAB_RADIO", "1"]
            stage = "sandbox"
            subprocess.run(
                [
                    "bwrap",
                    "--unshare-all",
                    "--share-net",
                    "--clearenv",
                    "--ro-bind",
                    tls,
                    "/tls",
                    "--setenv",
                    "LAB_SYNAPSE",
                    origin,
                    *extra,
                    *sys.argv[4:],
                ],
                check=True,
            )
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        print("FAIL: " + stage, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
