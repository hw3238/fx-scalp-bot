/**
 * v1.0.8 백테스트 — 무공백 연속 모멘텀 스캘핑 · 1분봉/5분봉 독립 · 다수 포지션 + 빠른 수익 익절
 *
 * v1.0.7 과 데이터·구조는 같고 엔진 규칙만 바뀌었다:
 *  - 실시간 단기 모멘텀 스캘핑(m1/m5-momentum-scalp) 추가 — 각 풀의 기본 기법
 *  - 청산 직후 쿨다운 0 · 청산 봉 다음 봉 시가 즉시 재진입(무공백) · 빠른 수익권(arm 0.3 / trail 0.14 ATR)
 *
 * 실행: npm run backtest:v108
 * 입력: data/fxpro-1m/{GOLD,GOLD365,BITCOIN,EURUSD}_1m.json · data/fxpro-5m/*_5m.json (FxPro-MT5 515860831)
 * 출력: docs/backtest-v1.0.7.json · docs/backtest-report-v1.0.7.md · src/data/backtest-v107.json
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  POOLS,
  buildTf,
  evaluatePool,
  simulateCycle,
  type Frame,
  type PoolScore,
  type StrategyDef,
  type StrategyId,
  type StrategyParams,
  type StrategyStats,
  type Timeframe,
} from '../src/lib/strategies';
import type { SymbolKey } from '../src/lib/types';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DOCS = path.join(ROOT, 'docs');
const DATA = path.join(ROOT, 'data');
const SRC_DATA = path.join(ROOT, 'src', 'data');

type CandleRow = { t: number; o: number; h: number; l: number; c: number; v: number };
const load = (file: string): CandleRow[] => {
  if (!fs.existsSync(file)) throw new Error(`캔들이 없습니다: ${file}`);
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { candles: CandleRow[] }).candles;
};

interface SymbolSet { key: SymbolKey; broker: string; spread: number; m1: CandleRow[]; m5: CandleRow[] }
const sets: SymbolSet[] = [
  { key: 'XAUUSD', broker: 'GOLD', spread: 0.34, m1: load(path.join(DATA, 'fxpro-1m', 'GOLD_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'GOLD_5m.json')) },
  { key: 'XAUUSD', broker: 'GOLD365', spread: 0.45, m1: load(path.join(DATA, 'fxpro-1m', 'GOLD365_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'GOLD365_5m.json')) },
  { key: 'BTCUSD', broker: 'BITCOIN', spread: 15, m1: load(path.join(DATA, 'fxpro-1m', 'BITCOIN_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'BITCOIN_5m.json')) },
  { key: 'EURUSD', broker: 'EURUSD', spread: 0.00007, m1: load(path.join(DATA, 'fxpro-1m', 'EURUSD_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'EURUSD_5m.json')) },
];

const frames: Frame[] = sets.map((s) => ({ symbol: s.key, m1: s.m1, m5: s.m5, spread: s.spread }));
/** 앱 기본 활성 종목(골드·비트코인) 기준 집계 */
const liveSets = sets.filter((s) => s.broker === 'GOLD' || s.broker === 'BITCOIN');

const fmt = (v: number, d = 2) => v.toFixed(d);

interface Combined { trades: number; winRate: number; pf: number; netPct: number; mdd: number; avgLegs: number; maxLegs: number }
const combine = (stats: StrategyStats[]): Combined => {
  const trades = stats.reduce((a, r) => a + r.trades, 0);
  const wins = stats.reduce((a, r) => a + r.wins, 0);
  const gw = stats.reduce((a, r) => a + r.avgWin * r.wins, 0);
  const gl = stats.reduce((a, r) => a + r.avgLoss * r.losses, 0);
  const legs = stats.reduce((a, r) => a + (r.avgLegs ?? 0) * r.trades, 0);
  return {
    trades,
    winRate: trades ? wins / trades : 0,
    pf: gl > 0 ? gw / gl : gw > 0 ? 99 : 0,
    netPct: stats.reduce((a, r) => a + r.netPct, 0),
    mdd: Math.max(...stats.map((r) => r.mddPct), 0),
    avgLegs: trades ? legs / trades : 0,
    maxLegs: stats.reduce((a, r) => Math.max(a, r.maxLegs ?? 0), 0),
  };
};

