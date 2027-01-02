"""Offline negative controls for the server release gate."""

import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path


class PairGate(unittest.TestCase):
    def test_scan(self):
        self.assertTrue(
            Path(__file__).with_name("pipeline.py").is_file(), "no paired scan gate"
        )
        from pipeline import gate

        for image, kind, package in [
            ("bridge", "python-pkg", "matrix-synapse"),
            ("lk-auth", "node-pkg", "livekit-server-sdk"),
        ]:
            config = "sha256:" + "1" * 64
            layers = ["sha256:" + "2" * 64]
            meta = {"ImageID": config, "DiffIDs": layers, "OS": {"Family": "alpine"}}
            os_result = {"Type": "alpine", "Packages": [{"Name": "musl"}]}
            app = {"Type": kind, "Packages": [{"Name": package}]}

            def check(results, image=image, config=config, layers=layers, meta=meta):
                return gate(
                    image, config, layers, {"Metadata": meta, "Results": results}
                )

            for results in (
                [],
                [os_result],
                [app],
                [os_result, dict(app, Packages=[])],
            ):
                with self.assertRaises(ValueError):
                    check(results)
            for severity in ("HIGH", "CRITICAL"):
                for i in (0, 1):
                    rows = [os_result.copy(), app.copy()]
                    rows[i]["Vulnerabilities"] = [{"Severity": severity}]
                    with self.assertRaises(ValueError):
                        check(rows)
            self.assertEqual(
                check([os_result, dict(app, Vulnerabilities=[{"Severity": "MEDIUM"}])]),
                {"MEDIUM": 1},
            )
            for k, v in [
                ("ImageID", "wrong"),
                ("DiffIDs", []),
                ("OS", {"Family": "alpine", "EOSL": True}),
            ]:
                with self.assertRaises(ValueError):
                    gate(
                        image,
                        config,
                        layers,
                        {"Metadata": dict(meta, **{k: v}), "Results": [os_result, app]},
                    )

    def test_outside_actions(self):
        from pipeline import publish_allowed

        ctx = {
            "GITHUB_ACTIONS": "true",
            "GITHUB_EVENT_NAME": "workflow_dispatch",
            "GITHUB_REF": "refs/heads/master",
            "GITHUB_REPOSITORY": "HailingFrequency/hailfreq",
            "PUBLISH": "true",
        }
        publish_allowed(ctx)
        for key in ctx:
            with self.assertRaises(ValueError):
                publish_allowed({**ctx, key: "no"})

    def test_reject_unverified(self):
        from tempfile import TemporaryDirectory

        from pipeline import verified

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaises(FileNotFoundError):
                verified(root, "1.2.3", "a" * 40)
            (root / "verified.json").write_text('{"version":"1.2.2","revision":"abc"}')
            with self.assertRaises(ValueError):
                verified(root, "1.2.3", "a" * 40)

    def test_db(self):
        from pipeline import fresh

        now = datetime.now(timezone.utc)
        fresh(now.isoformat())
        for delta in (-73, 1):
            with self.assertRaises(ValueError):
                fresh((now + timedelta(hours=delta)).isoformat())

    def test_release_versions(self):
        from pipeline import version_check

        for v in ["0.1.0", "0.4.0-alpha.3", "1.2.3-beta.1", "1.2.3-rc.0"]:
            version_check(v)
        for v in [
            "latest",
            "1.2",
            "1.2.3-rc.01",
            "kit-v1.0.0",
            "0.0.0-lab.abc",
            "v1.0.0",
            "1.2.3\n",
            "1.2.3/other",
            "1.2.3+debug",
        ]:
            with self.assertRaises(ValueError):
                version_check(v)


if __name__ == "__main__":
    unittest.main()
