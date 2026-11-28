#!/usr/bin/env node
/**
 * v1.0.3 실계좌 스프레드 검증.
 * v1.0.2 엔진 규칙(즉시 진입 · 양방향 0.2 ATR 연속 진입 · 단수 무제한 · 트레일링 일괄 청산)은 그대로 두고,
 * FxPro-MT5(515860831) 실계좌에서 읽은 실제 스프레드만 바꿔 다시 돌린다.
 *
 * 실측 (2026-11-28 12:13 KST, GET /symbols/{symbol}/current-price):
 *   GOLD    bid 3645.37 / ask 3645.71 → 왕복 $0.34  (편도 $0.17)
 *   BITCOIN bid 59951.45 / ask 59966.45 → 왕복 $15.00 (편도 $7.50)
 *   EURUSD  bid 1.09347 / ask 1.09354 → 왕복 0.00007 (편도 0.000035)
 *   GOLD365 (주말용) bid 3670.26 / ask 3670.71 → 왕복 $0.45 (편도 $0.225)
 *
 * 실행: node scripts/backtest-v103.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSeries, SYMBOLS } from './backtest-scalp.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DOCS = path.join(ROOT, 'docs');

const MARGIN_USE = 0.9;
const LEVERAGE = 100;
const LEG_WEIGHTS = [1, 1.1, 1.2, 1.2, 1.2, 1.1, 1, 0.9, 0.8, 0.5];
const WEIGHT_SUM = 10;
const ADD_ATR = 0.2;
const START_BALANCE = 10000;
const BARS = 4000;

/** 실계좌 실측 스프레드 (왕복, 가격 단위) */
export const FXPRO_SPREAD = {
  XAUUSD: { brokerSymbol: 'GOLD', roundTrip: 0.34, digits: 2 },
  BTCUSD: { brokerSymbol: 'BITCOIN', roundTrip: 15, digits: 2 },
  EURUSD: { brokerSymbol: 'EURUSD', roundTrip: 0.00007, digits: 5 },
  XAUUSD_WEEKEND: { brokerSymbol: 'GOLD365', roundTrip: 0.45, digits: 2 },
};

/** v1.0.2에서 쓰던 비용 가정 (비교용) — 골드 0.15/oz 편도, 비트코인 1.2/BTC 편도 */
const V102_COST_PER_SIDE = { XAUUSD: 0.15, BTCUSD: 1.2, EURUSD: 0.00002 };

const ema = (values, period) => {
  if (values.length < period) return NaN;
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i];
  prev /= period;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) prev = values[i] * k + prev * (1 - k);
  return prev;
};

const rsi = (closes, p = 14) => {
  if (closes.length < p + 1) return NaN;
  let g = 0, l = 0;
  for (let i = 1; i <= p; i++) { const d = closes[i] - closes[i - 1]; g += Math.max(d, 0); l += Math.max(-d, 0); }
  let ag = g / p, al = l / p;
  for (let i = p + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (p - 1) + Math.max(d, 0)) / p;
    al = (al * (p - 1) + Math.max(-d, 0)) / p;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
};

const atrAt = (c, i, p = 14) => {
  if (i < p + 1) return NaN;
  let s = 0;
  for (let k = i - p + 1; k <= i; k++) s += Math.max(c[k].h - c[k].l, Math.abs(c[k].h - c[k - 1].c), Math.abs(c[k].l - c[k - 1].c));
  return s / p;
};

const marginPerLot = (contract, price) => (contract * price) / LEVERAGE;
const lotsForBudget = (contract, price, budget) => {
  const per = marginPerLot(contract, price);
  if (!(per > 0) || budget <= 0) return 0;
  return Math.max(0, Math.floor((budget / per) * 100) / 100);
};
const baseLot = (contract, price, equity) => {
  const cap = lotsForBudget(contract, price, Math.max(equity, 0) * MARGIN_USE);
  return Math.max(0.01, Math.floor((cap / WEIGHT_SUM) * 100) / 100);
};
const legLot = (base, i) => Math.max(0.01, Math.floor(base * LEG_WEIGHTS[Math.min(i, LEG_WEIGHTS.length - 1)] * 100) / 100);

