import type { AccountSnapshot, Basket, BasketLeg, Position, SymbolKey } from './types';
import { SYMBOLS } from './types';
import type { Candle } from './metaapi';

export interface Indicators {
  bbUpper: number;
  bbLower: number;
  bbMid: number;
  rsi: number;
  atr: number;
  close: number;
}

/**
 * 고속 스캘핑 추가 진입 간격 (ATR 배수).
 * v1.0.1: 0.8 ATR의 느린 템포에서 0.25~0.35 ATR 고속 연속 진입으로 전환.
 */
export const ADD_ATR = 0.3;
/** 허용 간격 범위 (표시·검증용) */
export const ADD_ATR_RANGE: readonly [number, number] = [0.25, 0.35];

/**
 * 가용 증거금 중 주문에 쓰는 상한.
 * 브로커가 주문을 거절하지 않을 최소 안전 버퍼(10%)만 남기고 마진을 전부 활용한다.
 */
export const MARGIN_USE = 0.9;

/**
 * 마진 배분 가중치 (1단~6단). 합계만큼 나눠 배분하므로 6단을 채우면 가용 마진의 90%가 소진된다.
 * 단수 제한이 아니라 배분 비율이며, 수익으로 여유가 늘면(또는 레버리지가 높으면) 같은 비율로 랏이 커진다.
 */
export const LEG_WEIGHTS = [1, 1, 1.5, 2, 2, 2];
export const LEG_WEIGHT_SUM = LEG_WEIGHTS.reduce((a, b) => a + b, 0);

export function bollinger(closes: number[], period = 20, mult = 2): { mid: number; upper: number; lower: number } {
  const n = closes.length;
  if (n < period) return { mid: NaN, upper: NaN, lower: NaN };
  const slice = closes.slice(n - period);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period;
  const sd = Math.sqrt(Math.max(variance, 0));
  return { mid: mean, upper: mean + mult * sd, lower: mean - mult * sd };
}

export function rsi(closes: number[], period = 14): number {
  if (closes.length < period + 1) return NaN;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    gain += Math.max(d, 0);
    loss += Math.max(-d, 0);
  }
  let ag = gain / period;
  let al = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (al === 0) return 100;
  return 100 - 100 / (1 + ag / al);
}

export function atr(candles: Candle[], period = 14): number {
  const n = candles.length;
  if (n < period + 1) return NaN;
  let sum = 0;
  for (let i = n - period; i < n; i++) {
    const prev = candles[i - 1];
    sum += Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - prev.c),
      Math.abs(candles[i].l - prev.c),
    );
  }
  return sum / period;
}

export function analyze(candles: Candle[]): Indicators | null {
  const closed = candles.slice(0, -1); // 진행 중인 마지막 봉 제외
  if (closed.length < 30) return null;
  const closes = closed.map((c) => c.c);
  const bb = bollinger(closes, 20, 2);
  const r = rsi(closes, 14);
  const a = atr(closed, 14);
  const close = closes[closes.length - 1];
  if (![bb.mid, bb.upper, bb.lower, r, a].every(Number.isFinite)) return null;
  return { bbMid: bb.mid, bbUpper: bb.upper, bbLower: bb.lower, rsi: r, atr: a, close };
}

/**
 * 선정 전략: 볼린저밴드(20,2) + RSI(14) 역추세 분할 진입.
 * 밴드 하단 이탈 & RSI<30 → 매수, 상단 이탈 & RSI>70 → 매도.
 */
export function entrySignal(candles: Candle[]): { side: 'long' | 'short' | null; ind: Indicators } | null {
  const ind = analyze(candles);
  if (!ind) return null;
  if (ind.close < ind.bbLower && ind.rsi < 30) return { side: 'long', ind };
  if (ind.close > ind.bbUpper && ind.rsi > 70) return { side: 'short', ind };
  return { side: null, ind };
}

