"""Opt-in signup module. Never patch the persistent Synapse configuration."""

import json
import os
import sys
import tempfile
from pathlib import Path

import yaml
from synapse.app.homeserver import main


def serve():
    config = Path("/data/homeserver.yaml")
    sys.argv[1:] = ["--config-path", str(config)]
    mode = os.environ.get("HAILFREQ_REGISTRATION", "disabled")
    active = Path("/data/hail_policy_enabled").exists()
    if mode == "approval" and not active:
        raise SystemExit(
            "Recreate the matching bootstrap service before enabling approval"
        )
    if mode == "disabled" and not active:
        return main()
    note = os.environ.get("HAILFREQ_REQUIRE_NOTE", "false")
    if mode not in ("disabled", "approval") or note not in ("true", "false"):
        raise SystemExit("Invalid registration settings")
    base = yaml.safe_load(config.read_text())
    if base.get("modules") or base.get("worker_app") or base.get("enable_registration"):
        raise SystemExit(
            "Approval requires the standalone bridge with closed signup and no other modules"
        )
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    settings = {
        "mode": "approval",
        "signup": mode == "approval",
        "voice_guard_file": "/data/hail_voice_guard",
        "days": int(os.environ.get("HAILFREQ_REQUEST_DAYS", "7")),
        "require_note": note == "true",
    }
    with tempfile.NamedTemporaryFile(mode="w", suffix=".yaml") as extra:
        json.dump(
            {
                "modules": [
                    {"module": "hail_registration.Registration", "config": settings}
                ]
            },
            extra,
        )
        extra.flush()
        sys.argv.extend(["--config-path", extra.name])
        return main()


if __name__ == "__main__":
    serve()
