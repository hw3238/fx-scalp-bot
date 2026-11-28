import type { Candle } from './metaapi';
import { SYMBOLS, type SymbolKey } from './types';
import { capLotByMargin, dynamicBaseLot, isUnlimitedLeverage, lotFromBase, marginPerLot } from './strategy';

/**
 * v1.0.7 매매기법 풀 — 1분봉·5분봉 채널 독립 (v1.0.6 구조 유지).
 *
 * 각 분봉마다 그 분봉 전용 기법을 따로 돌려, 해당 분봉에서 진입 자리가 나오면
 * 다른 분봉을 기다리지 않고 바로 진입한다. 청산(손절·본전·추적·모멘텀)도 그 분봉의 ATR로 독립 관리한다.
 *
 * v1.0.8 변경
 *  1. 실시간 단기 모멘텀 스캘핑(`momentum-scalp`)을 각 분봉 풀의 첫 자리(기본)에 추가했다 —
 *     최근 3~8봉 EMA 기울기·종가 변화율·단기 RSI(7)·5분 모멘텀을 합산해 방향을 즉시 정하고,
 *     방향이 잡히면 다음 자리를 기다리지 않고 바로 진입한다.
 *  2. 청산 직후 공백 없이 회전 — `cooldownBars` 0, 청산 봉의 바로 다음 봉 시가에 즉시 재진입하며
 *     실시간 엔진은 같은 틱에서 재진입 판단을 이어간다(useEngine).
 *  3. 짧은 수익권에서 빠른 확정 — 모멘텀 스캘핑은 arm 0.3 ATR · trail 0.14 ATR, 모멘텀 반전 시 즉시 일괄 청산.
 *
 * v1.0.7 변경
 *  1. 고정 익절선(tpAtr)과 빠른 확정선(quickTakeAtr)을 모두 없앴다 — 수익은 추적(arm→trail)과
 *     모멘텀 꺾임으로만 확정한다(목표가에 잘리지 않고 꺾일 때까지 끌고 간다).
 *  2. 변동성 게이트(minAtrSpread)를 실측에 맞춰 1분봉 1.2 · 5분봉 2.0 으로 낮췄다.
 *     v1.0.6 의 4~8배는 실시간·주말 시장(GOLD365 1분봉 1.47배 · BITCOIN 5분봉 6.38배)에서 진입을 전부 막았다.
 *
 * 백테스트·실시간 승률 평가·자동 교체·Android 백그라운드 서비스가 모두 이 한 벌의 규칙을 공유한다.
 */

export type Timeframe = '1m' | '5m';
export const TIMEFRAMES: Timeframe[] = ['1m', '5m'];

export type StrategyId =
  | 'm1-momentum-scalp'
  | 'm5-momentum-scalp'
  | 'm1-vwap-reversion'
  | 'm1-bb-rsi-reversal'
  | 'm1-ema-pullback'
  | 'm1-donchian-breakout'
  | 'm1-supertrend-flip'
  | 'm5-ema-pullback'
  | 'm5-bb-rsi-reversal'
  | 'm5-donchian-breakout'
  | 'm5-supertrend-flip'
  | 'm5-vwap-reversion';

export interface StrategyParams {
  /** 익절 = tpAtr × 그 분봉 ATR */
  tpAtr: number;
  /** 손절 = slAtr × 그 분봉 ATR (최소 스프레드 2배) */
  slAtr: number;
  /** 트레일링 가동선 = armAtr × ATR 손익 */
  armAtr: number;
  /** 최고 수익 대비 되돌림 = giveBackAtr × ATR 손익 */
  giveBackAtr: number;
  /** 신호가 안 맞으면 이 봉 수 뒤 시간청산 (그 분봉 기준) */
  maxHoldBars: number;
  /**
   * 변동성이 스프레드의 이 배수 이상일 때만 진입 (스프레드 잠식 방지).
   * v1.0.7: 실계좌 실측(1분봉 ATR 1.47~2.06배 · 5분봉 3.32~6.38배)에 맞춰 1분봉 1.2 · 5분봉 2.0 으로 낮췄다.
   * v1.0.6 의 4~8배는 주말·실시간 시장에서 모든 진입을 막았다.
   */
  minAtrSpread: number;
  /** 청산 후 이 봉 수 동안 재진입 금지 */
  cooldownBars: number;
  /** 이익이 이만큼(ATR 배수) 나면 손절을 본전(스프레드 포함)으로 옮긴다. 0 = 끔 */
  beAtr: number;
  /** 이익이 armAtr을 넘으면 최고가 대비 trailAtr 만큼 따라가는 추적 손절. 0 = 끔 */
  trailAtr: number;
  /** 다수 포지션 추가 간격 = stackStepAtr × 그 분봉 ATR */
  stackStepAtr: number;
  /** 추가 간격 하한 = 왕복 스프레드 × 이 배수 (비용보다 좁으면 쌓지 않는다) */
  stackSpreadMult: number;
  /** 다리 1개가 지는 위험 (자본 대비 %) — 개수 제한 없이 마진이 허용하는 만큼 쌓는다 */
  legRiskPct: number;
  /** 한 사이클의 합산 손실이 이만큼(자본 대비 %)이면 전량 청산 */
  maxCycleLossPct: number;
  /**
   * 가동선 하한 = 왕복 스프레드 × 이 배수 (v1.0.8).
   * armAtr 만으로는 ATR 이 스프레드에 가까운 구간에서 "왕복 스프레드를 넘기지 못한 채" 익절될 수 있다.
   * 0 = 끔. 모멘텀 스캘핑은 1.3 — 순수익이 왕복 스프레드의 1.3배를 넘은 뒤부터 익절을 센다.
   */
  armSpreadMult?: number;
  /** 모멘텀 판정 기준 점수 (기본 0.08) — 높을수록 확실한 방향에만 진입 */
  momentumThreshold?: number;
}

export interface StrategyDef {
  id: StrategyId;
  tf: Timeframe;
  name: string;
  short: string;
  tagline: string;
  params: StrategyParams;
}

/**
 * 1분봉 전용 풀 — 1분봉만 보고 진입한다(5분봉 방향 필터 없음).
 * 파라미터는 FxPro 실계좌 1분봉 실측 백테스트(docs/backtest-report-v1.0.6.md)에서 잡았다.
 */
