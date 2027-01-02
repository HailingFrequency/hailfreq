"""Offline contract tests: no registry or running services required."""

import re
import tempfile
import unittest
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
MODULES = {
    "init.py",
    "serve.py",
    "hail_layout.py",
    "hail_roles.py",
    "hail_policy.py",
    "hail_registration.py",
    "hail_links.py",
}


class Release(unittest.TestCase):
    def test_context(self):
        self.assertTrue(
            (HERE / "Dockerfile").is_file(), "no versioned bridge Dockerfile"
        )
        rules = (HERE / ".dockerignore").read_text().splitlines()
        self.assertEqual(rules[0], "**")
        self.assertEqual(
            set(rules[1:]),
            {"!" + n for n in MODULES | {"requirements.lock", "builder.lock"}},
        )
        source = (HERE / "Dockerfile").read_text()
        self.assertIn("FROM docker.io/library/python@sha256:", source)
        self.assertNotIn("FROM docker.io/matrixdotorg/synapse", source)
        self.assertIn("--require-hashes", source)
        self.assertIn("--no-build-isolation", source)
        self.assertIn("--network=none", source)
        self.assertIn("USER 991:991", source)
        self.assertNotIn("COPY .", source)

    def test_lock(self):
        for file in ("requirements.lock", "builder.lock"):
            self.assertTrue((HERE / file).is_file())
            rows = [
                line
                for line in (HERE / file).read_text().splitlines()
                if line and not line.startswith("#")
            ]
            names = set()
            for line in rows:
                self.assertRegex(
                    line,
                    r"^[a-zA-Z0-9._-]+==[A-Za-z0-9._+-]+ --hash=sha256:[a-f0-9]{64}$",
                )
                name = re.sub(r"[-_.]+", "-", line.split("==")[0]).lower()
                self.assertNotIn(name, names)
                names.add(name)
            if file == "requirements.lock":
                self.assertTrue({"matrix-synapse", "psycopg2", "pyyaml"} <= names)
                self.assertFalse({"psycopg2-binary", "pip", "wheel", "lxml"} & names)
                self.assertTrue(
                    any(r.startswith("matrix-synapse==1.167.1 ") for r in rows)
                )

    def test_least_privilege(self):
        from package_release import render, verify_model

        refs = {
            k: "docker.io/hailfreq/" + k + ":1.2.3@sha256:" + "c" * 64
            for k in ("bridge", "lk-auth")
        }
        model = render(refs, False)
        s = model["services"]
        syn = s["synapse"]
        boot = s["bootstrap"]
        self.assertTrue(syn.get("read_only"))
        self.assertEqual(syn["cap_drop"], ["ALL"])
        self.assertFalse(syn.get("cap_add"))
        self.assertEqual(boot["cap_drop"], ["ALL"])
        self.assertEqual(set(boot["cap_add"]), {"FOWNER", "CHOWN", "DAC_OVERRIDE"})
        self.assertIn("noexec", syn["tmpfs"][0])
        self.assertIn("nosuid", syn["tmpfs"][0])
        self.assertIn("nodev", syn["tmpfs"][0])
        self.assertIn("size=", syn["tmpfs"][0])
        for svc, field, bad in [
            (syn, "read_only", False),
            (syn, "cap_add", ["SYS_ADMIN"]),
            (syn, "tmpfs", ["/tmp"]),
            (boot, "security_opt", []),
            (syn, "security_opt", []),
            (boot, "pids_limit", 256),
            (syn, "pids_limit", 512),
            (boot, "cap_drop", []),
            (boot, "cap_add", ["ALL"]),
        ]:
            with tempfile.TemporaryDirectory() as d:
                f = Path(d) / "compose.yaml"
                saved = svc.get(field)
                svc[field] = bad
                f.write_text(yaml.safe_dump(model))
                with self.assertRaises(ValueError):
                    verify_model(f, refs)
                if saved is None:
                    del svc[field]
                else:
                    svc[field] = saved

    def test_versioned_pair(self):
        from package_release import render, verify_model

        version = "1.2.3-rc.1"
        refs = {
            "bridge": "docker.io/hailfreq/bridge:" + version + "@sha256:" + "a" * 64,
            "lk-auth": "docker.io/hailfreq/lk-auth:" + version + "@sha256:" + "b" * 64,
        }
        model = render(refs, False)
        services = model["services"]
        for k, ref in [
            ("bootstrap", refs["bridge"]),
            ("synapse", refs["bridge"]),
            ("livekit-auth", refs["lk-auth"]),
        ]:
            self.assertEqual(services[k]["image"], ref)
        self.assertEqual(services["bootstrap"]["user"], "0:0")
        self.assertEqual(services["synapse"]["user"], "991:991")
        self.assertEqual(services["bootstrap"]["network_mode"], "none")
        self.assertNotIn("build", services["livekit-auth"])
        for k in services:
            self.assertNotIn("build", services[k])
            self.assertNotIn("latest", services[k]["image"])
            self.assertIn("@sha256:", services[k]["image"])
            self.assertFalse(
                any(v.startswith("./") for v in services[k].get("volumes", []))
            )
        self.assertEqual(
            set(model["volumes"]),
            {"matrix", "authkeys", "database", "pgsecret", "mediaconfig"},
        )
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "compose.yaml"
            f.write_text(yaml.safe_dump(model, sort_keys=False))
            verify_model(f, refs)
            services["synapse"]["volumes"].append("./bad:/opt/hail:ro")
            f.write_text(yaml.safe_dump(model))
            with self.assertRaises(ValueError):
                verify_model(f, refs)

    def test_validation(self):
        from package_release import reference, validate

        for version in (
            "latest",
            "",
            "1",
            "1.2",
            "1.2.3:latest",
            "../a",
            "v01.2.3",
            "1.2.3@sha256:foo",
            "1.2.3\n",
        ):
            with self.subTest(version=version), self.assertRaises(ValueError):
                validate(version, "a" * 40, "docker.io")
        for repo in (
            "http://docker.io",
            "..",
            "127.0.0.1:99999",
            "evil.invalid",
            "docker.io/test",
        ):
            with self.assertRaises(ValueError):
                validate("1.2.3", "a" * 40, repo)
        meta = {
            "Id": "sha256:" + "c" * 64,
            "Config": {
                "User": "991:991",
                "Labels": {
                    "org.opencontainers.image.revision": "a" * 40,
                    "org.opencontainers.image.version": "1.2.3",
                },
            },
            "Os": "linux",
            "Architecture": "amd64",
            "RepoDigests": ["hailfreq/bridge@sha256:" + "b" * 64],
        }
        self.assertEqual(
            reference(meta, "bridge", "1.2.3", "a" * 40, "docker.io", False),
            "docker.io/hailfreq/bridge:1.2.3@sha256:" + "b" * 64,
        )
        for field, bad in [
            ("Architecture", "arm64"),
            ("RepoDigests", []),
            ("Os", "windows"),
            ("Config", {"User": "0", "Labels": {}}),
        ]:
            with self.assertRaises(ValueError):
                reference(
                    {**meta, field: bad},
                    "bridge",
                    "1.2.3",
                    "a" * 40,
                    "docker.io",
                    False,
                )
        with self.assertRaises(ValueError):
            reference(meta, "bridge", "1.2.3", "b" * 40, "docker.io", False)


if __name__ == "__main__":
    unittest.main()
