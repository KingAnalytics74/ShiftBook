#!/usr/bin/env bash
# Builds the Shiftbuck Android app and puts the signed APK at download/shiftbuck.apk (served as shiftbuck.com/download/shiftbuck.apk).
#
# Needs: Java 17, the Android SDK in ~/Android/Sdk (build-tools 35, platform 36), and the signing key in
# ~/.shiftbuck-android (keystore.env + shiftbuck.keystore). Never commit the key: every update must be signed with
# the same one, or phones refuse to install it over the old version. Back that folder up.
#
# For a new version, raise appVersionCode (and appVersionName) in android/app/build.gradle first.
set -euo pipefail
cd "$(dirname "$0")"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}" JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-17-openjdk-amd64}"
set -a; . "$HOME/.shiftbuck-android/keystore.env"; set +a
BT="$ANDROID_HOME/build-tools/35.0.0"
./gradlew assembleRelease --no-daemon --console=plain -q
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
"$BT/zipalign" -f -p 4 app/build/outputs/apk/release/app-release-unsigned.apk "$tmp/aligned.apk"
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-key-alias "$ALIAS" --ks-pass env:PASSWORD --key-pass env:PASSWORD --out ../download/shiftbuck.apk "$tmp/aligned.apk"
rm -f ../download/shiftbuck.apk.idsig
"$BT/apksigner" verify ../download/shiftbuck.apk
ls -lh ../download/shiftbuck.apk
