#!/usr/bin/env bash
# APK 빌드 → 정렬 → 서명
#   사용: bash scripts/build-apk.sh public     (배포용, 토큰 없음)
#         bash scripts/build-apk.sh personal   (현우님 개인용, .env.local 토큰 프리셋 포함)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-public}"
VERSION="$(node -p "require('$ROOT/package.json').version")"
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

TARGET="$OUT_DIR/fx-scalp-bot-$MODE-v$VERSION.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$ROOT/android/keys/fxscalp-release.jks" \
  --ks-pass pass:fxscalp2026 --key-pass pass:fxscalp2026 \
  --out "$TARGET" "$ALIGNED"

"$BUILD_TOOLS/apksigner" verify --print-certs "$TARGET" | head -3
ls -la "$TARGET"

# 개인용 빌드는 토큰이 든 번들을 dist/·android assets 에 남긴다.
# 그 상태로 gh-pages 에 배포되는 사고를 막기 위해, 끝나면 항상 공개용 번들로 되돌린다.
if [ "$MODE" = "personal" ]; then
  cd "$ROOT"
  npm run build >/dev/null
  TOKEN_CHECK="$(grep '^METAAPI_TOKEN=' .env.local 2>/dev/null | cut -d= -f2- | tr -d '\"' || true)"
  if [ -n "$TOKEN_CHECK" ] && grep -qF "$TOKEN_CHECK" dist/assets/*.js 2>/dev/null; then
    echo "경고: 공개용 dist 에 토큰이 남아 있습니다" >&2
    exit 1
  fi
  # cp -r 은 대상 폴더가 있으면 그 안으로 복사한다 — 개인 번들이 남지 않게 지우고 다시 넣는다.
  rm -rf android/app/src/main/assets/public
  cp -r dist android/app/src/main/assets/public
  if grep -rqF "$TOKEN_CHECK" android/app/src/main/assets/public/assets/*.js 2>/dev/null; then
    echo "경고: android assets 에 토큰이 남아 있습니다" >&2
    exit 1
  fi
  echo "공개용 dist·android assets 로 복원했습니다 (배포 안전)"
fi
