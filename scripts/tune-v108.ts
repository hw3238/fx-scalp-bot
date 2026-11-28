/**
 * v1.0.8 파라미터 탐색 — 실시간 단기 모멘텀 스캘핑(m1/m5-momentum-scalp)만 집중 탐색한다.
 *
 * 탐색축
 *  - momentumThreshold : 방향을 확정하는 점수 기준 (0.08 = 거의 항상, 1.0 = 확실한 추세만)
 *  - minAtrSpread      : 변동성 게이트 (ATR ÷ 왕복 스프레드)
 *  - armAtr            : 빠른 익절 가동선 (ATR 배수)
 *  - armSpreadMult     : 가동선 하한 = 왕복 스프레드 배수 (순수익이 비용을 확실히 넘게)
 *  - trailAtr          : 최고 수익 대비 되돌림
 *  - slAtr / stackStepAtr / maxHoldBars
 *
 * 실행: npm run tune:v108
 * 출력: docs/tuning-v1.0.8.json
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  POOLS,
  buildTf,
  scoreOf,
  simulateCycle,
  type Frame,
  type PoolScore,
  type StrategyParams,
  type StrategyStats,
  type StrategyDef,
  type Timeframe,
} from '../src/lib/strategies';
import type { SymbolKey } from '../src/lib/types';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'data');
const DOCS = path.join(ROOT, 'docs');

type CandleRow = { t: number; o: number; h: number; l: number; c: number; v: number };
const load = (file: string): CandleRow[] => (JSON.parse(fs.readFileSync(file, 'utf8')) as { candles: CandleRow[] }).candles;

const sets = [
  { key: 'XAUUSD' as SymbolKey, broker: 'GOLD', spread: 0.34, m1: load(path.join(DATA, 'fxpro-1m', 'GOLD_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'GOLD_5m.json')) },
  { key: 'XAUUSD' as SymbolKey, broker: 'GOLD365', spread: 0.45, m1: load(path.join(DATA, 'fxpro-1m', 'GOLD365_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'GOLD365_5m.json')) },
  { key: 'BTCUSD' as SymbolKey, broker: 'BITCOIN', spread: 15, m1: load(path.join(DATA, 'fxpro-1m', 'BITCOIN_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'BITCOIN_5m.json')) },
  { key: 'EURUSD' as SymbolKey, broker: 'EURUSD', spread: 0.00007, m1: load(path.join(DATA, 'fxpro-1m', 'EURUSD_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'EURUSD_5m.json')) },
];
const frames: Frame[] = sets.map((s) => ({ symbol: s.key, m1: s.m1, m5: s.m5, spread: s.spread }));
const indices = frames.map((f) => ({ '1m': buildTf(f.m1, '1m'), '5m': buildTf(f.m5, '5m') }));

const combine = (stats: StrategyStats[], id: string): PoolScore => {
  const trades = stats.reduce((a, r) => a + r.trades, 0);
  const wins = stats.reduce((a, r) => a + r.wins, 0);
  const gw = stats.reduce((a, r) => a + r.avgWin * r.wins, 0);
  const gl = stats.reduce((a, r) => a + r.avgLoss * r.losses, 0);
  const pf = gl > 0 ? gw / gl : gw > 0 ? 99 : 0;
  const winRate = trades ? wins / trades : 0;
  const netPct = stats.reduce((a, r) => a + r.netPct, 0);
  const mddPct = Math.max(...stats.map((r) => r.mddPct), 0);
  return {
    id: id as PoolScore['id'],
    trades,
    winRate,
    profitFactor: Number(pf.toFixed(2)),
    netPct: Number(netPct.toFixed(2)),
    netUsd: Number(stats.reduce((a, r) => a + r.netUsd, 0).toFixed(2)),
    mddPct: Number(mddPct.toFixed(2)),
    score: scoreOf({ winRate, profitFactor: pf, netPct, mddPct, trades }),
  };
};

const GRID = {
  momentumThreshold: [0.08, 0.3, 0.6, 1.0],
  minAtrSpread: [1.2, 2.0, 3.0, 4.0],
  armAtr: [0.3, 0.5],
  armSpreadMult: [0, 1.3],
  trailAtr: [0.14, 0.3],
  slAtr: [0.9, 1.2],
  stackStepAtr: [0.35, 0.7],
  maxHoldBars: { '1m': [20, 40], '5m': [12, 24] } as Record<Timeframe, number[]>,
};

const out: Record<string, unknown> = {
  generatedAt: new Date().toISOString(),
  objective: 'scoreOf(승률·손익비·수익률·낙폭) · 무공백(쿨다운 0) · 왕복 스프레드 전액 차감',
  grid: GRID,
  pools: {},
};

for (const tf of ['1m', '5m'] as const) {
  const base = POOLS[tf][0];
  if (!base.id.includes('momentum-scalp')) throw new Error(`${tf} 첫 기법이 모멘텀 스캘핑이 아닙니다: ${base.id}`);
  const results: { params: Partial<StrategyParams>; stats: PoolScore }[] = [];
  for (const momentumThreshold of GRID.momentumThreshold) {
    for (const minAtrSpread of GRID.minAtrSpread) {
      for (const armAtr of GRID.armAtr) {
        for (const armSpreadMult of GRID.armSpreadMult) {
          for (const trailAtr of GRID.trailAtr) {
            for (const slAtr of GRID.slAtr) {
              for (const stackStepAtr of GRID.stackStepAtr) {
                for (const maxHoldBars of GRID.maxHoldBars[tf]) {
                  const params: StrategyParams = {
                    ...base.params,
                    momentumThreshold,
                    minAtrSpread,
                    armAtr,
                    armSpreadMult,
                    trailAtr,
                    slAtr,
                    stackStepAtr,
                    maxHoldBars,
                  };
                  const def: StrategyDef = { ...base, params };
                  const stats = frames.map((frame, i) => simulateCycle(def, frame, indices[i][tf], params, { mode: 'wave' }));
                  results.push({ params: { momentumThreshold, minAtrSpread, armAtr, armSpreadMult, trailAtr, slAtr, stackStepAtr, maxHoldBars }, stats: combine(stats, base.id) });
                }
              }
            }
          }
        }
      }
    }
  }

  const ranked = results.filter((r) => r.stats.trades >= 60).sort((a, b) => b.stats.score - a.stats.score);
  // 실계좌에 쓸 수 있는 후보: 순손익이 플러스이고 낙폭이 5분봉 20% / 1분봉 40% 이하
  const mddCap = tf === '1m' ? 40 : 20;
  const profitable = ranked.filter((r) => r.stats.netPct > 0 && r.stats.mddPct <= mddCap && r.stats.winRate >= 0.45);
  const top = (profitable.length > 0 ? profitable : ranked).slice(0, 5);
  (out.pools as Record<string, unknown>)[tf] = {
    base: base.params,
    combos: results.length,
    profitableCombos: profitable.length,
    best: top[0] ?? null,
    top,
  };
  console.log(`\n=== ${tf} 모멘텀 스캘프 — ${results.length}조합 · 순손익+ 후보 ${profitable.length}개 ===`);
  for (const [i, r] of top.entries()) {
    const p = r.params as Record<string, number>;
    console.log(
      `${i + 1}. thr ${p.momentumThreshold} gate ${p.minAtrSpread} arm ${p.armAtr}×spread${p.armSpreadMult} trail ${p.trailAtr} sl ${p.slAtr} step ${p.stackStepAtr} hold ${p.maxHoldBars}` +
        ` · ${r.stats.trades}회 승률 ${(r.stats.winRate * 100).toFixed(1)}% PF ${r.stats.profitFactor} ${r.stats.netPct}% MDD ${r.stats.mddPct}% 점수 ${r.stats.score}`,
    );
  }
  // 기본값(v1.0.8 초기)의 성적도 함께 남긴다 — 왜 바꿨는지 근거.
  const initial = results.find((r) => {
    const p = r.params as Record<string, number>;
    return p.momentumThreshold === 0.08 && p.minAtrSpread === (tf === '1m' ? 1.2 : 2.0) && p.armAtr === (tf === '1m' ? 0.3 : 0.35) && p.armSpreadMult === 1.3 && p.trailAtr === (tf === '1m' ? 0.14 : 0.18) && p.slAtr === (tf === '1m' ? 0.9 : 1.1) && p.stackStepAtr === 0.35;
  });
  (out.pools as Record<string, unknown>)[`${tf}_initial`] = initial ?? null;
  if (initial) {
    console.log(`   (초기 기본값: ${initial.stats.trades}회 ${(initial.stats.winRate * 100).toFixed(1)}% PF ${initial.stats.profitFactor} ${initial.stats.netPct}% MDD ${initial.stats.mddPct}%)`);
  }
}

fs.writeFileSync(path.join(DOCS, 'tuning-v1.0.8.json'), JSON.stringify(out, null, 2) + '\n');
console.log('\ndocs/tuning-v1.0.8.json 저장');
