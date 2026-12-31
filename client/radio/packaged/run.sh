#!/usr/bin/env bash
# Build a pinned client tree, never untracked renderer code. See README.md for prerequisites.
set -euo pipefail
umask 077
ulimit -c 0
here=$(cd "$(dirname "$0")" && pwd)
if (( $# > 2 )) || [[ $# == 2 && $2 != --login && $2 != --radio ]] || [[ ${1:-} == --* ]]; then
  printf 'Usage: bash %s [revision [--login|--radio]]\n' "$0" >&2
  exit 2
fi
repo=$(git -C "$here" rev-parse --show-toplevel)
rev=$(git -C "$repo" rev-parse --verify --end-of-options "${1:-HEAD}^{tree}")
[[ $(uname -sm) == 'Linux x86_64' ]]
for tool in bwrap busctl kwin_wayland node npm unzip dbus-run-session dbus-uuidgen gnome-keyring-daemon; do command -v "$tool" >/dev/null; done
work=$(mktemp -d "${TMPDIR:-$HOME/.cache}/hailfreq-packaged.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
printf 'Testing %s\n' "$rev"
git -C "$repo" archive "$rev" client server/bridge/hail_registration.py server/bridge/hail_links.py server/bridge/hail_roles.py server/bridge/hail_layout.py server/bridge/hail_policy.py | tar -xC "$work"
cmp "$repo/client/package-lock.json" "$work/client/package-lock.json"
[[ -d $repo/client/node_modules && ! -L $repo/client/node_modules ]]
cp -a --reflink=auto "$repo/client/node_modules" "$work/client/"
cp "$work/client/radio/packaged/smoke.mjs" "$work/"
mkdir "$work/home"
cd "$work/client"

# Only the build step may fetch the locked Electron release. Do not rely on
# node_modules/electron/dist: npm installs with scripts disabled lack it.
version=$(node -p 'require("./package-lock.json").packages["node_modules/electron"].version')
zip="electron-v$version-linux-x64.zip"
if [[ -n ${ELECTRON_ZIP:-} ]]; then
  cp --reflink=auto "$ELECTRON_ZIP" "$work/$zip"
else
  curl -q -fsSL --max-time 120 --proto '=https' -o "$work/$zip" \
    "https://github.com/electron/electron/releases/download/v$version/$zip"
fi
checksum=$(node -p 'require("./node_modules/electron/checksums.json")[process.argv[1]]' "$zip")
printf '%s  %s\n' "$checksum" "$work/$zip" | sha256sum -c -
unzip -q "$work/$zip" -d "$work/electron"
clean=(env -i PATH="$PATH" HOME="$work/home" TMPDIR="$work/home" npm_config_offline=true npm_config_update_notifier=false)
"${clean[@]}" npm run build
# Match the offline Linux release path. Active-win uses JS on Linux and its
# transitive legacy node-gyp cannot consume the streamless tar 8 API.
chmod +x node_modules/node-global-key-listener/bin/X11KeyServer
"${clean[@]}" node_modules/.bin/electron-builder --linux dir --publish never --config.npmRebuild=false \
  --config.electronDist="$work/electron"
node --input-type=commonjs <<'NODE'
const assert = require('node:assert/strict');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
getCurrentFuseWire('release/linux-unpacked/hailfreq-client').then(wire => {
  for (const [key, expected] of Object.entries({
    RunAsNode: '0', EnableNodeOptionsEnvironmentVariable: '0', EnableNodeCliInspectArguments: '0',
    EnableCookieEncryption: '1', OnlyLoadAppFromAsar: '1',
  })) {
    assert.equal(String.fromCharCode(wire[FuseV1Options[key]]), expected, key);
  }
  console.log('afterPack: five security fuses verified');
});
NODE

# No host desktop, session bus, audio devices, home or network. The two CDP
# endpoints exist only on loopback in this private PID/network namespace.
expected='PASS: two packaged clients, isolated profiles, preload IPC and first-run UI'
launcher=(timeout -k 3 45 bwrap --unshare-all --clearenv)
extra=()
if [[ $# == 2 ]]; then
  expected='PASS: two packaged clients, real Matrix sessions and encrypted restart'
  if [[ $2 == --radio ]]; then
    expected='PASS: three packaged clients, encrypted crew and orders'
    auth=server/livekit-auth
    git -C "$repo" archive "$rev" "$auth" | tar -xC "$work"
    cmp "$repo/$auth/package-lock.json" "$work/$auth/package-lock.json"
    [[ -d $repo/$auth/node_modules && ! -L $repo/$auth/node_modules ]]
    cp -a --reflink=auto "$repo/$auth/node_modules" "$work/$auth/"
    "${clean[@]}" npm --prefix "$work/$auth" run build
    mkdir -p radio/build
    cp "$repo/client/radio/build/livekit-server" radio/build/
    for tool in pipewire wireplumber pipewire-pulse pactl parec; do command -v "$tool" >/dev/null; done
    extra=(--ro-bind "$PWD/radio/packaged/radio.mjs" /radio.mjs --ro-bind "$PWD/radio/packaged/output.mjs" /output.mjs)
    extra+=(--ro-bind "$PWD/radio/packaged/portal_stub.py" /portal_stub.py --setenv XDG_SESSION_TYPE wayland)
    # D-Bus auto-activation by KWin/Electron would claim the name before the fixture.
    service=/usr/share/dbus-1/services/org.freedesktop.portal.Desktop.service
    if [[ -f $service ]]; then
      touch "$work/masked.service"
      extra+=(--ro-bind "$work/masked.service" "$service")
    fi
  fi
  for tool in uv unshare ip certutil; do command -v "$tool" >/dev/null; done
  py=$(uv run --offline --no-project --python 3.12 --with matrix-synapse==1.167.1 --with playwright==1.66.1 python -c 'import sys; print(sys.executable)')
  # The archived driver verifies the new loopback-only namespace before
  # sharing it with the nested sandbox. Never share the host network.
  launcher=(timeout -k 5 180 env -i PATH=/usr/bin:/bin HOME="$work/home" TMPDIR="$work/home" LANG=C.UTF-8
    unshare -Urnpf --kill-child --mount-proc "$py" -I -B "$PWD/radio/packaged/synapse.py" "$(readlink /proc/self/ns/net)"
    "$2" "$(realpath "$(command -v node)")" --uid "$(id -u)" --gid "$(id -g)" --ro-bind "$PWD/radio/packaged/login.mjs" /login.mjs)
fi
"${launcher[@]}" --die-with-parent --new-session \
  --dev /dev --proc /proc --tmpfs /tmp --dir /tmp/bench --perms 0700 --dir /run/private \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/sbin /sbin \
  "${extra[@]}" \
  --symlink usr/lib64 /lib64 --symlink usr/lib /lib \
  --ro-bind /etc/fonts /etc/fonts --ro-bind /etc/ld.so.cache /etc/ld.so.cache \
  --ro-bind /etc/passwd /etc/passwd --ro-bind /etc/group /etc/group \
  --ro-bind "$PWD/release/linux-unpacked" /app \
  --ro-bind "$(realpath "$(command -v node)")" /node \
  --ro-bind "$PWD/node_modules/playwright-core" /node_modules/playwright-core \
  --ro-bind "$work/smoke.mjs" /smoke.mjs \
  --setenv EXPECT_VERSION "$(node -p 'require("./package.json").version')" \
  --setenv HOME /tmp/bench --setenv XDG_RUNTIME_DIR /run/private \
  --setenv PATH /usr/bin --setenv LANG C.UTF-8 \
  bash -ec 'dbus-uuidgen --ensure=/etc/machine-id; exec dbus-run-session -- "$@"' private \
  kwin_wayland --virtual --width 1440 --height 900 --no-lockscreen \
  --no-global-shortcuts --no-kactivities --exit-with-session '/node /smoke.mjs' \
  >"$work/result" 2>/dev/null || { cat "$work/result"; printf 'Packaged sandbox failed.\n' >&2; exit 1; }
cat "$work/result"
grep -qxF "$expected" "$work/result"