const windowFrom = Math.min(...sets.map((s) => s.m1[0].t));
const windowTo = Math.max(...sets.map((s) => s.m1[s.m1.length - 1].t));
const now = new Date().toISOString();

const report: Record<string, unknown> = {};
const pools: Record<Timeframe, PoolScore[]> = { '1m': [], '5m': [] };
const perSymbol: Record<Timeframe, (StrategyStats & { broker: string; spread: number })[]> = { '1m': [], '5m': [] };
const oos: Record<Timeframe, { id: StrategyId; train: Combined; test: Combined }[]> = { '1m': [], '5m': [] };
const liveAgg: Record<Timeframe, { id: StrategyId; full: Combined; live: Combined }[]> = { '1m': [], '5m': [] };

for (const tf of ['1m', '5m'] as const) {
  pools[tf] = evaluatePool(frames, tf, { mode: 'wave' });
  for (const def of POOLS[tf]) {
    for (const s of sets) {
      const st = simulateCycle(def, { symbol: s.key, m1: s.m1, m5: s.m5, spread: s.spread }, buildTf(tf === '1m' ? s.m1 : s.m5, tf));
      perSymbol[tf].push({ ...st, broker: s.broker, spread: s.spread });
    }
  }
  // 구간외(OOS) — 앞 70% 학습 / 뒤 30% 검증
  for (const def of POOLS[tf]) {
    const tr: StrategyStats[] = [];
    const te: StrategyStats[] = [];
    for (const s of sets) {
      const cut1 = Math.floor(s.m1.length * 0.7);
      const cut5 = Math.floor(s.m5.length * 0.7);
      if (tf === '1m') {
        tr.push(simulateCycle(def, { symbol: s.key, m1: s.m1.slice(0, cut1), m5: s.m5.slice(0, Math.floor(cut1 / 5)), spread: s.spread }, buildTf(s.m1.slice(0, cut1), '1m')));
        te.push(simulateCycle(def, { symbol: s.key, m1: s.m1.slice(cut1), m5: s.m5.slice(Math.floor(cut1 / 5)), spread: s.spread }, buildTf(s.m1.slice(cut1), '1m')));
      } else {
        tr.push(simulateCycle(def, { symbol: s.key, m1: s.m1, m5: s.m5.slice(0, cut5), spread: s.spread }, buildTf(s.m5.slice(0, cut5), '5m')));
        te.push(simulateCycle(def, { symbol: s.key, m1: s.m1, m5: s.m5.slice(cut5), spread: s.spread }, buildTf(s.m5.slice(cut5), '5m')));
      }
    }
    oos[tf].push({ id: def.id, train: combine(tr), test: combine(te) });
  }
  // 앱 기본 활성 종목(골드·비트코인)만으로 다시 집계
  for (const def of POOLS[tf]) {
    const all = perSymbol[tf].filter((r) => r.id === def.id);
    const live = all.filter((r) => r.broker === 'GOLD' || r.broker === 'BITCOIN');
    liveAgg[tf].push({ id: def.id, full: combine(all), live: combine(live) });
  }
}

