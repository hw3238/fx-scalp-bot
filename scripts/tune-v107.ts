/**
 * v1.0.7 파라미터 탐색 — 고정 익절·빠른 확정을 없앤 뒤(추적·모멘텀 청산만) 기법별 청산 배수를 다시 맞춘다.
 *
 * 실행: npm run tune:v107
 * 입력: data/fxpro-1m/*.json · data/fxpro-5m/*.json (FxPro-MT5 515860831)
 * 출력: docs/tuning-v1.0.7.json (기법별 1~3순위 + 전체 표본)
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

const combine = (stats: StrategyStats[]): PoolScore => {
  const trades = stats.reduce((a, r) => a + r.trades, 0);
  const wins = stats.reduce((a, r) => a + r.wins, 0);
  const gw = stats.reduce((a, r) => a + r.avgWin * r.wins, 0);
  const gl = stats.reduce((a, r) => a + r.avgLoss * r.losses, 0);
  const pf = gl > 0 ? gw / gl : gw > 0 ? 99 : 0;
  const winRate = trades ? wins / trades : 0;
  const netPct = stats.reduce((a, r) => a + r.netPct, 0);
  const mddPct = Math.max(...stats.map((r) => r.mddPct), 0);
  return {
    id: stats[0]?.id as PoolScore['id'],
    trades,
    winRate,
    profitFactor: Number(pf.toFixed(2)),
    netPct: Number(netPct.toFixed(2)),
    netUsd: Number(stats.reduce((a, r) => a + r.netUsd, 0).toFixed(2)),
    mddPct: Number(mddPct.toFixed(2)),
    score: scoreOf({ winRate, profitFactor: pf, netPct, mddPct, trades }),
  };
};

const GATE: Record<Timeframe, number> = { '1m': 1.2, '5m': 2.0 };
const HOLDS: Record<Timeframe, number[]> = { '1m': [45, 90], '5m': [24, 48] };
const ARM = [0.5, 0.8, 1.2, 1.6, 2.0];
const TRAIL = [0.4, 0.6, 0.8, 1.1];
const SL = [1.0, 1.5, 2.0];

const out: Record<string, unknown> = { generatedAt: new Date().toISOString(), objective: 'scoreOf(승률·손익비·수익률·낙폭) · 추적/모멘텀 청산만', grid: { armAtr: ARM, trailAtr: TRAIL, slAtr: SL }, pools: {} };

for (const tf of ['1m', '5m'] as const) {
  const rows: unknown[] = [];
  for (const def of POOLS[tf]) {
    const results: { params: Partial<StrategyParams>; stats: PoolScore }[] = [];
    for (const armAtr of ARM) {
      for (const trailAtr of TRAIL) {
        for (const slAtr of SL) {
          for (const hold of HOLDS[tf]) {
            const params: StrategyParams = {
              ...def.params,
              tpAtr: 0,
              armAtr,
              trailAtr,
              slAtr,
              maxHoldBars: hold,
              minAtrSpread: GATE[tf],
            };
            const stats = frames.map((frame, i) =>
              simulateCycle(def, frame, indices[i][tf], params, { mode: 'wave' }),
            );
            results.push({ params: { armAtr, trailAtr, slAtr, maxHoldBars: hold }, stats: combine(stats) });
          }
        }
      }
    }
    const ranked = results.filter((r) => r.stats.trades >= 60).sort((a, b) => b.stats.score - a.stats.score);
    // 위험 상한을 둔 선별 — 승률 45% 이상 · 낙폭 20% 이하 · 60사이클 이상 중 점수 최고.
    // (승률 25%·낙폭 33%짜리 복권형 조합은 실계좌 $15.96 에 쓸 수 없다.)
    const safe = ranked.filter((r) => r.stats.winRate >= 0.45 && r.stats.mddPct <= 20);
    const fallback = ranked.filter((r) => r.stats.winRate >= 0.35 && r.stats.mddPct <= 30);
    const pool = safe.length > 0 ? safe : fallback;
    const top = (pool.length > 0 ? pool : ranked).slice(0, 3);
    const best = top[0];
    const capped = pool.length === 0;
    rows.push({
      id: def.id,
      tf,
      base: def.params,
      best: best
        ? {
            params: { ...best.params, tpAtr: 0, minAtrSpread: GATE[tf], stackStepAtr: def.params.stackStepAtr, stackSpreadMult: def.params.stackSpreadMult, legRiskPct: def.params.legRiskPct, maxCycleLossPct: def.params.maxCycleLossPct, beAtr: 0, giveBackAtr: def.params.giveBackAtr, cooldownBars: def.params.cooldownBars },
            stats: best.stats,
          }
        : null,
      top: top.map((t) => ({ ...t.params, trades: t.stats.trades, winRate: Number((t.stats.winRate * 100).toFixed(1)), pf: t.stats.profitFactor, netPct: t.stats.netPct, mddPct: t.stats.mddPct, score: t.stats.score })),
      riskCapped: capped,
      combos: results.length,
    });
    const b = best?.stats;
    console.log(
      `${tf} ${def.short.padEnd(10)} → arm ${best?.params.armAtr} trail ${best?.params.trailAtr} sl ${best?.params.slAtr} hold ${best?.params.maxHoldBars}` +
        (b ? ` · ${b.trades}회 ${(b.winRate * 100).toFixed(1)}% PF ${b.profitFactor} ${b.netPct}% MDD ${b.mddPct}% 점수 ${b.score}${capped ? ' (위험 상한 미달)' : ''}` : ' · 후보 없음'),
    );
  }
  (out.pools as Record<string, unknown>)[tf] = rows;

  // 게이트 민감도 — 같은 기법·같은 청산 배수에서 변동성 게이트만 바꾼 결과.
  const sensitivity: unknown[] = [];
  for (const row of rows as { id: string; best: { params: StrategyParams } | null }[]) {
    if (!row.best) continue;
    const def = POOLS[tf].find((d) => d.id === row.id)!;
    const line: Record<string, unknown> = { id: def.id, short: def.short };
    for (const gate of [1.2, 2.0, 3.0, 4.0, 6.0, 8.0]) {
      const params: StrategyParams = { ...row.best.params, minAtrSpread: gate };
      const stats = frames.map((frame, i) => simulateCycle(def, frame, indices[i][tf], params, { mode: 'wave' }));
      const c = combine(stats);
      line[String(gate)] = { trades: c.trades, winRate: Number((c.winRate * 100).toFixed(1)), pf: c.profitFactor, netPct: c.netPct, mddPct: c.mddPct };
    }
    sensitivity.push(line);
  }
  (out as Record<string, unknown>)[`gateSensitivity_${tf}`] = sensitivity;
}

fs.writeFileSync(path.join(DOCS, 'tuning-v1.0.7.json'), JSON.stringify(out, null, 2) + '\n');
console.log('\ndocs/tuning-v1.0.7.json 저장');
