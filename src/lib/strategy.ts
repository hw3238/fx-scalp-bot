import type { Basket, BasketLeg, Position, SymbolKey } from './types';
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
 * v1.0.2: 0.2 ATR — 유리한 방향(피라미딩)·불리한 방향(물타기) 양쪽 모두 같은 간격으로 촘촘히 쌓는다.
 */
export const ADD_ATR = 0.2;
/** 허용 간격 범위 (표시·검증용) */
export const ADD_ATR_RANGE: readonly [number, number] = [0.15, 0.25];

/**
 * 가용 증거금 중 주문에 쓰는 상한.
 * 브로커가 주문을 거절하지 않을 최소 안전 버퍼(10%)만 남기고 마진을 전부 활용한다.
 */
export const MARGIN_USE = 0.9;

/**
 * 마진 배분 가중치 (1단~10단). 합계만큼 나눠 배분하므로 10단을 채우면 가용 마진의 90%가 소진된다.
 * 단수 제한이 아니라 배분 비율이며, 수익으로 여유가 늘면(또는 레버리지가 높으면) 같은 비율로 랏이 커진다.
 * 10단을 넘겨도 마지막 가중치로 계속 쌓을 수 있고, 실제 개수는 오직 가용 증거금이 정한다.
 */
export const LEG_WEIGHTS = [1, 1.1, 1.2, 1.2, 1.2, 1.1, 1, 0.9, 0.8, 0.5];
export const LEG_WEIGHT_SUM = Math.round(LEG_WEIGHTS.reduce((a, b) => a + b, 0) * 100) / 100;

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

export function ema(values: number[], period: number): number {
  if (values.length < period) return NaN;
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) prev = values[i] * k + prev * (1 - k);
  return prev;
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

export type EntryReason = 'trend' | 'candle' | 'tick' | 'fallback';

/**
 * 즉시 진입 방향 판단 (v1.0.2).
 * 볼린저·RSI 극단값을 기다리지 않고, 단기 추세(EMA 9/21)·현재가 위치·최신 마감봉 방향·직전 봉 대비 변화를
 * 점수로 합산해 방향을 바로 정한다. 점수가 0인 중립 구간에서도 최신 봉 방향 → 직전 봉 대비 방향 순으로
 * 방향을 정하므로, 데이터가 충분하면 side가 null이 되지 않는다(포지션이 없으면 곧바로 첫 진입).
 */
export function entryDecision(candles: Candle[]): { side: 'long' | 'short'; reason: EntryReason; ind: Indicators } | null {
  const ind = analyze(candles);
  if (!ind) return null;
  const closed = candles.slice(0, -1);
  const closes = closed.map((c) => c.c);
  const last = closed[closed.length - 1];
  const prev = closed[closed.length - 2];
  const window = closes.slice(-60);
  const e9 = ema(window, 9);
  const e21 = ema(window, 21);

  let score = 0;
  if (Number.isFinite(e9) && Number.isFinite(e21)) {
    if (e9 > e21) score += 2;
    else if (e9 < e21) score -= 2;
    if (ind.close > e9) score += 1;
    else if (ind.close < e9) score -= 1;
  }
  const body = last.c - last.o;
  if (body > 0) score += 1;
  else if (body < 0) score -= 1;
  if (prev) {
    const change = last.c - prev.c;
    if (change > 0) score += 1;
    else if (change < 0) score -= 1;
  }
  if (ind.rsi > 55) score += 0.5;
  else if (ind.rsi < 45) score -= 0.5;

  if (score > 0) return { side: 'long', reason: 'trend', ind };
  if (score < 0) return { side: 'short', reason: 'trend', ind };
  if (body > 0) return { side: 'long', reason: 'candle', ind };
  if (body < 0) return { side: 'short', reason: 'candle', ind };
  if (prev && last.c !== prev.c) return { side: last.c > prev.c ? 'long' : 'short', reason: 'tick', ind };
  return { side: 'long', reason: 'fallback', ind };
}

