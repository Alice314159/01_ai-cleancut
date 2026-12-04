#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/Library/Android/sdk}}"
BT="$SDK/build-tools/36.0.0"
ANDROID_JAR="$SDK/platforms/android-35/android.jar"
BUILD="$ROOT/mobile/.build"
KEYS="$ROOT/mobile/.keys"
OUT="$ROOT/mobile/dist"
for path in "$BT/aapt2" "$BT/d8" "$BT/zipalign" "$BT/apksigner" "$ANDROID_JAR"; do
  [[ -f "$path" ]] || { echo "缺少 Android 构建工具：$path" >&2; exit 1; }
done
mkdir -p "$BUILD/classes" "$BUILD/dex" "$KEYS" "$OUT"
(cd "$ROOT/frontend" && npm run build)
cp "$ROOT/frontend/dist/index.html" "$ROOT/mobile/android/assets/index.html"
"$BT/aapt2" compile --dir "$ROOT/mobile/android/res" -o "$BUILD/resources.zip"
"$BT/aapt2" link -I "$ANDROID_JAR" --manifest "$ROOT/mobile/android/AndroidManifest.xml" -A "$ROOT/mobile/android/assets" --java "$BUILD/generated" -o "$BUILD/base.apk" "$BUILD/resources.zip"
javac --release 8 -classpath "$ANDROID_JAR" -d "$BUILD/classes" "$ROOT/mobile/android/src/com/cleancut/mobile/MainActivity.java"
find "$BUILD/classes" -name '*.class' -print > "$BUILD/classes.txt"
"$BT/d8" --lib "$ANDROID_JAR" --min-api 29 --output "$BUILD/dex" @"$BUILD/classes.txt"
cp "$BUILD/base.apk" "$BUILD/unsigned.apk"
(cd "$BUILD/dex" && zip -q "$BUILD/unsigned.apk" classes.dex)
"$BT/zipalign" -f -p 4 "$BUILD/unsigned.apk" "$BUILD/aligned.apk"
if [[ ! -f "$KEYS/debug.keystore" ]]; then
  keytool -genkeypair -keystore "$KEYS/debug.keystore" -storepass android -keypass android -alias androiddebugkey -dname 'CN=CleanCut Local Test,O=CleanCut,C=US' -keyalg RSA -keysize 2048 -validity 3650 -noprompt
fi
"$BT/apksigner" sign --ks "$KEYS/debug.keystore" --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass pass:android --out "$OUT/CleanCut-offline-test.apk" "$BUILD/aligned.apk"
"$BT/apksigner" verify --verbose "$OUT/CleanCut-offline-test.apk"
"$BT/aapt2" dump badging "$OUT/CleanCut-offline-test.apk" > "$OUT/package-info.txt"
shasum -a 256 "$OUT/CleanCut-offline-test.apk" > "$OUT/SHA256.txt"
echo "APK: $OUT/CleanCut-offline-test.apk"
