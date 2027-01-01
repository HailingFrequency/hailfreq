#!/usr/bin/env bash
# Run from the repository root on Linux with Node 22, Python 3.12 and requirements.txt.
set -euo pipefail
umask 077
ulimit -c 0
work=$(mktemp -d)
phase='livekit-auth installation'
cleanup() {
    if (( $? != 0 )); then
        printf 'FAIL: %s (test output withheld)\n' "$phase" >&2
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Keep local credentials, service settings and Python optimization out of tests.
# Even failed assertions can contain generated credentials. Report only counts.
run() {
    env -i PATH="$PATH" HOME="$work" TMPDIR="$work" LANG=C.UTF-8 "$@" >"$work/log" 2>&1
}

# npm ci and the TypeScript build must not alter the checkout.
mkdir "$work/auth"
cp -R server/livekit-auth/{package.json,package-lock.json,tsconfig.json,src,test} "$work/auth/"
(cd "$work/auth" && run npm ci --ignore-scripts --no-audit --no-fund)
phase='livekit-auth tests'
(cd "$work/auth" && run npm test)
# Node 22 emits TAP to a file. Require the full suite and every test passing.
count=$(awk '/^# tests [0-9]+$/ {print $3}' "$work/log")
[[ $count =~ ^[1-9][0-9]*$ && $count -ge 36 ]]
grep -Fxq "# pass $count" "$work/log"
printf 'PASS: livekit-auth (%s tests)\n' "$count"

unit() {
    phase=$1
    local total
    (cd "$2" && run python -B -m unittest "$3")
    total=$(awk '/^Ran [0-9]+ tests in / {print $2}' "$work/log")
    [[ $total =~ ^[1-9][0-9]*$ && $total -ge 5 ]]
    # unittest appends a parenthesized summary to OK for skips/expected failures.
    grep -Fxq OK "$work/log"
    printf 'PASS: %s (%s tests)\n' "$phase" "$total"
}
# Compose renders configuration only; LAN relay tests use Unix sockets.
unit bridge server/bridge test_prepare_instance.py
unit release server/bridge test_release.py
unit pipeline server/bridge test_pipeline.py
unit LAN client radio/test_lan.py

# harness.py restricts each disposable Synapse to loopback and blocks egress
# with libseccomp. Do not substitute a deployed server or disable assertions.
phase='registration'
run python -I -B client/radio/matrix/registration.py
count=$(grep -c '^PASS: ' "$work/log")
[[ $count -ge 5 ]]
printf 'PASS: registration (%s checkpoints)\n' "$count"
printf 'PASS: all mandatory local regressions, no skips\n'
