#!/usr/bin/env node
/** '고속 연타' 분할 간격·개수 조합 점검: 간격을 좁힐수록 좋아지는지 실제 데이터로 확인 */
import fs from 'node:fs';
import path from 'node:path';
import { ACCOUNT, SYMBOLS, STRATEGIES, runBacktest, loadSeries } from './backtest-scalp.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const base = STRATEGIES.find((s) => s.id === 'bb_rsi_dca');
const series = {};
for (const sym of Object.keys(SYMBOLS)) series[sym] = (await loadSeries(sym, '5m', 4000)).candles;

const rows = [];
for (const step of [0.25, 0.35, 0.45, 0.6, 0.8]) {
  for (const maxLegs of [3, 4, 5, 6]) {
    ACCOUNT.maxLegs = maxLegs; ACCOUNT.basketTP = 26; ACCOUNT.basketSL = 66;
    const strat = { ...base, addStep: step, maxLegs };
    const res = Object.values(SYMBOLS).map((_, idx) => {
      const sym = Object.keys(SYMBOLS)[idx];
      return runBacktest({ candles: series[sym], sym, strat, tf: '5m' });
    });
    const avg = (f) => res.reduce((a, r) => a + r[f], 0) / res.length;
    rows.push({
      step, maxLegs,
      winRate: +avg('winRate').toFixed(1),
      pf: +avg('profitFactor').toFixed(2),
      mdd: +Math.max(...res.map((r) => r.mddPct)).toFixed(2),
      ret: +avg('totalReturnPct').toFixed(2),
      avgLegs: +avg('avgLegs').toFixed(2),
      cycles: res.map((r) => r.cycles),
    });
  }
}
rows.sort((a, b) => b.pf - a.pf);
const out = { generatedAt: new Date().toISOString(), strategy: base.name, rows };
fs.writeFileSync(path.join(ROOT, 'docs', 'grid-tuning.json'), JSON.stringify(out, null, 2));
for (const r of rows) console.log(`step=${r.step} legs=${r.maxLegs} win=${r.winRate}% pf=${r.pf} mdd=${r.mdd}% ret=${r.ret}% avgLegs=${r.avgLegs}`);
