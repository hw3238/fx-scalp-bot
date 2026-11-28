/**
 * v1.0.5 백테스트 — FxPro-MT5(515860831) 실계좌 1분봉 + 5분봉 · 실측 스프레드
 *
 * 실행: npm run backtest:v105
 * 입력: data/fxpro-1m/{GOLD,GOLD365,BITCOIN,EURUSD}_1m.json · data/fxpro-5m/*_5m.json
 * 출력: docs/backtest-v1.0.5.json · docs/backtest-report-v1.0.5.md · src/data/backtest-v105.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { STRATEGIES, evaluatePool, backtestStrategy, buildMtf, simulateStrategy, type Frame, type PoolScore, type StrategyStats, type StrategyId } from '../src/lib/strategies';
import type { SymbolKey } from '../src/lib/types';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DOCS = path.join(ROOT, 'docs');
const DATA = path.join(ROOT, 'data');
const SRC_DATA = path.join(ROOT, 'src', 'data');

type CandleRow = { t: number; o: number; h: number; l: number; c: number; v: number };

function load(file: string): CandleRow[] {
  if (!fs.existsSync(file)) throw new Error(`캔들이 없습니다: ${file}`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { candles: CandleRow[] };
  return raw.candles;
}

interface SymbolSet {
  key: SymbolKey;
  brokerSymbol: string;
  spread: number;
  m1: CandleRow[];
  m5: CandleRow[];
}

const sets: SymbolSet[] = [
  { key: 'XAUUSD', brokerSymbol: 'GOLD', spread: 0.34, m1: load(path.join(DATA, 'fxpro-1m', 'GOLD_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'GOLD_5m.json')) },
  { key: 'XAUUSD', brokerSymbol: 'GOLD365', spread: 0.45, m1: load(path.join(DATA, 'fxpro-1m', 'GOLD365_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'GOLD365_5m.json')) },
  { key: 'BTCUSD', brokerSymbol: 'BITCOIN', spread: 15, m1: load(path.join(DATA, 'fxpro-1m', 'BITCOIN_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'BITCOIN_5m.json')) },
  { key: 'EURUSD', brokerSymbol: 'EURUSD', spread: 0.00007, m1: load(path.join(DATA, 'fxpro-1m', 'EURUSD_1m.json')), m5: load(path.join(DATA, 'fxpro-5m', 'EURUSD_5m.json')) },
];

const frames: Frame[] = sets.map((s) => ({ symbol: s.key, m1: s.m1, m5: s.m5, spread: s.spread }));

const overall: PoolScore[] = evaluatePool(frames);
const rankOf = new Map(overall.map((r, i) => [r.id, i + 1]));

// 종목별 성적
const perSymbol = sets.flatMap((s) =>
  STRATEGIES.map((def) => {
    const st = backtestStrategy(def, { symbol: s.key, m1: s.m1, m5: s.m5, spread: s.spread });
    return { ...st, brokerSymbol: s.brokerSymbol, spread: s.spread };
  }),
);

// 구간외(OOS) 검증 — 앞 70% / 뒤 30%
function split(rows: CandleRow[], ratio: number) {
  const cut = Math.floor(rows.length * ratio);
  return { head: rows.slice(0, cut), tail: rows.slice(cut) };
}
interface Combined { trades: number; winRate: number; pf: number; netPct: number; mdd: number }
const combine = (stats: StrategyStats[]): Combined => {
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
const oosRows: { id: StrategyId; symbol: string; brokerSymbol: string; train: Combined; test: Combined }[] = [];
const oosAgg: { id: StrategyId; train: Combined; test: Combined }[] = [];
for (const def of STRATEGIES) {
  const tr: StrategyStats[] = [];
  const te: StrategyStats[] = [];
  for (const s of sets) {
    const { head, tail } = split(s.m1, 0.7);
    const cut5 = s.m5.filter((c) => c.t < head[head.length - 1].t);
    const indTr = buildMtf(head, cut5);
    const indTe = buildMtf(tail, s.m5);
    const a = simulateStrategy(def, { symbol: s.key, m1: head, m5: cut5, spread: s.spread }, indTr);
    const b = simulateStrategy(def, { symbol: s.key, m1: tail, m5: s.m5, spread: s.spread }, indTe);
    tr.push(a);
    te.push(b);
    oosRows.push({ id: def.id, symbol: s.key, brokerSymbol: s.brokerSymbol, train: combine([a]), test: combine([b]) });
  }
  oosAgg.push({ id: def.id, train: combine(tr), test: combine(te) });
}

const now = new Date().toISOString();
const windowFrom = Math.min(...sets.map((s) => s.m1[0].t));
const windowTo = Math.max(...sets.map((s) => s.m1[s.m1.length - 1].t));

const fmt = (v: number, d = 2) => v.toFixed(d);
const md: string[] = [];
md.push('# v1.0.5 백테스트 — 1분봉·5분봉 멀티타임프레임 (FxPro 실계좌 실측)');
md.push('');
md.push(`생성: ${now}`);
md.push('');
md.push('## 데이터');
md.push('');
md.push('| 종목 | 브로커 심볼 | 1분봉 | 5분봉 | 구간 (UTC) | 왕복 스프레드 |');
md.push('|---|---|---|---|---|---|');
for (const s of sets) {
  md.push(
    `| ${s.key} | \`${s.brokerSymbol}\` | ${s.m1.length.toLocaleString()} | ${s.m5.length.toLocaleString()} | ${new Date(s.m1[0].t).toISOString().slice(0, 16).replace('T', ' ')} ~ ${new Date(s.m1[s.m1.length - 1].t).toISOString().slice(0, 16).replace('T', ' ')} | ${s.spread < 0.01 ? fmt(s.spread, 5) : '$' + fmt(s.spread)} |`,
  );
}
md.push('');
md.push('## 기법 순위 (4종목 합산 · 거래당 자본 1% 위험 고정 · 왕복 스프레드 차감)');
md.push('');
md.push('| 순위 | 기법 | 매매 | 승률 | 손익비 | 순손익 | 수익률 | 최대 낙폭 | 점수 |');
md.push('|---|---|---|---|---|---|---|---|---|');
overall.forEach((r, i) => {
  const def = STRATEGIES.find((s) => s.id === r.id)!;
  md.push(`| ${i + 1} | ${def.name} | ${r.trades} | ${fmt(r.winRate * 100, 1)}% | ${fmt(r.profitFactor)} | ${fmt(r.netUsd)} USD | ${fmt(r.netPct)}% | ${fmt(r.mddPct)}% | ${fmt(r.score, 1)} |`);
});
md.push('');
md.push('## 종목별 · 기법별');
md.push('');
md.push('| 브로커 심볼 | 기법 | 매매 | 승률 | 손익비 | 순손익 | 수익률 | 낙폭 | 평균보유 | 익절/추적/손절/시간 |');
md.push('|---|---|---|---|---|---|---|---|---|---|');
for (const r of perSymbol) {
  const def = STRATEGIES.find((s) => s.id === r.id)!;
  md.push(
    `| ${r.brokerSymbol} | ${def.short} | ${r.trades} | ${fmt(r.winRate * 100, 1)}% | ${fmt(r.profitFactor)} | ${fmt(r.netUsd)} | ${fmt(r.netPct)}% | ${fmt(r.mddPct)}% | ${fmt(r.avgHoldMin, 0)}분 | ${r.reasons.TP}/${r.reasons.TRAIL ?? 0}/${r.reasons.SL}/${r.reasons.TIME} |`,
  );
}
md.push('');
md.push('## 구간외(OOS) 검증 — 앞 70% 학습 / 뒤 30% 검증 (4종목 합산)');
md.push('');
md.push('| 기법 | 학습 매매 | 학습 승률 | 학습 손익비 | 검증 매매 | 검증 승률 | 검증 손익비 | 검증 수익률 |');
md.push('|---|---|---|---|---|---|---|---|');
for (const row of oosAgg) {
  const def = STRATEGIES.find((s) => s.id === row.id)!;
  md.push(`| ${def.short} | ${row.train.trades} | ${fmt(row.train.winRate * 100, 1)}% | ${fmt(row.train.pf)} | ${row.test.trades} | ${fmt(row.test.winRate * 100, 1)}% | ${fmt(row.test.pf)} | ${fmt(row.test.netPct)}% |`);
}
md.push('');
md.push('> GOLD365·EURUSD는 1분봉 변동성이 스프레드 대비 작아(ATR/스프레드 1~2배) 대부분의 진입이 걸러졌다. 표본이 적은 구간의 승률은 참고하지 말 것.');
md.push('');
md.push('## 규칙');
md.push('');
md.push('- 진입: 1분봉 마감봉 신호, 체결은 다음 1분봉 시가. 5분봉은 방향·변동성 필터로만 쓴다(진행 중 봉 제외).');
md.push('- 손절/익절: 기법별 ATR 배수(표의 파라미터). 손절은 최소 스프레드 2배, 익절은 최소 2.5배로 스프레드를 넘게 잡았다.');
md.push('- 비용: 실측 왕복 스프레드 전액(진입·청산 양쪽). 수수료·슬리피지는 별도로 넣지 않았다.');
md.push('- 사이징: 거래당 자본($10,000)의 1%를 손절폭으로 나눈 랏. 0.01랏 단위, 마진은 자본의 30%·100배 한도.');
md.push('- 표본이 10건 미만인 기법은 점수에서 감점한다.');
md.push('');
md.push('> 실계좌 스프레드가 1분봉 변동폭에 비해 큰 종목(비트코인 $15)은 짧은 익절이 비용에 잠식된다. 수치는 이 계좌·이 구간의 실측이며 미래 성과를 보장하지 않는다.');
fs.writeFileSync(path.join(DOCS, 'backtest-report-v1.0.5.md'), md.join('\n') + '\n');

const payload = {
  generatedAt: now,
  engine: 'v1.0.5',
  dataSource: 'FxPro-MT5(515860831) historical-market-data 1m + 5m (mt-market-data-client-api-v1)',
  window: { from: new Date(windowFrom).toISOString(), to: new Date(windowTo).toISOString() },
  params: { equity: 10000, riskPct: 1, cost: 'round-trip measured spread', entry: 'next 1m open' },
  datasets: sets.map((s) => ({ symbol: s.key, brokerSymbol: s.brokerSymbol, spread: s.spread, m1: s.m1.length, m5: s.m5.length, from: new Date(s.m1[0].t).toISOString(), to: new Date(s.m1[s.m1.length - 1].t).toISOString() })),
  strategies: STRATEGIES.map((d) => ({ id: d.id, name: d.name, short: d.short, params: d.params })),
  pool: overall.map((r, i) => ({ rank: i + 1, ...r })),
  perSymbol: perSymbol.map((r) => ({ ...r })),
  oos: oosRows.map((r) => ({ ...r, train: { ...r.train, winRate: Number((r.train.winRate * 100).toFixed(1)), pf: Number(r.train.pf.toFixed(2)) }, test: { ...r.test, winRate: Number((r.test.winRate * 100).toFixed(1)), pf: Number(r.test.pf.toFixed(2)) } })),
  oosAgg,
};
fs.writeFileSync(path.join(DOCS, 'backtest-v1.0.5.json'), JSON.stringify(payload, null, 2) + '\n');

// 앱 리포트 탭용 컴팩트 데이터
const compact = {
  generatedAt: now,
  window: payload.window,
  datasets: payload.datasets,
  pool: payload.pool,
  perSymbol: perSymbol.map((r) => ({
    id: r.id, symbol: r.symbol, brokerSymbol: r.brokerSymbol, trades: r.trades,
    winRate: Number((r.winRate * 100).toFixed(1)), pf: Number(r.profitFactor.toFixed(2)),
    netPct: r.netPct, mddPct: r.mddPct, avgHoldMin: r.avgHoldMin, score: r.score,
    reasons: r.reasons,
  })),
  oos: oosAgg.map((r) => ({ id: r.id, trainTrades: r.train.trades, trainWinRate: Number((r.train.winRate * 100).toFixed(1)), trainPf: Number(r.train.pf.toFixed(2)), testTrades: r.test.trades, testWinRate: Number((r.test.winRate * 100).toFixed(1)), testPf: Number(r.test.pf.toFixed(2)), testNetPct: r.test.netPct })),
};
fs.mkdirSync(SRC_DATA, { recursive: true });
fs.writeFileSync(path.join(SRC_DATA, 'backtest-v105.json'), JSON.stringify(compact, null, 2) + '\n');

console.log('\n=== 기법 순위 ===');
for (const [i, r] of overall.entries()) {
  const def = STRATEGIES.find((s) => s.id === r.id)!;
  console.log(`${i + 1}. ${def.short.padEnd(14)} 승률 ${(r.winRate * 100).toFixed(1)}% · PF ${r.profitFactor} · ${r.trades}회 · ${r.netPct}% · MDD ${r.mddPct}% · 점수 ${r.score}`);
}
console.log('\n=== 종목별 ===');
for (const r of perSymbol) {
  const def = STRATEGIES.find((s) => s.id === r.id)!;
  console.log(`${r.brokerSymbol.padEnd(8)} ${def.short.padEnd(14)} ${r.trades}회 승률 ${(r.winRate * 100).toFixed(1)}% PF ${r.profitFactor} ${r.netPct}%`);
}
console.log('\ndocs/backtest-v1.0.5.json · docs/backtest-report-v1.0.5.md · src/data/backtest-v105.json 저장');
