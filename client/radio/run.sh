#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ ! -x radio/build/livekit-server ]; then
  echo 'Install LiveKit Server 1.14.1 at client/radio/build/livekit-server first.' >&2; exit 1
fi
art=local
for asset in mark hull rail bezel; do
  if [ ! -f "radio/rpk/$asset.webp" ]; then art=tactical; break; fi
done
node_modules/.bin/esbuild radio/desk.ts radio/station.ts radio/rpk/radio.css radio/rpk/station.css \
  --bundle --format=esm --outdir=radio/build '--entry-names=[name]' \
  "--alias:radio-artwork=./radio/rpk/$art.css" --loader:.webp=dataurl --loader:.woff2=dataurl --log-level=warning
node --input-type=module -e 'import {compileFleet} from "./src/renderer/voice/fleet.ts";import fleet from "./radio/flight.json" with {type:"json"};console.log(JSON.stringify(Object.fromEntries(compileFleet(fleet))))' > radio/build/routes.json
for arg do
  if [ "$arg" = --lan ]; then
    node_modules/.bin/esbuild radio/rpk/station.css --bundle --outfile=radio/build/lan.css \
      --alias:radio-artwork=./radio/rpk/tactical.css --loader:.woff2=dataurl --log-level=warning
    exec uv run --no-project --with playwright==1.66.1 --with livekit-api==2.1.0 --with segno==1.6.6 --with aiohttp==3.14.5 sh -ec '
      for arg do
        if [ "$arg" = --test ]; then
          exec unshare -Urnpf --kill-child --mount-proc sh radio/lan_test.sh "$(command -v python)" "$@"
        fi
      done
      exec python radio/lan.py "$@"
    ' radio "$@"
  fi
done
exec uv run --no-project --with playwright==1.66.1 --with livekit-api==2.1.0 sh -ec '
  for arg do
    if [ "$arg" = --phone ]; then exec python radio/usb.py "$@"; fi
  done
  exec unshare -Urn sh radio/isolated.sh "$(command -v python)" "$@"
' radio "$@"