/** 마지막 두 마감봉이 연속으로 포지션 반대 방향(음봉/양봉)이면 모멘텀이 꺾인 것으로 본다. */
export function momentumBreak(candles: Candle[], side: 'long' | 'short'): boolean {
  if (candles.length < 4) return false;
  const closed = candles.slice(0, -1);
  const last = closed[closed.length - 1];
  const prev = closed[closed.length - 2];
  if (!last || !prev) return false;
  return side === 'long' ? last.c < last.o && prev.c < prev.o : last.c > last.o && prev.c > prev.o;
}

const round2 = (v: number) => Number(v.toFixed(2));

/** 브로커가 돌려주는 레버리지가 비정상(0·무한대·과대)이면 표준 100배로 본다. */
export function sanitizeLeverage(leverage: number): number {
  return Number.isFinite(leverage) && leverage >= 1 && leverage <= 2000 ? leverage : 100;
}

/** 1랏의 증거금 (명목가 / 레버리지) */
export function marginPerLot(symbol: SymbolKey, price: number, leverage: number): number {
  const meta = SYMBOLS[symbol];
  const lev = sanitizeLeverage(leverage);
  if (!Number.isFinite(price) || price <= 0) return 0;
  return (meta.contractSize * price) / lev;
}

/** 예산(달러)으로 살 수 있는 최대 랏 (호가 단위로 내림) */
export function lotsForBudget(symbol: SymbolKey, price: number, budget: number, leverage: number): number {
  const meta = SYMBOLS[symbol];
  const perLot = marginPerLot(symbol, price, leverage);
  if (!(perLot > 0) || !Number.isFinite(budget) || budget <= 0) return 0;
  const raw = budget / perLot;
  const stepped = Math.floor(raw / meta.lotStep) * meta.lotStep;
  return Math.max(0, round2(stepped));
}

/**
 * 자본 연동 첫 진입 랏 (마진 풀활용).
 * 가용 자본의 90%를 여섯 단 가중치(합 9.5)로 나눈 만큼을 1단에 싣는다.
 * 명목가 = 자본 같은 보수적 상한은 두지 않으며, 잔고가 커지면 랏도 그대로 커진다(복리).
 */
export function dynamicBaseLot(symbol: SymbolKey, price: number, equity: number, leverage: number): number {
  const meta = SYMBOLS[symbol];
  if (!Number.isFinite(price) || price <= 0) return meta.minLot;
  const cap = Number.isFinite(equity) && equity > 0 ? equity : 10000;
  const capacity = lotsForBudget(symbol, price, cap * MARGIN_USE, leverage);
  const raw = capacity / LEG_WEIGHT_SUM;
  const stepped = Math.floor(raw / meta.lotStep) * meta.lotStep;
  return Math.max(meta.minLot, round2(stepped));
}

/** 기준 랏 × 단수 가중치 */
export function lotFromBase(symbol: SymbolKey, baseLot: number, legIndex: number): number {
  const meta = SYMBOLS[symbol];
  const w = LEG_WEIGHTS[Math.min(Math.max(legIndex, 0), LEG_WEIGHTS.length - 1)];
  const raw = Math.max(0, baseLot) * w;
  const stepped = Math.floor(raw / meta.lotStep) * meta.lotStep;
  return Math.max(meta.minLot, round2(stepped));
}

export function lotForLeg(symbol: SymbolKey, legIndex: number, price: number, equity: number, leverage: number): number {
  return lotFromBase(symbol, dynamicBaseLot(symbol, price, equity, leverage), legIndex);
}

/** 다음 단 랏을 지금 남은 가용 증거금 안으로 제한한다(주문 거절 방지). 감당 불가면 0. */
export function capLotByMargin(
  symbol: SymbolKey,
  price: number,
  lot: number,
  freeMargin: number,
  leverage: number,
): number {
  const meta = SYMBOLS[symbol];
  const affordable = lotsForBudget(symbol, price, Math.max(freeMargin, 0) * MARGIN_USE, leverage);
  if (affordable < meta.minLot) return 0;
  return Math.max(meta.minLot, round2(Math.min(lot, affordable)));
}

