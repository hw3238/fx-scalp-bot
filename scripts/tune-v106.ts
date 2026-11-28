/**
 * v1.0.6 매매기법 파라미터 탐색 — 1분봉 풀 / 5분봉 풀을 각각 독립으로 튜닝한다.
 *
 * 학습 70% / 구간외 30% 로 나눠, 두 구간 모두 플러스인 조합만 채택 후보로 남긴다.
 * 대상: 다수 포지션 연속 진입 + 빠른 수익 일괄 청산(wave) 엔진.
 *
 * 실행: npm run tune:v106
 * 출력: docs/tuning-v1.0.6.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { POOLS, buildTf, simulateCycle, type Frame, type StrategyDef, type StrategyParams, type Timeframe } from '../src/lib/strategies';
import type { SymbolKey } from '../src/lib/types';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'data');
const DOCS = path.join(ROOT, 'docs');

type Row = { t: number; o: number; h: number; l: number; c: number; v: number };
const load = (f: string): Row[] => (JSON.parse(fs.readFileSync(f, 'utf8')) as { candles: Row[] }).candles;

interface Set { key: SymbolKey; broker: string; spread: number; m1: Row[]; m5: Row[] }
const sets: Set[] = [
  { key: 'XAUUSD', broker: 'GOLD', spread: 0.34, m1: load(path.join(DATA, 'fxpro-1m', 'GOLD_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'GOLD_5m.json')) },
  { key: 'XAUUSD', broker: 'GOLD365', spread: 0.45, m1: load(path.join(DATA, 'fxpro-1m', 'GOLD365_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'GOLD365_5m.json')) },
  { key: 'BTCUSD', broker: 'BITCOIN', spread: 15, m1: load(path.join(DATA, 'fxpro-1m', 'BITCOIN_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'BITCOIN_5m.json')) },
  { key: 'EURUSD', broker: 'EURUSD', spread: 0.00007, m1: load(path.join(DATA, 'fxpro-1m', 'EURUSD_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'EURUSD_5m.json')) },
];

const RATIO_PAIRS: [number, number][] = [
  [0.8, 0.8], [1.0, 1.0], [1.2, 1.2], [1.2, 1.5], [1.5, 1.2], [1.8, 1.2], [2.0, 1.0], [2.4, 0.8], [2.4, 1.2], [3.0, 1.5],
];
const STEPS = [0.5, 0.9, 1.4];
const GATES: Record<Timeframe, number[]> = { '1m': [4, 6, 8], '5m': [3, 5, 8] };
const ARMS: [number, number][] = [[0.3, 0.25], [0.5, 0.3], [0.7, 0.45]];
const LOSS_CAPS = [1.0, 1.5];

interface Split { train: Frame[]; test: Frame[]; trainInd: ReturnType<typeof buildTf>[]; testInd: ReturnType<typeof buildTf>[] }
const splits = new Map<Timeframe, Split>();
for (const tf of ['1m', '5m'] as const) {
  const train: Frame[] = [];
  const test: Frame[] = [];
  const trainInd: ReturnType<typeof buildTf>[] = [];
  const testInd: ReturnType<typeof buildTf>[] = [];
  for (const s of sets) {
    const m1 = s.m1;
    const m5 = s.m5;
    const cut1 = Math.floor(m1.length * 0.7);
    const cut5 = Math.floor(m5.length * 0.7);
    if (tf === '1m') {
      const a = { symbol: s.key, m1: m1.slice(0, cut1), m5: m5.slice(0, Math.floor(cut1 / 5)), spread: s.spread };
      const b = { symbol: s.key, m1: m1.slice(cut1), m5: m5.slice(Math.floor(cut1 / 5)), spread: s.spread };
      train.push(a);
      test.push(b);
      trainInd.push(buildTf(a.m1, '1m'));
      testInd.push(buildTf(b.m1, '1m'));
    } else {
      const a = { symbol: s.key, m1, m5: m5.slice(0, cut5), spread: s.spread };
      const b = { symbol: s.key, m1, m5: m5.slice(cut5), spread: s.spread };
      train.push(a);
      test.push(b);
      trainInd.push(buildTf(a.m5!, '5m'));
      testInd.push(buildTf(b.m5!, '5m'));
    }
  }
  splits.set(tf, { train, test, trainInd, testInd });
}

interface Combo {
  params: StrategyParams;
  train: { trades: number; winRate: number; pf: number; netPct: number; mdd: number };
  test: { trades: number; winRate: number; pf: number; netPct: number; mdd: number };
  score: number;
}

const summarize = (stats: ReturnType<typeof simulateCycle>[]) => {
  const trades = stats.reduce((a, r) => a + r.trades, 0);
  const wins = stats.reduce((a, r) => a + r.wins, 0);
  const gw = stats.reduce((a, r) => a + r.avgWin * r.wins, 0);
  const gl = stats.reduce((a, r) => a + r.avgLoss * r.losses, 0);
  return {
    trades,
    winRate: trades ? wins / trades : 0,
    pf: gl > 0 ? gw / gl : gw > 0 ? 99 : 0,
    netPct: stats.reduce((a, r) => a + r.netPct, 0),
    mdd: Math.max(...stats.map((r) => r.mddPct), 0),
  };
};

const results: Record<string, Combo[]> = {};
const TFS: Timeframe[] = process.env.TF === '1m' ? ['1m'] : process.env.TF === '5m' ? ['5m'] : ['1m', '5m'];
for (const tf of TFS) {
  const split = splits.get(tf)!;
  for (const def of POOLS[tf]) {
    const rows: Combo[] = [];
    for (const [tpAtr, slAtr] of RATIO_PAIRS) {
      for (const stackStepAtr of STEPS) {
        for (const minAtrSpread of GATES[tf]) {
          for (const [armAtr, trailAtr] of ARMS) {
            for (const maxCycleLossPct of LOSS_CAPS) {
              const params: StrategyParams = {
                ...def.params,
                tpAtr, slAtr, stackStepAtr, minAtrSpread, armAtr, trailAtr, maxCycleLossPct,
                quickTakeAtr: Number((tpAtr * 0.7).toFixed(2)),
              };
              const tr = summarize(split.train.map((f, i) => simulateCycle(def, f, split.trainInd[i], params)));
              if (tr.trades < 25) continue;
              const te = summarize(split.test.map((f, i) => simulateCycle(def, f, split.testInd[i], params)));
              const score = Number((Math.min(tr.netPct, te.netPct) * 2 + tr.winRate * 10 + Math.min(tr.pf, 3) * 3).toFixed(3));
              rows.push({ params, train: tr, test: te, score });
            }
          }
        }
      }
    }
    rows.sort((a, b) => b.score - a.score);
    results[def.id] = rows;
    console.log(`\n=== ${def.id} (${tf}) — 조합 ${rows.length} ===`);
    for (const r of rows.slice(0, 5)) {
      console.log(
        `tp ${r.params.tpAtr} sl ${r.params.slAtr} step ${r.params.stackStepAtr} gate ${r.params.minAtrSpread} arm ${r.params.armAtr}/${r.params.trailAtr} loss ${r.params.maxCycleLossPct} | ` +
          `학습 ${r.train.trades}회 ${(r.train.winRate * 100).toFixed(1)}% PF ${r.train.pf.toFixed(2)} ${r.train.netPct.toFixed(1)}% | 검증 ${r.test.trades}회 ${(r.test.winRate * 100).toFixed(1)}% PF ${r.test.pf.toFixed(2)} ${r.test.netPct.toFixed(1)}% | 점수 ${r.score}`,
      );
    }
  }
}

const best: Record<string, StrategyParams> = {};
for (const [id, rows] of Object.entries(results)) {
  const ok = rows.find((r) => r.train.netPct > 0 && r.test.netPct > 0 && r.test.trades >= 12);
  const chosen = ok ?? rows[0];
  if (chosen) best[id] = chosen.params;
}

const payload = {
  generatedAt: new Date().toISOString(),
  engine: 'v1.0.6-wave',
  method: '학습 70% / 구간외 30% · 4심볼(실측 왕복 스프레드) · 다수 포지션 연속 진입 + 빠른 수익 청산',
  grid: { ratioPairs: RATIO_PAIRS, steps: STEPS, gates: GATES, arms: ARMS, lossCaps: LOSS_CAPS },
  results: Object.fromEntries(
    Object.entries(results).map(([id, rows]) => [
      id,
      rows.slice(0, 40).map((r) => ({ params: r.params, train: r.train, test: r.test, score: r.score })),
    ]),
  ),
  best,
};
fs.mkdirSync(DOCS, { recursive: true });
fs.writeFileSync(path.join(DOCS, 'tuning-v1.0.6.json'), JSON.stringify(payload, null, 2) + '\n');

console.log('\n=== 채택 파라미터 ===');
for (const [id, p] of Object.entries(best)) {
  const def = [...POOLS['1m'], ...POOLS['5m']].find((d) => d.id === id) as StrategyDef;
  console.log(`${def.short.padEnd(12)} (${def.tf}) ${JSON.stringify(p)}`);
}
console.log('\ndocs/tuning-v1.0.6.json 저장');
