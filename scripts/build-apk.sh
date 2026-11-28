#!/usr/bin/env bash
# APK 빌드 → 정렬 → 서명
#   사용: bash scripts/build-apk.sh public     (배포용, 토큰 없음)
#         bash scripts/build-apk.sh personal   (현우님 개인용, .env.local 토큰 프리셋 포함)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-public}"
JAVA_HOME="${JAVA_HOME:-$HOME/.deps/jdk17/jdk-17.0.21.1+2}"
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/.deps/android-sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export GRADLE_USER_HOME="${GRADLE_USER_HOME:-$HOME/.deps/gradle-home}"
BUILD_TOOLS="$ANDROID_HOME/build-tools/34.0.0"
OUT_DIR="$ROOT/docs/release"
mkdir -p "$OUT_DIR"

cd "$ROOT"
if [ "$MODE" = "personal" ]; then
  npm run build:personal
else
  npm run build
fi

rm -rf android/app/src/main/assets/public
cp -r dist android/app/src/main/assets/public
mkdir -p android/app/src/main/assets
cat > android/app/src/main/assets/capacitor.plugins.json <<'JSON'
[
  { "pkg": "com.hw3238.fxscalpb.FxAutoTradePlugin", "classpath": "com.hw3238.fxscalpb.FxAutoTradePlugin" }
]
JSON

cd android
./gradlew :app:assembleRelease -q

UNSIGNED="app/build/outputs/apk/release/app-release-unsigned.apk"
ALIGNED="$ROOT/.tmp/app-aligned-$MODE.apk"
mkdir -p "$ROOT/.tmp"
"$BUILD_TOOLS/zipalign" -f -p 4 "$UNSIGNED" "$ALIGNED"

TARGET="$OUT_DIR/fx-scalp-bot-$MODE-v1.0.1.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$ROOT/android/keys/fxscalp-release.jks" \
  --ks-pass pass:fxscalp2026 --key-pass pass:fxscalp2026 \
  --out "$TARGET" "$ALIGNED"

"$BUILD_TOOLS/apksigner" verify --print-certs "$TARGET" | head -3
ls -la "$TARGET"
