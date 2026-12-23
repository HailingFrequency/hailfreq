#!/usr/bin/env bash
set -euo pipefail
umask 077
if (( $# != 2 )); then
    printf 'Usage: %s <desktop-private-IPv4> <public-server.pem>\n' "$0" >&2
    exit 2
fi
src=$(cd -- "$(dirname -- "$0")" && pwd)
out=$(dirname "$src")/build/android
sdk=${ANDROID_HOME:-$HOME/Android/Sdk}
tools=$sdk/build-tools/34.0.0
platform=$sdk/platforms/android-34/android.jar
mkdir -p "$out"
work=$(mktemp -d "$out/.build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work"/{classes,assets,dex}
javac --release 11 -encoding UTF-8 -cp "$platform" -d "$work/classes" \
    "$src"/{Link,MainActivity,LinkService}.java
javac --release 11 -cp "$work/classes" -d "$work" "$src/Assets.java"
java -cp "$work:$work/classes" radio.Assets "$1" "$2" "$work/assets"
"$tools/aapt2" link -I "$platform" --manifest "$src/AndroidManifest.xml" \
    -A "$work/assets" -o "$work/base.apk"
"$tools/d8" --min-api 28 --lib "$platform" --output "$work/dex" "$work/classes/radio/"*.class
zip -qj "$work/base.apk" "$work/dex/classes.dex"
"$tools/zipalign" 4 "$work/base.apk" "$work/aligned.apk"

# A per-user APK identity, unrelated to the TLS server. Pass no secrets in argv.
keys=${XDG_DATA_HOME:-$HOME/.local/share}/hailfreq/android-signing
mkdir -p "$keys"
[[ -O $keys && ! -L $keys && $(stat -c %a "$keys") == 700 ]] || {
    printf 'Signing directory must be private (0700) and owned by you.\n' >&2; exit 1;
}
if [[ ! -e $keys/key.p12 && ! -e $keys/password ]]; then
    (set -C; openssl rand -hex 32 > "$keys/password")
    keytool -genkeypair -keystore "$keys/key.p12" -storetype PKCS12 \
        -storepass:file "$keys/password" -alias link -keyalg RSA -keysize 3072 \
        -validity 10000 -dname 'CN=Hailing Frequency Local Link' -noprompt
fi
"$tools/apksigner" sign --ks "$keys/key.p12" --ks-pass "file:$keys/password" \
    --ks-key-alias link --v1-signing-enabled false --v4-signing-enabled false \
    --out "$work/link.apk" "$work/aligned.apk"
"$tools/apksigner" verify "$work/link.apk"
mkdir -p "$out/classes/radio"
cp "$work/classes/radio/"Link{,\$Route}.class "$out/classes/radio/"
mv "$work/link.apk" "$out/HailingFrequency.apk"
printf 'Signed and verified: %s/HailingFrequency.apk\n' "$out"
