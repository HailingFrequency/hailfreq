"""Validate bridge topology without starting or modifying containers."""

import json
import os
import subprocess
from pathlib import Path

env = dict(
    os.environ,
    HAILFREQ_DOMAIN="radio.hf.test",
    HAILFREQ_BIND_IP="127.0.0.1",
    HAILFREQ_MEDIA_IP="192.0.2.44",
    HAILFREQ_NETWORK="my-proxy",
    HAILFREQ_REGISTRATION="disabled",
)
model = json.loads(
    subprocess.check_output(
        ["docker", "compose", "-f", "compose.yaml", "config", "--format", "json"],
        env=env,
        cwd=Path(__file__).resolve().parent,
    )
)
services = model["services"]
for module in ("hail_policy", "hail_layout"):
    assert any(
        v["target"] == f"/opt/hail/{module}.py" and v["read_only"]
        for v in services["synapse"]["volumes"]
    )
assert services["livekit-auth"]["environment"]["HAILFREQ_REGISTRATION"] == "disabled"
assert (
    "/_hailfreq/voice-check"
    not in Path(__file__).with_name("gateway.caddy").read_text()
)
assert any(
    v["target"] == "/opt/hail/hail_roles.py" and v["read_only"]
    for v in services["synapse"]["volumes"]
)
assert any(
    v["target"] == "/opt/hail/hail_links.py" and v["read_only"]
    for v in services["synapse"]["volumes"]
)
assert any(
    v["target"] == "/opt/hail/hail_registration.py" and v["read_only"]
    for v in services["synapse"]["volumes"]
)
assert services["synapse"]["environment"]["HAILFREQ_REGISTRATION"] == "disabled"
assert (
    "/_hailfreq/registration" in Path(__file__).with_name("gateway.caddy").read_text()
)
assert model["networks"]["edge"]["external"]
assert model["networks"]["edge"]["name"] == "my-proxy"
assert model["networks"]["db"]["internal"]
assert {k for k, v in services.items() if "edge" in v.get("networks", {})} == {
    "hailfreq-gateway"
}
assert {k for k, v in services.items() if "db" in v.get("networks", {})} == {
    "synapse",
    "postgres",
}
assert {k for k, v in services.items() if v.get("ports")} == {"livekit"}
assert {
    (int(p["published"]), p["target"], p["protocol"], p["host_ip"])
    for p in services["livekit"]["ports"]
} == {(7882, 7882, "udp", "127.0.0.1"), (7881, 7881, "tcp", "127.0.0.1")}
assert all(
    s.get("network_mode") != "host"
    and not s.get("privileged")
    and not s.get("container_name")
    for s in services.values()
)
assert (
    services["livekit-auth"]["environment"]["LIVEKIT_API_URL"] == "http://livekit:7880"
)
assert (
    services["livekit-auth"]["environment"]["LIVEKIT_URL"]
    == "wss://radio.hf.test/livekit"
)
assert services["bootstrap"]["network_mode"] == "none"
assert services["postgres"]["environment"]["POSTGRES_USER"] != "synapse", (
    "app must not be the DB superuser"
)
assert not any(v["target"] == "/pgsecret" for v in services["synapse"]["volumes"])
print(
    "PASS: external edge only on gateway; database isolated; media ports only; private RoomService"
)