/** 지금 남은 가용 증거금으로 추가로 태울 수 있는 단수 (고정 상한 없음) */
export function dynamicLegLimit(
  account: Pick<AccountSnapshot, 'freeMargin' | 'leverage' | 'equity'> | null,
  symbol: SymbolKey,
  price: number,
  lot: number,
): number {
  if (!account || !Number.isFinite(price) || price <= 0) return 0;
  const perLeg = marginPerLot(symbol, price, account.leverage) * Math.max(lot, 0);
  if (!(perLeg > 0)) return 0;
  const usable = Math.max(account.freeMargin, 0) * MARGIN_USE;
  return Math.max(0, Math.floor(usable / perLeg));
}

export function valuePerPriceUnit(symbol: SymbolKey): number {
  return SYMBOLS[symbol].contractSize; // 1랏 기준 가격 1당 손익
}

export interface TrailPlan {
  /** 트레일링(수익 추적)을 켜는 최소 합산 수익 */
  armUsd: number;
  /** 최고 합산 수익 대비 허용 되돌림 */
  giveBackUsd: number;
  /** 관측된 최고 합산 수익 */
  peakUsd: number;
  /** 이 수익 아래로 내려오면 전량 일괄 청산 */
  trailPnl: number;
  /** 가동선을 넘어 추적 중인지 */
  armed: boolean;
  /** 손절 한도 */
  slUsd: number;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 고정 목표가 없는 트레일링 일괄 청산 계획.
 * - 가동선: 자본의 0.15% 와 1ATR 손익의 50% 중 큰 값. 이만큼 벌면 "끌고 가기" 시작.
 * - 되돌림: 1ATR 손익의 30%를 기준으로 가동선의 25~60% 범위로 제한.
 * - 손절: 1ATR 손익(최소 자본의 1.2%), 자본의 25%를 넘지 않게.
 * 즉, 잘 터질 때는 최고 수익을 계속 갱신하며 끌고 가고, 꺾여 되돌림이 나오면 그 자리에서 수익을 확정한다.
 */
export function trailPlan(
  equity: number,
  unitPerPrice: number,
  _legs: number,
  atrValue: number,
  peakInput = 0,
): TrailPlan {
  const cap = Number.isFinite(equity) && equity > 0 ? equity : 10000;
  const atrUsd = Number.isFinite(atrValue) && atrValue > 0 && Number.isFinite(unitPerPrice) && unitPerPrice > 0
    ? unitPerPrice * atrValue
    : 0;
  const armUsd = Math.max(cap * 0.0015, atrUsd * 0.5);
  const giveBackUsd = atrUsd > 0
    ? clamp(atrUsd * 0.30, armUsd * 0.25, armUsd * 0.6)
    : armUsd * 0.4;
  const peakUsd = Math.max(Number.isFinite(peakInput) ? peakInput : 0, 0);
  const slUsd = Math.min(cap * 0.25, Math.max(cap * 0.012, atrUsd * 1.2));
  const armed = peakUsd >= armUsd;
  return {
    armUsd: round2(armUsd),
    giveBackUsd: round2(giveBackUsd),
    peakUsd: round2(Math.max(peakUsd, 0)),
    trailPnl: round2(peakUsd - giveBackUsd),
    armed,
    slUsd: round2(slUsd),
  };
}

/** 합산 손익이 pnl이 되는 가격 (평균 진입 기준) */
export function priceForPnl(side: 'long' | 'short', avgEntry: number, unitPerPrice: number, pnl: number): number {
  if (!(unitPerPrice > 0)) return avgEntry;
  const delta = pnl / unitPerPrice;
  return side === 'long' ? avgEntry + delta : avgEntry - delta;
}

export interface BuildOptions {
  equity: number;
  atrs: Partial<Record<SymbolKey, number>>;
  /** 종목별로 지금까지 관측된 최고 합산 수익(트레일링 기준) */
  peaks?: Partial<Record<SymbolKey, number>>;
  /** 계좌 레버리지 (마진 산정) */
  leverage?: number;
}

/** 열린 포지션들을 종목별 묶음(포지션 묶음)으로 만든다. */
export function buildBaskets(
  symbolKeys: SymbolKey[],
  positions: Position[],
  brokerSymbols: Record<SymbolKey, string>,
  opts: BuildOptions,
): Basket[] {
  const out: Basket[] = [];
  for (const key of symbolKeys) {
    const brokerSymbol = brokerSymbols[key];
    const rows = positions.filter((p) => p.symbol === brokerSymbol);
    if (rows.length === 0) continue;
    const legs: BasketLeg[] = rows.map((p) => ({
      id: p.id,
      side: p.type === 'POSITION_TYPE_BUY' ? 'long' : 'short',
      volume: p.volume,
      openPrice: p.openPrice,
      currentPrice: p.currentPrice,
      pnl: p.unrealizedProfit,
      time: p.time,
    }));
    const side = legs[0].side;
    const totalVolume = legs.reduce((a, l) => a + l.volume, 0);
    const avgEntry = legs.reduce((a, l) => a + l.openPrice * l.volume, 0) / (totalVolume || 1);
    const pnl = legs.reduce((a, l) => a + l.pnl, 0);
    const unit = valuePerPriceUnit(key) * totalVolume;
    const atrValue = opts.atrs[key] ?? NaN;
    const plan = trailPlan(opts.equity, unit, legs.length, atrValue, Math.max(pnl, opts.peaks?.[key] ?? 0));
    const armed = plan.armed;
    const progress = armed
      ? 100
      : plan.armUsd > 0
        ? Math.min(100, Math.max(0, (pnl / plan.armUsd) * 100))
        : 0;
    out.push({
      symbol: key,
      brokerSymbol,
      side,
      legs,
      totalVolume,
      avgEntry,
      pnl,
      armUsd: plan.armUsd,
      giveBackUsd: plan.giveBackUsd,
      peakPnl: plan.peakUsd,
      trailPnl: plan.trailPnl,
      armed,
      slUsd: plan.slUsd,
      progress,
      trailPrice: priceForPnl(side, avgEntry, unit, plan.trailPnl),
      slPrice: priceForPnl(side, avgEntry, unit, -plan.slUsd),
    });
  }
  return out;
}

export function totalPnl(baskets: Basket[]): number {
  return baskets.reduce((a, b) => a + b.pnl, 0);
}

/** 다음 분할 추가 가격 (불리한 방향으로 ATR × 0.3) */
export function nextAddPrice(basket: Basket, atrValue: number): number {
  const last = basket.legs[basket.legs.length - 1];
  const gap = (Number.isFinite(atrValue) ? atrValue : 0) * ADD_ATR;
  return basket.side === 'long' ? last.openPrice - gap : last.openPrice + gap;
}

export function shouldAdd(basket: Basket, lastPrice: number, atrValue: number, legLimit: number): boolean {
  if (basket.legs.length >= Math.max(1, legLimit)) return false;
  if (!Number.isFinite(atrValue) || atrValue <= 0) return false;
  const target = nextAddPrice(basket, atrValue);
  return basket.side === 'long' ? lastPrice <= target : lastPrice >= target;
}

export type BasketAction = 'TRAIL' | 'MOMENTUM' | 'SL' | null;

/**
 * 청산 판단.
 * 1) 손절 한도 → SL
 * 2) 가동선을 넘긴 뒤 최고 수익 대비 되돌림 → TRAIL (수익 확정)
 * 3) 가동선을 넘긴 뒤 모멘텀이 꺾임 → MOMENTUM (수익 확정)
 */
export function basketAction(basket: Basket, momentumBroken = false): BasketAction {
  if (basket.pnl <= -basket.slUsd) return 'SL';
  if (basket.armed && basket.pnl <= basket.trailPnl) return 'TRAIL';
  if (basket.armed && momentumBroken && basket.pnl > 0) return 'MOMENTUM';
  return null;
}
