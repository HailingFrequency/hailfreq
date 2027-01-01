"""Build a versioned Compose file from a matched release. Never start or publish services."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
BASES = {
    "postgres": "docker.io/library/postgres@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93",
    "livekit": "docker.io/livekit/livekit-server@sha256:d5156d09b1053fd51a11d4cb568031185813044ea6a93a19363705fa270b1b3c",
    "hailfreq-gateway": "docker.io/library/caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0",
}
FILES = (
    "init.py",
    "serve.py",
    "hail_links.py",
    "hail_roles.py",
    "hail_policy.py",
    "hail_layout.py",
    "hail_registration.py",
)


def require(valid, why="unexpected release configuration"):
    if not valid:
        raise ValueError(why)


def validate(version, revision, registry):
    require(
        re.fullmatch(
            r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?",
            version,
        )
        and len(version) <= 100,
        "expected a version, not a floating tag",
    )
    require(re.fullmatch("[a-f0-9]{40}", revision), "full source revision required")
    require(
        registry == "docker.io"
        or (
            re.fullmatch(r"127\.0\.0\.1:[1-9][0-9]{0,4}", registry)
            and int(registry.split(":")[1]) <= 65535
        ),
        "use Docker Hub or a loopback integration registry",
    )


def reference(meta, name, version, revision, registry, offline):
    validate(version, revision, registry)
    require(
        meta["Os"] == "linux" and meta["Architecture"] == "amd64", "linux/amd64 only"
    )
    require(re.fullmatch("sha256:[a-f0-9]{64}", meta["Id"]))
    cfg = meta["Config"]
    labels = cfg.get("Labels") or {}
    require(
        labels.get("org.opencontainers.image.revision") == revision,
        "different image revisions",
    )
    require(
        cfg["User"] == {"bridge": "991:991", "lk-auth": "node"}[name],
        "wrong service user",
    )
    if name == "bridge":
        require(
            labels.get("org.opencontainers.image.version") == version,
            "bridge version mismatch",
        )
    repo = f"{registry}/hailfreq/{name}"
    tag = f"{repo}:{version}"
    if offline:
        return tag
    digests = {
        d.split("@", 1)[1]
        for d in meta.get("RepoDigests") or []
        if d.startswith((repo + "@", repo.removeprefix("docker.io/") + "@"))
    }
    require(
        len(digests) == 1, "expected one registry digest for the selected repository"
    )
    digest = digests.pop()
    require(re.fullmatch("sha256:[a-f0-9]{64}", digest))
    return tag + "@" + digest


SCRATCH = "/tmp:rw,nosuid,nodev,noexec,size=128m,mode=1777"
BOOT_CAPS = ("CHOWN", "DAC_OVERRIDE", "FOWNER")


def render(refs, offline):
    model = yaml.safe_load((HERE / "compose.yaml").read_text())
    model.pop("x-synapse")
    model.pop("x-running")
    model.pop("x-health")
    s = model["services"]
    boot = s["bootstrap"]
    syn = s["synapse"]
    voice = s["livekit-auth"]
    require(
        boot["image"] == syn["image"] == "docker.io/matrixdotorg/synapse:v1.167.1",
        "reconcile Dockerfile and Synapse pin",
    )
    require(voice.pop("build") == "../livekit-auth")
    boot["image"] = syn["image"] = refs["bridge"]
    voice["image"] = refs["lk-auth"]
    boot["user"] = "0:0"  # Initial volume ownership only; no network, no daemon.
    boot["entrypoint"] = ["python", "-IB", "/opt/hail/init.py"]
    boot["healthcheck"] = {"disable": True}
    # Bootstrap must chown and chmod volume roots and re-read owner-only files.
    boot.update(cap_drop=["ALL"], cap_add=list(BOOT_CAPS), pids_limit=64)
    # Persistent state lives in /data. Temporary per-process config lives only in RAM.
    syn.update(read_only=True, cap_drop=["ALL"], tmpfs=[SCRATCH], pids_limit=256)
    for name in FILES:
        service = boot if name == "init.py" else syn
        dest = "/init.py" if name == "init.py" else "/opt/hail/" + name
        service["volumes"].remove(f"./{name}:{dest}:ro,Z")
    for k, image in BASES.items():
        s[k]["image"] = image
    # Keep gateway rules and initial SQL versioned too. Compose interpolates $ in content.
    # In particular PostgreSQL needs both dollars in the DO block, not one.
    model["configs"] = {}
    for k, source, dest in [
        ("postgres", "database.sql", "/docker-entrypoint-initdb.d/01-hailfreq.sql"),
        ("hailfreq-gateway", "gateway.caddy", "/etc/caddy/gateway.caddy"),
    ]:
        service = s[k]
        service["volumes"].remove(f"./{source}:{dest}:ro,Z")
        if not service["volumes"]:
            del service["volumes"]
        key = source.replace(".", "_")
        model["configs"][key] = {
            "content": (HERE / source).read_text().replace("$", "$$")
        }
        service["configs"] = [{"source": key, "target": dest, "mode": 0o444}]
    if offline:
        for k in ("bootstrap", "synapse", "livekit-auth"):
            s[k]["pull_policy"] = "never"
    return model


def verify_model(path, refs):
    env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR") if k in os.environ}
    env.update(
        HAILFREQ_DOMAIN="radio.hf.test",
        HAILFREQ_NETWORK="hf-test-proxy",
        HAILFREQ_BIND_IP="192.0.2.10",
        HAILFREQ_MEDIA_IP="192.0.2.11",
    )
    model = json.loads(
        subprocess.check_output(
            [
                "docker",
                "compose",
                "--env-file",
                os.devnull,
                "-f",
                str(path.resolve()),
                "config",
                "--format",
                "json",
            ],
            env=env,
            timeout=30,
        )
    )
    s = model["services"]
    require(set(s) == set(BASES) | {"bootstrap", "synapse", "livekit-auth"})
    require(
        s["bootstrap"]["image"] == s["synapse"]["image"] == refs["bridge"]
        and s["livekit-auth"]["image"] == refs["lk-auth"]
    )
    require(
        s["bootstrap"]["network_mode"] == "none"
        and s["bootstrap"]["read_only"]
        and s["bootstrap"]["user"] == "0:0"
        and s["synapse"]["user"] == "991:991"
    )
    for name in ("bootstrap", "synapse"):
        svc = s[name]
        require(
            svc.get("read_only")
            and svc.get("cap_drop") == ["ALL"]
            and svc.get("security_opt") == ["no-new-privileges:true"],
            "service isolation changed",
        )
    require(
        sorted(s["bootstrap"].get("cap_add", [])) == sorted(BOOT_CAPS)
        and s["bootstrap"].get("pids_limit") == 64,
        "bootstrap privilege changed",
    )
    require(
        not s["synapse"].get("cap_add")
        and s["synapse"].get("tmpfs") == [SCRATCH]
        and s["synapse"].get("pids_limit") == 256,
        "homeserver privilege changed",
    )
    require(
        model["networks"]["db"]["internal"] and model["networks"]["edge"]["external"]
    )
    require(
        set(model["volumes"])
        == {"database", "matrix", "pgsecret", "mediaconfig", "authkeys"}
    )
    for name, service in s.items():
        require(
            "build" not in service
            and not service.get("privileged")
            and not service.get("container_name")
        )
        require(
            all(
                v["type"] == "volume" and v["source"] in model["volumes"]
                for v in service.get("volumes", [])
            ),
            "unpackaged mount",
        )
        require(("edge" in service.get("networks", {})) == (name == "hailfreq-gateway"))
        require(bool(service.get("ports")) == (name == "livekit"))
        if name in BASES:
            require(service["image"] == BASES[name])
    require(s["livekit-auth"]["environment"]["HAILFREQ_REGISTRATION"] == "disabled")
    require(s["synapse"]["environment"]["HAILFREQ_REGISTRATION"] == "disabled")
    require(set(model["configs"]) == {"database_sql", "gateway_caddy"})
    for x in model["configs"].values():
        require("content" in x and "file" not in x)


def package(destination, version, revision, registry, offline):
    validate(version, revision, registry)
    require(
        not offline or (registry == "docker.io" and "-lab." in version),
        "offline tags must be marked -lab.",
    )
    require(not os.path.lexists(destination), "destination exists; never replace a kit")
    refs = {}
    ids = {}
    for name in ("bridge", "lk-auth"):
        tag = f"{registry}/hailfreq/{name}:{version}"
        if not offline:
            subprocess.run(
                ["docker", "pull", "--platform", "linux/amd64", tag],
                check=True,
                timeout=300,
            )
        (meta,) = json.loads(
            subprocess.check_output(["docker", "image", "inspect", tag], timeout=30)
        )
        refs[name] = reference(meta, name, version, revision, registry, offline)
        ids[name] = meta["Id"]
    model = render(refs, offline)
    filename = f"compose-{version}.yaml"
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".bridge-") as d:
        root = Path(d)
        path = root / filename
        path.write_text(yaml.safe_dump(model, sort_keys=False, width=256))
        verify_model(path, refs)
        (root / "example.env").write_text(
            f"COMPOSE_FILE={filename}\n" + (HERE / "example.env").read_text()
        )
        (root / "release.json").write_text(
            json.dumps(
                {
                    "version": version,
                    "source_revision": revision,
                    "platform": "linux/amd64",
                    "offline": offline,
                    "images": refs,
                    "local_ids": ids,
                    "base_images": BASES,
                },
                sort_keys=True,
                indent=2,
            )
            + "\n"
        )
        (root / "LICENSE").write_bytes((HERE.parents[1] / "LICENSE").read_bytes())
        (root / "SHA256SUMS").write_text(
            "".join(
                hashlib.sha256(p.read_bytes()).hexdigest() + "  " + p.name + "\n"
                for p in sorted(root.iterdir())
            )
        )
        root.rename(destination)
    print(
        "PASS: matched release descriptor",
        filename,
        "(offline lab)" if offline else "(pinned registry images)",
    )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--version", required=True)
    cli.add_argument("--revision", required=True)
    cli.add_argument("--registry", default="docker.io")
    cli.add_argument("--offline", action="store_true")
    cli.add_argument("--output", required=True, type=Path)
    args = cli.parse_args()
    try:
        package(args.output, args.version, args.revision, args.registry, args.offline)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as e:
        cli.error(str(e))