const trailPlan = (equity, unit, atr) => {
  const atrUsd = atr > 0 && unit > 0 ? unit * atr : 0;
  const arm = Math.max(equity * 0.0015, atrUsd * 0.5);
  const giveBack = atrUsd > 0 ? Math.min(Math.max(atrUsd * 0.3, arm * 0.25), arm * 0.6) : arm * 0.4;
  const sl = Math.min(equity * 0.25, Math.max(equity * 0.012, atrUsd * 1.2));
  return { arm, giveBack, sl };
};

/** src/lib/strategy.ts entryDecision 과 같은 규칙 */
const entryDir = (closes, bar) => {
  const last = closes[closes.length - 1];
  const prev = closes[closes.length - 2];
  const window = closes.slice(-60);
  const e9 = ema(window, 9);
  const e21 = ema(window, 21);
  const r = rsi(closes.slice(-80), 14);
  let score = 0;
  if (Number.isFinite(e9) && Number.isFinite(e21)) {
    if (e9 > e21) score += 2; else if (e9 < e21) score -= 2;
    if (last > e9) score += 1; else if (last < e9) score -= 1;
  }
  const body = bar.c - bar.o;
  if (body > 0) score += 1; else if (body < 0) score -= 1;
  if (last > prev) score += 1; else if (last < prev) score -= 1;
  if (Number.isFinite(r)) { if (r > 55) score += 0.5; else if (r < 45) score -= 0.5; }
  if (score > 0) return 1;
  if (score < 0) return -1;
  if (body > 0) return 1;
  if (body < 0) return -1;
  if (last > prev) return 1;
  if (last < prev) return -1;
  return 1;
};

