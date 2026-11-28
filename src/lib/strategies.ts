import type { Candle } from './metaapi';
import { SYMBOLS, type SymbolKey } from './types';

/**
 * v1.0.5 매매기법 풀 — 1분봉(진입 타점) + 5분봉(방향·변동성 필터) 멀티타임프레임.
 *
 * 각 기법은 "1분봉 마감봉 i"에서 신호를 내고, 같은 기법 안에서 익절(TP)·손절(SL)·시간청산 규칙을 가진다.
 * 백테스트·실시간 승률 평가·자동 교체가 모두 이 한 벌의 규칙을 공유한다(웹과 Android Java 동일 규칙).
 */

export type StrategyId =
  | 'mtf-ema-pullback'
  | 'bb-rsi-reversal'
  | 'momentum-breakout'
  | 'vwap-reversion'
  | 'supertrend-scout';

export interface StrategyParams {
  /** 익절·손절 기준이 되는 ATR 타임프레임 (1m = 빠른 청산, 5m = 스프레드를 이기는 폭) */
  exitTf: 'm1' | 'm5';
  /** 익절 = tpAtr × 기준 ATR */
  tpAtr: number;
  /** 손절 = slAtr × 기준 ATR (최소 스프레드 2배) */
  slAtr: number;
  /** 트레일링 가동선 = armAtr × 기준 ATR 손익 */
  armAtr: number;
  /** 최고 수익 대비 되돌림 = giveBackAtr × 기준 ATR 손익 */
  giveBackAtr: number;
  /** 신호가 안 맞으면 이 봉 수 뒤 시간청산 */
  maxHoldBars: number;
  /** 변동성이 스프레드의 이 배수 이상일 때만 진입 (스프레드 잠식 방지) */
  minAtrSpread: number;
  /** 청산 후 이 봉 수 동안 재진입 금지 */
  cooldownBars: number;
  /** 이익이 이만큼(기준 ATR 배수) 나면 손절을 본전(스프레드 포함)으로 옮긴다. 0 = 끔 */
  beAtr: number;
  /** 이익이 armAtr을 넘으면 최고가 대비 trailAtr 만큼 따라가는 추적 손절. 0 = 끔 */
  trailAtr: number;
}

export interface StrategyDef {
  id: StrategyId;
  name: string;
  short: string;
  tagline: string;
  params: StrategyParams;
}

/**
 * 다섯 기법. 파라미터는 FxPro 실측 1분봉 백테스트(docs/backtest-report-v1.0.5.md)에서
 * 실제 스프레드를 이기는 쪽으로 잡았다. 순서·채택 여부는 백테스트 결과가 정한다.
 */
export const STRATEGIES: StrategyDef[] = [
  {
    id: 'mtf-ema-pullback',
    name: '1m/5m MTF EMA 눌림목',
    short: 'EMA 눌림목',
    tagline: '5분봉 추세 방향으로 1분봉 EMA20 눌림 뒤 반등에 진입',
    params: { exitTf: 'm1', tpAtr: 3.2, slAtr: 1.8, armAtr: 0.5, giveBackAtr: 0.3, maxHoldBars: 60, minAtrSpread: 5, cooldownBars: 8, beAtr: 0.4, trailAtr: 0.5 },
  },
  {
    id: 'bb-rsi-reversal',
    name: '볼린저(20,2)+RSI 반전',
    short: '볼린저+RSI 반전',
    tagline: '1분봉 밴드 이탈 뒤 되돌림, 5분봉 횡보 구간에서만',
    params: { exitTf: 'm1', tpAtr: 3.2, slAtr: 1.8, armAtr: 0.45, giveBackAtr: 0.28, maxHoldBars: 60, minAtrSpread: 5, cooldownBars: 8, beAtr: 0.4, trailAtr: 0.5 },
  },
  {
    id: 'momentum-breakout',
    name: '1m Donchian 돌파 모멘텀',
    short: '돌파 모멘텀',
    tagline: '1분봉 20봉 고점 돌파 + 5분봉 추세 정렬, 추세를 길게',
    params: { exitTf: 'm1', tpAtr: 3.2, slAtr: 1.8, armAtr: 0.6, giveBackAtr: 0.4, maxHoldBars: 60, minAtrSpread: 5, cooldownBars: 10, beAtr: 0.6, trailAtr: 0.5 },
  },
  {
    id: 'vwap-reversion',
    name: '1m VWAP 이격 회귀',
    short: 'VWAP 회귀',
    tagline: '1분봉이 세션 VWAP에서 1.8σ 벗어나면 평균으로 회귀',
    params: { exitTf: 'm1', tpAtr: 3.2, slAtr: 1.8, armAtr: 0.4, giveBackAtr: 0.3, maxHoldBars: 60, minAtrSpread: 4, cooldownBars: 8, beAtr: 0.4, trailAtr: 0.5 },
  },
  {
    id: 'supertrend-scout',
    name: '1m 슈퍼트렌드 전환',
    short: '슈퍼트렌드',
    tagline: '1분봉 슈퍼트렌드(10,3) 방향 전환 + 5분봉 추세 동의',
    params: { exitTf: 'm1', tpAtr: 3.2, slAtr: 1.8, armAtr: 0.5, giveBackAtr: 0.32, maxHoldBars: 120, minAtrSpread: 5, cooldownBars: 10, beAtr: 0.6, trailAtr: 0.5 },
  },
];

