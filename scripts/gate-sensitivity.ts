/** 게이트 민감도 확인 — v1.0.7 기법·청산 배수 고정, 변동성 게이트만 바꾼 결과 (1분봉 중심) */
import fs from 'node:fs';
import path from 'node:path';
import { POOLS, buildTf, simulateCycle, type Frame, type Timeframe } from '../src/lib/strategies';
import type { SymbolKey } from '../src/lib/types';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'data');
const load = (f: string) => (JSON.parse(fs.readFileSync(f, 'utf8')) as { candles: { t: number; o: number; h: number; l: number; c: number; v: number }[] }).candles;

const sets = [
  { key: 'XAUUSD' as SymbolKey, broker: 'GOLD365', spread: 0.45, m1: load(path.join(DATA, 'fxpro-1m', 'GOLD365_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'GOLD365_5m.json')) },
  { key: 'BTCUSD' as SymbolKey, broker: 'BITCOIN', spread: 15, m1: load(path.join(DATA, 'fxpro-1m', 'BITCOIN_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'BITCOIN_5m.json')) },
];

for (const tf of ['1m', '5m'] as Timeframe[]) {
  console.log(`\n== ${tf} (GOLD365 주말 + BITCOIN, 왕복 스프레드 차감)`);
  for (const def of POOLS[tf]) {
    const cells: string[] = [];
    for (const gate of [1.2, 2.0, 3.0, 4.0, 6.0, 8.0]) {
      const params = { ...def.params, minAtrSpread: gate };
      const stats = sets.map((s) => simulateCycle(def, { symbol: s.key, m1: s.m1, m5: s.m5, spread: s.spread } as Frame, buildTf(tf === '1m' ? s.m1 : s.m5, tf), params, { mode: 'wave' }));
      const trades = stats.reduce((a, r) => a + r.trades, 0);
      const net = stats.reduce((a, r) => a + r.netPct, 0);
      cells.push(`${gate}x: ${trades}회 ${net >= 0 ? '+' : ''}${net.toFixed(1)}%`);
    }
    console.log(`${def.short.padEnd(9)} ${cells.join(' | ')}`);
  }
}
