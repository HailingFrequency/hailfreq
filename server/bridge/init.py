"""Offline, one-shot bridge initialization. Never print generated values."""

import ipaddress
import os
import re
import secrets
from pathlib import Path

import yaml

os.umask(0o077)
domain = os.environ["HAILFREQ_DOMAIN"]
if not (
    3 <= len(domain) <= 253
    and "." in domain
    and not domain[-1].isdigit()
    and all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in domain.split(".")
    )
):
    raise SystemExit("Use a lowercase DNS hostname without scheme or port")
address = ipaddress.IPv4Address(os.environ["HAILFREQ_MEDIA_IP"])
if address.is_multicast or address.is_unspecified or address.is_link_local:
    raise SystemExit("Set HAILFREQ_MEDIA_IP to a reachable unicast IPv4 address")


def write(path, value, uid):
    tmp = path.parent / (".init-" + secrets.token_hex(8))
    with tmp.open("x") as out:
        out.write(value)
        os.fchown(out.fileno(), uid, uid)
    tmp.replace(path)


matrix = Path("/matrix")
config = matrix / "homeserver.yaml"
pg = Path("/pgsecret/password")
admin = Path("/pgsecret/admin")
key = Path("/authkeys/livekit_api_key")
secret = Path("/authkeys/livekit_api_secret")
media = Path("/media-config/livekit.yaml")
if config.exists():
    old = yaml.safe_load(config.read_text())
    if old.get("server_name") != domain:
        raise SystemExit(
            "Refusing to change the identity domain on an existing installation"
        )
    if not all(
        p.is_file() and p.stat().st_size for p in (pg, admin, key, secret, media)
    ):
        raise SystemExit(
            "Incomplete volumes: restore matching volumes rather than rotating keys"
        )
    if old["database"]["args"]["password"] != pg.read_text().strip() or (
        yaml.safe_load(media.read_text())["keys"]
        != {key.read_text().strip(): secret.read_text().strip()}
    ):
        raise SystemExit("Mismatched volumes: restore the same backup set")
elif any(p.exists() for p in (pg, admin, key, secret, media, matrix / "signing.key")):
    raise SystemExit("Partial installation: check volumes before starting")
else:
    os.chown(matrix, 991, 991)
    matrix.chmod(0o700)
    for path, uid in [(pg, 70), (key, 1000), (secret, 1000), (media, 10001)]:
        os.chown(path.parent, uid, uid)
        path.parent.chmod(0o700)
    write(pg, secrets.token_hex(32), 70)
    write(admin, secrets.token_hex(32), 70)
    write(key, secrets.token_hex(16), 1000)
    write(secret, secrets.token_hex(32), 1000)
    homeserver = {
        "server_name": domain,
        "public_baseurl": f"https://{domain}/",
        "pid_file": "/data/homeserver.pid",
        "listeners": [
            {
                "port": 8008,
                "tls": False,
                "type": "http",
                "x_forwarded": True,
                "bind_addresses": ["0.0.0.0"],
                "resources": [{"names": ["client"]}],
            }
        ],
        "database": {
            "name": "psycopg2",
            "args": {
                "user": "synapse",
                "database": "synapse",
                "host": "postgres",
                "port": 5432,
                "password": pg.read_text().strip(),
                "cp_min": 2,
                "cp_max": 10,
            },
        },
        "enable_registration": False,
        "registration_shared_secret": secrets.token_hex(32),
        "macaroon_secret_key": secrets.token_hex(32),
        "form_secret": secrets.token_hex(32),
        "signing_key_path": "/data/signing.key",
        "media_store_path": "/data/media_store",
        "max_upload_size": "50M",
        "url_preview_enabled": False,
        "report_stats": False,
        "trusted_key_servers": [],
        "suppress_key_server_warning": True,
        "allow_public_rooms_without_auth": False,
        "allow_public_rooms_over_federation": False,
        "federation_domain_whitelist": [],
        "encryption_enabled_by_default_for_room_type": "invite",
        "retention": {"enabled": True, "default_policy": {"max_lifetime": "90d"}},
    }
    write(config, yaml.safe_dump(homeserver), 991)

# A distinct internal credential: neither Synapse admin nor LiveKit signing key.
# On interrupted first upgrade the matching second copy can be restored safely.
guard = matrix / "hail_voice_guard"
consumer = key.parent / "hail_voice_guard"
if not guard.exists() and not consumer.exists():
    write(guard, secrets.token_hex(32), 991)
if not guard.exists():
    write(guard, consumer.read_text(), 991)
if not consumer.exists():
    write(consumer, guard.read_text(), 1000)
if (
    not re.fullmatch("[0-9a-f]{64}", guard.read_text())
    or guard.read_text() != consumer.read_text()
):
    raise SystemExit("Mismatched internal voice credentials; restore matching volumes")

# A closed registration desk must never switch off existing access controls.
# Persist the opt-in in both private volumes, even after a config rollback.
mode = os.environ.get("HAILFREQ_REGISTRATION", "disabled")
if mode not in ("approval", "disabled"):
    raise SystemExit("Invalid registration setting")
markers = [
    (matrix / "hail_policy_enabled", 991),
    (key.parent / "hail_policy_enabled", 1000),
]
if mode == "approval" or any(path.exists() for path, _ in markers):
    for path, uid in markers:
        if not path.exists():
            write(path, "1", uid)
        if path.read_text() != "1":
            raise SystemExit("Invalid community policy marker")

# A changed advertised address must not reset any identities or service keys.
settings = {
    "port": 7880,
    "rtc": {
        "node_ip": str(address),
        "use_external_ip": False,
        "tcp_port": 7881,
        "udp_port": 7882,
    },
    "keys": {key.read_text().strip(): secret.read_text().strip()},
    "room": {"enable_remote_unmute": False},
    "logging": {"level": "warn"},
}
write(media, yaml.safe_dump(settings), 10001)
print("Bridge configuration ready")