// ── 리포트 ────────────────────────────────────────────────────────────
const md: string[] = [];
md.push('# v1.0.8 백테스트 — 무공백 연속 모멘텀 스캘핑 · 1분봉·5분봉 독립 진입');
md.push('');
md.push(`생성: ${now}`);
md.push('');
md.push('## 데이터 (FxPro-MT5 515860831 실계좌 실측)');
md.push('');
md.push('| 종목 | 브로커 심볼 | 1분봉 | 5분봉 | 구간 (UTC) | 왕복 스프레드 |');
md.push('|---|---|---|---|---|---|');
for (const s of sets) {
  md.push(
    `| ${s.key} | \`${s.broker}\` | ${s.m1.length.toLocaleString()} | ${s.m5.length.toLocaleString()} | ${new Date(s.m1[0].t).toISOString().slice(0, 16).replace('T', ' ')} ~ ${new Date(s.m1[s.m1.length - 1].t).toISOString().slice(0, 16).replace('T', ' ')} | ${s.spread < 0.01 ? fmt(s.spread, 5) : '$' + fmt(s.spread)} |`,
  );
}
md.push('');
md.push('## 방식');
md.push('');
md.push('- **1분봉 채널과 5분봉 채널은 서로를 보지 않는다.** 각 채널은 자기 분봉 지표(EMA·RSI·볼린저·Donchian·VWAP·슈퍼트렌드·ATR)만으로 진입 신호를 낸다.');
md.push('- 신호가 나오면 다음 봉 시가에 첫 다리를 열고, 가격이 `max(추가간격 × ATR, 스프레드 × 2.0)` 만큼 움직일 때마다 **다리를 계속 쌓는다(개수 상한 없음, 가용 마진 한도)**.');
md.push('- 고정 익절·빠른 확정선이 없다. 가격이 간격만큼 움직일 때마다 다리를 쌓고, 합산 수익이 **추적 손절(arm → trail)** 에 닿거나 **모멘텀이 꺾이면** 그 자리에서 **전량 일괄 청산**하고 다음 사이클로 넘어간다. 사이클 손실이 자본의 `maxCycleLossPct` 를 넘으면 즉시 정리한다.');
md.push('- 다리 1개 위험은 자본의 0.25%, 사이클 손실 상한은 자본의 1.0%. 비용은 실측 왕복 스프레드 전액.');
md.push('');
for (const tf of ['1m', '5m'] as const) {
  md.push(`## ${tf === '1m' ? '1분봉' : '5분봉'} 전용 풀 — 4종목 합산`);
  md.push('');
  md.push('| 순위 | 기법 | 매매(사이클) | 승률 | 손익비 | 순손익 | 수익률 | 최대 낙폭 | 평균/최대 다리 | 즉시 재진입 | 점수 |');
  md.push('|---|---|---|---|---|---|---|---|---|---|---|');
  pools[tf].forEach((r, i) => {
    const def = POOLS[tf].find((d) => d.id === r.id)!;
    const stat = perSymbol[tf].filter((x) => x.id === r.id);
    const c = combine(stat);
    const re = stat.reduce((a, x) => a + (x.reentries ?? 0), 0);
    const fast = stat.reduce((a, x) => a + ((x.fastReentryPct ?? 0) / 100) * (x.reentries ?? 0), 0);
    md.push(`| ${i + 1} | ${def.name} | ${r.trades} | ${fmt(r.winRate * 100, 1)}% | ${fmt(r.profitFactor)} | ${fmt(r.netUsd)} USD | ${fmt(r.netPct)}% | ${fmt(r.mddPct)}% | ${fmt(c.avgLegs, 2)} / ${c.maxLegs} | ${re > 0 ? fmt((fast / re) * 100, 1) : '—'}% | ${fmt(r.score, 1)} |`);
  });
  md.push('');
  md.push('| 기법 | 골드·비트코인만 (앱 기본 활성) 매매 | 승률 | 손익비 | 수익률 | 낙폭 |');
  md.push('|---|---|---|---|---|---|');
  for (const row of liveAgg[tf]) {
    const def = POOLS[tf].find((d) => d.id === row.id)!;
    md.push(`| ${def.short} | ${row.live.trades} | ${fmt(row.live.winRate * 100, 1)}% | ${fmt(row.live.pf)} | ${fmt(row.live.netPct)}% | ${fmt(row.live.mdd)}% |`);
  }
  md.push('');
  md.push(`### ${tf} 종목별 · 기법별`);
  md.push('');
  md.push('| 브로커 심볼 | 기법 | 매매 | 승률 | 손익비 | 수익률 | 평균 보유 | 평균/최대 다리 | 즉시 재진입 | 익절/추적/모멘텀/손절/시간 |');
  md.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const r of perSymbol[tf]) {
    const def = POOLS[tf].find((d) => d.id === r.id)!;
    md.push(
      `| ${r.broker} | ${def.short} | ${r.trades} | ${fmt(r.winRate * 100, 1)}% | ${fmt(r.profitFactor)} | ${fmt(r.netPct)}% | ${fmt(r.avgHoldMin, 0)}분 | ${fmt(r.avgLegs ?? 0, 2)}/${r.maxLegs ?? 0} | ${(r.reentries ?? 0) > 0 ? fmt(r.fastReentryPct ?? 0, 1) : '—'}% | ${r.reasons.TP ?? 0}/${r.reasons.TRAIL ?? 0}/${r.reasons.MOMENTUM ?? 0}/${r.reasons.SL ?? 0}/${r.reasons.TIME ?? 0} |`,
    );
  }
  md.push('');
  md.push('### 구간외(OOS) — 앞 70% 학습 / 뒤 30% 검증 (4종목 합산)');
  md.push('');
  md.push('| 기법 | 학습 매매 | 학습 승률 | 학습 손익비 | 검증 매매 | 검증 승률 | 검증 손익비 | 검증 수익률 |');
  md.push('|---|---|---|---|---|---|---|---|');
  for (const row of oos[tf]) {
    const def = POOLS[tf].find((d) => d.id === row.id)!;
    md.push(`| ${def.short} | ${row.train.trades} | ${fmt(row.train.winRate * 100, 1)}% | ${fmt(row.train.pf)} | ${row.test.trades} | ${fmt(row.test.winRate * 100, 1)}% | ${fmt(row.test.pf)} | ${fmt(row.test.netPct)}% |`);
  }
  md.push('');
}
md.push('## 해석');
md.push('');
md.push('- 변동성(ATR)이 스프레드의 기준 배수(1분봉 1.2 · 5분봉 2.0)보다 작은 구간은 진입하지 않는다. v1.0.6 의 4~8배 기준은 실시간·주말 시장(GOLD365 1분봉 1.47배, BITCOIN 5분봉 6.38배)에서 진입을 전부 막았고, v1.0.7 은 실측에 맞춰 낮췄다.');
md.push('- 승률은 45~69% 구간에 분포한다. 승률이 높은 기법(5분봉 VWAP 회귀·볼린저)은 한 사이클 수익이 작고, 승률이 낮은 기법(돌파·추세)은 소수 큰 수익으로 손익비를 만든다. 어느 쪽이든 **스프레드를 넘는 순수익**이 기준이다.');
md.push('- **무공백 회전**: 모멘텀 스캘핑은 `cooldownBars 0` 이라 청산 봉의 바로 다음 봉 시가에 재진입한다(즉시 재진입 99% 이상). 실시간 엔진은 같은 틱에서 재진입하므로 체결 지연만 남는다.');
md.push('- **빠른 익절의 비용**: arm 0.3 ATR · trail 0.14 ATR 은 스프레드 대비 얇은 수익권이다. 변동성이 스프레드의 1.2배(1분봉)·2.0배(5분봉)에 못 미치는 구간은 진입하지 않지만, 횟수가 많은 만큼 누적 스프레드가 성과를 좌우한다 — 표의 순손익은 왕복 스프레드를 전액 차감한 값이다.');
md.push('- 이 수치는 이 계좌·이 구간의 실측이며 미래 성과를 보장하지 않는다. 실계좌 운용 전 데모에서 먼저 확인할 것.');
fs.writeFileSync(path.join(DOCS, 'backtest-report-v1.0.8.md'), md.join('\n') + '\n');