/** costPerSide = 편도 스프레드(가격 단위). 진입·청산 양쪽에서 차감한다. */
export function run(symbol, candles, costPerSide, addAtr = ADD_ATR) {
  const meta = SYMBOLS[symbol];
  const cs = meta.contractSize;
  const cost = costPerSide;
  let balance = START_BALANCE;
  let peakEq = balance;
  let mdd = 0;
  let maxMarginUse = 0;
  const cycles = [];
  let basket = null;
  const closes = [];

  const floating = (b, price) => b.legs.reduce((s, l) => s + l.lot * cs * (b.dir === 1 ? price - l.entry : l.entry - price), 0);
  const recalc = (b) => {
    const total = b.legs.reduce((s, l) => s + l.lot, 0);
    b.totalLot = total;
    b.avgEntry = b.legs.reduce((s, l) => s + l.entry * l.lot, 0) / total;
  };
  const close = (price, i, reason, b) => {
    const gross = floating(b, price);
    const net = gross - b.totalLot * cs * cost;
    balance += net;
    cycles.push({
      reason, dir: b.dir, legs: b.legs.length, totalLot: +b.totalLot.toFixed(2),
      net: +net.toFixed(2), peakPnl: +(b.peak ?? 0).toFixed(2),
      holdMin: Math.round((candles[i].t - b.openedAt) / 60000),
      marginPct: +((b.usedMargin / Math.max(balance - net + gross, START_BALANCE * 0.01)) * 100).toFixed(1),
      openedAt: new Date(b.openedAt).toISOString(), closedAt: new Date(candles[i].t).toISOString(),
    });
    basket = null;
  };
  const addLeg = (b, price) => {
    const lot = legLot(baseLot(cs, price, Math.max(balance + floating(b, price), 0)), b.legs.length);
    const need = marginPerLot(cs, price) * lot;
    const eq = Math.max(balance + floating(b, price), START_BALANCE * 0.01);
    if (b.usedMargin + need > eq * MARGIN_USE) return false;
    b.legs.push({ entry: price + (b.dir === 1 ? cost : -cost), lot });
    b.usedMargin += need;
    recalc(b);
    maxMarginUse = Math.max(maxMarginUse, b.usedMargin / eq);
    return true;
  };

  let wipedOut = false;
  let wipedOutAt = null;
  let barsSurvived = candles.length;

  for (let i = 60; i < candles.length; i++) {
    const bar = candles[i];
    if (balance <= START_BALANCE * 0.1) {
      wipedOut = true;
      wipedOutAt = new Date(candles[i].t).toISOString();
      barsSurvived = i;
      break;
    }
    const a = atrAt(candles, i);
    closes.push(bar.c);

    if (basket) {
      const b = basket;
      const eqNow = Math.max(balance + floating(b, bar.c), START_BALANCE * 0.01);
      const plan = trailPlan(eqNow, b.totalLot * cs, a);
      const slPrice = b.dir === 1
        ? b.avgEntry - plan.sl / (b.totalLot * cs)
        : b.avgEntry + plan.sl / (b.totalLot * cs);
      const hitSl = b.dir === 1 ? bar.l <= slPrice : bar.h >= slPrice;
      if (hitSl) {
        close(slPrice, i, 'SL', b);
      } else {
        const best = floating(b, b.dir === 1 ? bar.h : bar.l);
        const pnlClose = floating(b, bar.c);
        b.peak = Math.max(b.peak ?? 0, best, pnlClose);
        const plan2 = trailPlan(Math.max(balance + pnlClose, START_BALANCE * 0.01), b.totalLot * cs, a);
        const armed = b.peak >= plan2.arm;
        const twoRed = candles[i].c < candles[i].o && candles[i - 1].c < candles[i - 1].o;
        const twoGreen = candles[i].c > candles[i].o && candles[i - 1].c > candles[i - 1].o;
        const momentum = b.dir === 1 ? twoRed : twoGreen;

        if (armed && pnlClose <= b.peak - plan2.giveBack) close(bar.c, i, 'TRAIL', b);
        else if (armed && momentum && pnlClose > 0) close(bar.c, i, 'MOMENTUM', b);
        else if (a > 0) {
          const gap = a * addAtr;
          let guard = 0;
          while (guard++ < 200) {
            const last = b.legs[b.legs.length - 1].entry;
            const level = b.dir === 1 ? last - gap : last + gap;
            const hit = b.dir === 1 ? bar.l <= level : bar.h >= level;
            if (!hit) break;
            if (!addLeg(b, level)) break;
            b.peak = Math.max(b.peak ?? 0, floating(b, b.dir === 1 ? bar.h : bar.l), floating(b, bar.c));
          }
          guard = 0;
          while (guard++ < 200) {
            const last = b.legs[b.legs.length - 1].entry;
            const level = b.dir === 1 ? last + gap : last - gap;
            const hit = b.dir === 1 ? bar.h >= level : bar.l <= level;
            if (!hit) break;
            if (!addLeg(b, level)) break;
            b.peak = Math.max(b.peak ?? 0, floating(b, b.dir === 1 ? bar.h : bar.l), floating(b, bar.c));
          }
        }
      }
    }

    if (!basket && closes.length >= 31) {
      const dir = entryDir(closes, bar);
      const lot = legLot(baseLot(cs, bar.c, balance), 0);
      const entry = bar.c + (dir === 1 ? cost : -cost);
      basket = {
        dir, legs: [{ entry, lot }], openedAt: bar.t, peak: 0,
        usedMargin: marginPerLot(cs, bar.c) * lot, avgEntry: entry, totalLot: lot,
      };
      maxMarginUse = Math.max(maxMarginUse, basket.usedMargin / Math.max(balance, 1));
    }

    const eq = balance + (basket ? floating(basket, bar.c) : 0);
    peakEq = Math.max(peakEq, eq);
    mdd = Math.max(mdd, (peakEq - eq) / peakEq);
  }
  if (basket) close(candles[candles.length - 1].c, candles.length - 1, 'END', basket);

  const wins = cycles.filter((c) => c.net > 0);
  const losses = cycles.filter((c) => c.net <= 0);
  const gw = wins.reduce((a, c) => a + c.net, 0);
  const gl = Math.abs(losses.reduce((a, c) => a + c.net, 0));
  const net = cycles.reduce((a, c) => a + c.net, 0);
  return {
    costPerSide: +cost.toFixed(6),
    trades: cycles.length,
    cycles: cycles.length,
    winRate: cycles.length ? +((wins.length / cycles.length) * 100).toFixed(2) : 0,
    netUsd: +net.toFixed(2),
    returnPct: +((net / START_BALANCE) * 100).toFixed(2),
    mddPct: +(mdd * 100).toFixed(2),
    profitFactor: gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0),
    avgWin: wins.length ? +(gw / wins.length).toFixed(2) : 0,
    avgLoss: losses.length ? +(-gl / losses.length).toFixed(2) : 0,
    avgHoldMin: cycles.length ? +(cycles.reduce((a, c) => a + c.holdMin, 0) / cycles.length).toFixed(1) : 0,
    avgLegs: cycles.length ? +(cycles.reduce((a, c) => a + c.legs, 0) / cycles.length).toFixed(2) : 0,
    maxLegs: cycles.length ? Math.max(...cycles.map((c) => c.legs)) : 0,
    maxMarginPct: +(Math.min(maxMarginUse, 9.99) * 100).toFixed(1),
    wipedOut,
    wipedOutAt,
    barsSurvived,
    reasons: cycles.reduce((m, c) => ({ ...m, [c.reason]: (m[c.reason] ?? 0) + 1 }), {}),
  };
}

