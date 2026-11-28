#!/usr/bin/env bash
# gh-pages 배포 — 항상 공개용(토큰 없음) 번들만 올린다.
#   사용: bash scripts/deploy-pages.sh "커밋 메시지"
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MSG="${1:-deploy}"
cd "$ROOT"

npm run build

TOKEN="$(grep '^METAAPI_TOKEN=' .env.local 2>/dev/null | cut -d= -f2- | tr -d '"' || true)"
if [ -n "$TOKEN" ] && grep -qF "$TOKEN" dist/assets/*.js 2>/dev/null; then
  echo "중단: 공개용 번들에 MetaApi 토큰이 들어 있습니다." >&2
  exit 1
fi
if ! grep -q "1.0.6" dist/assets/*.js 2>/dev/null; then
  echo "경고: 번들에서 v1.0.6 문구를 찾지 못했습니다. 빌드를 확인하세요." >&2
fi
if ! grep -q "매매기법" dist/assets/*.js 2>/dev/null; then
  echo "경고: 번들에 매매기법 UI가 없습니다. v1.0.6 빌드인지 확인하세요." >&2
fi
if ! grep -q "BITCOIN" dist/assets/*.js 2>/dev/null; then
  echo "경고: 번들에 실계좌 심볼(BITCOIN)이 없습니다. v1.0.6 빌드인지 확인하세요." >&2
fi

WT="$(mktemp -d /tmp/ghp-deploy-XXXXXX)"
git worktree add -f "$WT" origin/gh-pages >/dev/null
rm -rf "$WT/assets" "$WT/index.html"
cp -r dist/index.html dist/assets "$WT/"
touch "$WT/.nojekyll"
cd "$WT"
git add -A
if ! git diff --cached --quiet; then
  git -c user.name=hw3238 -c user.email=hw3238@users.noreply.github.com commit -q -m "$MSG"
fi
git push origin HEAD:gh-pages
cd "$ROOT"
git worktree remove --force "$WT"
echo "gh-pages 배포 완료 — $(git ls-remote origin gh-pages | cut -f1)"
