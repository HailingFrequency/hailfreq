#!/usr/bin/env bash
# Check a trusted, locally built authorizer by its immutable image ID only.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
image=${1:?Supply the local LiveKit authorizer image ID}
[[ $image =~ ^sha256:[[:xdigit:]]{64}$ ]] || exit 2
run=(docker run --rm --pull=never --network none --read-only --cap-drop ALL
     --security-opt no-new-privileges --pids-limit 128 --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m)
"${run[@]}" --entrypoint sh "$image" -ec '
  test "$(id -u)" = 1000 && test "$(id -g)" = 1000 || exit 1
  for tool in npm npx yarn corepack tsc; do
    if command -v "$tool" >/dev/null; then echo "Unexpected runtime tool: $tool" >&2; exit 1; fi
  done
  test ! -e /usr/local/lib/node_modules/npm
  test ! -e /app/node_modules/typescript
  test -r /etc/ssl/certs/ca-certificates.crt
  test -r /app/package.json
  test -r /app/dist/index.js
  command -v wget >/dev/null
  node --version
'
# Transfer only tracked test fixtures, not a developer directory or secrets.
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
git archive --format=tar "$(git write-tree):server/livekit-auth/test" >"$work/tests.tar"
"${run[@]}" -i --tmpfs /app/test:rw,nosuid,nodev,noexec,uid=1000,gid=1000,size=8m \
  --entrypoint sh "$image" -ec 'tar -xf - -C /app/test; node --test --test-reporter=tap test/*.test.mjs' \
  <"$work/tests.tar" >"$work/tap" 2>&1 || { echo 'Runtime authorization tests failed' >&2; exit 1; }
count=$(awk '/^# tests [0-9]+$/ {print $3}' "$work/tap")
[[ $count =~ ^[1-9][0-9]*$ && $count -ge 36 ]]
grep -Fxq "# pass $count" "$work/tap"
printf 'PASS: %s authorization tests inside the final image\n' "$count"
