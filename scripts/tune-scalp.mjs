#!/usr/bin/env node
/**
 * 우승 전략 파라미터 견고성 검증 (그리드 탐색)
 * ------------------------------------------------------------
 * 바스켓 목표익절(TP) / 손절한도(SL) / 최대 분할 개수를 바꿔가며
 * 승률이 구조적 손익분기(승률 × TP = 패률 × SL)를 실제로 넘는 조합을 찾는다.
 * 구간외(OOS, 앞 절반)에서도 유지되는 조합만 채택한다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ACCOUNT, SYMBOLS, STRATEGIES, runBacktest, loadSeries } from './backtest-scalp.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const STRAT_ID = process.argv[2] || 'bb_rsi_dca';

const TPS = [14, 18, 22, 26, 30, 36];
const SLS = [22, 30, 44, 66];
const LEGS = [3, 4, 5];

const strat = STRATEGIES.find((s) => s.id === STRAT_ID);
if (!strat) throw new Error(`전략 없음: ${STRAT_ID}`);

const series = {};
for (const sym of Object.keys(SYMBOLS)) series[sym] = (await loadSeries(sym, '5m', 4000)).candles.slice(-3000);

const out = [];
for (const tp of TPS) {
  for (const sl of SLS) {
    for (const legs of LEGS) {
      ACCOUNT.basketTP = tp; ACCOUNT.basketSL = sl; ACCOUNT.maxLegs = legs;
      const rows = {};
      let ok = true;
      for (const sym of Object.keys(SYMBOLS)) {
        const c = series[sym];
        const half = Math.floor(c.length / 2);
        const oos = runBacktest({ candles: c.slice(0, half), sym, strat, tf: '5m' });
        const is = runBacktest({ candles: c.slice(half), sym, strat, tf: '5m' });
        const full = runBacktest({ candles: c, sym, strat, tf: '5m' });
        rows[sym] = { oos, is, full };
        if (full.cycles < 40 || full.profitFactor < 1.03) ok = false;
      }
      const avgPf = (Object.values(rows).reduce((a, r) => a + r.full.profitFactor, 0)) / 2;
      const avgWr = (Object.values(rows).reduce((a, r) => a + r.full.winRate, 0)) / 2;
      const avgOosPf = (Object.values(rows).reduce((a, r) => a + r.oos.profitFactor, 0)) / 2;
      const avgIsPf = (Object.values(rows).reduce((a, r) => a + r.is.profitFactor, 0)) / 2;
      const worstMdd = Math.max(...Object.values(rows).map((r) => r.full.mddPct));
      const ret = (Object.values(rows).reduce((a, r) => a + r.full.totalReturnPct, 0)) / 2;
      out.push({
        tp, sl, legs, avgPf: +avgPf.toFixed(2), avgWr: +avgWr.toFixed(1),
        avgOosPf: +avgOosPf.toFixed(2), avgIsPf: +avgIsPf.toFixed(2),
        worstMdd: +worstMdd.toFixed(2), avgReturnPct: +ret.toFixed(2),
        cycles: Object.values(rows).map((r) => r.full.cycles),
        pass: ok && avgOosPf >= 1.0,
        perSymbol: Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, {
          cycles: r.full.cycles, winRate: r.full.winRate, pf: r.full.profitFactor, mdd: r.full.mddPct,
          ret: r.full.totalReturnPct, oosPf: r.oos.profitFactor, isPf: r.is.profitFactor,
        }])),
      });
    }
  }
}

out.sort((a, b) => (b.pass - a.pass) || (b.avgPf - a.avgPf));
const best = out.find((o) => o.pass) || out[0];
const report = {
  generatedAt: new Date().toISOString(),
  strategy: strat.name, strategyId: strat.id,
  grid: { TP: TPS, SL: SLS, maxLegs: LEGS },
  method: '5분봉 3,000봉(약 10일)에서 최근 1,500봉(IS)/앞 1,500봉(OOS) 분할, 골드·비트코인 평균 PF 기준',
  best,
  top10: out.slice(0, 10),
};
fs.writeFileSync(path.join(ROOT, 'docs', 'optimizer-report.json'), JSON.stringify(report, null, 2));
console.log('best:', JSON.stringify({ tp: best.tp, sl: best.sl, legs: best.legs, pf: best.avgPf, wr: best.avgWr, oosPf: best.avgOosPf, mdd: best.worstMdd, pass: best.pass }));
for (const o of out.slice(0, 12)) {
  console.log(`TP$${o.tp} SL$${o.sl} legs${o.legs} wr=${o.avgWr}% pf=${o.avgPf} is=${o.avgIsPf} oos=${o.avgOosPf} mdd=${o.worstMdd}% ret=${o.avgReturnPct}% pass=${o.pass}`);
}
