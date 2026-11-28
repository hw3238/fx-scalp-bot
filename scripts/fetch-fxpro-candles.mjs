#!/usr/bin/env node
/**
 * FxPro-MT5(515860831) 실계좌 캔들 수집 — v1.0.5 백테스트용 1분봉·5분봉
 *
 * 실행: node scripts/fetch-fxpro-candles.mjs [1m bars] [5m bars]
 *   기본: 1m 20,000봉 · 5m 3,000봉
 * 저장: data/fxpro-1m/{SYMBOL}_1m.json · data/fxpro-5m/{SYMBOL}_5m.json  (git 제외)
 *
 * 토큰은 .env.local 에서 읽어 메모리에서만 쓴다.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BAR_1M = Number(process.argv[2] ?? 20000);
const BAR_5M = Number(process.argv[3] ?? 3000);
const PAGE = 1000;

const env = Object.fromEntries(
  fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('='))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
    }),
);
const token = env.METAAPI_TOKEN;
const accountId = env.METAAPI_ACCOUNT_ID;
const region = env.METAAPI_REGION || 'london';
if (!token || !accountId) {
  console.error('METAAPI_TOKEN / METAAPI_ACCOUNT_ID 가 .env.local 에 없습니다.');
  process.exit(1);
}
const base = `https://mt-market-data-client-api-v1.${region}.agiliumtrade.ai`;

async function page(symbol, tf, startTime, limit) {
  const q = new URLSearchParams({ limit: String(limit) });
  if (startTime) q.set('startTime', startTime);
  const url = `${base}/users/current/accounts/${accountId}/historical-market-data/symbols/${encodeURIComponent(symbol)}/timeframes/${tf}/candles?${q}`;
  const res = await fetch(url, { headers: { 'auth-token': token } });
  if (!res.ok) throw new Error(`${symbol} ${tf} HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function collect(symbol, tf, bars) {
  const out = [];
  let startTime;
  while (out.length < bars) {
    const rows = await page(symbol, tf, startTime, Math.min(PAGE, bars - out.length));
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const r of rows) {
      out.push({ t: Date.parse(r.time), o: Number(r.open), h: Number(r.high), l: Number(r.low), c: Number(r.close), v: Number(r.tickVolume ?? 1) });
    }
    const first = rows[0]?.time;
    if (!first || first === startTime) break;
    startTime = first;
    if (rows.length < PAGE) break;
  }
  out.sort((a, b) => a.t - b.t);
  const seen = new Set();
  return out.filter((c) => c.c > 0 && (seen.has(c.t) ? false : (seen.add(c.t), true)));
}

for (const [tf, bars] of [['1m', BAR_1M], ['5m', BAR_5M]]) {
  const dir = path.join(ROOT, 'data', tf === '1m' ? 'fxpro-1m' : 'fxpro-5m');
  fs.mkdirSync(dir, { recursive: true });
  for (const symbol of ['GOLD', 'GOLD365', 'BITCOIN', 'EURUSD']) {
    const file = path.join(dir, `${symbol}_${tf}.json`);
    const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    if (existing?.candles?.length >= bars * 0.95) {
      const c = existing.candles;
      const ageMin = (Date.now() - c[c.length - 1].t) / 60000;
      const maxAge = tf === '1m' ? 5 : 20;
      // 장이 열려 있는 심볼의 캐시가 오래되면 다시 받는다(휴장 심볼은 그대로).
      if (ageMin < maxAge || c.length > bars * 1.2) {
        console.log(`${symbol} ${tf}: 캐시 사용 ${c.length}봉 (${new Date(c[0].t).toISOString()} ~ ${new Date(c[c.length - 1].t).toISOString()})`);
        continue;
      }
    }
    const candles = await collect(symbol, tf, bars);
    fs.writeFileSync(file, JSON.stringify({ brokerSymbol: symbol, tf, fetchedAt: new Date().toISOString(), candles }));
    const from = new Date(candles[0]?.t ?? 0).toISOString();
    const to = new Date(candles[candles.length - 1]?.t ?? 0).toISOString();
    console.log(`${symbol} ${tf}: ${candles.length}봉 ${from} ~ ${to}`);
  }
}