export const STRATEGY_BY_ID: Record<StrategyId, StrategyDef> = Object.fromEntries(
  STRATEGIES.map((s) => [s.id, s]),
) as Record<StrategyId, StrategyDef>;

export const isStrategyId = (v: unknown): v is StrategyId =>
  typeof v === 'string' && STRATEGIES.some((s) => s.id === v);

// ── 지표 ──────────────────────────────────────────────────────────────

const nanArr = (n: number) => new Array<number>(n).fill(NaN);

export function emaSeries(values: number[], period: number): number[] {
  const n = values.length;
  const out = nanArr(n);
  if (n < period || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < n; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder RSI */
export function rsiSeries(values: number[], period = 14): number[] {
  const n = values.length;
  const out = nanArr(n);
  if (n < period + 1) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    gain += Math.max(d, 0);
    loss += Math.max(-d, 0);
  }
  let ag = gain / period;
  let al = loss / period;
  out[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < n; i++) {
    const d = values[i] - values[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

export function atrSeries(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  const out = nanArr(n);
  if (n < period + 1) return out;
  let sum = 0;
  for (let i = 1; i <= period; i++) {
    const p = candles[i - 1];
    sum += Math.max(candles[i].h - candles[i].l, Math.abs(candles[i].h - p.c), Math.abs(candles[i].l - p.c));
  }
  let prev = sum / period;
  out[period] = prev;
  for (let i = period + 1; i < n; i++) {
    const p = candles[i - 1];
    const tr = Math.max(candles[i].h - candles[i].l, Math.abs(candles[i].h - p.c), Math.abs(candles[i].l - p.c));
    prev = (prev * (period - 1) + tr) / period;
    out[i] = prev;
  }
  return out;
}

export function bollingerSeries(
  closes: number[],
  period = 20,
  mult = 2,
): { mid: number[]; upper: number[]; lower: number[] } {
  const n = closes.length;
  const mid = nanArr(n);
  const upper = nanArr(n);
  const lower = nanArr(n);
  for (let i = period - 1; i < n; i++) {
    let sum = 0;
    for (let k = i - period + 1; k <= i; k++) sum += closes[k];
    const mean = sum / period;
    let varSum = 0;
    for (let k = i - period + 1; k <= i; k++) varSum += (closes[k] - mean) ** 2;
    const sd = Math.sqrt(varSum / period);
    mid[i] = mean;
    upper[i] = mean + mult * sd;
    lower[i] = mean - mult * sd;
  }
  return { mid, upper, lower };
}

/** Donchian 채널 — 현재 봉을 제외한 직전 period 봉의 고가/저가 */
export function donchianSeries(candles: Candle[], period = 20): { upper: number[]; lower: number[] } {
  const n = candles.length;
  const upper = nanArr(n);
  const lower = nanArr(n);
  for (let i = period; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = i - period; k < i; k++) {
      if (candles[k].h > hi) hi = candles[k].h;
      if (candles[k].l < lo) lo = candles[k].l;
    }
    upper[i] = hi;
    lower[i] = lo;
  }
  return { upper, lower };
}

/** 세션(UTC 하루) VWAP 과 표준편차 */
export function vwapSeries(candles: Candle[]): { vwap: number[]; sd: number[] } {
  const n = candles.length;
  const vwap = nanArr(n);
  const sd = nanArr(n);
  let day = -1;
  let pv = 0;
  let vv = 0;
  let p2v = 0;
  for (let i = 0; i < n; i++) {
    const d = new Date(candles[i].t).getUTCDate();
    if (d !== day) {
      day = d;
      pv = 0;
      vv = 0;
      p2v = 0;
    }
    const typical = (candles[i].h + candles[i].l + candles[i].c) / 3;
    const vol = candles[i].v > 0 ? candles[i].v : 1;
    pv += typical * vol;
    vv += vol;
    p2v += typical * typical * vol;
    if (vv > 0) {
      const v = pv / vv;
      vwap[i] = v;
      sd[i] = Math.sqrt(Math.max(p2v / vv - v * v, 0));
    }
  }
  return { vwap, sd };
}

/** 슈퍼트렌드(10,3) — 방향(+1 상승/−1 하락)과 전환 지점 */
export function supertrendSeries(
  candles: Candle[],
  period = 10,
  mult = 3,
): { dir: number[]; flip: number[] } {
  const n = candles.length;
  const atr = atrSeries(candles, period);
  const dir = new Array<number>(n).fill(0);
  const flip = new Array<number>(n).fill(0);
  let prevUpper = NaN;
  let prevLower = NaN;
  let prevDir = 1;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(atr[i])) {
      dir[i] = 0;
      continue;
    }
    const hl2 = (candles[i].h + candles[i].l) / 2;
    const basicUpper = hl2 + mult * atr[i];
    const basicLower = hl2 - mult * atr[i];
    const prevClose = candles[i - 1]?.c ?? candles[i].o;
    const finalUpper = Number.isFinite(prevUpper)
      ? basicUpper < prevUpper || prevClose > prevUpper
        ? basicUpper
        : prevUpper
      : basicUpper;
    const finalLower = Number.isFinite(prevLower)
      ? basicLower > prevLower || prevClose < prevLower
        ? basicLower
        : prevLower
      : basicLower;
    let d = prevDir;
    if (Number.isFinite(prevUpper) && Number.isFinite(prevLower)) {
      if (prevDir > 0 && candles[i].c < finalLower) d = -1;
      else if (prevDir < 0 && candles[i].c > finalUpper) d = 1;
    }
    dir[i] = d;
    flip[i] = i > 0 && d !== prevDir ? d : 0;
    prevUpper = finalUpper;
    prevLower = finalLower;
    prevDir = d;
  }
  return { dir, flip };
}

// ── 멀티타임프레임 정렬 ────────────────────────────────────────────────

export interface MtfIndicators {
  n: number;
  m1: {
    open: number[];
    close: number[];
    high: number[];
    low: number[];
    ema20: number[];
    ema50: number[];
    rsi: number[];
    bbMid: number[];
    bbUpper: number[];
    bbLower: number[];
    atr: number[];
    vwap: number[];
    vwapSd: number[];
    dcUpper: number[];
    dcLower: number[];
    stDir: number[];
    stFlip: number[];
  };
  m5: {
    n: number;
    close: number[];
    ema9: number[];
    ema21: number[];
    ema50: number[];
    atr: number[];
    rsi: number[];
    dcUpper: number[];
    dcLower: number[];
  };
  /** 각 1분봉 시점에 "완전히 마감된" 마지막 5분봉 인덱스 (−1 = 없음) */
  m5At: number[];
}

/**
 * 1분봉·5분봉을 한 번에 지표로 만든다.
 * 5분봉 정렬은 시간 기준: 5분봉 T 는 T+5분이 지나야 마감으로 본다(진행 중 봉 사용 금지).
 */
export function buildMtf(m1: Candle[], m5: Candle[]): MtfIndicators {
  const n = m1.length;
  const closes = m1.map((c) => c.c);
  const m5closes = m5.map((c) => c.c);
  const bb = bollingerSeries(closes, 20, 2);
  const dc = donchianSeries(m1, 20);
  const vw = vwapSeries(m1);
  const st = supertrendSeries(m1, 10, 3);
  const dc5 = donchianSeries(m5, 20);
  const ind: MtfIndicators = {
    n,
    m1: {
      open: m1.map((c) => c.o),
      close: closes,
      high: m1.map((c) => c.h),
      low: m1.map((c) => c.l),
      ema20: emaSeries(closes, 20),
      ema50: emaSeries(closes, 50),
      rsi: rsiSeries(closes, 14),
      bbMid: bb.mid,
      bbUpper: bb.upper,
      bbLower: bb.lower,
      atr: atrSeries(m1, 14),
      vwap: vw.vwap,
      vwapSd: vw.sd,
      dcUpper: dc.upper,
      dcLower: dc.lower,
      stDir: st.dir,
      stFlip: st.flip,
    },
    m5: {
      n: m5.length,
      close: m5closes,
      ema9: emaSeries(m5closes, 9),
      ema21: emaSeries(m5closes, 21),
      ema50: emaSeries(m5closes, 50),
      atr: atrSeries(m5, 14),
      rsi: rsiSeries(m5closes, 14),
      dcUpper: dc5.upper,
      dcLower: dc5.lower,
    },
    m5At: new Array<number>(n).fill(-1),
  };

  // 5분봉 마감 시각(봉 시작 + 5분) 기준으로 각 1분봉에 붙인다.
  const closeTimes = m5.map((c) => c.t + 5 * 60_000);
  let idx = -1;
  for (let i = 0; i < n; i++) {
    while (idx + 1 < closeTimes.length && closeTimes[idx + 1] <= m1[i].t) idx++;
    ind.m5At[i] = idx;
  }
  return ind;
}

// ── 기법별 신호 ────────────────────────────────────────────────────────

export interface SignalDetail {
  side: 'long' | 'short' | null;
  /** 5분봉 방향 (표시용) */
  trend: 'up' | 'down' | 'flat';
  /** 1분봉 트리거가 살아 있는지 (표시용) */
  trigger: boolean;
}

const m5IdxOf = (ind: MtfIndicators, i: number) => ind.m5At[i] ?? -1;

export function m5Trend(ind: MtfIndicators, i: number): 'up' | 'down' | 'flat' {
  const j = m5IdxOf(ind, i);
  if (j < 0) return 'flat';
  const e9 = ind.m5.ema9[j];
  const e21 = ind.m5.ema21[j];
  if (!Number.isFinite(e9) || !Number.isFinite(e21)) return 'flat';
  if (e9 > e21 * 1.00002) return 'up';
  if (e9 < e21 * 0.99998) return 'down';
  return 'flat';
}

/**
 * 1분봉 마감봉 i 에서의 기법 신호.
 * 데이터가 모자라면(지표 NaN) null.
 */
export function signalAt(id: StrategyId, ind: MtfIndicators, i: number): SignalDetail {
  const c = ind.m1;
  const atr = c.atr[i];
  const close = c.close[i];
  const open = c.open[i];
  const prevClose = c.close[i - 1];
  if (!Number.isFinite(atr) || atr <= 0 || !Number.isFinite(close) || !Number.isFinite(prevClose)) {
    return { side: null, trend: m5Trend(ind, i), trigger: false };
  }
  const j = m5IdxOf(ind, i);
  const trend = m5Trend(ind, i);
  const m5atr = j >= 0 ? ind.m5.atr[j] : NaN;
  const m5gap = j >= 0 ? Math.abs(ind.m5.ema9[j] - ind.m5.ema21[j]) : NaN;
  const rangeRegime = Number.isFinite(m5atr) && m5atr > 0 && Number.isFinite(m5gap) ? m5gap < m5atr * 1.2 : false;

  if (id === 'mtf-ema-pullback') {
    const e20 = c.ema20[i];
    const e20prev = c.ema20[i - 1];
    const rsi = c.rsi[i];
    if (!Number.isFinite(e20) || !Number.isFinite(e20prev)) return { side: null, trend, trigger: false };
    // 5분봉 EMA 간격이 충분한 추세일 때만: 잔파동의 눌림목을 걸러낸다.
    const strongUp = trend === 'up' && Number.isFinite(m5gap) && Number.isFinite(m5atr) && m5gap > m5atr * 0.12;
    const strongDown = trend === 'down' && Number.isFinite(m5gap) && Number.isFinite(m5atr) && m5gap > m5atr * 0.12;
    const touchLong = c.low[i - 1] <= e20prev && c.close[i - 1] < e20prev;
    const turnLong = close > e20 && close > open && close > prevClose;
    if (strongUp && touchLong && turnLong && rsi > 32 && rsi < 60) return { side: 'long', trend, trigger: true };
    const touchShort = c.high[i - 1] >= e20prev && c.close[i - 1] > e20prev;
    const turnShort = close < e20 && close < open && close < prevClose;
    if (strongDown && touchShort && turnShort && rsi > 40 && rsi < 68) return { side: 'short', trend, trigger: true };
    return { side: null, trend, trigger: false };
  }

  if (id === 'bb-rsi-reversal') {
    const up = c.bbUpper[i];
    const lo = c.bbLower[i];
    const loPrev = c.bbLower[i - 1];
    const upPrev = c.bbUpper[i - 1];
    const rsi = c.rsi[i];
    const rsiPrev = c.rsi[i - 1];
    if (!Number.isFinite(up) || !Number.isFinite(lo) || !rangeRegime) return { side: null, trend, trigger: false };
    const long = c.close[i - 1] < loPrev && close > lo && close > open && rsiPrev < 32 && rsi > rsiPrev;
    if (long) return { side: 'long', trend, trigger: true };
    const short = c.close[i - 1] > upPrev && close < up && close < open && rsiPrev > 68 && rsi < rsiPrev;
    if (short) return { side: 'short', trend, trigger: true };
    return { side: null, trend, trigger: false };
  }

  if (id === 'momentum-breakout') {
    const hi = c.dcUpper[i];
    const lo = c.dcLower[i];
    const e50 = c.ema50[i];
    const hi5 = j >= 0 ? ind.m5.dcUpper[j] : NaN;
    const lo5 = j >= 0 ? ind.m5.dcLower[j] : NaN;
    const close5 = j >= 0 ? ind.m5.close[j] : NaN;
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return { side: null, trend, trigger: false };
    const long =
      trend === 'up' && close > hi && close > open && Number.isFinite(e50) && close > e50 && Number.isFinite(hi5) && close5 > hi5;
    if (long) return { side: 'long', trend, trigger: true };
    const short =
      trend === 'down' && close < lo && close < open && Number.isFinite(e50) && close < e50 && Number.isFinite(lo5) && close5 < lo5;
    if (short) return { side: 'short', trend, trigger: true };
    return { side: null, trend, trigger: false };
  }

  if (id === 'vwap-reversion') {
    const vw = c.vwap[i];
    const sd = c.vwapSd[i];
    const rsi = c.rsi[i];
    if (!Number.isFinite(vw) || !Number.isFinite(sd) || sd <= 0) return { side: null, trend, trigger: false };
    const below = (vw - close) / sd;
    const above = (close - vw) / sd;
    // 5분봉이 강한 추세면 평균회귀를 하지 않는다(추세에 역행 금지).
    if (below >= 2 && rsi < 40 && trend !== 'down') return { side: 'long', trend, trigger: true };
    if (above >= 2 && rsi > 60 && trend !== 'up') return { side: 'short', trend, trigger: true };
    return { side: null, trend, trigger: false };
  }

  // supertrend-scout
  const flip = c.stFlip[i];
  if (flip === 1 && trend === 'up') return { side: 'long', trend, trigger: true };
  if (flip === -1 && trend === 'down') return { side: 'short', trend, trigger: true };
  return { side: null, trend, trigger: false };
}

/** 진행 중인 마지막 봉을 제외한 "마지막 마감봉" 인덱스 */
export function lastClosedIndex(candles: Candle[]): number {
  return candles.length >= 2 ? candles.length - 2 : -1;
}

/** 실시간 신호 — 마지막 마감봉 기준 */
export function liveSignal(id: StrategyId, m1: Candle[], m5: Candle[]): SignalDetail {
  if (m1.length < 60 || m5.length < 30) return { side: null, trend: 'flat', trigger: false };
  const ind = buildMtf(m1, m5);
  const i = lastClosedIndex(m1);
  if (i < 0) return { side: null, trend: 'flat', trigger: false };
  return signalAt(id, ind, i);
}

// ── 백테스트 ──────────────────────────────────────────────────────────

export interface Frame {
  symbol: SymbolKey;
  m1: Candle[];
  /** 5분봉 — 없으면 1분봉에서 합성 */
  m5?: Candle[];
  /** 왕복 스프레드 (가격 단위) */
  spread: number;
}

/** 1분봉에서 5분봉을 합성한다(5분 경계 정렬). */
export function aggregateTo5m(m1: Candle[]): Candle[] {
  const out: Candle[] = [];
  let bucket = -1;
  let cur: Candle | null = null;
  for (const c of m1) {
    const b = Math.floor(c.t / 300_000);
    if (b !== bucket) {
      if (cur) out.push(cur);
      bucket = b;
      cur = { t: b * 300_000, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v };
    } else if (cur) {
      cur.h = Math.max(cur.h, c.h);
      cur.l = Math.min(cur.l, c.l);
      cur.c = c.c;
      cur.v += c.v;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export interface AutoSwitchPolicy {
  /** 판정에 필요한 최소 청산 건수 */
  minTrades: number;
  /** 승률을 보는 최근 청산 건수 */
  window: number;
  /** 이 승률 미만이면 교체 */
  minWinRate: number;
  /** 연속 손실 이 수 이상이면 교체 */
  maxConsecutiveLosses: number;
  /** 손익비가 이 값 미만이면 교체 */
  minProfitFactor: number;
  /** 교체 후 재교체 금지 시간 */
  cooldownMs: number;
  /** 새 기법이 현재 기법보다 이만큼 점수가 높아야 교체 */
  minScoreEdge: number;
}

export const DEFAULT_POLICY: AutoSwitchPolicy = {
  minTrades: 5,
  window: 8,
  minWinRate: 0.5,
  maxConsecutiveLosses: 3,
  minProfitFactor: 0.85,
  cooldownMs: 10 * 60_000,
  minScoreEdge: 3,
};

export interface TradeOutcome {
  strategyId: string;
  symbol: SymbolKey;
  win: boolean;
  pnl: number;
  at: number;
}

export interface Performance {
  trades: number;
  wins: number;
  winRate: number;
  profitFactor: number;
  streak: number;
  netPnl: number;
}

/** 최근 청산 기록의 승률·손익비·연속 손실 */
export function performance(outcomes: TradeOutcome[], window = DEFAULT_POLICY.window): Performance {
  const rows = outcomes.slice(-window);
  const wins = rows.filter((r) => r.win).length;
  const grossWin = rows.filter((r) => r.pnl > 0).reduce((a, r) => a + r.pnl, 0);
  const grossLoss = Math.abs(rows.filter((r) => r.pnl < 0).reduce((a, r) => a + r.pnl, 0));
  let streak = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!rows[i].win) streak++;
    else break;
  }
  return {
    trades: rows.length,
    wins,
    winRate: rows.length ? wins / rows.length : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0,
    streak,
    netPnl: rows.reduce((a, r) => a + r.pnl, 0),
  };
}

export interface SwitchJudgement {
  shouldSwitch: boolean;
  reason: string;
}

/**
 * 실시간 승률 저하 판정.
 * 최근 window건 승률 < 50% · 3연패 · 손익비 < 0.85 중 하나면 교체 후보.
 */
export function judgePerformance(
  outcomes: TradeOutcome[],
  policy: AutoSwitchPolicy = DEFAULT_POLICY,
): SwitchJudgement {
  const p = performance(outcomes, policy.window);
  if (p.trades < policy.minTrades) return { shouldSwitch: false, reason: '' };
  if (p.streak >= policy.maxConsecutiveLosses) {
    return { shouldSwitch: true, reason: `${p.streak}연패 (최근 ${p.trades}건 승률 ${(p.winRate * 100).toFixed(0)}%)` };
  }
  if (p.winRate < policy.minWinRate) {
    return { shouldSwitch: true, reason: `최근 ${p.trades}건 승률 ${(p.winRate * 100).toFixed(0)}% (기준 ${policy.minWinRate * 100}%)` };
  }
  if (p.profitFactor > 0 && p.profitFactor < policy.minProfitFactor) {
    return { shouldSwitch: true, reason: `손익비 ${p.profitFactor.toFixed(2)} 급락 (기준 ${policy.minProfitFactor})` };
  }
  return { shouldSwitch: false, reason: '' };
}

export interface PoolScore {
  id: StrategyId;
  score: number;
  trades: number;
  winRate: number;
  profitFactor: number;
  netPct: number;
  mddPct: number;
  netUsd: number;
}

export interface BacktestOptions {
  equity?: number;
  /** 거래당 위험 비율 (자본 대비) */
  riskPct?: number;
  /** 백테스트 시작 인덱스(워밍업 이후) */
  warmup?: number;
}

export interface StrategyStats extends PoolScore {
  symbol: SymbolKey;
  avgHoldMin: number;
  avgWin: number;
  avgLoss: number;
  expectancy: number;
  wins: number;
  losses: number;
  reasons: Record<string, number>;
  samples: number;
}

interface OpenTrade {
  side: 'long' | 'short';
  entry: number;
  entryT: number;
  entryIdx: number;
  lot: number;
  sl: number;
  tp: number;
  cost: number;
  /** 손절·익절 기준 ATR (진입 시점) */
  basis: number;
  /** 추적 손절을 위한 최고/최저가 */
  best: number;
  /** 본전으로 옮겼는지 */
  beMoved: boolean;
  /** 추적 손절이 켜졌는지 */
  trailOn: boolean;
}

/**
 * 한 종목·한 기법 시뮬레이션 (지표는 밖에서 한 번만 계산해 넘긴다 — 그리드 탐색·실시간 평가 공용).
 * - 신호: 1분봉 마감봉 신호
 * - 체결: 다음 1분봉 시가(슬리피지 없음) — 현실적인 지연 반영
 * - 비용: 왕복 스프레드 전액
 * - 사이징: 거래당 자본의 riskPct(기본 1%)를 손절폭으로 나눈 랏 (0.01 단위, 최소 0.01)
 */
export function simulateStrategy(
  def: StrategyDef,
  frame: Frame,
  ind: MtfIndicators,
  params: StrategyParams = def.params,
  opts: BacktestOptions = {},
): StrategyStats {
  const equity0 = opts.equity ?? 10000;
  const riskPct = opts.riskPct ?? 0.01;
  const m1 = frame.m1;
  const meta = SYMBOLS[frame.symbol];
  const contract = meta.contractSize;
  const spread = Math.max(frame.spread, 0);
  const warmup = Math.max(opts.warmup ?? 60, 60);
  const n = m1.length;
  const use5 = params.exitTf === 'm5';

  let open: OpenTrade | null = null;
  let equity = equity0;
  let peak = equity0;
  let mdd = 0;
  let cooldownUntil = 0;
  const trades: { pnl: number; holdMin: number; reason: string }[] = [];
  const reasons: Record<string, number> = { TP: 0, TRAIL: 0, SL: 0, TIME: 0 };

  for (let i = warmup; i < n - 1; i++) {
    const bar = m1[i];
    if (open) {
      const hitSl = open.side === 'long' ? bar.l <= open.sl : bar.h >= open.sl;
      const hitTp = open.side === 'long' ? bar.h >= open.tp : bar.l <= open.tp;
      let exit = 0;
      let reason = '';
      if (hitSl) {
        // 같은 봉에서 둘 다 닿으면 손절을 먼저 인정한다(보수적).
        exit = open.sl;
        reason = 'SL';
      } else if (hitTp) {
        exit = open.tp;
        reason = 'TP';
      } else if (i - open.entryIdx >= params.maxHoldBars) {
        exit = bar.c;
        reason = 'TIME';
      }
      if (reason) {
        const gross = open.side === 'long' ? exit - open.entry : open.entry - exit;
        const net = gross - spread;
        const pnl = net * open.lot * contract;
        // 본전·추적 손절로 이익을 확정한 경우는 손절이 아니라 추적 청산으로 구분한다.
        if (reason === 'SL' && pnl > 0 && (open.beMoved || open.trailOn)) reason = 'TRAIL';
        equity += pnl;
        peak = Math.max(peak, equity);
        mdd = Math.max(mdd, (peak - equity) / peak);
        trades.push({ pnl, holdMin: (bar.t - open.entryT) / 60000, reason });
        reasons[reason] += 1;
        open = null;
        cooldownUntil = i + params.cooldownBars;
        continue; // 같은 봉에서 다시 들어가지 않는다.
      }
      updateStop(open, bar);
      continue;
    }
    if (i < cooldownUntil) continue;

    const sig = signalAt(def.id, ind, i);
    if (!sig.side) continue;
    const j5 = m5IdxOf(ind, i);
    const basisAtr = use5 ? (j5 >= 0 ? ind.m5.atr[j5] : NaN) : ind.m1.atr[i];
    if (!Number.isFinite(basisAtr) || basisAtr <= 0) continue;
    // 스프레드가 변동성에 비해 크면 아예 들어가지 않는다(비용 잠식 방지).
    if (spread > 0 && basisAtr < spread * params.minAtrSpread) continue;
    const next = m1[i + 1];
    const entry = next.o;
    if (!Number.isFinite(entry) || entry <= 0) continue;
    const slDist = Math.max(params.slAtr * basisAtr, spread * 2);
    const tpDist = Math.max(params.tpAtr * basisAtr, spread * 2.5);
    const riskUsd = equity0 * riskPct;
    const rawLot = riskUsd / (slDist * contract);
    // 마진 상한(자본 30%, 100배) — 실계좌에서 주문이 가능한 범위로 제한.
    const maxLot = (equity * 0.3 * 100) / (entry * contract);
    const cappedMax = Math.max(0.01, Math.floor(maxLot / 0.01) * 0.01);
    const lot = Math.max(0.01, Math.min(Math.floor(rawLot / 0.01) * 0.01, cappedMax));
    open = {
      side: sig.side,
      entry,
      entryT: next.t,
      entryIdx: i + 1,
      lot,
      sl: sig.side === 'long' ? entry - slDist : entry + slDist,
      tp: sig.side === 'long' ? entry + tpDist : entry - tpDist,
      cost: spread,
      basis: basisAtr,
      best: entry,
      beMoved: false,
      trailOn: false,
    };
    i += 1;
  }

  /** 보유 봉마다 본전·추적 손절을 갱신한다(봉 안 순서는 보수적으로 이전 봉 상태로 판정). */
  function updateStop(t: OpenTrade, bar: Candle): void {
    if (params.beAtr > 0 && !t.beMoved) {
      const move = t.side === 'long' ? bar.h - t.entry : t.entry - bar.l;
      if (move >= params.beAtr * t.basis) {
        const be = t.side === 'long' ? t.entry + spread : t.entry - spread;
        t.sl = t.side === 'long' ? Math.max(t.sl, be) : Math.min(t.sl, be);
        t.beMoved = true;
      }
    }
    if (params.trailAtr > 0) {
      const favorable = t.side === 'long' ? bar.h - t.entry : t.entry - bar.l;
      if (favorable >= params.armAtr * t.basis) {
        t.trailOn = true;
        t.best = t.side === 'long' ? Math.max(t.best, bar.h) : Math.min(t.best, bar.l);
        const trail = t.side === 'long' ? t.best - params.trailAtr * t.basis : t.best + params.trailAtr * t.basis;
        t.sl = t.side === 'long' ? Math.max(t.sl, trail) : Math.min(t.sl, trail);
      }
    }
  }

  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));
  const netUsd = trades.reduce((a, t) => a + t.pnl, 0);
  const winRate = trades.length ? wins.length / trades.length : 0;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0;
  const netPct = (netUsd / equity0) * 100;
  const mddPct = mdd * 100;
  const avgWin = wins.length ? grossWin / wins.length : 0;
  const avgLoss = losses.length ? grossLoss / losses.length : 0;
  const expectancy = trades.length ? netUsd / trades.length : 0;
  const avgHoldMin = trades.length ? trades.reduce((a, t) => a + t.holdMin, 0) / trades.length : 0;

  const stats: StrategyStats = {
    id: def.id,
    symbol: frame.symbol,
    score: scoreOf({ winRate, profitFactor, netPct, mddPct, trades: trades.length }),
    trades: trades.length,
    winRate,
    profitFactor: Number(profitFactor.toFixed(2)),
    netPct: Number(netPct.toFixed(2)),
    mddPct: Number(mddPct.toFixed(2)),
    netUsd: Number(netUsd.toFixed(2)),
    wins: wins.length,
    losses: losses.length,
    avgWin: Number(avgWin.toFixed(2)),
    avgLoss: Number(avgLoss.toFixed(2)),
    expectancy: Number(expectancy.toFixed(3)),
    avgHoldMin: Number(avgHoldMin.toFixed(1)),
    reasons,
    samples: n,
  };
  return stats;
}

