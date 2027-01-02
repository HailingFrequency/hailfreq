"""Build once, verify both OCI layouts, and promote only the verified manifests."""

import argparse
import hashlib
import json
import os
import re
import subprocess as sp
import sys
import tempfile
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

from package_release import package, require, validate

ROOT = Path(__file__).resolve().parents[2]
IMAGES = {
    "bridge": ("bridge", "python-pkg", "matrix-synapse"),
    "lk-auth": ("livekit-auth", "node-pkg", "livekit-server-sdk"),
}


def version_check(value):
    number = r"(?:0|[1-9][0-9]*)"
    require(
        len(value) <= 80
        and re.fullmatch(
            rf"{number}\.{number}\.{number}(?:-(?:alpha|beta|rc)\.{number})?", value
        ),
        "expected X.Y.Z or X.Y.Z-{alpha,beta,rc}.N",
    )


def fresh(stamp):
    age = datetime.now(timezone.utc) - datetime.fromisoformat(stamp)
    require(
        -timedelta(minutes=5) <= age <= timedelta(hours=72),
        "stale or future Trivy database",
    )


def gate(name, config, layers, report):
    meta = report["Metadata"]
    require(
        meta["ImageID"] == config and meta["DiffIDs"] == layers,
        "scanner image mismatch",
    )
    require(
        meta["OS"]["Family"] == "alpine" and not meta["OS"].get("EOSL"),
        "missing or unsupported OS",
    )
    rows = report["Results"]
    _, kind, marker = IMAGES[name]
    for typ, key in [("alpine", "musl"), (kind, marker)]:
        require(
            any(
                row.get("Type") == typ
                and any(p["Name"] == key for p in row.get("Packages", []))
                for row in rows
            ),
            "missing scan coverage: " + typ,
        )
    counts = Counter(
        v["Severity"] for row in rows for v in row.get("Vulnerabilities", [])
    )
    require(
        set(counts) <= {"MEDIUM", "LOW", "UNKNOWN"}, f"{name} blocked: {dict(counts)}"
    )
    return dict(counts)


def capture(*cmd):
    return sp.check_output(cmd, cwd=ROOT, timeout=300)


def run(*cmd):
    sp.run(cmd, cwd=ROOT, timeout=1200, check=True)


def check_source(revision):
    # The local lab may identify a staged tree. Actions must use the exact checkout commit.
    tree = capture("git", "write-tree").decode().strip()
    require(
        capture("git", "rev-parse", revision + "^{tree}").decode().strip() == tree,
        "source mismatch",
    )
    if os.environ.get("GITHUB_ACTIONS"):
        require(
            revision
            == os.environ["GITHUB_SHA"]
            == capture("git", "rev-parse", "HEAD").decode().strip(),
            "wrong workflow revision",
        )
    run("git", "diff", "--exit-code", "--quiet")


def build(pair, version, revision):
    pair.mkdir()
    with tempfile.TemporaryDirectory() as td:
        # Do not let ignored or untracked host files enter the contexts.
        run("git", "checkout-index", "--all", "--prefix=" + td + "/")
        for name, (folder, _, _) in IMAGES.items():
            args = [
                "docker",
                "buildx",
                "build",
                "--platform",
                "linux/amd64",
                "--provenance=false",
                "--sbom=false",
                "--output",
                f"type=oci,dest={pair / name},tar=false",
                "--label",
                "org.opencontainers.image.source=https://github.com/HailingFrequency/hailfreq",
                "--label",
                "org.opencontainers.image.revision=" + revision,
                "--label",
                "org.opencontainers.image.version=" + version,
            ]
            if name == "bridge":
                args += [
                    "--build-arg",
                    "VERSION=" + version,
                    "--build-arg",
                    "REVISION=" + revision,
                ]
            run(*args, Path(td) / "server" / folder)


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def inspect_image(pair, name, version, revision):
    layout = pair / name
    raw = capture("skopeo", "inspect", "--raw", "oci:" + str(layout))
    manifest = json.loads(raw)
    require(
        manifest["mediaType"] == "application/vnd.oci.image.manifest.v1+json",
        "expected one platform manifest",
    )
    config = manifest["config"]["digest"]
    config_bytes = capture(
        "skopeo", "inspect", "--config", "--raw", "oci:" + str(layout)
    )
    require(digest(config_bytes) == config, "config does not match manifest")
    meta = json.loads(config_bytes)
    require(
        (meta["os"], meta["architecture"]) == ("linux", "amd64"), "unexpected platform"
    )
    labels = meta["config"]["Labels"]
    for key, expected in [("revision", revision), ("version", version)]:
        require(
            labels["org.opencontainers.image." + key] == expected, "unexpected " + key
        )
    require(
        meta["config"]["User"] == {"bridge": "991:991", "lk-auth": "node"}[name],
        "wrong user",
    )
    layers = meta["rootfs"]["diff_ids"]
    require(layers and len(layers) == len(manifest["layers"]), "bad layers")
    return {"manifest": digest(raw), "config": config, "layers": layers}


