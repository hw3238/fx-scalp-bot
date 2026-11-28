/**
 * 실계좌 진입 진단 드라이런 (v1.0.7) — 주문은 절대 내지 않는다.
 * FxPro-MT5(515860831) 실계좌의 account-information·1m/5m 캔들·current-price 를 읽어,
 * 종목×분봉×기법마다 지금 진입 가능한지(가능하면 랏)와 막혔다면 사유를 그대로 출력한다.
 *
 * 실행: npm run diagnose:live  (esbuild로 번들 후 실행)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fetchAccount, fetchCandles, fetchPrice } from '../src/lib/metaapi';
import { buildTf, diagnoseEntry, POOLS, type Timeframe } from '../src/lib/strategies';
import type { SymbolKey } from '../src/lib/types';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const env = Object.fromEntries(
  fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => {
    const i = l.indexOf('=');
    return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
  }),
);
const opt = { token: env.METAAPI_TOKEN, accountId: env.METAAPI_ACCOUNT_ID, region: env.METAAPI_REGION || 'london' };

const acc = await fetchAccount(opt);
console.log(
  `계좌 ${acc.login} · ${acc.broker} · 잔고 ${acc.balance} / 지분 ${acc.equity} / 가용 ${acc.freeMargin} ${acc.currency} · 레버리지 ${acc.leverage} · 포지션 ${acc.positions.length}건`,
);

// 오늘(주말) 실제 주문 심볼: 골드는 GOLD365, 비트코인은 BITCOIN
const targets: { key: SymbolKey; symbol: string }[] = [
  { key: 'XAUUSD', symbol: 'GOLD365' },
  { key: 'BTCUSD', symbol: 'BITCOIN' },
];

for (const t of targets) {
  const quote = await fetchPrice(opt, t.symbol);
  const spread = quote.ask - quote.bid;
  console.log(`\n${t.symbol}  bid ${quote.bid} / ask ${quote.ask} / 스프레드 ${spread.toFixed(5)}`);
  for (const tf of ['1m', '5m'] as Timeframe[]) {
    const candles = await fetchCandles(opt, t.symbol, tf, tf === '1m' ? 400 : 240);
    const ind = buildTf(candles, tf);
    const atr = ind.atr[ind.n - 2];
    console.log(`  [${tf}] ${candles.length}봉 · ATR ${atr.toFixed(5)} · ATR/스프레드 ${(atr / spread).toFixed(2)}배`);
    for (const def of POOLS[tf]) {
      const d = diagnoseEntry({
        symbol: t.key,
        def,
        ind,
        spread,
        equity: acc.equity,
        freeMargin: acc.freeMargin,
        leverage: acc.leverage,
        virtual: false,
      });
      console.log(`    ${d.ready ? '진입 가능' : '대기'} · ${def.short.padEnd(9)} · ${d.note}`);
    }
  }
}
console.log('\n드라이런 종료 — 주문은 전혀 나가지 않았습니다.');
