#!/usr/bin/env node
/**
 * v1.0.1 엔진(마진 풀활용 · 0.3 ATR 고속 분할 · 트레일링 일괄 청산) 실데이터 검증.
 * v1.0.0 백테스트와 같은 캔들(data/*.json)을 쓰고, 앱과 같은 규칙으로 한 바퀴씩 돌린다.
 *
 * 실행: node scripts/backtest-v101.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSeries, SYMBOLS } from './backtest-scalp.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DOCS = path.join(ROOT, 'docs');

const MARGIN_USE = 0.9;
const LEVERAGE = 100;            // MT5 골드·BTC 표준 100배 가정
const LEG_WEIGHTS = [1, 1, 1.5, 2, 2, 2];
const WEIGHT_SUM = 9.5;
const ADD_ATR = 0.3;
const START_BALANCE = 10000;
const BARS = 4000;

const bollinger = (closes, p = 20, m = 2) => {
  if (closes.length < p) return null;
  let s = 0, s2 = 0;
  for (let j = closes.length - p; j < closes.length; j++) { s += closes[j]; s2 += closes[j] * closes[j]; }
  const mean = s / p;
  const sd = Math.sqrt(Math.max(s2 / p - mean * mean, 0));
  return { mid: mean, up: mean + m * sd, lo: mean - m * sd };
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

function run(symbol, candles) {
  const meta = SYMBOLS[symbol];
  const cs = meta.contractSize;
  const cost = meta.costPerSide;
  let balance = START_BALANCE;
  let peakEq = balance;
  let mdd = 0;
  let maxMarginUse = 0;
  const cycles = [];
  let basket = null;

  const floating = (b, price) => b.legs.reduce((s, l) => s + l.lot * cs * (b.dir === 1 ? price - l.entry : l.entry - price), 0);
  const close = (price, i, reason, trailInfo) => {
    const gross = floating(basket, price);
    const totalLot = basket.legs.reduce((a, l) => a + l.lot, 0);
    const net = gross - totalLot * cs * cost;
    balance += net;
    cycles.push({
      reason, dir: basket.dir, legs: basket.legs.length, totalLot: +totalLot.toFixed(2),
      net: +net.toFixed(2), peakPnl: +(trailInfo?.peak ?? 0).toFixed(2),
      holdMin: Math.round((candles[i].t - basket.openedAt) / 60000), marginPct: +((basket.usedMargin / (balance - net + gross)) * 100).toFixed(1),
      openedAt: new Date(basket.openedAt).toISOString(), closedAt: new Date(candles[i].t).toISOString(),
    });
    basket = null;
  };

  for (let i = 60; i < candles.length; i++) {
    const bar = candles[i];
    const a = atrAt(candles, i);

    if (basket) {
      const eqNow = balance + floating(basket, bar.c);
      const unit = basket.legs.reduce((s, l) => s + l.lot, 0) * cs;
      const plan = trailPlan(Math.max(eqNow, 1), unit, a);
      // 최고 수익은 장중 유리한 극값까지 인정
      const best = floating(basket, basket.dir === 1 ? bar.h : bar.l);
      basket.peak = Math.max(basket.peak, best, floating(basket, bar.c));
      const armed = basket.peak >= plan.arm;
      const totalLot = basket.legs.reduce((s, l) => s + l.lot, 0);

      // 1) 손절 (장중)
      const slPrice = basket.dir === 1
        ? basket.avgEntry - plan.sl / (totalLot * cs)
        : basket.avgEntry + plan.sl / (totalLot * cs);
      const hitSl = basket.dir === 1 ? bar.l <= slPrice : bar.h >= slPrice;
      if (hitSl) { close(slPrice, i, 'SL', basket); }
      else {
        // 2) 트레일링 되돌림 (종가 기준)
        const pnlClose = floating(basket, bar.c);
        if (armed && pnlClose <= basket.peak - plan.giveBack) close(bar.c, i, 'TRAIL', basket);
        else {
          // 3) 모멘텀 꺾임 (마감봉 2개 연속 역방향)
          const red = candles[i - 1].c < candles[i - 2].c || candles[i - 1].c < candles[i - 1].o;
          const twoRed = candles[i - 1].c < candles[i - 1].o && candles[i - 2].c < candles[i - 2].o;
          const twoGreen = candles[i - 1].c > candles[i - 1].o && candles[i - 2].c > candles[i - 2].o;
          const momentum = basket.dir === 1 ? twoRed : twoGreen;
          if (armed && momentum && pnlClose > 0) close(bar.c, i, 'MOMENTUM', basket);
          else {
            // 4) 0.3 ATR 불리한 방향 추가 (마진이 허용하는 한)
            const last = basket.legs[basket.legs.length - 1].entry;
            const target = basket.dir === 1 ? last - a * ADD_ATR : last + a * ADD_ATR;
            const hit = a > 0 && (basket.dir === 1 ? bar.l <= target : bar.h >= target);
            if (hit) {
              const eq = balance + floating(basket, bar.c);
              const base = baseLot(cs, bar.c, eq);
              const lot = legLot(base, basket.legs.length);
              const need = marginPerLot(cs, bar.c) * lot;
              if (basket.usedMargin + need <= Math.max(eq, 0) * MARGIN_USE) {
                basket.legs.push({ entry: target + (basket.dir === 1 ? cost : -cost), lot });
                basket.usedMargin += need;
                const tot = basket.legs.reduce((s, l) => s + l.lot, 0);
                basket.avgEntry = basket.legs.reduce((s, l) => s + l.entry * l.lot, 0) / tot;
                maxMarginUse = Math.max(maxMarginUse, basket.usedMargin / Math.max(eq, 1));
              }
            }
          }
        }
      }
    }

    if (!basket) {
      const closes = candles.slice(0, i + 1).map((x) => x.c);
      if (closes.length >= 31) {
        const bb = bollinger(closes, 20, 2);
        const r = rsi(closes, 14);
        let dir = 0;
        if (bb && r < 30 && closes[closes.length - 1] < bb.lo) dir = 1;
        else if (bb && r > 70 && closes[closes.length - 1] > bb.up) dir = -1;
        if (dir !== 0 && a > 0) {
          const eq = balance;
          const lot = legLot(baseLot(cs, bar.c, eq), 0);
          const entry = bar.c + (dir === 1 ? cost : -cost);
          basket = {
            dir, legs: [{ entry, lot }], avgEntry: entry, openedAt: bar.t, peak: 0,
            usedMargin: marginPerLot(cs, bar.c) * lot,
          };
        }
      }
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
    symbol,
    bars: candles.length,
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
    maxMarginPct: +(maxMarginUse * 100).toFixed(1),
    reasons: cycles.reduce((m, c) => ({ ...m, [c.reason]: (m[c.reason] ?? 0) + 1 }), {}),
    cyclesDetail: cycles,
  };
}

const out = { generatedAt: new Date().toISOString(), engine: 'v1.0.1', assumptions: { START_BALANCE, LEVERAGE, MARGIN_USE, ADD_ATR, trail: 'arm 0.5 ATR, giveBack 0.3 ATR, SL 1.2 ATR' }, symbols: [] };
for (const sym of Object.keys(SYMBOLS)) {
  const series = await loadSeries(sym, '5m', BARS);
  const r = run(sym, series.candles);
  out.symbols.push(r);
  console.log(`${sym}: cycles=${r.cycles} win=${r.winRate}% ret=${r.returnPct}% mdd=${r.mddPct}% pf=${r.profitFactor} hold=${r.avgHoldMin}m legs=${r.avgLegs} maxMargin=${r.maxMarginPct}% reasons=${JSON.stringify(r.reasons)}`);
}
const totals = out.symbols.reduce((a, r) => ({ net: a.net + r.netUsd, cycles: a.cycles + r.cycles }), { net: 0, cycles: 0 });
out.total = { netUsd: +totals.net.toFixed(2), returnPct: +((totals.net / (START_BALANCE * out.symbols.length)) * 100).toFixed(2), cycles: totals.cycles };
console.log(`합계: 순손익 ${out.total.netUsd} USD (${out.total.returnPct}%) · ${out.total.cycles}회`);
fs.mkdirSync(DOCS, { recursive: true });
fs.writeFileSync(path.join(DOCS, 'backtest-v1.0.1.json'), JSON.stringify(out, null, 2));
console.log('docs/backtest-v1.0.1.json 저장');

// 사람이 읽는 요약
const md = [];
md.push('# v1.0.1 엔진 실데이터 검증 (마진 풀활용 · 트레일링 일괄 청산)', '');
md.push(`생성: ${out.generatedAt}`, '');
md.push('## 가정');
md.push(`- 기준 자본 $${START_BALANCE.toLocaleString()} · 레버리지 ${LEVERAGE}배 · 가용 증거금의 ${MARGIN_USE * 100}%까지 사용`);
md.push(`- 분할 간격 ${ADD_ATR} ATR · 가동선 0.5 ATR · 되돌림 0.3 ATR · 손절 1.2 ATR`);
md.push('- 데이터: v1.0.0 백테스트와 같은 Bitget 5분봉(XAUUSDT·BTCUSDT) · 스프레드·슬리피지 반영', '');
md.push('## 결과', '');
md.push('| 종목 | 봉 | 매매 | 승률 | 순손익 | 수익률 | 최대 낙폭 | 손익비 | 평균 보유 | 평균 단수 | 최대 증거금 사용률 |');
md.push('|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of out.symbols) {
  md.push(`| ${r.symbol} | ${r.bars} | ${r.cycles} | ${r.winRate}% | ${r.netUsd} USD | ${r.returnPct}% | ${r.mddPct}% | ${r.profitFactor} | ${r.avgHoldMin}분 | ${r.avgLegs} | ${r.maxMarginPct}% |`);
}
md.push('', `합계 순손익 ${out.total.netUsd} USD (${out.total.returnPct}%) · ${out.total.cycles}회`, '');
md.push('## 청산 사유');
for (const r of out.symbols) md.push(`- ${r.symbol}: ${Object.entries(r.reasons).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
md.push('', '> 마진을 끝까지 쓰는 만큼 최대 낙폭이 크다. 실계좌 전 MT5 데모·가상 데모로 확인할 것.');
fs.writeFileSync(path.join(DOCS, 'backtest-report-v1.0.1.md'), md.join('\n'));