REGISTRY = (
    "registry@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373"
)


def scan(pair, version, revision):
    # Use one fresh database and clean scanner state for both final images.
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        command = [
            "trivy",
            "image",
            "--no-progress",
            "--timeout",
            "10m",
            "--cache-dir",
            directory / "cache",
        ]

        def trivy(*args):
            env = {
                k: v
                for k, v in os.environ.items()
                if k in ("PATH", "HOME", "TMPDIR", "LANG")
            }
            sp.run([*command, *args], env=env, cwd=directory, timeout=660, check=True)

        trivy("--download-db-only")
        stamp = json.loads((directory / "cache/db/metadata.json").read_bytes())[
            "UpdatedAt"
        ]
        fresh(stamp)
        images = {}
        for name in IMAGES:
            info = inspect_image(pair, name, version, revision)
            flags = [
                "--input",
                pair / name,
                "--skip-db-update",
                "--scanners",
                "vuln",
                "--ignorefile",
                os.devnull,
            ]
            result = directory / "report.json"
            trivy(*flags, "--format", "json", "--list-all-pkgs", "--output", result)
            report = json.loads(result.read_bytes())
            result.unlink()
            counts = gate(name, info["config"], info["layers"], report)
            alerts = [
                {
                    k: v.get(k)
                    for k in (
                        "VulnerabilityID",
                        "Severity",
                        "PkgName",
                        "InstalledVersion",
                        "FixedVersion",
                    )
                }
                for r in report["Results"]
                for v in r.get("Vulnerabilities", [])
            ]
            trivy(
                *flags, "--format", "cyclonedx", "--output", pair / (name + ".cdx.json")
            )
            require(
                json.loads((pair / (name + ".cdx.json")).read_bytes())["components"],
                "empty SBOM",
            )
            images[name] = dict(info, findings=counts, alerts=alerts)
            print(
                "PASS:", name, info["manifest"], "Trivy DB", stamp, counts, flush=True
            )
        return {
            "images": images,
            "database": stamp,
            "version": version,
            "revision": revision,
        }


def remote(tag, local, allow_missing=False):
    flags = ["--tls-verify=false"] if local else []
    result = sp.run(
        ["skopeo", "inspect", "--raw", *flags, "docker://" + tag],
        capture_output=True,
        check=False,
        timeout=120,
    )
    if result.returncode:
        if allow_missing and b"manifest unknown" in result.stderr.lower():
            return None
        raise ValueError("cannot verify registry tag: " + tag)
    return digest(result.stdout)


def distribute(pair, record, output, registry):
    version, revision = record["version"], record["revision"]
    validate(version, revision, registry)
    local = registry != "docker.io"
    destinations = {}
    # Preflight every tag before the first copy. Never guess that an error means absent.
    for name in IMAGES:
        tag = f"{registry}/hailfreq/{name}:{version}"
        destinations[tag] = name
        if not local:
            destinations[f"ghcr.io/hailingfrequency/{IMAGES[name][0]}:{version}"] = name
    for tag, name in destinations.items():
        require(
            remote(tag, local, True) in (None, record["images"][name]["manifest"]),
            "version collision: " + tag,
        )
    for tag, name in destinations.items():
        expected = record["images"][name]["manifest"]
        current = remote(tag, local, True)
        if current is None:
            flags = ["--dest-tls-verify=false"] if local else []
            run(
                "skopeo",
                "copy",
                "--preserve-digests",
                *flags,
                "oci:" + str(pair / name),
                "docker://" + tag,
            )
        else:
            require(current == expected, "version changed during promotion")
    for tag, name in destinations.items():
        require(
            remote(tag, local) == record["images"][name]["manifest"],
            "registry readback mismatch: " + tag,
        )
    package(output, version, revision, registry, False)
    result = json.loads((output / "release.json").read_bytes())
    for name in IMAGES:
        expected = record["images"][name]["manifest"]
        require(
            result["images"][name]
            == f"{registry}/hailfreq/{name}:{version}@{expected}",
            "descriptor mismatch",
        )
    return result


