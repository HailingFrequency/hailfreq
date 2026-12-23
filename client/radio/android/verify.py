"""Check a built APK against the intended IP and public PEM. Never print either."""

import os
import re
import ssl
import subprocess as sp
import sys
import zipfile
from pathlib import Path

if not __debug__:
    sys.exit("Verification requires assertions: remove -O and unset PYTHONOPTIMIZE")

ip, pem = sys.argv[1:]
sdk = Path(os.environ.get("ANDROID_HOME", Path.home() / "Android/Sdk"))
tools = sdk / "build-tools/34.0.0"
apk = Path(__file__).resolve().parent.parent / "build/android/HailingFrequency.apk"
assert apk.is_file(), "Missing HailingFrequency.apk"
sp.run([tools / "apksigner", "verify", "--verbose", apk], check=True)
sp.run([tools / "zipalign", "-c", "4", apk], check=True)
with zipfile.ZipFile(apk) as archive:
    assert sorted(archive.namelist()) == sorted(
        [
            "AndroidManifest.xml",
            "resources.arsc",
            "classes.dex",
            "assets/ip",
            "assets/desktop.der",
        ]
    )
    assert archive.read("assets/ip").decode() == ip
    assert archive.read("assets/desktop.der") == ssl.PEM_cert_to_DER_cert(
        Path(pem).read_text()
    )
    dex = archive.read("classes.dex")
    for token in (
        b"Lradio/Link;",
        b"Lradio/LinkService;",
        b"Lradio/MainActivity;",
        b"com.android.chrome",
        b"http://127.0.0.1:18787/phone",
        b"HTTPS",
    ):
        assert token in dex
info = sp.check_output([tools / "aapt", "dump", "badging", apk], text=True)
assert "launchable-activity: name='radio.MainActivity'" in info
assert "targetSdkVersion:'34'" in info
assert set(re.findall(r"uses-permission: name='android.permission.([^']+)'", info)) == {
    "INTERNET",
    "ACCESS_NETWORK_STATE",
    "CHANGE_NETWORK_STATE",
    "FOREGROUND_SERVICE",
    "FOREGROUND_SERVICE_CONNECTED_DEVICE",
}
manifest = sp.check_output(
    [tools / "aapt", "dump", "xmltree", apk, "AndroidManifest.xml"], text=True
)
service = manifest.split("E: service")[1]
assert "radio.LinkService" in service
assert re.search(r"android:exported.*=\(type 0x12\)0x0\b", service)
assert re.search(r"android:foregroundServiceType.*=\(type 0x11\)0x10\b", service)
# A stale Network captured at startup cannot bind new sockets after a Wi-Fi cycle.
assert b"bindCurrentWifi" in dex, "Missing per-connection Wi-Fi selection"
assert b"Check Wi-Fi, desktop and certificate" not in dex, "Ambiguous startup error"
assert b"No Wi-Fi route" in dex and b"Desktop timed out" in dex
assert b"Lradio/StartupTest;" not in dex, "Test code in Android helper"
print(
    "PASS: signature, alignment, exact public assets, DEX, launcher, permissions and private connectedDevice service"
)
