#!/usr/bin/env node
/**
 * 인앱 업데이트용 version.json 생성 (v1.0.8).
 * - gh-pages 루트의 version.json 을 앱이 읽어, 설치된 versionCode 보다 높으면 앱 안에서 APK를 내려받는다.
 * - 공개 APK(토큰 0건)의 크기·sha256 을 함께 남긴다.
 *
 * 실행: node scripts/write-version-json.mjs [apkPath]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = String(pkg.version);
const versionCode = Number(process.env.FX_VERSION_CODE ?? 9);
const apkRel = process.argv[2] ?? path.join('docs', 'release', `fx-scalp-bot-public-v${version}.apk`);
const apkPath = path.isAbsolute(apkRel) ? apkRel : path.join(ROOT, apkRel);

const payload = {
  version,
  versionCode,
  apkUrl: `https://hw3238.github.io/fx-scalp-bot/releases/fx-scalp-bot-public-v${version}.apk`,
  notes: '무공백 연속 회전(청산 직후 0초 재진입) · 앱 내 APK 업데이트 · 실시간 단기 모멘텀 스캘프(선택) · 기본 기법은 실측 플러스 VWAP 회귀',
  publishedAt: new Date().toISOString(),
};

if (fs.existsSync(apkPath)) {
  const buf = fs.readFileSync(apkPath);
  payload.sizeBytes = buf.length;
  payload.sha256 = crypto.createHash('sha256').update(buf).digest('hex');
} else {
  console.warn(`경고: APK가 없습니다 — ${apkPath} (크기·해시 없이 기록)`);
}

const text = JSON.stringify(payload, null, 2) + '\n';
fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'dist', 'version.json'), text);
fs.mkdirSync(path.join(ROOT, 'docs', 'release'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'docs', 'release', 'version.json'), text);
console.log(`version.json — v${version} (code ${versionCode})${payload.sizeBytes ? ` · ${payload.sizeBytes.toLocaleString()} B · ${payload.sha256?.slice(0, 16)}…` : ''}`);