/** 첫 진입 신호 — 데이터가 충분하면 항상 방향을 돌려준다. */
export function entrySignal(candles: Candle[]): { side: 'long' | 'short'; ind: Indicators } | null {
  const d = entryDecision(candles);
  return d ? { side: d.side, ind: d.ind } : null;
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

/**
 * 이 이상이면 브로커가 "무제한 레버리지"로 본다 (v1.0.7).
 * FxPro-MT5(515860831) account-information 은 `leverage: 2000000000` 을 돌려준다.
 * v1.0.6 은 1~2000 밖이면 100배로 깎아 버려서, $15.96 계좌가 0.01랏 증거금($36.64)에 막혀 진입하지 못했다.
 * v1.0.7 부터는 브로커가 준 레버리지를 그대로 쓴다(증거금이 사실상 0).
 */
export const LEVERAGE_UNLIMITED_MIN = 10000;

export function isUnlimitedLeverage(leverage: number): boolean {
  return Number.isFinite(leverage) && leverage >= LEVERAGE_UNLIMITED_MIN;
}

/** 브로커가 돌려주는 레버리지를 그대로 쓴다. 값이 없거나 0·음수일 때만 표준 100배로 본다. */
export function sanitizeLeverage(leverage: number): number {
  return Number.isFinite(leverage) && leverage >= 1 ? leverage : 100;
}

/**
 * 랏 산정에만 쓰는 유효 레버리지 (v1.0.7).
 * 무제한 레버리지를 그대로 랏 계산에 넣으면 1단이 수백 랏이 되어 폭주하므로,
 * 랏은 자본 기준(유효 30배 상당 = 1단 명목이 자본의 약 2.7배)으로 잡고
 * 증거금 상한(capLotByMargin)에만 브로커 레버리지를 적용한다.
 * $15.96 골드 → 0.01랏(최소 단위)에서 시작해 자본이 늘면 랏도 비례해 커진다.
 */
export const SIZING_LEVERAGE = 30;

export function sizingLeverage(leverage: number): number {
  const lev = sanitizeLeverage(leverage);
  return isUnlimitedLeverage(lev) ? SIZING_LEVERAGE : lev;
}

/** 1랏의 증거금 (명목가 / 브로커 레버리지) — 무제한이면 사실상 0 */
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
 * 자본 연동 첫 진입 랏 (자본 비례 · 복리).
 * 가용 자본의 90%를 단수 가중치(합 10)로 나눈 만큼을 1단에 싣는다.
 * 레버리지는 sizingLeverage 로 정규화한다 — 무제한 레버리지라도 1단이 자본의 약 2.7배 명목을 넘지 않는다.
 * $15.96 골드 → 0.01랏, 자본이 2배가 되면 랏도 2배(최소 단위 0.01 아래로는 내려가지 않음).
 */
export function dynamicBaseLot(symbol: SymbolKey, price: number, equity: number, leverage: number): number {
  const meta = SYMBOLS[symbol];
  if (!Number.isFinite(price) || price <= 0) return meta.minLot;
  const cap = Number.isFinite(equity) && equity > 0 ? equity : 10000;
  const capacity = lotsForBudget(symbol, price, cap * MARGIN_USE, sizingLeverage(leverage));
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

/**
 * 다음 단 랏을 지금 남은 가용 증거금 안으로 제한한다(주문 거절 방지). 감당 불가면 0.
 * 무제한 레버리지 계좌는 0.01랏 증거금이 사실상 0이므로, 가용 마진이 0보다 크면 최소 단위를 막지 않는다
 * (최종 판단은 브로커가 한다).
 */
export function capLotByMargin(
  symbol: SymbolKey,
  price: number,
  lot: number,
  freeMargin: number,
  leverage: number,
): number {
  const meta = SYMBOLS[symbol];
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (!Number.isFinite(freeMargin) || freeMargin <= 0) return 0;
  if (isUnlimitedLeverage(sanitizeLeverage(leverage))) {
    return Math.max(meta.minLot, round2(Math.max(0, Number.isFinite(lot) ? lot : 0)));
  }
  const affordable = lotsForBudget(symbol, price, freeMargin * MARGIN_USE, leverage);
  if (affordable < meta.minLot) return 0;
  return Math.max(meta.minLot, round2(Math.min(lot, affordable)));
}

/**
 * 추가 진입 여력 판정 — 단수 상한은 두지 않는다.
 * 오직 가용 증거금으로 최소 거래 단위(0.01랏)를 살 수 있는지만 본다.
 */
export function canAffordLeg(
  symbol: SymbolKey,
  price: number,
  freeMargin: number,
  leverage: number,
): boolean {
  if (!Number.isFinite(price) || price <= 0) return false;
  if (!Number.isFinite(freeMargin) || freeMargin <= 0) return false;
  return capLotByMargin(symbol, price, SYMBOLS[symbol].minLot, freeMargin, leverage) > 0;
}

export function valuePerPriceUnit(symbol: SymbolKey): number {
  return SYMBOLS[symbol].contractSize; // 1랏 기준 가격 1당 손익
}

export interface TrailPlan {
  /** 트레일링(수익 추적)을 켜는 최소 합산 수익 */
  armUsd: number;
  /** 최 합산 수익 대비 허용 되돌림 */
  giveBackUsd: number;
  /** 관측된 최고 합산 수익 */
  peakUsd: number;
  /** 이 수익 아래로 내려오면 전량 일괄 청산 */
  trailPnl: number;
  /** 가동선을 넘어 추적 중인지 */
  armed: boolean;
  /** 손절 한도 */
  slUsd: number;
  /** 이 수익에 닿으면 바로 익절 (0 = 고정 익절 없음) */
  tpUsd: number;
  /** 본전 손절이 켜지는 이익 (0 = 끔) */
  beUsd: number;
  /** 본전 손절이 켜졌는지 */
  beOn: boolean;
}

/** 기법별 청산 배수 (그 분봉 ATR 기준) */
export interface TrailingConfig {
  /** 익절 = tpAtr × ATR 손익, 0 이면 고정 익절 없음 */
  tpAtr: number;
  /** 손절 = slAtr × ATR 손익 */
  slAtr: number;
  /** 이만큼 벌면 추적 시작 */
  armAtr: number;
  /** 최고 수익 대비 되돌림 (trailAtr 이 0일 때 쓰는 옛 방식) */
  giveBackAtr: number;
  /** 본전 손절을 켜는 이익 (0 = 끔) */
  beAtr: number;
  /** 추적 손절 폭 — 최고 수익 대비 (0 = 트레일링 끔) */
  trailAtr: number;
  /** 가동선 하한 = 왕복 스프레드 × 이 배수 (v1.0.8 · 0/없음 = 끔) */
  armSpreadMult?: number;
}

/** v1.0.7 기본 청산 배수 — 빠른 확정선은 폐지했다. */
export const DEFAULT_TRAILING: TrailingConfig = { tpAtr: 0, slAtr: 1.2, armAtr: 0.5, giveBackAtr: 0.3, beAtr: 0, trailAtr: 0 };

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 고정 목표가 없는 트레일링 일괄 청산 계획.
 * - 가동선: 자본의 0.15% 와 cfg.armAtr × ATR 손익 중 큰 값. 이만큼 벌면 "끌고 가기" 시작.
 * - 되돌림: cfg.giveBackAtr × ATR 손익을 가동선의 25~60% 범위로 제한.
 * - 손절: cfg.slAtr × ATR 손익(최소 자본의 1.2%), 자본의 25%를 넘지 않게.
 * - 익절: cfg.tpAtr > 0 이면 그만큼 벌었을 때 확정 — v1.0.7 은 모든 기법이 0(고정 목표 없음).
 * 즉, 잘 터질 때는 최고 수익을 계속 갱신하며 끌고 가고, 꺾여 되돌림이 나오면 그 자리에서 수익을 확정한다.
 */
export function trailPlan(
  equity: number,
  unitPerPrice: number,
  _legs: number,
  atrValue: number,
  peakInput = 0,
  cfg: TrailingConfig = DEFAULT_TRAILING,
  armFloorUsd = 0,
): TrailPlan {
  const cap = Number.isFinite(equity) && equity > 0 ? equity : 10000;
  const atrUsd = Number.isFinite(atrValue) && atrValue > 0 && Number.isFinite(unitPerPrice) && unitPerPrice > 0
    ? unitPerPrice * atrValue
    : 0;
  const armMult = Number.isFinite(cfg.armAtr) && cfg.armAtr > 0 ? cfg.armAtr : DEFAULT_TRAILING.armAtr;
  const giveMult = Number.isFinite(cfg.giveBackAtr) && cfg.giveBackAtr > 0 ? cfg.giveBackAtr : DEFAULT_TRAILING.giveBackAtr;
  const slMult = Number.isFinite(cfg.slAtr) && cfg.slAtr > 0 ? cfg.slAtr : DEFAULT_TRAILING.slAtr;
  const armUsd = Math.max(
    cap * 0.0015,
    atrUsd * armMult,
    Number.isFinite(armFloorUsd) && armFloorUsd > 0 ? armFloorUsd : 0,
  );
  const giveBackUsd = atrUsd > 0
    ? clamp(atrUsd * giveMult, armUsd * 0.25, armUsd * 0.6)
    : armUsd * 0.4;
  const peakUsd = Math.max(Number.isFinite(peakInput) ? peakInput : 0, 0);
  // 기법 모드에서는 손절을 ATR 배수 그대로 쓴다 — 자본 1.2% 바닥을 두면 익절:손절 비율이 깨진다.
  const slFloor = cap * 0.002;
  const slUsd = Math.min(cap * 0.25, Math.max(slFloor, atrUsd * slMult));
  const armed = peakUsd >= armUsd;
  const trailMult = Number.isFinite(cfg.trailAtr) && cfg.trailAtr > 0 ? cfg.trailAtr : 0;
  const giveBankUsd = trailMult > 0 ? atrUsd * trailMult : giveBackUsd;
  const beUsd = Number.isFinite(cfg.beAtr) && cfg.beAtr > 0 && atrUsd > 0 ? atrUsd * cfg.beAtr : 0;
  return {
    armUsd: round2(armUsd),
    giveBackUsd: round2(giveBankUsd),
    peakUsd: round2(Math.max(peakUsd, 0)),
    trailPnl: round2(peakUsd - giveBankUsd),
    armed,
    slUsd: round2(slUsd),
    tpUsd: cfg.tpAtr > 0 && atrUsd > 0 ? round2(atrUsd * cfg.tpAtr) : 0,
    beUsd: round2(beUsd),
    beOn: beUsd > 0 && peakUsd >= beUsd,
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
  /** `${symbol}:${tf}` 키의 ATR */
  atrs: Record<string, number>;
  /** `${symbol}:${tf}` 키로 지금까지 관측된 최고 합산 수익 */
  peaks?: Record<string, number>;
  /** 계좌 레버리지 (마진 산정) */
  leverage?: number;
  /** 기본 청산 배수 (설정이 없을 때) */
  trail?: TrailingConfig;
  /** 묶음별로 진입 당시 고정한 청산 배수 */
  plans?: Record<string, TrailingConfig>;
  /** 묶음별 진입 기법 */
  strategies?: Record<string, string>;
  /** `${symbol}:${tf}` 키의 왕복 스프레드 (가격 단위) — 가동선 하한 계산용 (v1.0.8) */
  spreads?: Record<string, number>;
}

/**
 * 열린 포지션을 (종목 × 분봉) 묶음으로 만든다 — v1.0.6.
 * 같은 종목이라도 1분봉 포지션과 5분봉 포지션은 서로 다른 묶음이며, 청산·손익도 따로 관리한다.
 * 주문 코멘트에 남긴 `FXS 1m` / `FXS 5m` 로 채널을 구분한다(코멘트가 없으면 1분봉).
 */
export function buildBaskets(
  symbolKeys: SymbolKey[],
  positions: Position[],
  brokerSymbols: Record<SymbolKey, string>,
  opts: BuildOptions,
  tfOf?: (p: Position) => '1m' | '5m',
): Basket[] {
  const out: Basket[] = [];
  const channelOf = tfOf ?? (() => '1m' as const);
  for (const key of symbolKeys) {
    const brokerSymbol = brokerSymbols[key];
    const rows = positions.filter((p) => p.symbol === brokerSymbol);
    if (rows.length === 0) continue;
    for (const tf of ['1m', '5m'] as const) {
      const legsRows = rows.filter((p) => channelOf(p) === tf);
      if (legsRows.length === 0) continue;
      const id = `${key}:${tf}`;
      const legs: BasketLeg[] = legsRows.map((p) => ({
        id: p.id,
        side: p.type === 'POSITION_TYPE_BUY' ? 'long' : 'short',
        volume: p.volume,
        openPrice: p.openPrice,
        currentPrice: p.currentPrice,
        pnl: p.unrealizedProfit,
        time: p.time,
        comment: p.comment,
      }));
      // 방향이 섞여 있으면(수동 개입) 최신 다리 기준으로 묶는다 — 청산은 어차피 묶음 단위.
      const latest = [...legs].sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
      const side = latest.side;
      const same = legs.filter((l) => l.side === side);
      const totalVolume = same.reduce((a, l) => a + l.volume, 0);
      const avgEntry = same.reduce((a, l) => a + l.openPrice * l.volume, 0) / (totalVolume || 1);
      const pnl = same.reduce((a, l) => a + l.pnl, 0);
      const unit = valuePerPriceUnit(key) * totalVolume;
      const atrValue = opts.atrs[id] ?? NaN;
      const peak = Math.max(pnl, opts.peaks?.[id] ?? 0);
      const plan = trailPlan(
        opts.equity,
        unit,
        same.length,
        atrValue,
        peak,
        opts.plans?.[id] ?? opts.trail,
        (opts.spreads?.[id] ?? 0) * unit * ((opts.plans?.[id] ?? opts.trail)?.armSpreadMult ?? 0),
      );
      const progress = plan.armed ? 100 : plan.armUsd > 0 ? Math.min(100, Math.max(0, (pnl / plan.armUsd) * 100)) : 0;
      out.push({
        id,
        tf,
        strategyId: opts.strategies?.[id],
        symbol: key,
        brokerSymbol,
        side,
        legs: same,
        totalVolume,
        avgEntry,
        pnl,
        armUsd: plan.armUsd,
        giveBackUsd: plan.giveBackUsd,
        peakPnl: plan.peakUsd,
        trailPnl: plan.trailPnl,
        armed: plan.armed,
        slUsd: plan.slUsd,
        tpUsd: plan.tpUsd,
        beUsd: plan.beUsd,
        beOn: plan.beOn,
        progress,
        trailPrice: priceForPnl(side, avgEntry, unit, plan.trailPnl),
        slPrice: priceForPnl(side, avgEntry, unit, -plan.slUsd),
      });
    }
  }
  return out;
}

export function totalPnl(baskets: Basket[]): number {
  return baskets.reduce((a, b) => a + b.pnl, 0);
}

/** 마지막 다리에서 ATR × 0.2 만큼 떨어진 다음 추가 가격 (direction: 불리한 쪽/유리한 쪽) */
export function nextAddPrice(basket: Basket, atrValue: number, direction: 'adverse' | 'favorable' = 'adverse'): number {
  const last = basket.legs[basket.legs.length - 1];
  const gap = (Number.isFinite(atrValue) ? atrValue : 0) * ADD_ATR;
  const longWay = direction === 'favorable' ? 1 : -1;
  const delta = basket.side === 'long' ? longWay : -longWay;
  return last.openPrice + gap * delta;
}

/**
 * 양방향 촘촘한 연속 진입 (v1.0.2).
 * 마지막 진입가 대비 0.2 ATR 이상 움직였으면 방향을 가리지 않고 한 단 추가한다.
 * - 유리한 방향: 추세에 올라타는 피라미딩
 * - 불리한 방향: 평균 단가를 낮추는 물타기
 * 단수 상한은 없다. canAfford(가용 증거금으로 0.01랏을 살 수 있는가)만 확인한다.
 */
export function shouldAdd(
  basket: Basket,
  lastPrice: number,
  atrValue: number,
  canAfford = true,
): boolean {
  if (!canAfford) return false;
  if (!Number.isFinite(atrValue) || atrValue <= 0) return false;
  if (basket.legs.length === 0) return false;
  const last = basket.legs[basket.legs.length - 1];
  const moved = Math.abs(lastPrice - last.openPrice);
  return moved >= atrValue * ADD_ATR - 1e-9;
}

export type BasketAction = 'TP' | 'TRAIL' | 'MOMENTUM' | 'SL' | null;

/**
 * 청산 판단 (v1.0.7). 고정 목표로 수익을 자르지 않는다.
 * 1) 손절 한도 → SL
 * 2) 트레일링 기법 익절선(설정이 있을 때만) → TP — v1.0.7 은 모든 기법 tpAtr 0 이라 쓰지 않는다
 * 3) 가동선을 넘긴 뒤 최고 수익 대비 되돌림 → TRAIL (수익 확정)
 * 4) 가동선을 넘긴 뒤 모멘텀이 꺾임 → MOMENTUM (수익 확정)
 */
export function basketAction(basket: Basket, momentumBroken = false, fastScalp = false): BasketAction {
  if (basket.pnl <= -basket.slUsd) return 'SL';
  if (basket.tpUsd > 0 && basket.pnl >= basket.tpUsd) return 'TP';
  // 본전 손절: 이익이 beUsd 까지 갔다가 다시 0 아래로 돌아오면 그 자리에서 정리한다.
  if (basket.beOn && basket.pnl <= 0) return 'TRAIL';
  if (basket.armed && basket.pnl <= basket.trailPnl) return 'TRAIL';
  // v1.0.8 모멘텀 스캘핑: 단기 모멘텀이 반대로 돌아서면 가동선을 넘기 전이라도 수익 중이면 바로 익절한다.
  // (빠른 회전용 기법 전용 — 다른 기법은 기존처럼 가동선을 넘긴 뒤에만 모멘텀 청산한다)
  if (fastScalp && momentumBroken && basket.pnl > 0) return 'MOMENTUM';
  if (basket.armed && momentumBroken && basket.pnl > 0) return 'MOMENTUM';
  return null;
}
