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

/** 불리한 방향 추가 진입 간격 (ATR 배수) */
/** 추가 진입 간격(ATR 배수). 실데이터 검증에서 촘촘한 0.25~0.35 간격보다 0.8이 승률·손익비 모두 우수했다. */
export const ADD_ATR = 0.8;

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

/**
 * 잔고 연동 유동 랏(복리 로트).
 * 명목가 = 자본 × 1.0 (레버리지 1:100 가정 시 증거금 1%) → 잔고가 늘면 랏도 비례해 커지고, 줄면 줄어든다.
 * 브로커 호가 단위(0.01)로 내림, 최소 0.01, 최대 40랏.
 */
export function dynamicBaseLot(symbol: SymbolKey, price: number, equity: number): number {
  const meta = SYMBOLS[symbol];
  if (!Number.isFinite(price) || price <= 0) return meta.minLot;
  const cap = Number.isFinite(equity) && equity > 0 ? equity : 10000;
  const raw = cap / (meta.contractSize * price); // 명목가 = 자본
  const stepped = Math.round(raw / meta.lotStep) * meta.lotStep;
  return Math.min(40, Math.max(meta.minLot, Number(stepped.toFixed(2))));
}

export function lotForLeg(symbol: SymbolKey, legIndex: number, price: number, equity: number): number {
  const meta = SYMBOLS[symbol];
  const base = dynamicBaseLot(symbol, price, equity);
  const mult = [1, 1, 1.5, 2][Math.min(legIndex, 3)] ?? 2;
  const stepped = Math.round((base * mult) / meta.lotStep) * meta.lotStep;
  return Math.min(40, Math.max(meta.minLot, Number(stepped.toFixed(2))));
}

export function valuePerPriceUnit(symbol: SymbolKey): number {
  return SYMBOLS[symbol].contractSize; // 1랏 기준 가격 1당 손익
}

/**
 * 자동 유동 분할: 고정 개수 제한 없이 여유 증거금으로 감당할 수 있는 만큼 추가 진입한다.
 * - 1랏 증거금 = 명목가 / 레버리지
 * - 여유 증거금의 35%까지만 추가 진입에 사용 (급변동 대비 여유)
 */
export function dynamicLegLimit(
  account: Pick<AccountSnapshot, 'freeMargin' | 'leverage' | 'equity'> | null,
  symbol: SymbolKey,
  price: number,
  lot: number,
): number {
  if (!account || !Number.isFinite(price) || price <= 0) return 1;
  const meta = SYMBOLS[symbol];
  const notional = lot * meta.contractSize * price;
  const leverage = account.leverage > 0 ? account.leverage : 100;
  const marginPerLeg = Math.max(notional / leverage, 1);
  const usable = Math.max(account.freeMargin, 0) * 0.35;
  const allowed = Math.floor(usable / marginPerLeg) + 1; // 첫 진입 포함
  return Math.min(Math.max(allowed, 1), 6);
}

export interface DynamicTargets {
  tpUsd: number;
  slUsd: number;
  /** 산정 근거 (화면 표시용) */
  basis: 'balance' | 'volatility';
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 동적 일괄 익절 기준.
 * 잔고(자본) · 분할 개수 · 현재 변동성(ATR)을 함께 보고 목표 금액을 엔진이 직접 정한다.
 *  - 기준값: 자본 × (0.22% + 분할 1단당 0.03%)
 *  - 하한: 자본의 0.15% 와 보유 포지션 1ATR 손익의 35% 중 큰 값
 *  - 상한: 자본의 1.2% 와 1ATR 손익의 1.6배 중 작은 값
 *  - 손절 한도: 목표의 2.4배(검증 손익비와 동일), 자본의 2%를 넘지 않게
 */
export function dynamicTargets(
  equity: number,
  unitPerPrice: number,
  legs: number,
  atrValue: number,
): DynamicTargets {
  const cap = Number.isFinite(equity) && equity > 0 ? equity : 10000;
  const n = Math.max(1, legs);
  const base = cap * (0.0022 + 0.0003 * n);
  const atrUsd = Number.isFinite(atrValue) && atrValue > 0 ? unitPerPrice * atrValue : 0;
  const lo = Math.max(cap * 0.0015, atrUsd * 0.35);
  const hi = Math.max(lo, Math.min(cap * 0.012, atrUsd > 0 ? atrUsd * 1.6 : cap * 0.012));
  const tpUsd = clamp(base, lo, hi);
  const slUsd = Math.min(cap * 0.02, tpUsd * 2.4);
  return { tpUsd: Number(tpUsd.toFixed(2)), slUsd: Number(slUsd.toFixed(2)), basis: atrUsd > 0 && (base < lo || base > hi) ? 'volatility' : 'balance' };
}

export interface BuildOptions {
  equity: number;
  atrs: Partial<Record<SymbolKey, number>>;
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
    const targets = dynamicTargets(opts.equity, unit, legs.length, opts.atrs[key] ?? NaN);
    const tpDelta = unit > 0 ? targets.tpUsd / unit : 0;
    const slDelta = unit > 0 ? targets.slUsd / unit : 0;
    const tpPrice = side === 'long' ? avgEntry + tpDelta : avgEntry - tpDelta;
    const slPrice = side === 'long' ? avgEntry - slDelta : avgEntry + slDelta;
    const progress = targets.tpUsd > 0 ? Math.min(100, Math.max(0, (pnl / targets.tpUsd) * 100)) : 0;
    out.push({
      symbol: key, brokerSymbol, side, legs, totalVolume, avgEntry, pnl, progress,
      tpPrice, slPrice, tpUsd: targets.tpUsd, slUsd: targets.slUsd,
    });
  }
  return out;
}

export function totalPnl(baskets: Basket[]): number {
  return baskets.reduce((a, b) => a + b.pnl, 0);
}

/** 다음 분할 추가 가격 (불리한 방향으로 ATR × 0.8) */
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

export function basketAction(basket: Basket): 'TP' | 'SL' | null {
  // 모든 포지션이 수익 구간이고 합산이 목표에 닿았을 때만 일괄 청산
  const allGreen = basket.legs.every((l) => l.pnl > 0);
  if (allGreen && basket.pnl >= basket.tpUsd) return 'TP';
  if (basket.pnl <= -basket.slUsd) return 'SL';
  return null;
}
