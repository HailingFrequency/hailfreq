#!/bin/sh
set -eu
ulimit -c 0
[ "$(ip -o link show | wc -l)" = 1 ] && ip link show lo >/dev/null || exit 1
ip link set lo up
ip link add hf0 type dummy
address=10.55.0.1
if [ "${2:-}" = --lan ]; then address=${HF_LAN_IP:?}; fi
ip addr add "$address/24" dev hf0
ip link set hf0 up
py=$1; shift
exec "$py" radio/run.py "$@"
