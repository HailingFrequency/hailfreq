#!/bin/sh
# Test only: separate loopback and network stack. No device, LAN or ADB.
set -eu
if [ -n "${HF_TEST_PEER:-}" ] && [ -n "${HF_LAN_IP:-}" ]; then
  exec nsenter -t "$HF_TEST_PEER" -n "$HF_TEST_CHROME" "$@"
fi
if [ "${1:-}" != --inside ]; then
  exec unshare -Urnpf --kill-child sh "$0" --inside "$@"
fi
shift
ip link set lo up
ip link add cell0 type dummy
ip addr add 10.0.3.9/24 dev cell0
ip link set cell0 up
for port in 8787 7880 7881; do
  socat "TCP4-LISTEN:$port,bind=127.0.0.1,reuseaddr,fork" "UNIX-CONNECT:$HF_USB_DIR/$port" &
done
exec "$HF_TEST_CHROME" "$@"