def smoke(pair, record, rehearsal=None):
    version = record["version"]
    cid = (
        capture(
            "docker",
            "run",
            "--detach",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--read-only",
            "--tmpfs",
            "/var/lib/registry:rw,noexec,nosuid,size=1024m",
            "--log-driver",
            "none",
            "-p",
            "127.0.0.1::5000",
            REGISTRY,
        )
        .decode()
        .strip()
    )
    tags = []
    try:
        host = capture("docker", "port", cid, "5000/tcp").decode().strip()
        require(
            re.fullmatch(r"127[.]0[.]0[.]1:[1-9][0-9]{0,4}", host), "registry not local"
        )
        for name in IMAGES:
            tag = f"{host}/hailfreq/{name}:{version}"
            require(
                not capture("docker", "image", "ls", "-q", tag),
                "refuse to overwrite local tag",
            )
            tags.append(tag)
        with tempfile.TemporaryDirectory() as td:
            target = rehearsal or Path(td) / "kit"
            kit = distribute(pair, record, target, host)
            ids = kit["local_ids"]
            run(sys.executable, "-B", "server/bridge/test_runtime.py", ids["bridge"])
            run("bash", "scripts/security/test-runtime.sh", ids["lk-auth"])
            if rehearsal:
                finalize(pair, target, version, record["revision"])
                print(
                    "PASS: simulated handoff only; loopback references expire on cleanup"
                )
    finally:
        run("docker", "rm", "-fv", cid)
        for tag in tags:
            if capture("docker", "image", "ls", "-q", tag):
                run("docker", "image", "rm", tag)


def verify(pair, version, revision):
    require(not (pair / "verified.json").exists(), "fresh output directory required")
    record = scan(pair, version, revision)
    smoke(pair, record)
    (pair / "verified.json").write_text(
        json.dumps(record, sort_keys=True, indent=2) + "\n"
    )
    print("PASS: both final manifests scanned, pulled, packaged and runtime-tested")


def verified(pair, version, revision):
    record = json.loads((pair / "verified.json").read_bytes())
    require(
        record["version"] == version and record["revision"] == revision,
        "wrong candidate",
    )
    fresh(record["database"])
    require(set(record["images"]) == set(IMAGES), "missing image")
    for name in IMAGES:
        row = record["images"][name]
        for key, value in inspect_image(pair, name, version, revision).items():
            require(row[key] == value, "candidate changed")
        require(
            set(row["findings"]) <= {"MEDIUM", "LOW", "UNKNOWN"}, "blocked severity"
        )
        require(
            Counter(x["Severity"] for x in row["alerts"]) == row["findings"],
            "wrong finding counts",
        )
        require(
            json.loads((pair / (name + ".cdx.json")).read_bytes())["components"],
            "missing SBOM",
        )
    return record


def publish_allowed(env):
    expected = {
        "GITHUB_ACTIONS": "true",
        "GITHUB_EVENT_NAME": "workflow_dispatch",
        "GITHUB_REF": "refs/heads/master",
        "GITHUB_REPOSITORY": "HailingFrequency/hailfreq",
        "PUBLISH": "true",
    }
    require(
        all(env.get(key) == value for key, value in expected.items()),
        "explicit master dispatch required",
    )


def promote(pair, version, revision):
    publish_allowed(os.environ)
    record = verified(pair, version, revision)
    out = pair.parent / "kit"
    require(not out.exists(), "kit already exists")
    distribute(pair, record, out, "docker.io")
    finalize(pair, out, version, revision)


def finalize(pair, out, version, revision):
    for filename in ("verified.json", "bridge.cdx.json", "lk-auth.cdx.json"):
        (out / filename).write_bytes((pair / filename).read_bytes())
    (out / "RELEASE.md").write_bytes((ROOT / "server/bridge/RELEASE.md").read_bytes())
    run(
        "git",
        "archive",
        "--format=tar.gz",
        "--prefix=hailfreq-" + version + "/",
        "-o",
        out / "server-source.tar.gz",
        revision,
    )
    (out / "SHA256SUMS").write_text(
        "".join(
            hashlib.sha256(p.read_bytes()).hexdigest() + "  " + p.name + "\n"
            for p in sorted(out.iterdir())
            if p.name != "SHA256SUMS"
        )
    )


def main():
    if not __debug__:
        raise SystemExit("optimized interpreter forbidden")
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument(
        "mode", choices=["build", "verify", "check", "rehearse", "promote"]
    )
    cli.add_argument("directory", type=Path)
    cli.add_argument("version")
    cli.add_argument("revision")
    args = cli.parse_args()
    os.umask(0o077)
    version_check(args.version)
    validate(args.version, args.revision, "docker.io")
    check_source(args.revision)
    params = (args.directory.resolve(), args.version, args.revision)
    if args.mode == "build":
        build(*params)
    elif args.mode == "verify":
        verify(*params)
    elif args.mode == "check":
        verified(*params)
    elif args.mode == "rehearse":
        smoke(params[0], verified(*params), params[0].parent / "lab-kit")
    else:
        promote(*params)


if __name__ == "__main__":
    main()