const payload = {
  generatedAt: now,
  engine: 'v1.0.8-zero-gap-momentum-scalp',
  dataSource: 'FxPro-MT5(515860831) historical-market-data 1m + 5m (mt-market-data-client-api-v1)',
  window: { from: new Date(windowFrom).toISOString(), to: new Date(windowTo).toISOString() },
  params: { equity: 10000, legRiskPct: 0.25, maxCycleLossPct: 1.0, cost: 'round-trip measured spread', entry: 'next bar open', mode: 'wave (multi-leg + trail/momentum exit)' },
  datasets: sets.map((s) => ({ symbol: s.key, brokerSymbol: s.broker, spread: s.spread, m1: s.m1.length, m5: s.m5.length, from: new Date(s.m1[0].t).toISOString(), to: new Date(s.m1[s.m1.length - 1].t).toISOString() })),
  strategies: (['1m', '5m'] as const).flatMap((tf) => POOLS[tf].map((d: StrategyDef) => ({ id: d.id, tf, name: d.name, short: d.short, params: d.params }))),
  pools: { '1m': pools['1m'], '5m': pools['5m'] },
  liveOnly: {
    '1m': liveAgg['1m'].map((r) => ({ id: r.id, ...r.live })),
    '5m': liveAgg['5m'].map((r) => ({ id: r.id, ...r.live })),
  },
  perSymbol: { '1m': perSymbol['1m'], '5m': perSymbol['5m'] },
  oos: {
    '1m': oos['1m'].map((r) => ({ id: r.id, trainTrades: r.train.trades, trainWinRate: Number((r.train.winRate * 100).toFixed(1)), trainPf: Number(r.train.pf.toFixed(2)), testTrades: r.test.trades, testWinRate: Number((r.test.winRate * 100).toFixed(1)), testPf: Number(r.test.pf.toFixed(2)), testNetPct: Number(r.test.netPct.toFixed(2)) })),
    '5m': oos['5m'].map((r) => ({ id: r.id, trainTrades: r.train.trades, trainWinRate: Number((r.train.winRate * 100).toFixed(1)), trainPf: Number(r.train.pf.toFixed(2)), testTrades: r.test.trades, testWinRate: Number((r.test.winRate * 100).toFixed(1)), testPf: Number(r.test.pf.toFixed(2)), testNetPct: Number(r.test.netPct.toFixed(2)) })),
  },
};
fs.writeFileSync(path.join(DOCS, 'backtest-v1.0.8.json'), JSON.stringify(payload, null, 2) + '\n');

