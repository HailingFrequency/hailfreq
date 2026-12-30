"""Plan an isolated, self-hosted community. No pulling, starting or modifying services."""

import argparse
import ipaddress
import json
import os
import re
import subprocess
from pathlib import Path


def build(domain, network, bind, media):
    if not (
        3 <= len(domain) <= 253
        and "." in domain
        and not domain[-1].isdigit()
        and all(
            re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part)
            for part in domain.split(".")
        )
    ):
        raise ValueError("Use a lowercase DNS hostname without protocol or port")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,62}", network):
        raise ValueError("Use a simple, dedicated proxy network name")
    if network in {"bridge", "host", "none"}:
        raise ValueError("Reserved Docker networks cannot serve as the proxy network")
    for raw in (bind, media):
        addr = ipaddress.IPv4Address(raw)
        if (
            addr.is_unspecified
            or addr.is_loopback
            or addr.is_link_local
            or addr.is_multicast
            or addr.is_reserved
        ):
            raise ValueError("Choose a reachable unicast IPv4 address")
    return (
        f"HAILFREQ_DOMAIN={domain}\nHAILFREQ_NETWORK={network}\nHAILFREQ_BIND_IP={bind}\nHAILFREQ_MEDIA_IP={media}\n"
        "HAILFREQ_REGISTRATION=disabled\nHAILFREQ_REQUEST_DAYS=7\nHAILFREQ_REQUIRE_NOTE=true\n"
    )


def check(project, config):
    if not re.fullmatch("[a-z][a-z0-9-]{1,39}", project):
        raise ValueError("Choose a unique project slug, e.g. film-club")
    # Ignore inherited Compose interpolation settings and local .env files.
    env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR") if k in os.environ}
    env.update(dict(s.split("=", 1) for s in config.splitlines()))
    model = json.loads(
        subprocess.check_output(
            [
                "docker",
                "compose",
                "--env-file",
                os.devnull,
                "-p",
                project,
                "-f",
                "compose.yaml",
                "config",
                "--format",
                "json",
            ],
            env=env,
            cwd=Path(__file__).resolve().parent,
            timeout=30,
        )
    )
    networks = model["networks"]
    if (
        model["name"] != project
        or not networks["db"]["internal"]
        or networks["edge"]["name"] != env["HAILFREQ_NETWORK"]
    ):
        raise ValueError("Unexpected network configuration")
    if len({networks[key]["name"] for key in ("edge", "db", "backend")}) != 3:
        raise ValueError("Edge, db and backend must use distinct Docker networks")
    if not model["volumes"] or any(
        not v["name"].startswith(project + "_") or v.get("external")
        for v in model["volumes"].values()
    ):
        raise ValueError("Unexpected shared storage")
    ports = []
    for name, service in model["services"].items():
        if "edge" in (service.get("networks") or {}) and name != "hailfreq-gateway":
            raise ValueError("Only the gateway may join the proxy network")
        ports.extend(
            (name, str(p["published"]), p["protocol"], p.get("host_ip"))
            for p in service.get("ports", [])
        )
    if sorted(ports) != [
        ("livekit", "7881", "tcp", env["HAILFREQ_BIND_IP"]),
        ("livekit", "7882", "udp", env["HAILFREQ_BIND_IP"]),
    ]:
        raise ValueError("Unexpected published ports")
    return model


def write_new(path, config):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as stream:
        stream.write(config)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("project", "domain", "network", "bind", "media"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument(
        "--output", type=Path, help="Optional new file; defaults to a dry run"
    )
    args = parser.parse_args()
    try:
        config = build(args.domain, args.network, args.bind, args.media)
        model = check(args.project, config)
        if args.output:
            write_new(
                args.output, "COMPOSE_PROJECT_NAME=" + args.project + "\n" + config
            )
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        parser.error(str(error))
    print(
        f"Validated {model['name']}: {len(model['volumes'])} scoped volumes; signup off; no services started."
    )
    print(
        "Verify DNS, unique host ports, reachable media IP, TLS, proxy routing and backups separately."
    )


if __name__ == "__main__":
    main()
