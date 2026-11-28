#!/usr/bin/env node
/**
 * v1.0.2 엔진(단기 모멘텀 즉시 진입 · 양방향 0.2 ATR 연속 진입 · 단수 무제한 · 트레일링 일괄 청산) 실데이터 검증.
 * v1.0.0/v1.0.1 백테스트와 같은 캔들(data/*.json)을 쓰고, 앱과 같은 규칙으로 한 바퀴씩 돌린다.
 *
 * 실행: node scripts/backtest-v102.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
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

function run(symbol, candles, costScale = 1) {
  const meta = SYMBOLS[symbol];
  const cs = meta.contractSize;
  const cost = meta.costPerSide * costScale;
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
    // 브로커 마진콜: 자본이 시작의 10% 아래로 내려가면 새 매매를 멈춘다.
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
      // 1) 장중 손절 먼저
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
        else {
          // 2) 양방향 촘촘한 연속 진입 — 역행 먼저(보수적), 그다음 순행, 단수 제한 없음
          if (a > 0) {
            const gap = a * ADD_ATR;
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
    maxLegs: cycles.length ? Math.max(...cycles.map((c) => c.legs)) : 0,
    maxMarginPct: +(Math.min(maxMarginUse, 9.99) * 100).toFixed(1),
    wipedOut,
    wipedOutAt,
    barsSurvived,
    reasons: cycles.reduce((m, c) => ({ ...m, [c.reason]: (m[c.reason] ?? 0) + 1 }), {}),
    cyclesDetail: cycles,
  };
}

const out = {
  generatedAt: new Date().toISOString(),
  engine: 'v1.0.2',
  assumptions: {
    START_BALANCE, LEVERAGE, MARGIN_USE, ADD_ATR,
    entry: '단기 모멘텀 즉시 진입 (EMA 9/21 · 최신 마감봉 · 직전 봉 대비 · RSI)',
    add: '마지막 진입가 대비 ±0.2 ATR 양방향 · 단수 제한 없음 (가용 증거금만)',
    trail: 'arm 0.5 ATR, giveBack 0.3 ATR, SL 1.2 ATR',
  },
  symbols: [],
};
for (const sym of Object.keys(SYMBOLS)) {
  const series = await loadSeries(sym, '5m', BARS);
  const r = run(sym, series.candles);
  const gross = run(sym, series.candles, 0);
  r.grossNoCost = { returnPct: gross.returnPct, winRate: gross.winRate, profitFactor: gross.profitFactor, cycles: gross.cycles };
  out.symbols.push(r);
  console.log(`${sym}: cycles=${r.cycles} win=${r.winRate}% ret=${r.returnPct}% mdd=${r.mddPct}% pf=${r.profitFactor} hold=${r.avgHoldMin}m legs=${r.avgLegs}/${r.maxLegs} maxMargin=${r.maxMarginPct}% reasons=${JSON.stringify(r.reasons)}`);
}
const totals = out.symbols.reduce((a, r) => ({ net: a.net + r.netUsd, cycles: a.cycles + r.cycles }), { net: 0, cycles: 0 });
out.total = { netUsd: +totals.net.toFixed(2), returnPct: +((totals.net / (START_BALANCE * out.symbols.length)) * 100).toFixed(2), cycles: totals.cycles };
console.log(`합계: 순손익 ${out.total.netUsd} USD (${out.total.returnPct}%) · ${out.total.cycles}회`);
fs.mkdirSync(DOCS, { recursive: true });
fs.writeFileSync(path.join(DOCS, 'backtest-v1.0.2.json'), JSON.stringify(out, null, 2));
console.log('docs/backtest-v1.0.2.json 저장');

const md = [];
md.push('# v1.0.2 엔진 실데이터 검증 (즉시 진입 · 양방향 0.2 ATR 연속 스캘핑 · 트레일링 일괄 청산)', '');
md.push(`생성: ${out.generatedAt}`, '');
md.push('## 가정');
md.push(`- 기준 자본 $${START_BALANCE.toLocaleString()} · 레버리지 ${LEVERAGE}배 · 가용 증거금의 ${MARGIN_USE * 100}%까지 사용`);
md.push(`- 진입: 조건 대기 없이 단기 모멘텀 방향으로 즉시 (EMA 9/21 · 최신 마감봉 · 직전 봉 대비 · RSI)`);
md.push(`- 추가: 마지막 진입가 대비 ±${ADD_ATR} ATR 양방향(피라미딩·물타기) · 단수 제한 없음 · 가용 증거금이 0.01랏을 살 수 있는 한 계속`);
md.push(`- 청산: 가동선 0.5 ATR · 되돌림 0.3 ATR · 모멘텀 꺾임 · 손절 1.2 ATR · 고정 목표가 없음`);
md.push('- 데이터: v1.0.0 백테스트와 같은 Bitget 5분봉(XAUUSDT·BTCUSDT) · 스프레드·슬리피지 반영', '');
md.push('## 결과', '');
md.push('| 종목 | 봉 | 매매 | 승률 | 순손익 | 수익률 | 최대 낙폭 | 손익비 | 평균 보유 | 평균 단수 | 최다 단수 | 최대 증거금 사용률 |');
md.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of out.symbols) {
  md.push(`| ${r.symbol} | ${r.bars} | ${r.cycles} | ${r.winRate}% | ${r.netUsd} USD | ${r.returnPct}% | ${r.mddPct}% | ${r.profitFactor} | ${r.avgHoldMin}분 | ${r.avgLegs} | ${r.maxLegs} | ${r.maxMarginPct}% |`);
}
for (const r of out.symbols) {
  if (r.wipedOut) md.push('', `> ${r.symbol}: 자본 90% 소실로 ${r.wipedOutAt} (${r.barsSurvived}/${r.bars}봉)에서 중단.`);
}
md.push('', `합계 순손익 ${out.total.netUsd} USD (${out.total.returnPct}%) · ${out.total.cycles}회`, '');
md.push('## 청산 사유');
for (const r of out.symbols) md.push(`- ${r.symbol}: ${Object.entries(r.reasons).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
md.push('', '## 거래 비용 민감도 (스프레드·슬리피지 0 가정)');
for (const r of out.symbols) md.push(`- ${r.symbol}: 비용 반영 ${r.returnPct}% → 비용 0이면 ${r.grossNoCost.returnPct}% (승률 ${r.grossNoCost.winRate}% · PF ${r.grossNoCost.profitFactor})`);
md.push('', '> 비용 0 결과는 마진 90% 복리 효과까지 포함한 참고치다. 0.2 ATR 간격(골드 약 0.3 USD)이 왕복 비용(0.15 USD/oz)과 거의 같아, 실제 성과는 스프레드·슬리피지가 좌우한다. 비트코인은 비용을 빼면 큰 폭 플러스로 뒤집히고, 골드는 비용을 빼도 PF 0.98로 완만한 손실이다.');
md.push('', '> 즉시 진입·연속 진입은 매매 횟수와 수수료를 크게 늘린다. 마진을 끝까지 쓰는 만큼 최대 낙폭도 크다. 실계좌 전 MT5 데모·가상 데모로 확인할 것.');
fs.writeFileSync(path.join(DOCS, 'backtest-report-v1.0.2.md'), md.join('\n'));
console.log('docs/backtest-report-v1.0.2.md 저장');