async function main() {

const out = {
  generatedAt: new Date().toISOString(),
  engine: 'v1.0.3',
  spreads: FXPRO_SPREAD,
  assumptions: {
    START_BALANCE,
    LEVERAGE,
    MARGIN_USE,
    ADD_ATR,
    entry: '단기 모멘텀 즉시 진입 (EMA 9/21 · 최신 마감봉 · 직전 봉 대비 · RSI)',
    add: '마지막 진입가 대비 ±0.2 ATR 양방향 · 단수 제한 없음 (가용 증거금만)',
    trail: 'arm 0.5 ATR, giveBack 0.3 ATR, SL 1.2 ATR',
    cost: 'FxPro-MT5(515860831) 실계좌 current-price ask−bid 를 그대로 사용 (편도 = 왕복/2, 진입·청산 양쪽 차감)',
    data: 'Bitget USDT-M 5분봉 (XAUUSDT · BTCUSDT) 4,000봉',
  },
  symbols: [],
  total: {},
};

const scenariosFor = (sym) => {
  const real = FXPRO_SPREAD[sym];
  return [
    { key: 'real', label: `FxPro 실측 (${real.brokerSymbol})`, costPerSide: real.roundTrip / 2 },
    { key: 'prevCost', label: 'v1.0.2 가정', costPerSide: V102_COST_PER_SIDE[sym] },
    { key: 'zero', label: '비용 0', costPerSide: 0 },
  ];
};

for (const sym of Object.keys(SYMBOLS)) {
  const series = await loadSeries(sym, '5m', BARS);
  const row = {
    symbol: sym,
    brokerSymbol: FXPRO_SPREAD[sym].brokerSymbol,
    spread: {
      roundTrip: FXPRO_SPREAD[sym].roundTrip,
      perSide: +(FXPRO_SPREAD[sym].roundTrip / 2).toFixed(6),
      source: 'FxPro-MT5(515860831) current-price ask−bid · 2026-11-28 12:13 KST',
    },
    bars: series.candles.length,
    dataFrom: series.candles[0]?.t,
    dataTo: series.candles[series.candles.length - 1]?.t,
  };
  for (const sc of scenariosFor(sym)) row[sc.key] = run(sym, series.candles, sc.costPerSide);
  // 화면·문서가 바로 쓰도록 실측 결과를 최상위 필드로도 둔다.
  Object.assign(row, {
    cycles: row.real.cycles,
    winRate: row.real.winRate,
    returnPct: row.real.returnPct,
    mddPct: row.real.mddPct,
    profitFactor: row.real.profitFactor,
    avgHoldMin: row.real.avgHoldMin,
    avgLegs: row.real.avgLegs,
    maxLegs: row.real.maxLegs,
    maxMarginPct: row.real.maxMarginPct,
    wipedOut: row.real.wipedOut,
    netUsd: row.real.netUsd,
    reasons: row.real.reasons,
  });
  out.symbols.push(row);
  console.log(`${sym} (${row.brokerSymbol}, 왕복 ${row.spread.roundTrip}): 실측 ${row.returnPct}% (${row.cycles}회, PF ${row.profitFactor}, MDD ${row.mddPct}%) · v1.0.2가정 ${row.prevCost.returnPct}% · 비용0 ${row.zero.returnPct}%`);
}

const sum = (key) => out.symbols.reduce((a, r) => a + r[key].netUsd, 0);
out.total = {
  real: { netUsd: +sum('real').toFixed(2), returnPct: +((sum('real') / (START_BALANCE * out.symbols.length)) * 100).toFixed(2) },
  prevCost: { netUsd: +sum('prevCost').toFixed(2), returnPct: +((sum('prevCost') / (START_BALANCE * out.symbols.length)) * 100).toFixed(2) },
  zero: { netUsd: +sum('zero').toFixed(2), returnPct: +((sum('zero') / (START_BALANCE * out.symbols.length)) * 100).toFixed(2) },
};
console.log(`합계: 실측 ${out.total.real.netUsd} USD (${out.total.real.returnPct}%) · v1.0.2가정 ${out.total.prevCost.netUsd} USD (${out.total.prevCost.returnPct}%)`);

// 간격 진단 — 실측 스프레드에서 0.2 ATR 간격이 스프레드보다 좁은지 확인한다.
out.sensitivity = [];
for (const sym of Object.keys(SYMBOLS)) {
  const series = await loadSeries(sym, '5m', BARS);
  for (const mult of [0.2, 0.4, 0.6, 0.8, 1.2]) {
    const r = run(sym, series.candles, FXPRO_SPREAD[sym].roundTrip / 2, mult);
    out.sensitivity.push({ symbol: sym, addAtr: mult, returnPct: r.returnPct, cycles: r.cycles, winRate: r.winRate, profitFactor: r.profitFactor, mddPct: r.mddPct, wipedOut: r.wipedOut });
  }
}
for (const sym of Object.keys(SYMBOLS)) {
  const rows = out.sensitivity.filter((s) => s.symbol === sym);
  console.log(`${sym} 간격 민감도: ` + rows.map((s) => `${s.addAtr}ATR ${s.returnPct}%`).join(' · '));
}

fs.mkdirSync(DOCS, { recursive: true });
fs.writeFileSync(path.join(DOCS, 'backtest-v1.0.3.json'), JSON.stringify(out, null, 2));
console.log('docs/backtest-v1.0.3.json 저장');

const md = [];
md.push('# v1.0.3 실계좌 스프레드 검증 (FxPro-MT5 515860831 실측)', '');
md.push(`생성: ${out.generatedAt}`, '');
md.push('## 실계좌에서 읽은 심볼·스프레드', '');
md.push('| 종목 | 브로커 심볼 | bid | ask | 왕복 스프레드 | 편도 |', '|---|---|---|---|---|---|');
md.push(`| 골드 | GOLD | 3645.37 | 3645.71 | $0.34 | $0.17 |`);
md.push(`| 골드(주말) | GOLD365 | 3670.26 | 3670.71 | $0.45 | $0.225 |`);
md.push(`| 비트코인 | BITCOIN | 59951.45 | 59966.45 | $15.00 | $7.50 |`);
md.push(`| 유로 | EURUSD | 1.09347 | 1.09354 | 0.00007 | 0.000035 |`);
md.push('', '> `XAUUSD`·`BTCUSD` 는 이 계좌에서 404 (존재하지 않는 심볼). 2026-11-28 12:13 KST 기준 6회 연속 조회에서 값이 동일했다.', '');
md.push('## 가정');
md.push(`- 기준 자본 $${START_BALANCE.toLocaleString()} · 레버리지 ${LEVERAGE}배 · 가용 증거금의 ${MARGIN_USE * 100}%까지 사용`);
md.push(`- 진입: 조건 대기 없이 단기 모멘텀 방향으로 즉시 (EMA 9/21 · 최신 마감봉 · 직전 봉 대비 · RSI)`);
md.push(`- 추가: 마지막 진입가 대비 ±${ADD_ATR} ATR 양방향 · 단수 제한 없음`);
md.push(`- 청산: 가동선 0.5 ATR · 되돌림 0.3 ATR · 모멘텀 꺾임 · 손절 1.2 ATR · 고정 목표가 없음`);
md.push('- 비용: FxPro 실측 스프레드를 편도로 나눠 진입·청산 양쪽에서 차감(왕복 = 표의 스프레드)');
md.push('- 데이터: v1.0.0~v1.0.2와 같은 Bitget 5분봉(XAUUSDT·BTCUSDT) 4,000봉', '');
md.push('## 결과 (실측 스프레드)', '');
md.push('| 종목 | 브로커 심볼 | 왕복 스프레드 | 매매 | 승률 | 순손익 | 수익률 | 최대 낙폭 | 손익비 | 평균 보유 | 평균 단수 | 최다 단수 |');
md.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of out.symbols) {
  md.push(`| ${r.symbol} | ${r.brokerSymbol} | ${r.spread.roundTrip} | ${r.cycles} | ${r.winRate}% | ${r.netUsd} USD | ${r.returnPct}% | ${r.mddPct}% | ${r.profitFactor} | ${r.avgHoldMin}분 | ${r.avgLegs} | ${r.maxLegs} |`);
}
for (const r of out.symbols) {
  if (r.real.wipedOut) md.push('', `> ${r.symbol}: 자본 90% 소실로 ${r.real.wipedOutAt} (${r.real.barsSurvived}/${r.bars}봉)에서 중단.`);
}
md.push('', `합계 순손익 ${out.total.real.netUsd} USD (${out.total.real.returnPct}%)`, '');
md.push('## 비용 시나리오 비교', '');
md.push('| 종목 | FxPro 실측 | v1.0.2 가정 | 비용 0 |', '|---|---|---|---|');
for (const r of out.symbols) {
  md.push(`| ${r.symbol} | ${r.returnPct}% (${r.cycles}회) | ${r.prevCost.returnPct}% (${r.prevCost.cycles}회) | ${r.zero.returnPct}% (${r.zero.cycles}회) |`);
}
md.push('');
md.push('> 0.2 ATR 간격은 골드 약 $0.30, 비트코인 약 $50~90 수준이다. 골드 왕복 $0.34는 그 간격보다 크고,');
md.push('> 비트코인 왕복 $15는 0.2 ATR의 20~30%를 매 왕복마다 먹는다. 즉 이 엔진은 간격을 좁게 잡을수록');
md.push('> 실계좌 스프레드에 그대로 잠식된다. 실측 스프레드를 넣은 결과가 앱이 보여줘야 하는 정직한 수치다.');
md.push('');
md.push('## 청산 사유 (실측)');
for (const r of out.symbols) md.push(`- ${r.symbol}: ${Object.entries(r.reasons).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
md.push('', '## 진입 간격 민감도 (실측 스프레드 고정)');
md.push('');
md.push('| 종목 | 0.2 ATR | 0.4 ATR | 0.6 ATR | 0.8 ATR | 1.2 ATR |', '|---|---|---|---|---|---|');
for (const sym of Object.keys(SYMBOLS)) {
  const rows = out.sensitivity.filter((s) => s.symbol === sym);
  md.push(`| ${sym} | ${rows.map((s) => `${s.returnPct}% (${s.cycles}회)`).join(' | ')} |`);
}
md.push('');
md.push('> 0.2 ATR 간격은 골드 약 $0.30 · 비트코인 약 $50~90 이고, 실측 왕복 스프레드는 골드 $0.34 · 비트코인 $15 다.');
md.push('> 골드는 간격이 스프레드보다 좁아 다리를 쌓을수록 손실이 확정되고, 간격을 넓혀도 90% 마진 복합으로 낙폭이 커진다.');
md.push('> 이 표는 전략을 바꾸자고 제안하는 값이 아니라, 실계좌 비용에서 지금 파라미터가 어디에 있는지 보여주는 진단이다.');
md.push('', '> 실계좌 전 MT5 데모·가상 데모에서 같은 스프레드로 먼저 확인할 것. 스프레드는 세션·변동성에 따라 벌어진다.');
fs.writeFileSync(path.join(DOCS, 'backtest-report-v1.0.3.md'), md.join('\n'));
console.log('docs/backtest-report-v1.0.3.md 저장');
}

// 직접 실행할 때만 본 계산을 돌린다(다른 스크립트가 run() 만 가져다 쓰도록).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
