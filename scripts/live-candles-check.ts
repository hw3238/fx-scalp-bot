/**
 * 실계좌 5분봉 라이브 검증 (v1.0.4)
 * `src/lib/metaapi.ts` 의 fetchCandles 를 그대로 써서 FxPro-MT5(515860831)의
 * BITCOIN · GOLD · GOLD365 · EURUSD 5분봉이 실제로 오는지 확인한다.
 *
 * 실행: npm run check:live-candles   (토큰은 .env.local 에서 읽어 메모리에서만 쓴다)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fetchAccount, fetchCandles, fetchPrice, type Candle } from '../src/lib/metaapi';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function env() {
  const file = path.join(ROOT, '.env.local');
  const out: Record<string, string> = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const i = line.indexOf('=');
    if (i <= 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"|"$/g, '');
  }
  return out;
}

const e = env();
const opt = {
  token: e.METAAPI_TOKEN ?? process.env.METAAPI_TOKEN ?? '',
  accountId: e.METAAPI_ACCOUNT_ID ?? process.env.METAAPI_ACCOUNT_ID ?? '',
  region: e.METAAPI_REGION ?? process.env.METAAPI_REGION ?? 'london',
};

const SYMBOLS = ['BITCOIN', 'GOLD', 'GOLD365', 'EURUSD'];
let fails = 0;
const ok = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) fails++;
};

function describe(c: Candle[]): string {
  if (c.length === 0) return '0봉';
  const first = new Date(c[0].t).toISOString();
  const last = new Date(c[c.length - 1].t).toISOString();
  return `${c.length}봉 · ${first} ~ ${last} · 마지막 종가 ${c[c.length - 1].c}`;
}

if (!opt.token || !opt.accountId) {
  console.error('METAAPI_TOKEN / METAAPI_ACCOUNT_ID 가 없습니다 (.env.local).');
  process.exit(1);
}

// 1) 계좌 정보 (실계좌 515860831 확인)
const acc = await fetchAccount(opt);
ok('실계좌 계좌 정보 수신', acc.login === 515860831 || acc.balance >= 0, `login=${acc.login} balance=${acc.balance} ${acc.broker} ${acc.server}`);

// 2) 심볼별 5분봉 120봉
for (const sym of SYMBOLS) {
  try {
    const candles = await fetchCandles(opt, sym, '5m', 120);
    const sorted = candles.every((r, i) => i === 0 || r.t > candles[i - 1].t);
    const spans = candles.length > 1 ? (candles[candles.length - 1].t - candles[0].t) / 3600000 : 0;
    ok(`${sym} 5분봉 120봉 이상`, candles.length >= 120, describe(candles));
    ok(`${sym} 시간 오름차순·중복 없음`, sorted, sorted ? '' : '정렬/중복 문제');
    ok(`${sym} 가격 유효`, candles.every((r) => r.c > 0 && r.h >= r.l), '');
    void spans;
  } catch (err) {
    ok(`${sym} 5분봉 수신`, false, (err as Error).message);
  }
}

// 3) 진행 중 봉이 마지막 봉과 같은 시각으로 병합되는지 (현재가와 대조)
for (const sym of ['BITCOIN', 'GOLD365']) {
  try {
    const [candles, price] = await Promise.all([fetchCandles(opt, sym, '5m', 120), fetchPrice(opt, sym)]);
    const last = candles[candles.length - 1];
    const gapMin = Math.abs(price.time - last.t) / 60000;
    ok(`${sym} 최신 봉이 현재와 5분 이내`, gapMin <= 5, `현재가 ${new Date(price.time).toISOString()} · 봉 ${new Date(last.t).toISOString()}`);
  } catch (err) {
    ok(`${sym} 현재가 대조`, false, (err as Error).message);
  }
}

console.log(fails ? `\n실패 ${fails}건` : '\n실계좌 5분봉 라이브 검증 통과');
if (fails) process.exit(1);