/** 한 종목·한 기법 백테스트 (지표 포함) */
export function backtestStrategy(
  def: StrategyDef,
  frame: Frame,
  opts: BacktestOptions = {},
): StrategyStats {
  const m5 = frame.m5 && frame.m5.length > 30 ? frame.m5 : aggregateTo5m(frame.m1);
  return simulateStrategy(def, frame, buildMtf(frame.m1, m5), def.params, opts);
}

/** 순위 점수 — 승률 중심 + 손익비 + 수익률 − 낙폭, 표본 부족 감점 */
export function scoreOf(s: { winRate: number; profitFactor: number; netPct: number; mddPct: number; trades: number }): number {
  const pf = Math.min(Math.max(Number.isFinite(s.profitFactor) ? s.profitFactor : 0, 0), 3);
  const ret = Math.min(Math.max(Number.isFinite(s.netPct) ? s.netPct : 0, -30), 30);
  const raw = s.winRate * 100 * 0.55 + pf * 25 * 0.35 + ret * 0.6 - Math.min(s.mddPct, 60) * 0.15;
  const penalty = s.trades < 10 ? (10 - s.trades) * 3 : 0;
  return Number((raw - penalty).toFixed(2));
}

/** 여러 종목 프레임을 한 번에 평가해 기법별 순위를 낸다(지표는 종목당 한 번만 계산). */
export function evaluatePool(frames: Frame[], opts: BacktestOptions = {}): PoolScore[] {
  const perStrategy = new Map<StrategyId, StrategyStats[]>();
  for (const frame of frames) {
    const m5 = frame.m5 && frame.m5.length > 30 ? frame.m5 : aggregateTo5m(frame.m1);
    const ind = buildMtf(frame.m1, m5);
    for (const def of STRATEGIES) {
      const stats = simulateStrategy(def, frame, ind, def.params, opts);
      const list = perStrategy.get(def.id) ?? [];
      list.push(stats);
      perStrategy.set(def.id, list);
    }
  }
  const rows: PoolScore[] = [];
  for (const def of STRATEGIES) {
    const stats = perStrategy.get(def.id) ?? [];
    if (stats.length === 0) continue;
    const trades = stats.reduce((a, r) => a + r.trades, 0);
    const wins = stats.reduce((a, r) => a + r.wins, 0);
    const netUsd = stats.reduce((a, r) => a + r.netUsd, 0);
    const winRate = trades ? wins / trades : 0;
    const grossWin = stats.reduce((a, r) => a + r.avgWin * r.wins, 0);
    const grossLoss = stats.reduce((a, r) => a + r.avgLoss * r.losses, 0);
    const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0;
    const netPct = stats.reduce((a, r) => a + r.netPct, 0);
    const mddPct = Math.max(...stats.map((r) => r.mddPct), 0);
    rows.push({
      id: def.id,
      trades,
      winRate,
      profitFactor: Number(pf.toFixed(2)),
      netPct: Number(netPct.toFixed(2)),
      netUsd: Number(netUsd.toFixed(2)),
      mddPct: Number(mddPct.toFixed(2)),
      score: scoreOf({ winRate, profitFactor: pf, netPct, mddPct, trades }),
    });
  }
  return rows.sort((a, b) => b.score - a.score);
}

