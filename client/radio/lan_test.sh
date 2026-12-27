#!/bin/sh
# Private virtual Ethernet segment, no default route, no host listeners.
set -eu
[ "$(ip -o link show | wc -l)" = 1 ] || exit 1
ip link set lo up
unshare -n sleep 300 &
peer=$!
export HF_TEST_PEER=$peer
i=0
while [ "$(readlink /proc/$$/ns/net)" = "$(readlink /proc/$peer/ns/net)" ]; do
  i=$((i+1)); [ "$i" -lt 100 ] || exit 1; sleep 0.02
done
ip link add lab0 type veth peer name wlan0
ip link set wlan0 netns "$peer"
ip addr add 192.168.71.1/24 dev lab0
ip link set lab0 up
nsenter -t "$peer" -n sh -ec '
  ip link set lo up
  ip addr add 192.168.71.2/24 dev wlan0
  ip link set wlan0 up
'
py=$1; shift
exec "$py" radio/lan.py "$@"
