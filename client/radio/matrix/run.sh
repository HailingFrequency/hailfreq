#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
ulimit -c 0
[ -x radio/build/livekit-server ] || { echo 'Install the bench LiveKit server first.' >&2; exit 1; }
npm --prefix ../server/livekit-auth run build
npm exec --offline -- vite build radio/matrix --config radio/matrix/vite.config.mjs
exec uv run --no-project --python 3.12 --with matrix-synapse==1.167.1 --with playwright==1.66.1 unshare -Urnpf --kill-child --mount-proc sh -ec '
  [ "$(ip -o link show | wc -l)" = 1 ]
  ip link set lo up
  ip link add hf0 type dummy
  ip addr add 10.55.0.1/24 dev hf0
  ip link set hf0 up
  exec python radio/matrix/exercise.py
'
