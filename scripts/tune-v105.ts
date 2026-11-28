/**
 * v1.0.5 기법 파라미터 탐색 — 학습 70% / 구간외 30%
 * 실행: npm run tune:v105
 * 출력: docs/tuning-v1.0.5.json · 콘솔 상위 조합
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  STRATEGIES,
  buildMtf,
  simulateStrategy,
  type Frame,
  type StrategyParams,
  type StrategyStats,
} from '../src/lib/strategies';
import type { SymbolKey } from '../src/lib/types';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
type Row = { t: number; o: number; h: number; l: number; c: number; v: number };
const load = (f: string): Row[] => JSON.parse(fs.readFileSync(f, 'utf8')).candles;

const sets: { key: SymbolKey; broker: string; spread: number; m1: Row[]; m5: Row[] }[] = [
  { key: 'XAUUSD', broker: 'GOLD', spread: 0.34, m1: load(path.join(ROOT, 'data/fxpro-1m/GOLD_1m.json')), m5: load(path.join(ROOT, 'data/fxpro-5m/GOLD_5m.json')) },
  { key: 'XAUUSD', broker: 'GOLD365', spread: 0.45, m1: load(path.join(ROOT, 'data/fxpro-1m/GOLD365_1m.json')), m5: load(path.join(ROOT, 'data/fxpro-5m/GOLD365_5m.json')) },
  { key: 'BTCUSD', broker: 'BITCOIN', spread: 15, m1: load(path.join(ROOT, 'data/fxpro-1m/BITCOIN_1m.json')), m5: load(path.join(ROOT, 'data/fxpro-5m/BITCOIN_5m.json')) },
  { key: 'EURUSD', broker: 'EURUSD', spread: 0.00007, m1: load(path.join(ROOT, 'data/fxpro-1m/EURUSD_1m.json')), m5: load(path.join(ROOT, 'data/fxpro-5m/EURUSD_5m.json')) },
];

const cut = (rows: Row[], ratio: number) => {
  const i = Math.floor(rows.length * ratio);
  return [rows.slice(0, i), rows.slice(i)];
};

const splits = sets.map((s) => {
  const [head, tail] = cut(s.m1, 0.7);
  const [head5] = cut(s.m5, 0.7);
  return {
    broker: s.broker,
    train: buildMtf(head, head5),
    test: buildMtf(tail, s.m5),
    trainFrame: { symbol: s.key, m1: head, m5: head5, spread: s.spread } as Frame,
    testFrame: { symbol: s.key, m1: tail, m5: s.m5, spread: s.spread } as Frame,
  };
});

const grid = {
  exitTf: ['m1', 'm5'] as const,
  tpAtr: [1.6, 2.4, 3.2],
  slAtr: [1.0, 1.3, 1.8],
  maxHoldBars: [60, 120],
  minAtrSpread: [3, 4, 5],
  beAtr: [0, 0.4, 0.6],
  trailAtr: [0.5, 0.7, 0.9],
};

function combine(stats: StrategyStats[]) {
  const trades = stats.reduce((a, r) => a + r.trades, 0);
  const wins = stats.reduce((a, r) => a + r.wins, 0);
  const gw = stats.reduce((a, r) => a + r.avgWin * r.wins, 0);
  const gl = stats.reduce((a, r) => a + r.avgLoss * r.losses, 0);
  const netPct = stats.reduce((a, r) => a + r.netPct, 0);
  const mdd = Math.max(...stats.map((r) => r.mddPct));
  const winRate = trades ? wins / trades : 0;
  const pf = gl > 0 ? gw / gl : gw > 0 ? 99 : 0;
  return { trades, winRate, pf, netPct, mdd };
}

const results: any[] = [];
for (const def of STRATEGIES) {
  const combos: { params: StrategyParams; train: ReturnType<typeof combine>; test: ReturnType<typeof combine>; score: number }[] = [];
  for (const exitTf of grid.exitTf)
    for (const tpAtr of grid.tpAtr)
      for (const slAtr of grid.slAtr)
        for (const maxHoldBars of grid.maxHoldBars)
          for (const minAtrSpread of grid.minAtrSpread)
            for (const beAtr of grid.beAtr)
              for (const trailAtr of grid.trailAtr) {
                const params: StrategyParams = {
                  exitTf, tpAtr, slAtr, maxHoldBars, minAtrSpread, beAtr, trailAtr,
                  armAtr: def.params.armAtr,
                  giveBackAtr: def.params.giveBackAtr,
                  cooldownBars: def.params.cooldownBars,
                };
                const tr = splits.map((s) => simulateStrategy(def, s.trainFrame, s.train, params));
                const train = combine(tr);
                if (train.trades < 25) continue;
                const te = splits.map((s) => simulateStrategy(def, s.testFrame, s.test, params));
                const test = combine(te);
                // 학습 점수 + 검증 점수(승률·손익비) 가중 — 과최적화를 억제한다.
                // 학습·검증 모두 손익비 1 근처를 넘는 조합만 후보로 두고, 그 안에서 승률을 우선한다.
                const eligible = train.pf >= 0.95 && test.pf >= 1 && train.netPct > -2 && test.trades >= 10;
                const score = eligible
                  ? 60 + train.winRate * 40 + test.winRate * 40 + Math.min(train.pf, 2.5) * 12 + Math.min(test.pf, 2.5) * 18 +
                    Math.max(Math.min(test.netPct, 15), -15) * 0.6
                  : train.winRate * 30 + test.winRate * 25 + Math.min(train.pf, 2) * 10 + Math.min(test.pf, 2) * 12 +
                    Math.max(Math.min(train.netPct, 20), -20) * 0.3;
                combos.push({ params, train, test, score: Number(score.toFixed(2)), eligible } as any);
              }
  combos.sort((a, b) => b.score - a.score);
  const best = combos[0];
  results.push({ id: def.id, name: def.name, best, top: combos.slice(0, 8) });
  console.log(`\n=== ${def.short} ===`);
  const eligibleCount = combos.filter((c: any) => c.eligible).length;
  console.log(`  (학습·검증 PF 기준 통과 ${eligibleCount}개 / 전체 ${combos.length}개)`);
  for (const c of combos.slice(0, 6)) {
    console.log(
      `${c.params.exitTf} TP ${c.params.tpAtr} SL ${c.params.slAtr} hold ${c.params.maxHoldBars} minAtrSpread ${c.params.minAtrSpread} BE ${c.params.beAtr} TR ${c.params.trailAtr}` +
        ` | 학습 승률 ${(c.train.winRate * 100).toFixed(1)}% PF ${c.train.pf.toFixed(2)} ${c.train.netPct.toFixed(1)}% ${c.train.trades}회` +
        ` | 검증 승률 ${(c.test.winRate * 100).toFixed(1)}% PF ${c.test.pf.toFixed(2)} ${c.test.netPct.toFixed(1)}% ${c.test.trades}회 | ${c.score}`,
    );
  }
}

fs.writeFileSync(path.join(ROOT, 'docs/tuning-v1.0.5.json'), JSON.stringify({ generatedAt: new Date().toISOString(), grid, results }, null, 2) + '\n');
console.log('\ndocs/tuning-v1.0.5.json 저장');