export const STRATEGIES_1M: StrategyDef[] = [
  {
    id: 'm1-momentum-scalp',
    tf: '1m',
    name: '1분봉 실시간 단기 모멘텀 스캘핑',
    short: '모멘텀 스캘프',
    tagline: '1분봉 EMA 기울기·종가 변화율·단기 RSI(7)·5분 모멘텀을 합산해 방향이 잡히는 즉시 진입하고, 짧은 수익권에서 바로 익절한다',
    params: { tpAtr: 0, slAtr: 0.9, armAtr: 0.3, giveBackAtr: 0.14, maxHoldBars: 20, minAtrSpread: 4.0, cooldownBars: 0, beAtr: 0, trailAtr: 0.14, stackStepAtr: 0.7, stackSpreadMult: 1.5, legRiskPct: 0.25, maxCycleLossPct: 1.0, armSpreadMult: 1.3, momentumThreshold: 1.0 },
  },
  {
    id: 'm1-vwap-reversion',
    tf: '1m',
    name: '1분봉 VWAP 이격 회귀',
    short: 'VWAP 회귀',
    tagline: '1분봉이 세션 VWAP에서 1.8σ 벗어나고 RSI가 극단일 때 평균으로 회귀',
    params: { tpAtr: 0, slAtr: 1.5, armAtr: 0.7, giveBackAtr: 0.3, maxHoldBars: 45, minAtrSpread: 1.2, cooldownBars: 3, beAtr: 0, trailAtr: 0.45, stackStepAtr: 0.5, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
  {
    id: 'm1-bb-rsi-reversal',
    tf: '1m',
    name: '1분봉 볼린저(20,2)+RSI 반전',
    short: '볼린저+RSI',
    tagline: '1분봉 밴드 이탈 뒤 안쪽으로 되돌리는 첫 봉에 진입',
    params: { tpAtr: 0, slAtr: 0.8, armAtr: 0.3, giveBackAtr: 0.28, maxHoldBars: 45, minAtrSpread: 1.2, cooldownBars: 3, beAtr: 0, trailAtr: 0.25, stackStepAtr: 1.4, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
  {
    id: 'm1-ema-pullback',
    tf: '1m',
    name: '1분봉 EMA20 눌림 반등',
    short: 'EMA 눌림목',
    tagline: '1분봉 EMA9>21·EMA20>50 추세에서 EMA20 눌림 뒤 반등 봉에 진입',
    params: { tpAtr: 0, slAtr: 1.5, armAtr: 0.3, giveBackAtr: 0.32, maxHoldBars: 60, minAtrSpread: 1.2, cooldownBars: 3, beAtr: 0, trailAtr: 0.25, stackStepAtr: 1.4, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
  {
    id: 'm1-donchian-breakout',
    tf: '1m',
    name: '1분봉 Donchian 돌파',
    short: '돌파 모멘텀',
    tagline: '1분봉 20봉 고저 돌파 + EMA 정렬로 추세를 따라간다',
    params: { tpAtr: 0, slAtr: 1.0, armAtr: 0.7, giveBackAtr: 0.4, maxHoldBars: 90, minAtrSpread: 1.2, cooldownBars: 4, beAtr: 0, trailAtr: 0.45, stackStepAtr: 0.5, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
  {
    id: 'm1-supertrend-flip',
    tf: '1m',
    name: '1분봉 슈퍼트렌드 전환',
    short: '슈퍼트렌드',
    tagline: '1분봉 슈퍼트렌드(10,3)가 방향을 바꾸는 첫 봉에 진입',
    params: { tpAtr: 0, slAtr: 1.5, armAtr: 0.5, giveBackAtr: 0.35, maxHoldBars: 120, minAtrSpread: 1.2, cooldownBars: 4, beAtr: 0, trailAtr: 0.3, stackStepAtr: 0.9, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
];

/**
 * 5분봉 전용 풀 — 5분봉만 보고 진입한다. 1분봉 트리거를 기다리지 않는다.
 * 5분봉 ATR이 1분봉의 3~5배라 손절·익절 폭과 보유 봉 수가 다르다.
 */
export const STRATEGIES_5M: StrategyDef[] = [
  {
    id: 'm5-momentum-scalp',
    tf: '5m',
    name: '5분봉 실시간 단기 모멘텀 스캘핑',
    short: '모멘텀 스캘프',
    tagline: '5분봉 EMA 기울기·종가 변화율·단기 RSI(7)·5봉 모멘텀을 합산해 방향이 잡히는 즉시 진입하고, 짧은 수익권에서 바로 익절한다',
    params: { tpAtr: 0, slAtr: 1.1, armAtr: 0.35, giveBackAtr: 0.18, maxHoldBars: 12, minAtrSpread: 3.0, cooldownBars: 0, beAtr: 0, trailAtr: 0.18, stackStepAtr: 0.7, stackSpreadMult: 1.5, legRiskPct: 0.25, maxCycleLossPct: 1.0, armSpreadMult: 1.3, momentumThreshold: 1.0 },
  },
  {
    id: 'm5-ema-pullback',
    tf: '5m',
    name: '5분봉 EMA20 눌림 반등',
    short: 'EMA 눌림목',
    tagline: '5분봉 EMA9>21·EMA20>50 추세에서 EMA20 눌림 뒤 반등 봉에 진입',
    params: { tpAtr: 0, slAtr: 1.0, armAtr: 0.7, giveBackAtr: 0.32, maxHoldBars: 24, minAtrSpread: 2.0, cooldownBars: 1, beAtr: 0, trailAtr: 0.45, stackStepAtr: 0.5, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
  {
    id: 'm5-bb-rsi-reversal',
    tf: '5m',
    name: '5분봉 볼린저(20,2)+RSI 반전',
    short: '볼린저+RSI',
    tagline: '5분봉 밴드 이탈 뒤 안쪽으로 되돌리는 첫 봉에 진입',
    params: { tpAtr: 0, slAtr: 1.5, armAtr: 0.5, giveBackAtr: 0.28, maxHoldBars: 24, minAtrSpread: 2.0, cooldownBars: 1, beAtr: 0, trailAtr: 0.3, stackStepAtr: 0.5, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
  {
    id: 'm5-donchian-breakout',
    tf: '5m',
    name: '5분봉 Donchian 돌파',
    short: '돌파 모멘텀',
    tagline: '5분봉 20봉 고저 돌파 + EMA 정렬로 추세를 따라간다',
    params: { tpAtr: 0, slAtr: 1.5, armAtr: 0.3, giveBackAtr: 0.4, maxHoldBars: 48, minAtrSpread: 2.0, cooldownBars: 1, beAtr: 0, trailAtr: 0.25, stackStepAtr: 0.5, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
  {
    id: 'm5-supertrend-flip',
    tf: '5m',
    name: '5분봉 슈퍼트렌드 전환',
    short: '슈퍼트렌드',
    tagline: '5분봉 슈퍼트렌드(10,3)가 방향을 바꾸는 첫 봉에 진입',
    params: { tpAtr: 0, slAtr: 1.5, armAtr: 0.3, giveBackAtr: 0.35, maxHoldBars: 48, minAtrSpread: 2.0, cooldownBars: 1, beAtr: 0, trailAtr: 0.25, stackStepAtr: 1.4, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
  {
    id: 'm5-vwap-reversion',
    tf: '5m',
    name: '5분봉 VWAP 이격 회귀',
    short: 'VWAP 회귀',
    tagline: '5분봉이 세션 VWAP에서 1.8σ 벗어나고 RSI가 극단일 때 평균으로 회귀',
    params: { tpAtr: 0, slAtr: 1.5, armAtr: 0.7, giveBackAtr: 0.3, maxHoldBars: 24, minAtrSpread: 2.0, cooldownBars: 1, beAtr: 0, trailAtr: 0.45, stackStepAtr: 0.9, stackSpreadMult: 2, legRiskPct: 0.25, maxCycleLossPct: 1.0 },
  },
];

export const POOLS: Record<Timeframe, StrategyDef[]> = { '1m': STRATEGIES_1M, '5m': STRATEGIES_5M };

/**
 * v1.0.8 기본 실행 기법 — 실측 플러스(골드·비트코인 기준 5분봉 VWAP +8.3% PF 1.53, 1분봉은 가장 덜 나쁨).
 * 모멘텀 스캘프는 기법 목록 1번(선택)으로 탑재하고 화면에 실측 경고를 띄운다 — 스프레드 비용 때문에 순손실이었다.
 */
export const DEFAULT_STRATEGY_IDS: Record<Timeframe, StrategyId> = { '1m': 'm1-vwap-reversion', '5m': 'm5-vwap-reversion' };
export const STRATEGIES: StrategyDef[] = [...STRATEGIES_1M, ...STRATEGIES_5M];

export const STRATEGY_BY_ID: Record<StrategyId, StrategyDef> = Object.fromEntries(
  STRATEGIES.map((s) => [s.id, s]),
) as Record<StrategyId, StrategyDef>;

export const isStrategyId = (v: unknown): v is StrategyId =>
  typeof v === 'string' && STRATEGIES.some((s) => s.id === v);

export const poolOf = (tf: Timeframe): StrategyDef[] => POOLS[tf];

export const strategyFor = (tf: Timeframe, id: unknown): StrategyDef => {
  const pool = POOLS[tf];
  return pool.find((s) => s.id === id) ?? pool[0];
};

export const tfOf = (id: string): Timeframe => (id.startsWith('m5-') ? '5m' : '1m');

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

// ── 한 타임프레임의 지표 묶음 ──────────────────────────────────────────

export interface TfIndicators {
  tf: Timeframe;
  n: number;
  open: number[];
  close: number[];
  high: number[];
  low: number[];
  ema9: number[];
  ema20: number[];
  ema21: number[];
  ema50: number[];
  ema200: number[];
  rsi: number[];
  /** 단기 RSI(7) — 모멘텀 스캘핑 방향 판정용 (v1.0.8) */
  rsi7: number[];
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
}

const SERIES_CACHE = new WeakMap<Candle[], Map<Timeframe, TfIndicators>>();

/**
 * 한 타임프레임의 캔들만으로 지표를 만든다(다른 분봉을 보지 않는다).
 * 같은 캔들 배열은 캐시한다 — 백테스트 그리드 탐색에서 지표를 한 번만 계산하기 위해서다.
 */
export function buildTf(candles: Candle[], tf: Timeframe): TfIndicators {
  const cached = SERIES_CACHE.get(candles)?.get(tf);
  if (cached && cached.n === candles.length) return cached;
  const closes = candles.map((c) => c.c);
  const bb = bollingerSeries(closes, 20, 2);
  const dc = donchianSeries(candles, 20);
  const vw = vwapSeries(candles);
  const st = supertrendSeries(candles, 10, 3);
  const ind: TfIndicators = {
    tf,
    n: candles.length,
    open: candles.map((c) => c.o),
    close: closes,
    high: candles.map((c) => c.h),
    low: candles.map((c) => c.l),
    ema9: emaSeries(closes, 9),
    ema20: emaSeries(closes, 20),
    ema21: emaSeries(closes, 21),
    ema50: emaSeries(closes, 50),
    ema200: emaSeries(closes, 200),
    rsi: rsiSeries(closes, 14),
    rsi7: rsiSeries(closes, 7),
    bbMid: bb.mid,
    bbUpper: bb.upper,
    bbLower: bb.lower,
    atr: atrSeries(candles, 14),
    vwap: vw.vwap,
    vwapSd: vw.sd,
    dcUpper: dc.upper,
    dcLower: dc.lower,
    stDir: st.dir,
    stFlip: st.flip,
  };
  if (!SERIES_CACHE.has(candles)) SERIES_CACHE.set(candles, new Map());
  SERIES_CACHE.get(candles)!.set(tf, ind);
  return ind;
}

// ── 기법별 신호 (해당 분봉만 본다) ─────────────────────────────────────

export interface SignalDetail {
  side: 'long' | 'short' | null;
  /** 그 분봉의 EMA9/21 방향 (표시용) */
  trend: 'up' | 'down' | 'flat';
  /** 진입 자리가 실제로 나왔는지 (표시용) */
  trigger: boolean;
}

/** 그 분봉의 단기 추세 — EMA9 vs EMA21 */
export function trendOf(s: TfIndicators, i: number): 'up' | 'down' | 'flat' {
  const e9 = s.ema9[i];
  const e21 = s.ema21[i];
  if (!Number.isFinite(e9) || !Number.isFinite(e21)) return 'flat';
  if (e9 > e21 * 1.00002) return 'up';
  if (e9 < e21 * 0.99998) return 'down';
  return 'flat';
}

const none = (trend: 'up' | 'down' | 'flat'): SignalDetail => ({ side: null, trend, trigger: false });

const clampNum = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0);

export interface MomentumSnapshot {
  /** 지금 잡힌 단기 방향 (null = 완전 증립) */
  side: 'long' | 'short' | null;
  /** 방향 점수 (−…+ , 합산) */
  score: number;
  /** 최근 3봉 EMA9 기울기 (ATR 배수) */
  slope: number;
  /** 최근 3봉 종가 변화율 (ATR 배수) */
  change: number;
  /** 5봉 모멘텀 (ATR 배수) — 1분봉이면 5분, 5분봉이면 25분 흐름 */
  mom5: number;
  /** 단기 RSI(7) */
  fastRsi: number;
}

/**
 * 실시간 단기 모멘텀 판정 (v1.0.8) — 이 함수 하나를 백테스트·실시간·Android 가 공유한다.
 *
 * 기다리지 않고 방향을 정하는 것이 목적이므로 기준을 아주 낮게 둔다(기본 0.08).
 *  - EMA9 기울기(최근 3봉) : 추세의 방향과 세기
 *  - 종가 변화율(최근 3봉) : 바로 지금의 움직임
 *  - 5봉 모멘텀 : 1분봉에서는 그대로 5분 모멘텀(5분봉에서는 25분)
 *  - RSI(7) : 과매수·과매도 쪽 기울기
 *  - 마지막 마감봉의 몸통 방향
 * 모두 ATR 로 나누어 종목·분봉이 달라도 같은 잣대로 비교한다.
 */
export function momentumState(s: TfIndicators, i: number, threshold = 0.08): MomentumSnapshot {
  const base: MomentumSnapshot = { side: null, score: 0, slope: 0, change: 0, mom5: 0, fastRsi: NaN };
  if (i < 6 || i >= s.n) return base;
  const atr = s.atr[i];
  const close = s.close[i];
  if (!(atr > 0) || !Number.isFinite(close)) return base;
  const e9 = s.ema9[i];
  const e9p = s.ema9[i - 3];
  const slope = Number.isFinite(e9) && Number.isFinite(e9p) ? (e9 - e9p) / atr : 0;
  const change = (close - s.close[i - 3]) / atr;
  const mom5 = (close - s.close[i - 5]) / atr;
  const fastRsi = s.rsi7[i];
  const body = close - s.open[i];
  let score = 0;
  score += clampNum(slope * 3, -0.6, 0.6);
  score += clampNum(change * 2, -0.5, 0.5);
  score += clampNum(mom5, -0.4, 0.4);
  if (Number.isFinite(fastRsi)) {
    const flat = Math.abs(slope) < 1e-9 && Math.abs(change) < 1e-9 && Math.abs(mom5) < 1e-9;
    if (!flat) score += clampNum((fastRsi - 50) / 50, -1, 1) * 0.4;
  }
  score += body > 0 ? 0.15 : body < 0 ? -0.15 : 0;
  const side = score >= threshold ? 'long' : score <= -threshold ? 'short' : null;
  return { side, score, slope, change, mom5, fastRsi };
}

/** 마지막 두 마감봉이 포지션 반대 방향(음봉/양봉)이고 모멘텀 점수가 반대로 돌아섰는지 */
export function momentumReversed(s: TfIndicators, i: number, side: 'long' | 'short'): boolean {
  if (i < 2) return false;
  const m = momentumState(s, i);
  if (!m.side) return false;
  return side === 'long' ? m.side === 'short' : m.side === 'long';
}

/**
 * 마감봉 i 에서의 기법 신호. 그 분봉의 지표만 쓴다 — 다른 분봉과의 결합(AND)은 없다.
 */
export function signalAt(def: StrategyDef, s: TfIndicators, i: number): SignalDetail {
  const trend = trendOf(s, i);
  if (i < 1 || i >= s.n) return none(trend);
  const atr = s.atr[i];
  const close = s.close[i];
  const open = s.open[i];
  const prevClose = s.close[i - 1];
  if (!Number.isFinite(atr) || atr <= 0 || !Number.isFinite(close) || !Number.isFinite(prevClose)) {
    return none(trend);
  }
  const family = def.id.slice(3);
  // 실시간 단기 모멘텀 스캘핑 (v1.0.8) — 다른 필터 없이 지금 잡힌 방향으로 바로 들어간다.
  if (family === 'momentum-scalp') {
    const m = momentumState(s, i, def.params.momentumThreshold ?? 0.08);
    if (!m.side) return none(trend);
    return { side: m.side, trend: m.side === 'long' ? 'up' : 'down', trigger: true };
  }
  // 그 분봉의 큰 추세(EMA200)와 같은 방향만 취한다 — 역추세 잔파동을 걸러 승률을 올린다.
  const e200 = s.ema200[i];
  const above200 = !Number.isFinite(e200) ? true : close > e200;
  const below200 = !Number.isFinite(e200) ? true : close < e200;

  if (family === 'ema-pullback') {
    const e9 = s.ema9[i];
    const e20 = s.ema20[i];
    const e20p = s.ema20[i - 1];
    const e21 = s.ema21[i];
    const e50 = s.ema50[i];
    const rsi = s.rsi[i];
    if (!Number.isFinite(e20) || !Number.isFinite(e20p) || !Number.isFinite(e50)) return none(trend);
    const upTrend = Number.isFinite(e9) && Number.isFinite(e21) && e9 > e21 && e20 > e50;
    const downTrend = Number.isFinite(e9) && Number.isFinite(e21) && e9 < e21 && e20 < e50;
    const touchLong = s.low[i - 1] <= e20p && prevClose < e20p;
    const turnLong = close > e20 && close > open && close > prevClose;
    if (upTrend && above200 && touchLong && turnLong && rsi > 33 && rsi < 66) return { side: 'long', trend, trigger: true };
    const touchShort = s.high[i - 1] >= e20p && prevClose > e20p;
    const turnShort = close < e20 && close < open && close < prevClose;
    if (downTrend && below200 && touchShort && turnShort && rsi > 34 && rsi < 67) return { side: 'short', trend, trigger: true };
    return none(trend);
  }

  if (family === 'bb-rsi-reversal') {
    const up = s.bbUpper[i];
    const lo = s.bbLower[i];
    const loPrev = s.bbLower[i - 1];
    const upPrev = s.bbUpper[i - 1];
    const rsi = s.rsi[i];
    const rsiPrev = s.rsi[i - 1];
    if (!Number.isFinite(up) || !Number.isFinite(lo)) return none(trend);
    const long = prevClose < loPrev && close > lo && close > open && rsiPrev < 32 && rsi > rsiPrev;
    if (long) return { side: 'long', trend, trigger: true };
    const short = prevClose > upPrev && close < up && close < open && rsiPrev > 68 && rsi < rsiPrev;
    if (short) return { side: 'short', trend, trigger: true };
    return none(trend);
  }

  if (family === 'donchian-breakout') {
    const hi = s.dcUpper[i];
    const lo = s.dcLower[i];
    const e20 = s.ema20[i];
    const e50 = s.ema50[i];
    const rsi = s.rsi[i];
    if (!Number.isFinite(hi) || !Number.isFinite(lo) || !Number.isFinite(e20) || !Number.isFinite(e50)) return none(trend);
    const long = above200 && close > hi && close > open && e20 > e50 && rsi > 52;
    if (long) return { side: 'long', trend, trigger: true };
    const short = below200 && close < lo && close < open && e20 < e50 && rsi < 48;
    if (short) return { side: 'short', trend, trigger: true };
    return none(trend);
  }

  if (family === 'vwap-reversion') {
    const vw = s.vwap[i];
    const sd = s.vwapSd[i];
    const rsi = s.rsi[i];
    if (!Number.isFinite(vw) || !Number.isFinite(sd) || sd <= 0) return none(trend);
    const below = (vw - close) / sd;
    const above = (close - vw) / sd;
    if (below >= 1.5 && rsi < 40 && close > open) return { side: 'long', trend, trigger: true };
    if (above >= 1.5 && rsi > 60 && close < open) return { side: 'short', trend, trigger: true };
    return none(trend);
  }

  // supertrend-flip
  const e50 = s.ema50[i];
  const flip = s.stFlip[i];
  if (!Number.isFinite(e50)) return none(trend);
  if (flip === 1 && close > e50 && above200) return { side: 'long', trend, trigger: true };
  if (flip === -1 && close < e50 && below200) return { side: 'short', trend, trigger: true };
  return none(trend);
}

/** 진행 중인 마지막 봉을 제외한 "마지막 마감봉" 인덱스 */
export function lastClosedIndex(candles: Candle[]): number {
  return candles.length >= 2 ? candles.length - 2 : -1;
}

// ── 진입 진단 (v1.0.7) ─────────────────────────────────────────────────

/**
 * 변동성 게이트 — 그 분봉·그 기법에 걸리는 최소 ATR/스프레드 배수.
 * 가상 데모는 합성 캔들의 변동성이 작아 체험을 위해 3배까지만 요구한다.
 */
export function gateOf(def: StrategyDef, virtual = false): number {
  return virtual ? Math.min(def.params.minAtrSpread, 3) : def.params.minAtrSpread;
}

export type EntryState = 'ready' | 'signal' | 'trend' | 'data' | 'volatility' | 'margin';

export interface EntryDiagnosis {
  ready: boolean;
  state: EntryState;
  /** 화면에 그대로 보이는 대기 사유 */
  note: string;
  side: 'long' | 'short' | null;
  atr: number;
  /** ATR ÷ 왕복 스프레드 (게이트 판정값) */
  ratio: number;
  gate: number;
  price: number;
  /** 지금 낼 수 있는 랏 (ready 가 아니면 0) */
  lot: number;
}

export interface EntryInput {
  symbol: SymbolKey;
  def: StrategyDef;
  ind: TfIndicators;
  /** 왕복 스프레드 (가격 단위) */
  spread: number;
  equity: number;
  freeMargin: number;
  /** 브로커가 준 레버리지 — 무제한(2,000,000,000)도 그대로 넘긴다 */
  leverage: number;
  virtual?: boolean;
}

const usd = (v: number) => (Number.isFinite(v) ? `$${v.toFixed(2)}` : '—');

/**
 * 한 종목·한 분봉 채널이 지금 진입할 수 있는지, 못 한다면 왜인지 한 곳에서 판정한다.
 * 화면의 대기 사유(진입 자리 대기 · 변동성 부족 · 증거금 부족)와 실제 주문이 같은 계산을 쓰도록
 * 진입 실행과 진단을 이 함수 하나로 모았다.
 */
export function diagnoseEntry(input: EntryInput): EntryDiagnosis {
  const { symbol, def, ind, spread, equity, freeMargin, leverage } = input;
  const gate = gateOf(def, input.virtual);
  const idx = ind.n - 2;
  const base = { ready: false, side: null, atr: 0, ratio: 0, gate, price: 0, lot: 0 } as EntryDiagnosis;
  if (idx < 1) return { ...base, state: 'data', note: '지표 준비 중' };
  const detail = signalAt(def, ind, idx);
  const atr = ind.atr[idx];
  const close = ind.close[idx];
  if (!Number.isFinite(atr) || atr <= 0 || !Number.isFinite(close)) {
    return { ...base, state: 'data', side: detail.side, note: '지표 준비 중' };
  }
  const ratio = spread > 0 ? atr / spread : 99;
  if (!detail.side) {
    return {
      ...base,
      state: detail.trend === 'flat' ? 'trend' : 'signal',
      atr,
      ratio,
      price: close,
      note: detail.trend !== 'flat' ? '진입 자리 대기' : '추세 확인 중',
    };
  }
  if (ratio < gate) {
    return {
      ...base,
      state: 'volatility',
      side: detail.side,
      atr,
      ratio,
      price: close,
      note: `변동성 부족 (ATR ${ratio.toFixed(1)}× 스프레드 < 기준 ${gate}×)`,
    };
  }
  const wanted = lotFromBase(symbol, dynamicBaseLot(symbol, close, equity, leverage), 0);
  const lot = capLotByMargin(symbol, close, wanted, freeMargin, leverage);
  if (!(lot > 0)) {
    const minLot = SYMBOLS[symbol].minLot;
    const need = marginPerLot(symbol, close, leverage) * minLot;
    return {
      ...base,
      state: 'margin',
      side: detail.side,
      atr,
      ratio,
      price: close,
      note: `증거금 부족 (최소 ${minLot}랏 ${usd(need)} 필요 · 가용 ${usd(freeMargin)})`,
    };
  }
  const levNote = isUnlimitedLeverage(leverage) ? ' · 무제한 레버리지' : '';
  return {
    ready: true,
    state: 'ready',
    side: detail.side,
    atr,
    ratio,
    gate,
    price: close,
    lot,
    note: `${detail.side === 'long' ? '매수' : '매도'} 자리 · ${lot}랏${levNote}`,
  };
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

// ── 백테스트 ──────────────────────────────────────────────────────────

export interface Frame {
  symbol: SymbolKey;
  /** 1분봉 */
  m1: Candle[];
  /** 5분봉 — 없으면 1분봉에서 합성 */
  m5?: Candle[];
  /** 왕복 스프레드 (가격 단위) */
  spread: number;
}

export interface AutoSwitchPolicy {
  minTrades: number;
  window: number;
  minWinRate: number;
  maxConsecutiveLosses: number;
  minProfitFactor: number;
  cooldownMs: number;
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
  /** 어느 분봉 채널의 거래였는지 */
  tf: Timeframe;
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
 * 실시간 승률 저하 판정 (분봉 채널별로 따로 돌린다).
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
  /** wave = 다수 포지션 연속 진입 + 수익 추적 일괄 청산 (기본) · single = 1회 진입 */
  mode?: 'wave' | 'single';
}

export interface StrategyStats extends PoolScore {
  symbol: SymbolKey;
  tf: Timeframe;
  avgHoldMin: number;
  avgWin: number;
  avgLoss: number;
  expectancy: number;
  wins: number;
  losses: number;
  reasons: Record<string, number>;
  samples: number;
  /** 사이클당 평균 다리 수 */
  avgLegs?: number;
  /** 사이클 최대 다리 수 */
  maxLegs?: number;
  /** 청산 사유별 사이클 수 (TRAIL = 추적·모멘텀에 따른 수익 확정) */
  fastExits?: number;
  /** 청산 봉의 바로 다음 봉 시가에 재진입한 사이클 수 (v1.0.8) */
  reentries?: number;
  /** 재진입 사이클 중 "공백 1봉(청산 봉 → 다음 봉 시가)" 비율 (0~100) */
  fastReentryPct?: number;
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
  best: number;
  beMoved: boolean;
  trailOn: boolean;
}

/**
 * 한 종목·한 기법 시뮬레이션 — 그 기법의 분봉 캔들만 쓴다.
 * - 신호: 해당 분봉 마감봉 신호
 * - 체결: 다음 봉 시가
 * - 비용: 왕복 스프레드 전액
 * - 사이징: 거래당 자본의 riskPct(기본 1%)를 손절폭으로 나눈 랏 (0.01 단위, 최소 0.01)
 */
export function simulateStrategy(
  def: StrategyDef,
  frame: Frame,
  ind: TfIndicators,
  params: StrategyParams = def.params,
  opts: BacktestOptions = {},
): StrategyStats {
  const equity0 = opts.equity ?? 10000;
  const riskPct = opts.riskPct ?? 0.01;
  const candles = ind.tf === '5m' ? (frame.m5 && frame.m5.length > 0 ? frame.m5 : aggregateTo5m(frame.m1)) : frame.m1;
  const meta = SYMBOLS[frame.symbol];
  const contract = meta.contractSize;
  const spread = Math.max(frame.spread, 0);
  const warmup = Math.max(opts.warmup ?? 60, 60);
  const n = Math.min(ind.n, candles.length);

  let open: OpenTrade | null = null;
  let equity = equity0;
  let peak = equity0;
  let mdd = 0;
  let cooldownUntil = 0;
  const trades: { pnl: number; holdMin: number; reason: string }[] = [];
  const reasons: Record<string, number> = { TP: 0, TRAIL: 0, SL: 0, TIME: 0 };

  const updateStop = (t: OpenTrade, bar: Candle): void => {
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
  };

  for (let i = warmup; i < n - 1; i++) {
    const bar = candles[i];
    if (open) {
      const hitSl = open.side === 'long' ? bar.l <= open.sl : bar.h >= open.sl;
      const hitTp = open.tp > 0 && (open.side === 'long' ? bar.h >= open.tp : bar.l <= open.tp);
      let exit = 0;
      let reason = '';
      if (hitSl) {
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
        if (reason === 'SL' && pnl > 0 && (open.beMoved || open.trailOn)) reason = 'TRAIL';
        equity += pnl;
        peak = Math.max(peak, equity);
        mdd = Math.max(mdd, (peak - equity) / peak);
        trades.push({ pnl, holdMin: (bar.t - open.entryT) / 60000, reason });
        reasons[reason] += 1;
        open = null;
        cooldownUntil = i + params.cooldownBars;
        continue;
      }
      updateStop(open, bar);
      continue;
    }
    if (i < cooldownUntil) continue;

    const sig = signalAt(def, ind, i);
    if (!sig.side) continue;
    const basisAtr = ind.atr[i];
    if (!Number.isFinite(basisAtr) || basisAtr <= 0) continue;
    if (spread > 0 && basisAtr < spread * params.minAtrSpread) continue;
    const next = candles[i + 1];
    const entry = next.o;
    if (!Number.isFinite(entry) || entry <= 0) continue;
    const slDist = Math.max(params.slAtr * basisAtr, spread * 2);
    // v1.0.7: 고정 목표(tpAtr)는 0 — 고정 익절 없이 손절·추적·시간으로만 청산한다.
    const tpDist = params.tpAtr > 0 ? Math.max(params.tpAtr * basisAtr, spread * 2.5) : 0;
    const riskUsd = equity0 * riskPct;
    const rawLot = riskUsd / (slDist * contract);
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
      tp: tpDist > 0 ? (sig.side === 'long' ? entry + tpDist : entry - tpDist) : 0,
      cost: spread,
      basis: basisAtr,
      best: entry,
      beMoved: false,
      trailOn: false,
    };
    i += 1;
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

  return {
    id: def.id,
    symbol: frame.symbol,
    tf: def.tf,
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
}

/**
 * v1.0.7 다수 포지션 연속 진입 + 수익 추적 일괄 청산 시뮬레이션.
 *
 * 한 번에 한 사이클만 운용한다(같은 분봉·종목). 사이클 안에서는
 *  - 진입 신호가 나오면 첫 다리를 다음 봉 시가에 연다.
 *  - 가격이 `max(stackStepAtr×ATR, 스프레드×stackSpreadMult)` 만큼 움직일 때마다 다리를 계속 쌓는다.
 *    개수 상한은 두지 않고 가용 마진(자본 30% · 100배)이 허용하는 만큼만 쌓는다.
 *  - 고정 익절·빠른 확정선은 없다. 합산 순수익이 추적 손절(arm → trail)이나 모멘텀 꺾임에 닿으면
 *    그 자리에서 전량 청산하고 다음 사이클로 넘어간다.
 *  - 합산 손실이 maxCycleLossPct 를 넘으면 전량 청산한다(사이클 손실 상한).
 */
export function simulateCycle(
  def: StrategyDef,
  frame: Frame,
  ind: TfIndicators,
  params: StrategyParams = def.params,
  opts: BacktestOptions = {},
): StrategyStats {
  const equity0 = opts.equity ?? 10000;
  const candles = ind.tf === '5m' ? (frame.m5 && frame.m5.length > 0 ? frame.m5 : aggregateTo5m(frame.m1)) : frame.m1;
  const meta = SYMBOLS[frame.symbol];
  const contract = meta.contractSize;
  const spread = Math.max(frame.spread, 0);
  const warmup = Math.max(opts.warmup ?? 60, 60);
  const n = Math.min(ind.n, candles.length);
  const leverage = 100;
  /** 가동선 가격 거리 — armAtr×ATR 과 스프레드×armSpreadMult 중 큰 값 (v1.0.8) */
  const armDist = (basisAtr: number) => Math.max(params.armAtr * basisAtr, spread * (params.armSpreadMult ?? 0));

  let equity = equity0;
  let peakEq = equity0;
  let mdd = 0;
  let cooldownUntil = 0;

  interface Leg { entry: number; lot: number }
  let side: 'long' | 'short' | null = null;
  let legs: Leg[] = [];
  let basis = 0;
  let lastEntry = 0;
  let peakPnl = 0;
  let startIdx = 0;

  const cycles: { pnl: number; holdMin: number; reason: string; legs: number }[] = [];
  const reasons: Record<string, number> = { TP: 0, TRAIL: 0, SL: 0, TIME: 0, MOMENTUM: 0 };
  /** 마지막 청산이 일어난 봉 — 재진입 공백 측정용 */
  let lastCloseIdx = -1;
  let reentries = 0;
  let fastReentries = 0;

  const closeCycle = (exit: number, reason: string, barIndex: number) => {
    if (!side || legs.length === 0) return;
    const totalLot = legs.reduce((a, l) => a + l.lot, 0);
    const avg = legs.reduce((a, l) => a + l.entry * l.lot, 0) / (totalLot || 1);
    const gross = side === 'long' ? exit - avg : avg - exit;
    const pnl = (gross - spread) * totalLot * contract;
    equity += pnl;
    peakEq = Math.max(peakEq, equity);
    mdd = Math.max(mdd, (peakEq - equity) / peakEq);
    cycles.push({ pnl, holdMin: (candles[barIndex].t - candles[startIdx].t) / 60000, reason, legs: legs.length });
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    side = null;
    legs = [];
    peakPnl = 0;
    lastCloseIdx = barIndex;
    cooldownUntil = barIndex + params.cooldownBars;
  };

  /**
   * i 봉 마감 신호를 읽어 다음 봉 시가에 첫 다리를 연다.
   * v1.0.8 — 청산한 바로 그 봉에서도 그대로 호출해, 청산 봉 다음 봉 시가에 공백 없이 재진입한다.
   * (`cooldownBars` 0 인 모멘텀 스캘핑은 그러므로 0봉 공백이고, 다른 기법은 설정값만큼 쉰다)
   */
  const tryEnter = (i: number): boolean => {
    if (side || i < cooldownUntil || i + 1 >= n) return false;
    const sig = signalAt(def, ind, i);
    if (!sig.side) return false;
    const atr = ind.atr[i];
    if (!Number.isFinite(atr) || atr <= 0) return false;
    if (spread > 0 && atr < spread * params.minAtrSpread) return false;
    const next = candles[i + 1];
    if (!Number.isFinite(next.o) || next.o <= 0) return false;
    side = sig.side;
    basis = atr;
    const slDist = Math.max(params.slAtr * atr, spread * 2);
    const legRisk = (equity0 * params.legRiskPct) / 100;
    const legLot = Math.max(0.01, Math.floor(legRisk / (slDist * contract) / 0.01) * 0.01);
    const capacity = (equity * 0.3 * leverage) / (next.o * contract);    const lot = Math.max(0.01, Math.min(legLot, Math.floor(capacity / 0.01) * 0.01));
    legs = [{ entry: next.o, lot }];
    lastEntry = next.o;
    peakPnl = 0;
    startIdx = i + 1;
    if (lastCloseIdx >= 0) {
      reentries += 1;
      if (i + 1 === lastCloseIdx + 1) fastReentries += 1;
    }
    return true;
  };

  for (let i = warmup; i < n - 1; i++) {
    const bar = candles[i];

    if (side && legs.length > 0) {
      const totalLot = legs.reduce((a, l) => a + l.lot, 0);
      const unit = contract * totalLot;
      const avg = legs.reduce((a, l) => a + l.entry * l.lot, 0) / (totalLot || 1);
      const tpDist = params.tpAtr > 0 ? Math.max(params.tpAtr * basis, spread * 2.5) : 0;
      const slDist = Math.max(params.slAtr * basis, spread * 2);
      const tpPrice = tpDist > 0 ? (side === 'long' ? avg + tpDist : avg - tpDist) : 0;
      const slPrice = side === 'long' ? avg - slDist : avg + slDist;
      const hitSl = side === 'long' ? bar.l <= slPrice : bar.h >= slPrice;
      const hitTp = tpPrice > 0 && (side === 'long' ? bar.h >= tpPrice : bar.l <= tpPrice);
      const pnlAt = (p: number) => ((side === 'long' ? p - avg : avg - p) - spread) * unit;
      const pnlClose = pnlAt(bar.c);
      const fav = side === 'long' ? bar.h : bar.l;
      const pnlPeak = Math.max(peakPnl, pnlAt(fav));
      const armed = pnlPeak >= armDist(basis) * unit;

      if (hitSl) {
        closeCycle(slPrice, 'SL', i);
      } else if (hitTp) {
        closeCycle(tpPrice, 'TP', i);
      } else if (pnlClose <= -equity0 * (params.maxCycleLossPct / 100)) {
        closeCycle(bar.c, 'SL', i);
      } else if (armed && pnlClose <= pnlPeak - params.trailAtr * basis * unit) {
        closeCycle(bar.c, 'TRAIL', i);
      } else if (armed && pnlClose > 0 && momentumReversed(ind, i, side)) {
        // 단기 모멘텀이 반대로 돌아섰으면 추적선을 기다리지 않고 그 자리에서 일괄 익절
        closeCycle(bar.c, 'MOMENTUM', i);
      } else if (i - startIdx >= params.maxHoldBars) {
        closeCycle(bar.c, 'TIME', i);
      } else {
        peakPnl = pnlPeak;
        // 다수 포지션 연속 진입 — 가격이 간격만큼 움직일 때마다 다리를 쌓는다(개수 상한 없음, 마진 한도만).
        const stepDist = Math.max(params.stackStepAtr * basis, spread * params.stackSpreadMult);
        const moved = Math.abs(bar.c - lastEntry) >= stepDist - 1e-9;
        const legRisk = (equity0 * params.legRiskPct) / 100;
        const legLot = Math.max(0.01, Math.floor(legRisk / (slDist * contract) / 0.01) * 0.01);
        const capacity = (equity * 0.3 * leverage) / (bar.c * contract);
        const room = Math.floor((capacity - totalLot) / 0.01) * 0.01;
        if (moved && room >= 0.01) {
          legs.push({ entry: bar.c, lot: Math.max(0.01, Math.min(legLot, room)) });
          lastEntry = bar.c;
        }
        continue;
      }
    }

    // 보유 중이 아니거나 방금 청산했다 — 같은 봉에서 바로 재진입을 판단한다(공백 0).
    if (tryEnter(i)) i += 1;
  }
  // 마지막에 열린 사이클은 다음 봉이 없어 평가하지 않는다(미청산으로 집계 제외).

  const wins = cycles.filter((t) => t.pnl > 0);
  const losses = cycles.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));
  const netUsd = cycles.reduce((a, t) => a + t.pnl, 0);
  const winRate = cycles.length ? wins.length / cycles.length : 0;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0;
  const netPct = (netUsd / equity0) * 100;
  const avgWin = wins.length ? grossWin / wins.length : 0;
  const avgLoss = losses.length ? grossLoss / losses.length : 0;

  return {
    id: def.id,
    symbol: frame.symbol,
    tf: def.tf,
    score: scoreOf({ winRate, profitFactor, netPct, mddPct: mdd * 100, trades: cycles.length }),
    trades: cycles.length,
    winRate,
    profitFactor: Number(profitFactor.toFixed(2)),
    netPct: Number(netPct.toFixed(2)),
    mddPct: Number((mdd * 100).toFixed(2)),
    netUsd: Number(netUsd.toFixed(2)),
    wins: wins.length,
    losses: losses.length,
    avgWin: Number(avgWin.toFixed(2)),
    avgLoss: Number(avgLoss.toFixed(2)),
    expectancy: Number((cycles.length ? netUsd / cycles.length : 0).toFixed(3)),
    avgHoldMin: Number((cycles.length ? cycles.reduce((a, t) => a + t.holdMin, 0) / cycles.length : 0).toFixed(1)),
    reasons,
    samples: n,
    avgLegs: Number((cycles.length ? cycles.reduce((a, t) => a + t.legs, 0) / cycles.length : 0).toFixed(2)),
    maxLegs: cycles.reduce((a, t) => Math.max(a, t.legs), 0),
    fastExits: reasons.TRAIL ?? 0,
    reentries,
    fastReentryPct: reentries > 0 ? Number(((fastReentries / reentries) * 100).toFixed(1)) : 0,
  };
}

/** 기법의 분봉 캔들 */
export function candlesFor(def: StrategyDef, frame: Frame): Candle[] {
  return def.tf === '5m' ? (frame.m5 && frame.m5.length > 30 ? frame.m5 : aggregateTo5m(frame.m1)) : frame.m1;
}

/** 한 종목·한 기법 백테스트 (지표 포함) */
export function backtestStrategy(
  def: StrategyDef,
  frame: Frame,
  opts: BacktestOptions = {},
): StrategyStats {
  const candles = candlesFor(def, frame);
  const ind = buildTf(candles, def.tf);
  return opts.mode === 'single'
    ? simulateStrategy(def, frame, ind, def.params, opts)
    : simulateCycle(def, frame, ind, def.params, opts);
}

/** 순위 점수 — 승률 중심 + 손익비 + 수익률 − 낙폭, 표본 부족 감점 */
export function scoreOf(s: { winRate: number; profitFactor: number; netPct: number; mddPct: number; trades: number }): number {
  const pf = Math.min(Math.max(Number.isFinite(s.profitFactor) ? s.profitFactor : 0, 0), 3);
  const ret = Math.min(Math.max(Number.isFinite(s.netPct) ? s.netPct : 0, -30), 30);
  const raw = s.winRate * 100 * 0.55 + pf * 25 * 0.35 + ret * 0.6 - Math.min(s.mddPct, 60) * 0.15;
  const penalty = s.trades < 10 ? (10 - s.trades) * 3 : 0;
  return Number((raw - penalty).toFixed(2));
}

/** 한 분봉 풀을 여러 종목에 걸쳐 평가해 순위를 낸다(지표는 캔들 배열당 한 번만 계산). */
export function evaluatePool(frames: Frame[], tf: Timeframe = '1m', opts: BacktestOptions = {}): PoolScore[] {
  const pool = POOLS[tf];
  const perStrategy = new Map<StrategyId, StrategyStats[]>();
  for (const frame of frames) {
    for (const def of pool) {
      const candles = candlesFor(def, frame);
      if (candles.length < 120) continue;
      const ind = buildTf(candles, def.tf);
      const stats = opts.mode === 'single'
        ? simulateStrategy(def, frame, ind, def.params, opts)
        : simulateCycle(def, frame, ind, def.params, opts);
      const list = perStrategy.get(def.id) ?? [];
      list.push(stats);
      perStrategy.set(def.id, list);
    }
  }
  const rows: PoolScore[] = [];
  for (const def of pool) {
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
 * 실시간 교체 대상 선택 — 같은 분봉 풀 안에서만 고른다.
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
  /** 교체가 일어난 분봉 채널 */
  tf: Timeframe;
  from: StrategyId;
  to: StrategyId;
  reason: string;
  challengerScore: number;
  challengerWinRate: number;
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
