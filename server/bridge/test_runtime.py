"""Check a trusted locally built bridge image ID without network or host mounts."""

import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
# No dependency on host Python packages. Sample the actual runtime after imports.
PROBE = r"""
import hashlib, importlib.metadata as md, importlib.util as util, io, json, os, shutil, sys
from pathlib import Path
from PIL import Image
import psycopg2, synapse
from synapse.app.homeserver import main
from synapse._scripts.register_new_matrix_user import request_registration
sys.path.insert(0, '/opt/hail')
import hail_registration, hail_layout, hail_roles, hail_links, hail_policy
if not __debug__:sys.exit(2)
assert os.getuid() == os.getgid() == 991 and synapse.__version__ == '1.167.1'
assert os.statvfs('/').f_flag & os.ST_RDONLY and os.statvfs('/tmp').f_flag & os.ST_NOEXEC
status=dict(line.split(':',1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
assert int(status['NoNewPrivs'])==1 and all(int(status[f],16)==0 for f in ('CapBnd','CapEff'))
assert shutil.which('register_new_matrix_user')
assert not any(shutil.which(x) for x in ('pip','pip3','gcc','g++','make','cargo','pg_config','gosu','curl'))
assert not any(util.find_spec(x) for x in ('pip','ensurepip','lxml'))
assert not any(next(Path(p).rglob('libxml2*.so*'),None) for p in ('/lib','/usr','/opt'))
libs={line.split()[-1] for line in Path('/proc/self/maps').read_text().splitlines() if 'libpq.so' in line}
assert libs and all(p.startswith('/usr/lib/libpq.so') for p in libs)
mem=io.BytesIO();Image.new('RGB',(6,4)).save(mem,format='JPEG');Image.open(mem).load()
print(json.dumps({'packages':[(p.name,p.version) for p in md.distributions()],
 'files':{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in Path('/opt/hail').iterdir()}}))
"""


def canonical(s):
    return re.sub("[-_.]+", "-", s).lower()


def main():
    if (
        not __debug__
        or len(sys.argv) != 2
        or not re.fullmatch("sha256:[0-9a-f]{64}", sys.argv[1])
    ):
        raise SystemExit("Use normal Python and one immutable local image ID")
    from package_release import FILES

    want = {n: hashlib.sha256((HERE / n).read_bytes()).hexdigest() for n in FILES}
    locked = {}
    for row in (HERE / "requirements.lock").read_text().splitlines():
        if not row or row.startswith("#"):
            continue
        name, version = row.split()[0].split("==")
        if canonical(name) in locked:
            raise SystemExit("Duplicate runtime dependency")
        locked[canonical(name)] = version
    image = sys.argv[1]
    raw = subprocess.check_output(
        [
            "docker",
            "run",
            "--rm",
            "--pull",
            "never",
            "--network",
            "none",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--read-only",
            "--pids-limit",
            "256",
            "--tmpfs",
            "/tmp:rw,nosuid,nodev,noexec,size=128m,mode=1777",
            "--entrypoint",
            "python",
            image,
            "-IBc",
            PROBE,
        ],
        timeout=90,
    )
    report = json.loads(raw)
    packages = {canonical(k): v for k, v in report["packages"]}
    if (
        len(packages) != len(report["packages"])
        or packages != locked
        or report["files"] != want
    ):
        raise SystemExit("Unexpected package inventory or bridge payload")
    print(
        f"PASS: {len(packages)} locked distributions, {len(want)} runtime files, restricted UID 991, native libpq, admin CLI import and JPEG codec"
    )


if __name__ == "__main__":
    main()
