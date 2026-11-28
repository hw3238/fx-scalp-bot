#!/usr/bin/env node
/** docs/backtest-report.json → 앱 번들용 슬림 데이터(src/data/backtest.json) 생성 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'backtest-report.json'), 'utf8'));
const optimizer = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'optimizer-report.json'), 'utf8'));

const full = report.results.filter((r) => r.timeframe === '5m' && r.segment === 'FULL');
const tf15 = report.results.filter((r) => r.timeframe === '15m');

const slim = {
  generatedAt: report.generatedAt,
  source: 'Bitget USDT-M futures public candles (XAUUSDT · BTCUSDT)',
  datasets: report.datasets
    .filter((d) => d.tf !== '5m' || true)
    .map((d) => ({ symbol: d.symbol, tf: d.tf, bars: d.bars, from: d.from, to: d.to })),
  account: report.accountAssumptions,
  winner: report.winner,
  ranking: report.ranking.map((r) => ({
    rank: r.rank, id: r.strategyId, name: r.name,
    winRate: r.avgWinRate, pf: r.avgProfitFactor, mdd: r.worstMdd,
    cycles: r.totalCycles, hold: r.avgHoldMin,
    oosWinRate: r.winRateOOS, oosPf: r.pfOOS,
    tf15WinRate: r.winRate15m, tf15Pf: r.pf15m,
    score: r.compositeScore,
  })),
  perSymbol: full.map((r) => ({
    id: r.strategyId, strategy: r.strategy, symbol: r.symbol,
    cycles: r.cycles, winRate: r.winRate, holdMin: r.avgHoldMin,
    ret: r.totalReturnPct, mdd: r.mddPct, pf: r.profitFactor,
  })),
  crossCheck15m: tf15.map((r) => ({
    id: r.strategyId, strategy: r.strategy, symbol: r.symbol,
    cycles: r.cycles, winRate: r.winRate, ret: r.totalReturnPct, mdd: r.mddPct, pf: r.profitFactor,
  })),
  optimizer: {
    grid: optimizer.grid,
    best: {
      tp: optimizer.best.tp, sl: optimizer.best.sl, legs: optimizer.best.legs,
      winRate: optimizer.best.avgWr, pf: optimizer.best.avgPf,
      oosPf: optimizer.best.avgOosPf, mdd: optimizer.best.worstMdd,
    },
  },
  shipped: { tpUsd: 26, slUsd: 66, maxLegs: 3, addAtr: 0.6 },
};

fs.mkdirSync(path.join(ROOT, 'src', 'data'), { recursive: true });

// v1.0.1 엔진(마진 풀활용·트레일링) 실데이터 검증 결과 — 있으면 함께 번들한다.
const v101Path = path.join(ROOT, 'docs', 'backtest-v1.0.1.json');
if (fs.existsSync(v101Path)) {
  const v101 = JSON.parse(fs.readFileSync(v101Path, 'utf8'));
  const slim101 = {
    generatedAt: v101.generatedAt,
    engine: v101.engine,
    assumptions: v101.assumptions,
    total: v101.total,
    symbols: v101.symbols.map((r) => ({
      symbol: r.symbol, bars: r.bars, cycles: r.cycles, winRate: r.winRate,
      returnPct: r.returnPct, mddPct: r.mddPct, profitFactor: r.profitFactor,
      avgHoldMin: r.avgHoldMin, avgLegs: r.avgLegs, maxMarginPct: r.maxMarginPct, reasons: r.reasons,
    })),
  };
  fs.writeFileSync(path.join(ROOT, 'src', 'data', 'backtest-v101.json'), JSON.stringify(slim101, null, 2));
  console.log(`src/data/backtest-v101.json 생성 — ${slim101.symbols.length}종목`);
}

// v1.0.2 엔진(즉시 진입·양방향 0.2 ATR 연속 스캘핑·트레일링) 실데이터 검증 결과 — 있으면 함께 번들한다.
const v102Path = path.join(ROOT, 'docs', 'backtest-v1.0.2.json');
if (fs.existsSync(v102Path)) {
  const v102 = JSON.parse(fs.readFileSync(v102Path, 'utf8'));
  const slim102 = {
    generatedAt: v102.generatedAt,
    engine: v102.engine,
    assumptions: v102.assumptions,
    total: v102.total,
    symbols: v102.symbols.map((r) => ({
      symbol: r.symbol, bars: r.bars, cycles: r.cycles, winRate: r.winRate,
      returnPct: r.returnPct, mddPct: r.mddPct, profitFactor: r.profitFactor,
      avgHoldMin: r.avgHoldMin, avgLegs: r.avgLegs, maxLegs: r.maxLegs,
      maxMarginPct: r.maxMarginPct, wipedOut: r.wipedOut, reasons: r.reasons,
      grossNoCost: r.grossNoCost,
    })),
  };
  fs.writeFileSync(path.join(ROOT, 'src', 'data', 'backtest-v102.json'), JSON.stringify(slim102, null, 2));
  console.log(`src/data/backtest-v102.json 생성 — ${slim102.symbols.length}종목`);
}

fs.writeFileSync(path.join(ROOT, 'src', 'data', 'backtest.json'), JSON.stringify(slim, null, 2));
console.log(`src/data/backtest.json 생성 — 전략 ${slim.ranking.length}종, 종목별 ${slim.perSymbol.length}행, 크기 ${(fs.statSync(path.join(ROOT, 'src/data/backtest.json')).size / 1024).toFixed(1)}KB`);

// v1.0.3 엔진(실계좌 실측 스프레드 반영) 검증 결과 — 있으면 함께 번들한다.
const v103Path = path.join(ROOT, 'docs', 'backtest-v1.0.3.json');
if (fs.existsSync(v103Path)) {
  const v103 = JSON.parse(fs.readFileSync(v103Path, 'utf8'));
  const slim103 = {
    generatedAt: v103.generatedAt,
    engine: v103.engine,
    assumptions: v103.assumptions,
    spreads: v103.spreads,
    total: v103.total,
    symbols: v103.symbols.map((r) => ({
      symbol: r.symbol, brokerSymbol: r.brokerSymbol, spread: r.spread,
      bars: r.bars, cycles: r.cycles, winRate: r.winRate, netUsd: r.netUsd, returnPct: r.returnPct,
      mddPct: r.mddPct, profitFactor: r.profitFactor, avgHoldMin: r.avgHoldMin,
      avgLegs: r.avgLegs, maxLegs: r.maxLegs, maxMarginPct: r.maxMarginPct,
      wipedOut: r.wipedOut, reasons: r.reasons,
      prevCost: { returnPct: r.prevCost.returnPct, cycles: r.prevCost.cycles, profitFactor: r.prevCost.profitFactor },
      zero: { returnPct: r.zero.returnPct, cycles: r.zero.cycles, profitFactor: r.zero.profitFactor },
    })),
    sensitivity: v103.sensitivity,
  };
  fs.writeFileSync(path.join(ROOT, 'src', 'data', 'backtest-v103.json'), JSON.stringify(slim103, null, 2));
  console.log(`src/data/backtest-v103.json 생성 — ${slim103.symbols.length}종목`);
}