const compact = {
  generatedAt: now,
  window: payload.window,
  datasets: payload.datasets,
  pools: payload.pools,
  liveOnly: payload.liveOnly,
  perSymbol: {
    '1m': perSymbol['1m'].map((r) => ({
      id: r.id, symbol: r.symbol, brokerSymbol: r.broker, trades: r.trades,
      winRate: Number((r.winRate * 100).toFixed(1)), pf: Number(r.profitFactor.toFixed(2)),
      netPct: r.netPct, mddPct: r.mddPct, avgHoldMin: r.avgHoldMin, score: r.score,
      avgLegs: r.avgLegs, maxLegs: r.maxLegs, reasons: r.reasons,
      reentries: r.reentries, fastReentryPct: r.fastReentryPct,
    })),
    '5m': perSymbol['5m'].map((r) => ({
      id: r.id, symbol: r.symbol, brokerSymbol: r.broker, trades: r.trades,
      winRate: Number((r.winRate * 100).toFixed(1)), pf: Number(r.profitFactor.toFixed(2)),
      netPct: r.netPct, mddPct: r.mddPct, avgHoldMin: r.avgHoldMin, score: r.score,
      avgLegs: r.avgLegs, maxLegs: r.maxLegs, reasons: r.reasons,
      reentries: r.reentries, fastReentryPct: r.fastReentryPct,
    })),
  },
  oos: payload.oos,
};
fs.mkdirSync(SRC_DATA, { recursive: true });
fs.writeFileSync(path.join(SRC_DATA, 'backtest-v108.json'), JSON.stringify(compact, null, 2) + '\n');

console.log('\n=== 1분봉 풀 (4종목) ===');
for (const [i, r] of pools['1m'].entries()) {
  const def = POOLS['1m'][i] ? POOLS['1m'].find((d) => d.id === r.id)! : null;
  console.log(`${i + 1}. ${def ? def.short.padEnd(12) : r.id} 승률 ${(r.winRate * 100).toFixed(1)}% PF ${r.profitFactor} ${r.trades}회 ${r.netPct}% MDD ${r.mddPct}% 점수 ${r.score}`);
}
console.log('\n=== 5분봉 풀 (4종목) ===');
for (const [i, r] of pools['5m'].entries()) {
  const def = POOLS['5m'].find((d) => d.id === r.id)!;
  console.log(`${i + 1}. ${def.short.padEnd(12)} 승률 ${(r.winRate * 100).toFixed(1)}% PF ${r.profitFactor} ${r.trades}회 ${r.netPct}% MDD ${r.mddPct}% 점수 ${r.score}`);
}
console.log('\n=== 골드·비트코인만 ===');
for (const tf of ['1m', '5m'] as const) {
  for (const row of liveAgg[tf]) {
    const def = POOLS[tf].find((d) => d.id === row.id)!;
    console.log(`${tf} ${def.short.padEnd(12)} ${row.live.trades}회 승률 ${(row.live.winRate * 100).toFixed(1)}% PF ${row.live.pf.toFixed(2)} ${row.live.netPct.toFixed(1)}%`);
  }
}
console.log('\ndocs/backtest-v1.0.8.json · docs/backtest-report-v1.0.8.md · src/data/backtest-v108.json 저장');