/**
 * 실시간 교체 대상 선택.
 * 현재 기법보다 minScoreEdge 이상 높고, 표본이 minTrades 이상인 다른 기법 중 최고 점수.
 */
export function pickReplacement(
  scores: PoolScore[],
  activeId: StrategyId,
  policy: AutoSwitchPolicy = DEFAULT_POLICY,
): { id: StrategyId; score: number } | null {
  const active = scores.find((s) => s.id === activeId);
  const others = scores
    .filter((s) => s.id !== activeId && s.trades >= policy.minTrades)
    .sort((a, b) => b.score - a.score);
  if (others.length === 0) return null;
  const best = others[0];
  const activeScore = active?.score ?? -Infinity;
  if (best.score < activeScore + policy.minScoreEdge) return null;
  return { id: best.id, score: best.score };
}

export interface SwitchRecord {
  at: number;
  from: StrategyId;
  to: StrategyId;
  reason: string;
  /** 교체 시점 새 기법의 실시간 백테스트 점수·승률 */
  challengerScore: number;
  challengerWinRate: number;
  /** 교체 직전 기법의 최근 실시간 성적 */
  fromWinRate: number;
  fromTrades: number;
  mode: 'auto' | 'manual' | 'init';
}

/** 교체 쿨다운 판정 */
export function canSwitch(lastSwitchAt: number, now: number, policy: AutoSwitchPolicy = DEFAULT_POLICY): boolean {
  if (!Number.isFinite(lastSwitchAt) || lastSwitchAt <= 0) return true;
  return now - lastSwitchAt >= policy.cooldownMs;
}

/** 기법 파라미터를 트레일링·손절·익절 배수로 변환 */
export function exitPlanOf(def: StrategyDef) {
  return {
    tpAtr: def.params.tpAtr,
    slAtr: def.params.slAtr,
    armAtr: def.params.armAtr,
    giveBackAtr: def.params.giveBackAtr,
  };
}
