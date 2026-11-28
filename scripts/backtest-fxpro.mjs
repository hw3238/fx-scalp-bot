#!/usr/bin/env node
/**
 * v1.0.4 참고 백테스트 — FxPro 자체 5분봉 (v1.0.3 엔진 규칙 그대로)
 *
 * v1.0.0~v1.0.3 백테스트는 Bitget 공개 캔들(XAUUSDT·BTCUSDT)로 돌렸다.
 * v1.0.4는 실계좌에서 5분봉 이력을 받을 수 있게 됐으므로, 같은 엔진 규칙을
 * **FxPro-MT5(515860831) 자체 5분봉**에 그대로 넣어 비교용 수치를 낸다.
 *
 * 데이터: mt-market-data-client-api-v1 ... /historical-market-data/symbols/{symbol}/timeframes/5m/candles
 * 비용:   실측 왕복 스프레드의 절반을 진입·청산 양쪽에서 차감 (v1.0.3과 동일)
 *
 * 실행: node scripts/backtest-fxpro.mjs [bars]      (기본 3,000봉)
 */
import fs from 'node:fs';
import path from 'node:path';
import { run, FXPRO_SPREAD } from './backtest-v103.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DOCS = path.join(ROOT, 'docs');
const DATA = path.join(ROOT, 'data');
const BARS = Number(process.argv[2] ?? 3000);

const env = Object.fromEntries(
  fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => {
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

const marketBase = `https://mt-market-data-client-api-v1.${region}.agiliumtrade.ai`;
const PAGE = 1000;

async function fetchPage(symbol, startTime, limit) {
  const q = new URLSearchParams({ limit: String(limit) });
  if (startTime) q.set('startTime', startTime);
  const url = `${marketBase}/users/current/accounts/${accountId}/historical-market-data/symbols/${encodeURIComponent(symbol)}/timeframes/5m/candles?${q}`;
  const res = await fetch(url, { headers: { 'auth-token': token } });
  if (!res.ok) throw new Error(`${symbol} HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

/** startTime 으로 과거로 거슬러 올라가며 bars 개를 모은다. */
async function fetchCandles(symbol, bars) {
  const out = [];
  let startTime;
  while (out.length < bars) {
    const rows = await fetchPage(symbol, startTime, Math.min(PAGE, bars - out.length));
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
  return out.filter((c) => (seen.has(c.t) ? false : (seen.add(c.t), c.c > 0)));
}

const CACHE = path.join(DATA, 'fxpro-5m');
fs.mkdirSync(CACHE, { recursive: true });

async function series(brokerSymbol) {
  const file = path.join(CACHE, `${brokerSymbol}_5m.json`);
  if (fs.existsSync(file)) {
    const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cached.candles?.length >= BARS * 0.9) return cached;
  }
  const candles = await fetchCandles(brokerSymbol, BARS);
  const payload = { brokerSymbol, tf: '5m', fetchedAt: new Date().toISOString(), candles };
  fs.writeFileSync(file, JSON.stringify(payload));
  return payload;
}

const rows = [];
for (const [key, brokerSymbol] of [['XAUUSD', 'GOLD'], ['BTCUSD', 'BITCOIN'], ['XAUUSD', 'GOLD365']]) {
  const s = await series(brokerSymbol);
  const spread = FXPRO_SPREAD[brokerSymbol === 'GOLD365' ? 'XAUUSD_WEEKEND' : key];
  const r = run(key, s.candles, spread.roundTrip / 2);
  rows.push({
    symbol: key,
    brokerSymbol,
    bars: s.candles.length,
    from: new Date(s.candles[0].t).toISOString(),
    to: new Date(s.candles[s.candles.length - 1].t).toISOString(),
    roundTrip: spread.roundTrip,
    cycles: r.cycles,
    winRate: r.winRate,
    netUsd: r.netUsd,
    returnPct: r.returnPct,
    mddPct: r.mddPct,
    profitFactor: r.profitFactor,
    avgHoldMin: r.avgHoldMin,
    avgLegs: r.avgLegs,
    maxLegs: r.maxLegs,
    wipedOut: r.wipedOut,
    wipedOutAt: r.wipedOutAt,
    reasons: r.reasons,
  });
  console.log(`${brokerSymbol} (${r.bars ?? s.candles.length}봉, 왕복 ${spread.roundTrip}): ${r.returnPct}% · ${r.cycles}회 · 승률 ${r.winRate}% · PF ${r.profitFactor} · MDD ${r.mddPct}%${r.wipedOut ? ` · 중단 ${r.wipedOutAt}` : ''}`);
}

const out = { generatedAt: new Date().toISOString(), engine: 'v1.0.4', dataSource: 'FxPro-MT5(515860831) 자체 5분봉 (historical-market-data)', bars: BARS, rows };
fs.writeFileSync(path.join(DOCS, 'backtest-fxpro-v1.0.4.json'), JSON.stringify(out, null, 2) + '\n');

const md = [];
md.push('# v1.0.4 참고 백테스트 — FxPro 자체 5분봉', '');
md.push(`생성: ${out.generatedAt}`, '');
md.push('v1.0.4에서 실계좌 5분봉 이력(MetaApi 시세 전용 호스트)이 연결돼, v1.0.3과 **같은 엔진 규칙**을 FxPro-MT5(515860831) 자체 캔들로 다시 돌린 참고 수치다.');
md.push('비용은 실측 왕복 스프레드의 절반을 진입·청산 양쪽에서 차감했다.', '');
md.push('| 심볼 | 봉 | 기간 | 왕복 스프레드 | 매매 | 승률 | 순손익 | 수익률 | 최대 낙폭 | 손익비 | 평균 보유 | 최다 단수 |');
md.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  md.push(`| ${r.brokerSymbol} | ${r.bars} | ${r.from.slice(0, 10)} ~ ${r.to.slice(0, 10)} | ${r.roundTrip} | ${r.cycles} | ${r.winRate}% | ${r.netUsd} USD | ${r.returnPct}% | ${r.mddPct}% | ${r.profitFactor} | ${r.avgHoldMin}분 | ${r.maxLegs} |`);
}
for (const r of rows) if (r.wipedOut) md.push('', `> ${r.brokerSymbol}: 자본 90% 소실로 ${r.wipedOutAt} 에서 중단.`);
md.push('', '## 청산 사유');
for (const r of rows) md.push(`- ${r.brokerSymbol}: ${Object.entries(r.reasons).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
md.push('', '> v1.0.0~v1.0.3의 공식 백테스트(Bitget 캔들)와 데이터 구간·유동성이 달라 수치를 직접 비교하지 말 것. 실계좌 비용에서 엔진이 어디에 있는지 보는 참고값이다.');
fs.writeFileSync(path.join(DOCS, 'backtest-report-fxpro-v1.0.4.md'), md.join('\n') + '\n');
console.log('docs/backtest-fxpro-v1.0.4.json · docs/backtest-report-fxpro-v1.0.4.md 저장');
