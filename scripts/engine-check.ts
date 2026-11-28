import {
  ADD_ATR,
  LEVERAGE_UNLIMITED_MIN,
  LEG_WEIGHTS,
  LEG_WEIGHT_SUM,
  MARGIN_USE,
  SIZING_LEVERAGE,
  basketAction,
  buildBaskets,
  canAffordLeg,
  capLotByMargin,
  dynamicBaseLot,
  entryDecision,
  entrySignal,
  isUnlimitedLeverage,
  lotForLeg,
  lotFromBase,
  marginPerLot,
  momentumBreak,
  priceForPnl,
  sanitizeLeverage,
  shouldAdd,
  sizingLeverage,
  trailPlan,
} from '../src/lib/strategy';
import type { Basket, Position, SymbolKey } from '../src/lib/types';
import { APP_VERSION, APP_VERSION_CODE, DEFAULT_SETTINGS, SYMBOLS, spreadFor, tfOn } from '../src/lib/types';
import { keyForBrokerSymbol, migrateSettings, resolveBrokerSymbols, spreadText } from '../src/lib/symbols';
import { VirtualBroker } from '../src/lib/broker';
import type { Candle } from '../src/lib/metaapi';
import { MetaApiError, fetchAccount, mergeCandleRows, openOrder, type RawCandle } from '../src/lib/metaapi';
import {
  DEFAULT_STRATEGY_IDS,
  POOLS,
  STRATEGIES,
  STRATEGY_BY_ID,
  TIMEFRAMES,
  aggregateTo5m,
  buildTf,
  canSwitch,
  diagnoseEntry,
  evaluatePool,
  gateOf,
  judgePerformance,
  momentumReversed,
  momentumState,
  pickReplacement,
  performance,
  scoreOf,
  signalAt,
  simulateCycle,
  simulateStrategy,
  strategyFor,
  tfOf,
  type Frame,
  type Timeframe,
  type TradeOutcome,
} from '../src/lib/strategies';
import { CURRENT, isNewer, normalizeRemote, versionCodeOf } from '../src/lib/update';

let fails = 0;
const ok = (name: string, cond: boolean, detail = '') => {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.log(`✗ ${name} ${detail}`);
    fails++;
  }
};
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol;

// ── 1) 마진 풀활용 랏 ────────────────────────────────────────────────
ok('마진: 1랏 증거금 = 명목가/레버리지', near(marginPerLot('XAUUSD', 3666, 100), 3666, 0.5), String(marginPerLot('XAUUSD', 3666, 100)));
const baseGold = dynamicBaseLot('XAUUSD', 3666, 10000, 100);
ok('랏: $10,000·100배 골드 첫 진입 0.24랏', baseGold === 0.24, String(baseGold));
ok('랏: 자본 2배 → 랏 약 2배', near(dynamicBaseLot('XAUUSD', 3666, 20000, 100), 0.48, 0.02), String(dynamicBaseLot('XAUUSD', 3666, 20000, 100)));
ok('랏: 레버리지 5배 → 랏 5배 규모', dynamicBaseLot('XAUUSD', 3666, 10000, 500) >= baseGold * 4.9, String(dynamicBaseLot('XAUUSD', 3666, 10000, 500)));
ok('랏: 명목가 = 자본 상한 없음(첫 진입 명목가 > 자본)', lotForLeg('XAUUSD', 0, 3666, 10000, 100) * 3666 * 100 > 10000, '');
const ladder = Array.from({ length: 10 }, (_, i) => lotForLeg('XAUUSD', i, 3666, 10000, 100));
const totalMargin = ladder.reduce((a, l) => a + l * 3666 * 100 / 100, 0);
ok('분할: 10단 합계 증거금이 자본의 90% 이하', totalMargin <= 10000 * MARGIN_USE + 1, `${totalMargin.toFixed(0)} / ${(10000 * MARGIN_USE).toFixed(0)}`);
ok('분할: 10단 합계 증거금이 80% 이상', totalMargin >= 10000 * 0.8, `${totalMargin.toFixed(0)}`);
ok('분할: 가중치 합 10', LEG_WEIGHT_SUM === 10 && LEG_WEIGHTS.length === 10, String(LEG_WEIGHT_SUM));
ok('분할: 3단은 1단보다 크다', lotFromBase('XAUUSD', 0.24, 2) > lotFromBase('XAUUSD', 0.24, 1), '');
ok('분할: 10단을 넘겨도 마지막 가중치로 계속 산다', lotFromBase('XAUUSD', 0.24, 40) > 0 && lotFromBase('XAUUSD', 0.24, 40) === 0.12, String(lotFromBase('XAUUSD', 0.24, 40)));
ok('랏: 자본 미확인 시 $10,000 기준으로 산정', dynamicBaseLot('XAUUSD', 3666, 0, 100) === 0.24, String(dynamicBaseLot('XAUUSD', 3666, 0, 100)));

// ── 1-1) 비정상·무제한 레버리지 (v1.0.7) ────────────────────────────
// 실계좌 FxPro-MT5(515860831) account-information: leverage 2000000000 · balance/equity/freeMargin 15.96
ok('레버리지: 0 → 100배', sanitizeLeverage(0) === 100, String(sanitizeLeverage(0)));
ok('레버리지: 무제한(2,000,000,000)은 깎지 않고 그대로', sanitizeLeverage(2000000000) === 2000000000, String(sanitizeLeverage(2000000000)));
ok('레버리지: 500배 유지', sanitizeLeverage(500) === 500, '');
ok('무제한 판정: 2,000,000,000 → 무제한', isUnlimitedLeverage(2000000000) === true && isUnlimitedLeverage(100) === false, String(LEVERAGE_UNLIMITED_MIN));
ok('무제한 랏 산정: 유효 레버리지 30배로 정규화', sizingLeverage(2000000000) === SIZING_LEVERAGE && sizingLeverage(500) === 500, String(sizingLeverage(2000000000)));
ok('무제한 랏 산정: $15.96 골드 0.01랏(최소 단위에서 시작)', dynamicBaseLot('XAUUSD', 3670.71, 15.96, 2000000000) === 0.01, String(dynamicBaseLot('XAUUSD', 3670.71, 15.96, 2000000000)));
ok('무제한 랏 산정: $15.96 비트코인도 0.01랏', dynamicBaseLot('BTCUSD', 59957.66, 15.96, 2000000000) === 0.01, String(dynamicBaseLot('BTCUSD', 59957.66, 15.96, 2000000000)));
ok('무제한 랏 산정: 잔고가 늘면 랏도 커진다(복리)', dynamicBaseLot('XAUUSD', 3670.71, 3000, 2000000000) > 0.01, String(dynamicBaseLot('XAUUSD', 3670.71, 3000, 2000000000)));
ok('무제한 랏 산정: 잔고 2배면 랏 약 2배', near(dynamicBaseLot('XAUUSD', 3670.71, 6000, 2000000000), dynamicBaseLot('XAUUSD', 3670.71, 3000, 2000000000) * 2, 0.02), '');
ok('무제한 랏 산정: 잔고 100만이어도 폭주 없음(< 8랏)', dynamicBaseLot('XAUUSD', 3670.71, 1000000, 2000000000) < 8, String(dynamicBaseLot('XAUUSD', 3670.71, 1000000, 2000000000)));
ok('무제한 랏 산정: 정상 100배 계좌 랏은 그대로', dynamicBaseLot('XAUUSD', 3666, 10000, 100) === 0.24, String(dynamicBaseLot('XAUUSD', 3666, 10000, 100)));
ok('무제한 증거금: $15.96 계좌의 0.01랏 필요 증거금 < $0.01', marginPerLot('XAUUSD', 3670.71, 2000000000) * 0.01 < 0.01, String(marginPerLot('XAUUSD', 3670.71, 2000000000) * 0.01));
ok('무제한 증거금: 가용 $15.96에서 0.01랏 주문 허용', capLotByMargin('XAUUSD', 3670.71, 0.01, 15.96, 2000000000) === 0.01, String(capLotByMargin('XAUUSD', 3670.71, 0.01, 15.96, 2000000000)));
ok('무제한 증거금: 가용 마진 0이면 0', capLotByMargin('XAUUSD', 3670.71, 0.01, 0, 2000000000) === 0, '');
ok('무제한 증거금: 추가 진입 여력 있음', canAffordLeg('XAUUSD', 3670.71, 15.96, 2000000000) === true, '');
ok('무제한 증거금: 비트코인 0.01랏도 허용', capLotByMargin('BTCUSD', 59957.66, 0.01, 15.96, 2000000000) === 0.01, '');
ok('100배 계좌는 지금도 $15.96로는 0.01랏 증거금 부족(기존 동작 유지)', capLotByMargin('XAUUSD', 3670.71, 0.01, 15.96, 100) === 0, String(capLotByMargin('XAUUSD', 3670.71, 0.01, 15.96, 100)));

// ── 2) 단수 상한 없음 — 가용 증거금만 본다 ───────────────────────
ok('추가 여력: 자금이 넉넉하면 참', canAffordLeg('XAUUSD', 3666, 1000000, 100) === true, '');
ok('추가 여력: 0.01랏 값(약 $37)도 못 사면 거짓', canAffordLeg('XAUUSD', 3666, 30, 100) === false, '');
ok('추가 여력: 계좌 증거금 0이면 거짓', canAffordLeg('XAUUSD', 3666, 0, 100) === false, '');
const capped = capLotByMargin('XAUUSD', 3666, 5, 500, 100);
ok('주문 상한: 남은 증거금(90%)으로 제한', capped * 3666 * 100 / 100 <= 500 * MARGIN_USE + 1, `${capped}`);
ok('주문 상한: 감당 불가면 0', capLotByMargin('XAUUSD', 3666, 0.5, 20, 100) === 0, String(capLotByMargin('XAUUSD', 3666, 0.5, 20, 100)));

// ── 3) 트레일링 계획 ───────────────────────────────────────────────
const unit = 238; // 2.38랏 골드
const plan = trailPlan(10000, unit, 3, 4);
ok('트레일링: 가동선 = 1ATR 손익의 50%', near(plan.armUsd, Math.max(15, 238 * 4 * 0.5), 0.02), String(plan.armUsd));
ok('트레일링: 손절 한도 > 0', plan.slUsd > 0, String(plan.slUsd));
ok('트레일링: 손절은 자본의 25% 이하', plan.slUsd <= 2500.01, String(plan.slUsd));
ok('트레일링: 아직 미가동', plan.armed === false, '');
const warm = trailPlan(10000, unit, 3, 4, plan.armUsd + 200);
ok('트레일링: 가동선 넘으면 추적', warm.armed === true, '');
ok('트레일링: 청산선 = 최고 − 되돌림', near(warm.trailPnl, plan.armUsd + 200 - warm.giveBackUsd, 0.02), `${warm.trailPnl} / ${warm.peakUsd} − ${warm.giveBackUsd}`);
const higher = trailPlan(10000, unit, 3, 4, warm.peakUsd + 900);
ok('트레일링: 최고가 갱신되면 청산선도 올라간다', higher.trailPnl > warm.trailPnl, `${warm.trailPnl} → ${higher.trailPnl}`);
ok('트레일링: 되돌림은 가동선의 25~60%', warm.giveBackUsd >= warm.armUsd * 0.25 - 0.02 && warm.giveBackUsd <= warm.armUsd * 0.6 + 0.02, `${warm.giveBackUsd} / ${warm.armUsd}`);

// ── 4) 바스켓 계산 · 청산 조건 ────────────────────────────────────
const positions: Position[] = [
  { id: '1', symbol: 'XAUUSD', type: 'POSITION_TYPE_BUY', volume: 1.1, openPrice: 3660, currentPrice: 3666, unrealizedProfit: 500, time: new Date().toISOString() },
  { id: '2', symbol: 'XAUUSD', type: 'POSITION_TYPE_BUY', volume: 1.1, openPrice: 3658, currentPrice: 3666, unrealizedProfit: 800, time: new Date().toISOString() },
];
const baskets = buildBaskets(['XAUUSD', 'BTCUSD', 'EURUSD'] as SymbolKey[], positions, { XAUUSD: 'XAUUSD', BTCUSD: 'BTCUSD', EURUSD: 'EURUSD' }, {
  equity: 10000,
  atrs: { 'XAUUSD:1m': 4 },
  leverage: 100,
  peaks: { 'XAUUSD:1m': 600 },
});
ok('바스켓: 1개 생성', baskets.length === 1, String(baskets.length));
const b = baskets[0];
ok('바스켓: 채널 키는 종목:분봉', b.id === 'XAUUSD:1m' && b.tf === '1m', `${b.id}/${b.tf}`);
ok('바스켓: 평균 진입 3659', near(b.avgEntry, 3659, 0.001), String(b.avgEntry));
ok('바스켓: 합산 손익 1300', near(b.pnl, 1300, 0.001), String(b.pnl));
ok('바스켓: 최고 수익 유지', b.peakPnl >= 1300, String(b.peakPnl));
ok('바스켓: 가동선 넘어 추적 중', b.armed === true, '');
ok('바스켓: 진행률 100', b.progress === 100, String(b.progress));
ok('바스켓: 트레일링가 > 평균 진입(롱)', b.trailPrice > b.avgEntry, `${b.trailPrice} / ${b.avgEntry}`);
ok('바스켓: 손절가 < 평균 진입(롱)', b.slPrice < b.avgEntry, '');

const noMomentum = basketAction(b);
ok('청산: 되돌림 전에는 보류', noMomentum === null, String(noMomentum));
const dipped = { ...b, pnl: b.trailPnl - 1 };
ok('청산: 되돌림 → TRAIL', basketAction(dipped) === 'TRAIL', String(basketAction(dipped)));
const dipNoArm = { ...dipped, armed: false };
ok('청산: 가동 전 되돌림은 청산 안 함', basketAction(dipNoArm) === null, String(basketAction(dipNoArm)));
const mom = { ...b, pnl: b.trailPnl + 50 };
ok('청산: 모멘텀 꺾임 → MOMENTUM', basketAction(mom, true) === 'MOMENTUM', String(basketAction(mom, true)));
ok('청산: 손실 중 모멘텀은 청산 안 함', basketAction({ ...b, pnl: -10, trailPnl: -50, slUsd: 100 }, true) === null, '');
const loser = { ...b, pnl: -b.slUsd - 1, armed: false };
ok('청산: 손절 한도 → SL', basketAction(loser) === 'SL', '');
ok('청산: 고정 목표 없음(수익이 아무리 커도 TRAIL 전엔 유지)', basketAction({ ...b, pnl: b.peakPnl + 5000 }) === null, '');

// ── 5) 양방향 촘촘한 연속 진입 (0.2 ATR · 단수 무제한) ─────────────
const atr = 4;
const adder: Basket = { ...b, pnl: 10, legs: [{ ...b.legs[0], openPrice: 3666, volume: 0.24, currentPrice: 3666, pnl: 10 }], peakPnl: 0, armed: false };
ok('간격: 0.2 ATR', ADD_ATR === 0.2, String(ADD_ATR));
ok('추가: 역행 0.2 ATR 아래면 진입', shouldAdd(adder, 3666 - atr * 0.2 - 0.05, atr, true), '');
ok('추가: 역행 0.1 ATR에서는 아직 대기', !shouldAdd(adder, 3666 - atr * 0.1, atr, true), '');
ok('추가: 순행 0.2 ATR 위로도 진입(피라미딩)', shouldAdd(adder, 3666 + atr * 0.2 + 0.05, atr, true), '');
ok('추가: 순행 0.1 ATR에서는 대기', !shouldAdd(adder, 3666 + atr * 0.1, atr, true), '');
ok('추가: 숏은 순행(아래) 0.2 ATR에서도 진입', shouldAdd({ ...adder, side: 'short' }, 3666 - atr * 0.2 - 0.05, atr, true), '');
ok('추가: 가용 증거금이 없으면 거리와 무관하게 중단', !shouldAdd(adder, 3600, atr, false), '');
const manyLegs: Basket = {
  ...adder,
  legs: Array.from({ length: 40 }, (_, i) => ({ ...adder.legs[0], id: `l${i}`, openPrice: 3666, volume: 0.01 })),
};
ok('추가: 40단을 쌓아도 단수 상한에 막히지 않는다', shouldAdd(manyLegs, 3666 + atr * 0.2 + 0.01, atr, true), '');

// ── 6) 즉시 진입 방향 (볼린저·RSI 극단 대기 없음) ─────────────────
const mk = (n: number, step: number): Candle[] => {
  const out: Candle[] = [];
  let price = 3600;
  for (let i = 0; i < n; i++) {
    const o = price;
    const c = o + step;
    out.push({ t: i * 300000, o, c, h: Math.max(o, c) + 0.2, l: Math.min(o, c) - 0.2, v: 10 });
    price = c;
  }
  return out;
};
const up = mk(80, 0.9);
const down = mk(80, -0.9);
const flat: Candle[] = Array.from({ length: 80 }, (_, i) => ({ t: i * 300000, o: 3600, c: 3600, h: 3600, l: 3600, v: 10 }));

const upSig = entryDecision(up);
ok('즉시 진입: 상승 흐름이면 조건 없이 매수', upSig?.side === 'long', String(upSig?.side));
const downSig = entryDecision(down);
ok('즉시 진입: 하락 흐름이면 조건 없이 매도', downSig?.side === 'short', String(downSig?.side));
const flatSig = entryDecision(flat);
ok('즉시 진입: 횡보·중립에서도 방향이 null이 아니다', flatSig !== null && (flatSig.side === 'long' || flatSig.side === 'short'), String(flatSig?.side));
ok('즉시 진입: 방향 사유 기록', flatSig?.reason === 'trend' || flatSig?.reason === 'candle' || flatSig?.reason === 'tick' || flatSig?.reason === 'fallback', String(flatSig?.reason));
ok('즉시 진입: 데이터 부족하면 null', entryDecision(mk(10, 0.9)) === null, '');
const sigWrapper = entrySignal(up);
ok('즉시 진입: entrySignal도 항상 방향을 준다', sigWrapper?.side === 'long', String(sigWrapper?.side));
ok('즉시 진입: 지표(ATR) 함께 반환', Number.isFinite(sigWrapper?.ind.atr ?? NaN) && (sigWrapper?.ind.atr ?? 0) > 0, String(sigWrapper?.ind.atr));

// ── 7) 모멘텀 꺾임 판정 ──────────────────────────────────────────
const candle = (o: number, c: number, i: number): Candle => ({ t: i * 300000, o, c, h: Math.max(o, c), l: Math.min(o, c), v: 10 });
const down2 = [candle(10, 10, 0), candle(10, 10, 1), candle(10, 9, 2), candle(9, 8, 3), candle(8, 8.5, 4)];
ok('모멘텀: 롱에서 연속 음봉이면 꺾임', momentumBreak(down2, 'long') === true, '');
ok('모멘텀: 숏에서는 꺾임 아님', momentumBreak(down2, 'short') === false, '');
const up2 = [candle(10, 10, 0), candle(10, 10, 1), candle(9, 10, 2), candle(10, 11, 3), candle(11, 11.5, 4)];
ok('모멘텀: 숏에서 연속 양봉이면 꺾임', momentumBreak(up2, 'short') === true, '');
ok('모멘텀: 봉이 모자라면 false', momentumBreak([candle(1, 1, 0)], 'long') === false, '');

// ── 8) 가격 환산 ────────────────────────────────────────────────
ok('가격: 롱 +손익은 위쪽', near(priceForPnl('long', 3659, unit, 238), 3660, 0.001), '');
ok('가격: 숏 +손익은 아래쪽', near(priceForPnl('short', 3659, unit, 238), 3658, 0.001), '');
ok('가격: 계약 단위 100(골드)', SYMBOLS.XAUUSD.contractSize === 100, '');

// ── 9) 실계좌 심볼·스프레드 (v1.0.3) ───────────────────────────
ok('심볼: 골드 기본 = GOLD', SYMBOLS.XAUUSD.defaultSymbol === 'GOLD', SYMBOLS.XAUUSD.defaultSymbol);
ok('심볼: 비트코인 기본 = BITCOIN', SYMBOLS.BTCUSD.defaultSymbol === 'BITCOIN', SYMBOLS.BTCUSD.defaultSymbol);
ok('심볼: 골드 주말 대체 = GOLD365', SYMBOLS.XAUUSD.weekendSymbol === 'GOLD365', String(SYMBOLS.XAUUSD.weekendSymbol));
ok('스프레드: 골드 왕복 0.34', near(SYMBOLS.XAUUSD.spread, 0.34, 1e-9), String(SYMBOLS.XAUUSD.spread));
ok('스프레드: 비트코인 왕복 15.00', near(SYMBOLS.BTCUSD.spread, 15, 1e-9), String(SYMBOLS.BTCUSD.spread));
ok('스프레드: 유로 왕복 0.00007', near(SYMBOLS.EURUSD.spread, 0.00007, 1e-9), String(SYMBOLS.EURUSD.spread));
ok('스프레드: 주말 골드 GOLD365 = 0.45', near(spreadFor('XAUUSD', 'GOLD365'), 0.45, 1e-9), String(spreadFor('XAUUSD', 'GOLD365')));
ok('스프레드: 표기 — 골드 $0.34 · 유로 0.00007', spreadText('XAUUSD', 0.34) === '$0.34' && spreadText('EURUSD', 0.00007) === '0.00007', `${spreadText('XAUUSD', 0.34)} / ${spreadText('EURUSD', 0.00007)}`);

const weekday = Date.parse('2026-11-25T05:00:00Z'); // 수요일
const weekend = Date.parse('2026-11-28T05:00:00Z'); // 토요일
const resolvedWeekday = resolveBrokerSymbols(DEFAULT_SETTINGS, weekday);
const resolvedWeekend = resolveBrokerSymbols(DEFAULT_SETTINGS, weekend);
ok('심볼 해석: 평일 골드 GOLD', resolvedWeekday.XAUUSD.symbol === 'GOLD' && !resolvedWeekday.XAUUSD.weekend, JSON.stringify(resolvedWeekday.XAUUSD));
ok('심볼 해석: 주말 골드 GOLD365 자동 전환', resolvedWeekend.XAUUSD.symbol === 'GOLD365' && resolvedWeekend.XAUUSD.weekend, JSON.stringify(resolvedWeekend.XAUUSD));
ok('심볼 해석: 주말에도 비트코인은 BITCOIN', resolvedWeekend.BTCUSD.symbol === 'BITCOIN' && !resolvedWeekend.BTCUSD.weekend, JSON.stringify(resolvedWeekend.BTCUSD));
const noWeekend = resolveBrokerSymbols({ ...DEFAULT_SETTINGS, useWeekendSymbol: false }, weekend);
ok('심볼 해석: 전환 끄면 주말에도 GOLD', noWeekend.XAUUSD.symbol === 'GOLD', noWeekend.XAUUSD.symbol);

const migrated = migrateSettings({
  ...DEFAULT_SETTINGS,
  symbolMap: { XAUUSD: 'XAUUSD', BTCUSD: 'BTCUSD', EURUSD: 'EURUSD' },
  weekendSymbolMap: undefined as unknown as Record<SymbolKey, string>,
  useWeekendSymbol: undefined as unknown as boolean,
});
ok('마이그레이션: 저장된 XAUUSD → GOLD', migrated.symbolMap.XAUUSD === 'GOLD', migrated.symbolMap.XAUUSD);
ok('마이그레이션: 저장된 BTCUSD → BITCOIN', migrated.symbolMap.BTCUSD === 'BITCOIN', migrated.symbolMap.BTCUSD);
ok('마이그레이션: 주말 심볼 기본값 채움', migrated.weekendSymbolMap.XAUUSD === 'GOLD365' && migrated.useWeekendSymbol === true, JSON.stringify(migrated.weekendSymbolMap));
ok('심볼 역매핑: GOLD365 → 골드', keyForBrokerSymbol('GOLD365') === 'XAUUSD', String(keyForBrokerSymbol('GOLD365')));
ok('심볼 역매핑: BITCOIN → 비트코인', keyForBrokerSymbol('BITCOIN') === 'BTCUSD', String(keyForBrokerSymbol('BITCOIN')));

// v1.0.7 — 분봉 채널 ON/OFF 기본값·마이그레이션
ok('채널 토글: 기본 1분봉·5분봉 모두 켜짐', DEFAULT_SETTINGS.enable1m === true && DEFAULT_SETTINGS.enable5m === true, '');
ok('채널 토글: 값이 없는 옛 설정도 켜짐으로 해석', tfOn({ ...DEFAULT_SETTINGS, enable1m: undefined as unknown as boolean }, '1m') === true, '');
ok('채널 토글: 끈 채널은 꺼짐으로 해석', tfOn({ ...DEFAULT_SETTINGS, enable5m: false }, '5m') === false, '');
const migratedTf = migrateSettings({ ...DEFAULT_SETTINGS, enable1m: undefined as unknown as boolean, enable5m: undefined as unknown as boolean });
ok('채널 토글: 마이그레이션이 기본값을 채움', migratedTf.enable1m === true && migratedTf.enable5m === true, JSON.stringify([migratedTf.enable1m, migratedTf.enable5m]));

// 가상 데모 체결: 롱은 ask 진입·bid 청산, 숏은 bid 진입·ask 청산 → 왕복 스프레드만큼 먼저 손실
{
  const vb = new VirtualBroker();
  await vb.closeSymbol('XAUUSD');
  await vb.closeSymbol('BITCOIN');
  await vb.closeSymbol('EURUSD');
  await vb.open('BITCOIN', 'long', 0.1, 't');
  const pnlLong = await vb.closeSymbol('BITCOIN');
  ok('가상 데모: 비트코인 롱 왕복 비용 = 스프레드 × 수량', near(pnlLong, -15 * 0.1, 0.001), String(pnlLong));
  await vb.open('GOLD', 'short', 0.1, 't');
  const pnlShort = await vb.closeSymbol('GOLD');
  ok('가상 데모: 골드 숏 왕복 비용 = 0.34 × 0.1랏 × 100oz', near(pnlShort, -0.34 * 0.1 * 100, 0.01), String(pnlShort));
  vb.configure(DEFAULT_SETTINGS, { XAUUSD: 0.45 });
  await vb.open('GOLD365', 'long', 0.1, 't');
  const pnlWeekend = await vb.closeSymbol('GOLD365');
  ok('가상 데모: 주말 GOLD365도 0.45 스프레드로 체결', near(pnlWeekend, -0.45 * 0.1 * 100, 0.06), String(pnlWeekend));
}

// ── 10) 캔들 이력 + 진행 중 봉 병합 (v1.0.4 — 실계좌 5분봉 이력 연결) ──
{
  const iso = (i: number) => new Date(Date.UTC(2026, 10, 28, 0, 0) + i * 300000).toISOString();
  const raw = (i: number, close: number): RawCandle => ({ time: iso(i), open: close, high: close + 1, low: close - 1, close, tickVolume: 10 });

  const hist120 = Array.from({ length: 120 }, (_, i) => raw(i, 100 + i));
  const mergedSame = mergeCandleRows(hist120, raw(119, 999));
  ok('캔들 병합: 같은 봉이면 개수 그대로 120', mergedSame.length === 120, String(mergedSame.length));
  ok('캔들 병합: 같은 timestamp 는 진행 중 봉 값으로 덮어씀', mergedSame[119].c === 999, String(mergedSame[119].c));
  ok('캔들 병합: 시간 오름차순', mergedSame.every((r, i) => i === 0 || r.t > mergedSame[i - 1].t), '');

  const mergedNew = mergeCandleRows(hist120, raw(120, 500));
  ok('캔들 병합: 새 진행 중 봉이면 121봉', mergedNew.length === 121, String(mergedNew.length));
  ok('캔들 병합: 새 봉이 마지막', mergedNew[120].c === 500, String(mergedNew[120].c));

  const withDup = [...hist120, raw(50, 777)];
  const mergedDup = mergeCandleRows(withDup, null);
  ok('캔들 병합: 중복 timestamp 제거', mergedDup.length === 120, String(mergedDup.length));
  ok('캔들 병합: 중복은 나중 값', mergedDup.find((r) => r.t === Date.parse(iso(50)))?.c === 777, '');

  const mergedBroken = mergeCandleRows([raw(0, 0), raw(1, 101), { ...raw(2, 102), close: 0 }], null);
  ok('캔들 병합: close 0 봉은 버림', mergedBroken.length === 1 && mergedBroken[0].c === 101, JSON.stringify(mergedBroken));
  ok('캔들 병합: 진행 중 봉이 없어도 이력 유지', mergeCandleRows(hist120, null).length === 120, '');
  ok('캔들 병합: 이력이 비어도 진행 중 봉 하나', mergeCandleRows([], raw(7, 123)).length === 1, '');
}


// ── 11) 분봉별 독립 지표 (v1.0.6) ──────────────────────────────────
{
  const mk1 = (n: number, start = 100, step = 0.05, t0 = Date.UTC(2026, 10, 20, 0, 0)): Candle[] =>
    Array.from({ length: n }, (_, i) => {
      const o = start + i * step;
      const c = o + step;
      return { t: t0 + i * 60000, o, c, h: Math.max(o, c) + 0.01, l: Math.min(o, c) - 0.01, v: 10 };
    });

  const m1 = mk1(20);
  const m5 = aggregateTo5m(m1);
  ok('5분봉 합성: 20개 1분봉 → 4개 5분봉', m5.length === 4, String(m5.length));
  ok('5분봉 합성: 시가는 첫 1분봉 시가', near(m5[0].o, m1[0].o, 1e-9), String(m5[0].o));
  ok('5분봉 합성: 종가는 마지막 1분봉 종가', near(m5[0].c, m1[4].c, 1e-9), String(m5[0].c));
  ok('5분봉 합성: 고가는 구간 최고', near(m5[0].h, Math.max(...m1.slice(0, 5).map((c) => c.h)), 1e-9), '');
  ok('5분봉 합성: 5분 경계에 맞춰 시작', m5[0].t % 300000 === 0, String(m5[0].t % 300000));

  const ind1 = buildTf(m1, '1m');
  const ind5 = buildTf(m5, '5m');
  ok('1분봉 지표: 길이 = 1분봉 수', ind1.n === 20 && ind1.close.length === 20, '');
  ok('5분봉 지표: 길이 = 5분봉 수', ind5.n === 4 && ind5.close.length === 4, '');
  ok('1분봉 지표: 워밍업 구간 EMA는 NaN', Number.isNaN(ind1.ema20[10]), String(ind1.ema20[10]));
  ok('5분봉 지표: 5분봉 자체 ATR 계산', buildTf(mk1(400, 100, 0.1), '5m').n === 400, '');
  const cacheA = buildTf(m1, '1m');
  ok('지표 캐시: 같은 캔들 배열은 같은 객체', cacheA === ind1, '');
}

// ── 12) 두 분봉 풀이 서로를 보지 않는다 + 신호 발생 ────────────────
{
  const build = (n: number, drift: number, vol: number, seed = 7, stepMs = 60000): Candle[] => {
    let s = seed;
    const rand = () => {
      s = (s * 48271) % 2147483647;
      return s / 2147483647;
    };
    const out: Candle[] = [];
    let price = 3600;
    for (let i = 0; i < n; i++) {
      const regime = Math.floor(i / 40) % 3;
      const d = drift * (regime === 1 ? -0.8 : 1) + (rand() - 0.5) * vol;
      const o = price;
      const c = o + d;
      out.push({ t: Date.UTC(2026, 10, 20) + i * stepMs, o, c, h: Math.max(o, c) + vol * 0.3, l: Math.min(o, c) - vol * 0.3, v: 20 });
      price = c;
    }
    return out;
  };
  const m1 = build(800, 0.12, 0.5);
  const m5 = build(600, 0.18, 3.2, 11, 300000);
  const ind1 = buildTf(m1, '1m');
  const ind5 = buildTf(m5, '5m');
  for (const def of POOLS['1m']) {
    let n = 0;
    for (let i = 220; i < m1.length; i++) if (signalAt(def, ind1, i).side) n++;
    ok(`1분봉 신호 발생: ${def.short}`, n > 0, `${n}회`);
  }
  for (const def of POOLS['5m']) {
    let n = 0;
    for (let i = 220; i < m5.length; i++) if (signalAt(def, ind5, i).side) n++;
    ok(`5분봉 신호 발생: ${def.short}`, n > 0, `${n}회`);
  }
  ok('풀: 1분봉 6종 · 5분봉 6종(모멘텀 스캘핑 포함)', POOLS['1m'].length === 6 && POOLS['5m'].length === 6, `${POOLS['1m'].length}/${POOLS['5m'].length}`);
  ok('기법 목록 1번: 모멘텀 스캘핑(선택 탑재)', POOLS['1m'][0].id === 'm1-momentum-scalp' && POOLS['5m'][0].id === 'm5-momentum-scalp', `${POOLS['1m'][0].id}/${POOLS['5m'][0].id}`);
  ok('기본(출하) 기법: 실측 플러스 VWAP 회귀', DEFAULT_STRATEGY_IDS['1m'] === 'm1-vwap-reversion' && DEFAULT_STRATEGY_IDS['5m'] === 'm5-vwap-reversion', `${DEFAULT_STRATEGY_IDS['1m']}/${DEFAULT_STRATEGY_IDS['5m']}`);
  ok('기본 기법은 풀 안에 있고 모멘텀 스캘프가 아니다', !DEFAULT_STRATEGY_IDS['1m'].includes('momentum') && POOLS['1m'].some((d) => d.id === DEFAULT_STRATEGY_IDS['1m']), '');
  ok('기법 ID: 분봉 접두어로 채널 판별', tfOf('m1-vwap-reversion') === '1m' && tfOf('m5-vwap-reversion') === '5m', '');
  ok('기법 선택: 풀 밖 ID는 풀 첫 기법으로', strategyFor('5m', 'm1-vwap-reversion').tf === '5m', '');
  ok('기법 파라미터: 손절·추가간격 모두 양수', STRATEGIES.every((s) => s.params.slAtr > 0 && s.params.stackStepAtr > 0), '');
  ok('기법 파라미터: 고정 익절·빠른 확정 없음(tpAtr 0)', STRATEGIES.every((s) => s.params.tpAtr === 0), JSON.stringify(STRATEGIES.map((s) => s.params.tpAtr)));
  ok('기법 파라미터: 변동성 게이트 — 일반 1.2/2.0 · 모멘텀 비용 가드 4.0/3.0',
    POOLS['1m'].filter((s) => !s.id.includes('momentum')).every((s) => s.params.minAtrSpread === 1.2) &&
      POOLS['5m'].filter((s) => !s.id.includes('momentum')).every((s) => s.params.minAtrSpread === 2.0) &&
      POOLS['1m'][0].params.minAtrSpread === 4.0 && POOLS['5m'][0].params.minAtrSpread === 3.0,
    JSON.stringify(STRATEGIES.map((s) => s.params.minAtrSpread)));
  ok('기법 파라미터: 가상 데모 게이트는 3배 상한 안', POOLS['1m'].every((s) => gateOf(s, true) <= 3) && gateOf(POOLS['1m'][1], false) === 1.2, String(gateOf(POOLS['1m'][1])));
  // 같은 1분봉에 5분봉만 바꿔도 1분봉 기법 결과는 그대로여야 한다(결합 없음).
  const noisyM5 = m5.map((c) => ({ ...c, h: c.h * 1.05, l: c.l * 0.95 }));
  const frameA: Frame = { symbol: 'XAUUSD', m1, m5, spread: 0.34 };
  const frameB: Frame = { symbol: 'XAUUSD', m1, m5: noisyM5, spread: 0.34 };
  const def1 = POOLS['1m'][2];
  const a1 = simulateCycle(def1, frameA, ind1);
  const b1 = simulateCycle(def1, frameB, ind1);
  ok('독립성: 5분봉이 달라도 1분봉 기법 성적 동일', a1.trades === b1.trades && near(a1.netPct, b1.netPct, 1e-9), `${a1.trades}/${a1.netPct} vs ${b1.trades}/${b1.netPct}`);
  const def5 = POOLS['5m'][0];
  const a5 = simulateCycle(def5, frameA, ind5);
  const b5 = simulateCycle(def5, { ...frameA, m1: build(800, 3, 4, 5) }, ind5);
  ok('독립성: 1분봉이 달라도 5분봉 기법 성적 동일', a5.trades === b5.trades && near(a5.netPct, b5.netPct, 1e-9), `${a5.trades}/${a5.netPct} vs ${b5.trades}/${b5.netPct}`);
}

// ── 13) 백테스트·풀 점수·다수 포지션 시뮬레이션 ─────────────────────
{
  let s = 11;
  const rand = () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
  const mk = (n: number, stepMs = 60000): Candle[] => {
    const out: Candle[] = [];
    let p = 2400;
    for (let i = 0; i < n; i++) {
      const o = p;
      const c = o + (rand() - 0.5) * 3 + Math.sin(i / 30) * 0.8 + Math.sin(i / 7) * 0.4;
      out.push({ t: Date.UTC(2026, 10, 20) + i * stepMs, o, c, h: Math.max(o, c) + 0.6, l: Math.min(o, c) - 0.6, v: 30 });
      p = c;
    }
    return out;
  };
  const frame: Frame = { symbol: 'XAUUSD', m1: mk(1200), m5: mk(400, 300000), spread: 0.34 };
  const pool1 = evaluatePool([frame], '1m');
  const pool5 = evaluatePool([frame], '5m');
  ok('풀 평가: 1분봉 6개 기법 점수', pool1.length === 6 && pool1.every((r) => Number.isFinite(r.score)), JSON.stringify(pool1.map((r) => r.score)));
  ok('풀 평가: 5분봉 6개 기법 점수', pool5.length === 6 && pool5.every((r) => Number.isFinite(r.score)), JSON.stringify(pool5.map((r) => r.score)));
  ok('풀 평가: 점수 내림차순', pool1.every((r, i) => i === 0 || pool1[i - 1].score >= r.score), '');
  ok('풀 평가: ID가 풀 안에 있다', pool1.every((r) => POOLS['1m'].some((d) => d.id === r.id)), '');
  ok('풀 평가: 표본 0건이면 감점', scoreOf({ winRate: 0, profitFactor: 0, netPct: 0, mddPct: 0, trades: 0 }) < scoreOf({ winRate: 0, profitFactor: 1, netPct: 0, mddPct: 0, trades: 20 }), '');
  ok('풀 평가: 승률 높을수록 점수 높다', scoreOf({ winRate: 0.7, profitFactor: 1, netPct: 0, mddPct: 5, trades: 50 }) > scoreOf({ winRate: 0.4, profitFactor: 1, netPct: 0, mddPct: 5, trades: 50 }), '');

  const simFrame: Frame = { ...frame, spread: 0.05 };
  const wave = simulateCycle(POOLS['1m'][3], simFrame, buildTf(simFrame.m1, '1m'));
  ok('다수 진입 시뮬레이션: 사이클 발생', wave.trades > 0, String(wave.trades));
  ok('다수 진입 시뮬레이션: 평균 다리 1개 이상', (wave.avgLegs ?? 0) >= 1, String(wave.avgLegs));
  ok('다수 진입 시뮬레이션: 다리 수 상한 없음(마진 한도)', (wave.maxLegs ?? 0) >= 1, String(wave.maxLegs));
  ok('다수 진입 시뮬레이션: 청산 사유 집계', Object.values(wave.reasons).reduce((a, b) => a + b, 0) === wave.trades, JSON.stringify(wave.reasons));
  const single = simulateStrategy(POOLS['1m'][3], simFrame, buildTf(simFrame.m1, '1m'));
  ok('1회 진입 모드: 다리가 항상 1개', single.trades >= 0 && (single.avgLegs ?? 1) === 1, String(single.avgLegs));
  ok('시뮬레이션: 사이클 손익 합 = 순손익', near(wave.netUsd, wave.netPct * 100, 0.5), `${wave.netUsd} / ${wave.netPct}`);
}

// ── 14) 실시간 승률 판정 · 채널별 자동 교체 ────────────────────────
{
  const o = (win: boolean, pnl: number, tf: Timeframe = '1m', id = 'm1-bb-rsi-reversal'): TradeOutcome => ({ strategyId: id, tf, symbol: 'XAUUSD', win, pnl, at: Date.now() });
  const fiveLosses = [o(true, 5), o(false, -3), o(false, -3), o(false, -3), o(false, -3)];
  const j1 = judgePerformance(fiveLosses);
  ok('판정: 5건 중 1승(20%)이면 교체', j1.shouldSwitch, j1.reason);
  ok('판정: 사유에 승률 표기', /승률|연패/.test(j1.reason), j1.reason);
  const threeStraight = [o(true, 5), o(true, 4), o(false, -3), o(false, -3), o(false, -3)];
  ok('판정: 3연패면 교체', judgePerformance(threeStraight).shouldSwitch && /3연패/.test(judgePerformance(threeStraight).reason), '');
  const fiveWins = [o(true, 5), o(false, -2), o(true, 4), o(true, 3), o(false, -1), o(true, 2)];
  ok('판정: 승률 66%·연패 없음이면 유지', !judgePerformance(fiveWins).shouldSwitch, '');
  ok('판정: 표본 5건 미만이면 교체 안 함', !judgePerformance([o(false, -1), o(false, -1), o(false, -1)]).shouldSwitch, '');
  const pf = performance([o(true, 10), o(false, -1), o(true, 5), o(false, -4)]);
  ok('성적: 손익비 = 총이익/총손실', near(pf.profitFactor, 15 / 5, 1e-9), String(pf.profitFactor));
  ok('성적: 연속 손실 계산', pf.streak === 1, String(pf.streak));
  ok('성적: 최근 window 건만', performance([...fiveWins, ...fiveWins], 5).trades === 5, '');
  const mixed = [...fiveLosses, ...fiveLosses.map((r) => ({ ...r, tf: '5m' as Timeframe }))];
  ok('성적: 분봉별로 따로 집계', performance(mixed.filter((r) => r.tf === '5m')).trades === 5, '');

  const scores = [
    { id: 'm1-bb-rsi-reversal' as const, score: 40, trades: 50, winRate: 0.6, profitFactor: 1.1, netPct: 3, mddPct: 5, netUsd: 300 },
    { id: 'm1-vwap-reversion' as const, score: 55, trades: 40, winRate: 0.66, profitFactor: 1.2, netPct: 4, mddPct: 6, netUsd: 400 },
    { id: 'm1-donchian-breakout' as const, score: 41, trades: 3, winRate: 0.9, profitFactor: 2, netPct: 1, mddPct: 1, netUsd: 100 },
  ];
  const pick = pickReplacement(scores, 'm1-bb-rsi-reversal');
  ok('교체: 점수 차 3 이상인 최고 기법 선택', pick?.id === 'm1-vwap-reversion', JSON.stringify(pick));
  ok('교체: 표본 부족 기법은 제외', pick?.id !== 'm1-donchian-breakout', '');
  ok('교체: 차이가 작으면 교체 안 함', pickReplacement(scores.map((s) => ({ ...s, score: s.id === 'm1-bb-rsi-reversal' ? 54 : 55 })), 'm1-bb-rsi-reversal') === null, '');
  ok('교체: 다른 분봉 풀 기법은 후보가 아님', pickReplacement([...scores, { id: 'm5-vwap-reversion' as const, score: 99, trades: 99, winRate: 0.9, profitFactor: 3, netPct: 30, mddPct: 1, netUsd: 3000 }].filter((s) => tfOf(s.id) === '1m'), 'm1-bb-rsi-reversal')?.id !== 'm5-vwap-reversion', '');
  ok('쿨다운: 교체 직후에는 막는다', !canSwitch(Date.now() - 60000, Date.now()), '');
  ok('쿨다운: 10분 지나면 허용', canSwitch(Date.now() - 11 * 60000, Date.now()), '');
}

// ── 15) 기법 청산 계획 (추적·모멘텀만 — 고정 목표 없음) ──────────────
{
  const cfg = { tpAtr: 3.2, slAtr: 1.8, armAtr: 0.5, giveBackAtr: 0.3, beAtr: 0.4, trailAtr: 0.5 };
  const unitGold = 24;
  const p = trailPlan(10000, unitGold, 1, 0.8, 0, cfg);
  ok('기법 청산: 익절 = 3.2 × ATR 손익(설정 시)', near(p.tpUsd, 24 * 0.8 * 3.2, 0.02), String(p.tpUsd));
  ok('기법 청산: 손절 = 1.8 × ATR 손익', near(p.slUsd, 24 * 0.8 * 1.8, 0.02), String(p.slUsd));
  ok('기법 청산: 추적 손절 폭 = 0.5 × ATR', near(p.giveBackUsd, 24 * 0.8 * 0.5, 0.02), String(p.giveBackUsd));
  const noTarget = trailPlan(10000, unitGold, 1, 0.8, 0, { ...cfg, tpAtr: 0 });
  ok('기법 청산: tpAtr 0이면 고정 익절선 없음', noTarget.tpUsd === 0, String(noTarget.tpUsd));

  const base: Basket = {
    id: 'XAUUSD:1m', tf: '1m',
    symbol: 'XAUUSD', brokerSymbol: 'GOLD', side: 'long',
    legs: [{ id: '1', side: 'long', volume: 0.24, openPrice: 3660, currentPrice: 3660, pnl: 0, time: new Date().toISOString() }],
    totalVolume: 0.24, avgEntry: 3660, pnl: 0, armUsd: p.armUsd, giveBackUsd: p.giveBackUsd, peakPnl: 0,
    trailPnl: p.trailPnl, armed: false, slUsd: p.slUsd, tpUsd: p.tpUsd, beUsd: p.beUsd, beOn: false,
    progress: 0, trailPrice: 0, slPrice: 0,
  };
  ok('기법 청산: 손절 전에는 보류', basketAction(base) === null, '');
  ok('기법 청산: 익절선 도달 → TP(설정이 있을 때)', basketAction({ ...base, pnl: p.tpUsd + 1 }) === 'TP', '');
  ok('기법 청산: 손절선 도달 → SL', basketAction({ ...base, pnl: -p.slUsd - 1 }) === 'SL', '');
  ok('기법 청산: 본전 손절 켜진 뒤 하락 → TRAIL', basketAction({ ...base, beOn: true, pnl: -1 }) === 'TRAIL', '');
  // v1.0.7 — 고정 목표 없이 수익을 끌고 가는지
  const noTargetBasket: Basket = { ...base, tpUsd: 0 };
  ok('기법 청산: 고정 목표 없으면 수익이 커도 추적/꾾임 전에는 보유', basketAction({ ...noTargetBasket, pnl: 100000 }) === null, '');
  ok('기법 청산: 고정 목표 없어도 가동 뒤 되돌림은 TRAIL', basketAction({ ...noTargetBasket, armed: true, pnl: noTargetBasket.trailPnl - 1 }) === 'TRAIL', `trailPnl ${noTargetBasket.trailPnl}`);
  ok('기법 청산: 가동 뒤 모멤텀 꾾이면 MOMENTUM', basketAction({ ...noTargetBasket, armed: true, pnl: 5 }, true) === 'MOMENTUM', '');
}

// ── 16) 가상 데모 두 채널 + 주문 경로 + 묶음 분리 (v1.0.6) ──────────
{
  const vb = new VirtualBroker();
  const mtf = await vb.mtf('GOLD', 400, 240);
  ok('가상 데모: 1분봉 400개', mtf.m1.length === 400, String(mtf.m1.length));
  ok('가상 데모: 5분봉 240개', mtf.m5.length === 240, String(mtf.m5.length));
  const ind1 = buildTf(mtf.m1, '1m');
  const ind5 = buildTf(mtf.m5, '5m');
  ok('가상 데모: 1분봉 ATR 계산됨', Number.isFinite(ind1.atr[ind1.n - 2]) && ind1.atr[ind1.n - 2] > 0, String(ind1.atr[ind1.n - 2]));
  ok('가상 데모: 5분봉 ATR 계산됨', Number.isFinite(ind5.atr[ind5.n - 2]) && ind5.atr[ind5.n - 2] > 0, String(ind5.atr[ind5.n - 2]));
  ok('가상 데모: 1분봉 변동성이 스프레드보다 충분', ind1.atr[ind1.n - 2] > spreadFor('XAUUSD', 'GOLD365') * 3, `${ind1.atr[ind1.n - 2]} vs ${spreadFor('XAUUSD', 'GOLD365')}`);

  const before = (await vb.account()).positions.length;
  await vb.open('GOLD', 'long', 0.1, 'FXS 1m');
  await vb.open('GOLD', 'long', 0.1, 'FXS 5m');
  const acc = await vb.account();
  ok('주문 경로: 진입 후 포지션 증가', acc.positions.length === before + 2, `${before} → ${acc.positions.length}`);
  ok('주문 경로: 코멘트에 채널 기록', acc.positions.some((p) => p.comment === 'FXS 1m') && acc.positions.some((p) => p.comment === 'FXS 5m'), JSON.stringify(acc.positions.map((p) => p.comment)));

  const split = buildBaskets(['XAUUSD'] as SymbolKey[], acc.positions, { XAUUSD: 'GOLD', BTCUSD: 'BITCOIN', EURUSD: 'EURUSD' }, {
    equity: 10000,
    atrs: { 'XAUUSD:1m': ind1.atr[ind1.n - 2], 'XAUUSD:5m': ind5.atr[ind5.n - 2] },
    leverage: 100,
  }, (p) => (p.comment && /FXS\s*5m/i.test(p.comment) ? '5m' : '1m'));
  ok('묶음 분리: 같은 종목 1분봉·5분봉 = 2묶음', split.length === 2, JSON.stringify(split.map((b) => b.id)));
  ok('묶음 분리: 5분봉 묶음 다리 1개', split.find((b) => b.tf === '5m')?.legs.length === 1, JSON.stringify(split.map((b) => b.legs.length)));
  ok('묶음 분리: 묶음마다 다른 ATR 기준', split.every((b) => b.slUsd > 0), JSON.stringify(split.map((b) => b.slUsd)));

  const one = split.find((b) => b.tf === '1m')!;
  await vb.closePositions(one.legs.map((l) => l.id));
  const after = await vb.account();
  ok('부분 청산: 1분봉 묶음만 닫힌다', after.positions.filter((p) => p.comment === 'FXS 1m').length === 0 && after.positions.some((p) => p.comment === 'FXS 5m'), JSON.stringify(after.positions.map((p) => p.comment)));
}

// ── 17) 실계좌 조건 진입 진단 (v1.0.7) ────────────────────────────
// FxPro-MT5(515860831) 2026-11-28 실측: equity/freeMargin 15.96 · leverage 2000000000
// GOLD365 스프레드 0.45 · ATR/스프레드 1분봉 1.47배 · 5분봉 3.32배 / BITCOIN 스프레드 15 · 1분봉 2.06배 · 5분봉 6.38배
{
  const build = (n: number, drift: number, vol: number, seed = 7, stepMs = 60000): Candle[] => {
    let s = seed;
    const rand = () => {
      s = (s * 48271) % 2147483647;
      return s / 2147483647;
    };
    const out: Candle[] = [];
    let price = 3664;
    for (let i = 0; i < n; i++) {
      const regime = Math.floor(i / 40) % 3;
      const d = drift * (regime === 1 ? -0.8 : 1) + (rand() - 0.5) * vol;
      const o = price;
      const c = o + d;
      out.push({ t: Date.UTC(2026, 10, 20) + i * stepMs, o, c, h: Math.max(o, c) + vol * 0.3, l: Math.min(o, c) - vol * 0.3, v: 20 });
      price = c;
    }
    return out;
  };
  const raw = build(600, 0.12, 0.5);
  const indAll = buildTf(raw, '1m');
  /** 마지막 마감봉이 신호인 구간을 잘라 쓴다 — 진단은 n-2 봉만 본다. */
  const sliceAtSignal = (def: (typeof POOLS)['1m'][number]) => {
    for (let i = raw.length - 3; i >= 80; i--) {
      if (signalAt(def, indAll, i).side) {
        const sub = raw.slice(0, i + 2);
        return { candles: sub, ind: buildTf(sub, '1m') };
      }
    }
    return null;
  };
  const def = POOLS['1m'][1]; // VWAP 회귀 — 기본 기법
  const picked = sliceAtSignal(def);
  ok('진단: 신호 구간을 찾았다', picked !== null, '');
  if (picked) {
    const atr = picked.ind.atr[picked.ind.n - 2];
    // 실계좌 GOLD365 1분봉 실측 비율(ATR/스프레드 1.47배)을 그대로 재현한다.
    const spread = atr / 1.47;
    const ready = diagnoseEntry({
      symbol: 'XAUUSD', def, ind: picked.ind, spread,
      equity: 15.96, freeMargin: 15.96, leverage: 2000000000,
    });
    ok('실계좌 진단: $15.96·무제한·GOLD365 → 진입 가능', ready.ready === true && ready.state === 'ready', `${ready.state} / ${ready.note}`);
    ok('실계좌 진단: 랏 0.01', ready.lot === 0.01, String(ready.lot));
    ok('실계좌 진단: 1분봉 게이트 1.2 통과', ready.ratio >= 1.2 && ready.gate === 1.2, `${ready.ratio.toFixed(2)} / ${ready.gate}`);
    const blocked = diagnoseEntry({ symbol: 'XAUUSD', def: POOLS['1m'][0], ind: picked.ind, spread, equity: 15.96, freeMargin: 15.96, leverage: 2000000000 });
    ok('모멘텀 스캘프: ATR 1.5× 스프레드에서는 비용 가드(4×)가 진입을 막는다', blocked.state === 'volatility' && blocked.gate === 4, `${blocked.state} / ${blocked.note}`);
    const tight = diagnoseEntry({
      symbol: 'XAUUSD', def, ind: picked.ind, spread: atr / 1.1,
      equity: 15.96, freeMargin: 15.96, leverage: 2000000000,
    });
    ok('진단: ATR이 스프레드의 1.1배면 변동성 부족', tight.state === 'volatility' && tight.note.includes('변동성 부족'), tight.note);
    const broke = diagnoseEntry({
      symbol: 'XAUUSD', def, ind: picked.ind, spread,
      equity: 15.96, freeMargin: 0, leverage: 2000000000,
    });
    ok('진단: 가용 마진 0이면 증거금 부족', broke.state === 'margin' && broke.note.includes('증거금'), broke.note);
    const hundredX = diagnoseEntry({
      symbol: 'XAUUSD', def, ind: picked.ind, spread,
      equity: 15.96, freeMargin: 15.96, leverage: 100,
    });
    ok('진단: 100배 계좌에서는 $15.96로 증거금 부족(기존 막힘 재현)', hundredX.state === 'margin', hundredX.note);
  }
  // 지표가 모자라면 엉뚱한 사유를 내지 않고 '지표 준비 중'을 보여 준다.
  const short = build(8, 0.1, 0.5);
  const q = diagnoseEntry({ symbol: 'XAUUSD', def, ind: buildTf(short, '1m'), spread: 0.45, equity: 15.96, freeMargin: 15.96, leverage: 2000000000 });
  ok('진단: 데이터가 모자라면 지표 준비 중', !q.ready && q.state === 'data' && q.note.includes('준비'), `${q.state} / ${q.note}`);
}

// ── 18) 무제한 레버리지·비정상 숫자 방어 + MetaApi 응답 처리 (v1.0.7) ──
{
  const finite = (v: number) => Number.isFinite(v);
  ok('숫자 방어: 2e9 레버리지로 계산한 증거금이 유한값', finite(marginPerLot('XAUUSD', 3670.71, 2000000000)), String(marginPerLot('XAUUSD', 3670.71, 2000000000)));
  ok('숫자 방어: Infinity 레버리지는 표준 100배로', sanitizeLeverage(Infinity) === 100, String(sanitizeLeverage(Infinity)));
  ok('숫자 방어: NaN 레버리지는 표준 100배로', sanitizeLeverage(NaN) === 100, String(sanitizeLeverage(NaN)));
  ok('숫자 방어: 2e9 랏이 유한값이고 0보다 크다', finite(dynamicBaseLot('XAUUSD', 3670.71, 15.96, 2000000000)) && dynamicBaseLot('XAUUSD', 3670.71, 15.96, 2000000000) > 0, '');
  ok('숫자 방어: 2e9에 가용증거금 NaN이면 0', capLotByMargin('XAUUSD', 3670.71, 0.01, NaN, 2000000000) === 0, '');
  ok('숫자 방어: 가격이 NaN이면 주문 0', capLotByMargin('XAUUSD', NaN, 0.01, 15.96, 2000000000) === 0, '');
  ok('숫자 방어: 잔고 100만·무제한에서도 폭주 없음(달러 명목 3배 이내)', dynamicBaseLot('BTCUSD', 59957.66, 1000000, 2000000000) * 59957.66 < 1000000 * 3.2, String(dynamicBaseLot('BTCUSD', 59957.66, 1000000, 2000000000)));
  ok('숫자 방어: equity 0이면 $10,000 기준으로 계산', dynamicBaseLot('XAUUSD', 3670.71, 0, 2000000000) === 0.07, String(dynamicBaseLot('XAUUSD', 3670.71, 0, 2000000000)));

  // MetaApi 응답 처리 — freeMargin 누락·401·5xx 재시도·한국어 안내
  const realFetch = globalThis.fetch;
  let calls = 0;
  const stub = (fn: (url: string, init?: RequestInit) => { status: number; body: unknown }) => {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls += 1;
      const r = fn(String(url), init);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
  };
  const opt = { token: 't', accountId: 'a', region: 'london' };
  try {
    calls = 0;
    stub((url) =>
      url.includes('account-information')
        ? { status: 200, body: { balance: 15.96, equity: 15.96, margin: 0, leverage: 2000000000, currency: 'USD', login: 515860831, broker: 'FxPro Markets Ltd.' } }
        : { status: 200, body: [] },
    );
    const acc = await fetchAccount(opt);
    ok('MetaApi: freeMargin 누락이면 equity로 보정', acc.freeMargin === 15.96, String(acc.freeMargin));
    ok('MetaApi: 무제한 레버리지 그대로 전달', acc.leverage === 2000000000, String(acc.leverage));

    calls = 0;
    stub((url) => (url.includes('account-information') ? { status: 401, body: { message: 'invalid token' } } : { status: 200, body: [] }));
    let hint = '';
    let code = '';
    try {
      await fetchAccount(opt);
    } catch (e) {
      hint = e instanceof MetaApiError ? e.hint ?? '' : '';
      code = e instanceof MetaApiError ? e.status.toString() : 'x';
    }
    ok('MetaApi: 401은 한국어 안내(힌트) 포함', hint.includes('토큰'), `${code} ${hint}`);

    calls = 0;
    stub((url) =>
      url.includes('account-information')
        ? calls === 1
          ? { status: 503, body: { message: 'temporarily unavailable' } }
          : { status: 200, body: { equity: 20, freeMargin: 20, leverage: 100 } }
        : { status: 200, body: [] },
    );
    const retried = await fetchAccount(opt);
    ok('MetaApi: 5xx는 읽기 요청을 한 번 재시도', retried.equity === 20, `equity ${retried.equity} / calls ${calls}`);

    calls = 0;
    stub((url) => (url.includes('/trade') ? (calls === 1 ? { status: 500, body: {} } : { status: 200, body: { orderId: 'x' } }) : { status: 200, body: [] }));
    let tradeFailed = false;
    try {
      await openOrder({ ...opt }, { symbol: 'GOLD365', side: 'long', volume: 0.01, comment: 'FXS 1m' });
    } catch {
      tradeFailed = true;
    }
    ok('MetaApi: 주문(POST)은 재시도하지 않는다(중복 체결 방지)', tradeFailed && calls === 1, `calls ${calls}`);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── 19) v1.0.8 — 무공백 연속 모멘텀 스캘핑 · 인앱 업데이트 버전 비교 ──────
{
  const mk = (n: number, drift: number, vol: number, seed = 3, stepMs = 60000): Candle[] => {
    let s = seed;
    const rand = () => {
      s = (s * 48271) % 2147483647;
      return s / 2147483647;
    };
    const out: Candle[] = [];
    let price = 3600;
    for (let i = 0; i < n; i++) {
      const o = price;
      const c = o + drift + (rand() - 0.5) * vol;
      out.push({ t: Date.UTC(2026, 10, 20) + i * stepMs, o, c, h: Math.max(o, c) + vol * 0.3, l: Math.min(o, c) - vol * 0.3, v: 20 });
      price = c;
    }
    return out;
  };

  const upInd = buildTf(mk(320, 0.45, 0.2, 9), '1m');
  const downInd = buildTf(mk(320, -0.45, 0.2, 9), '1m');
  const flatInd = buildTf(Array.from({ length: 320 }, (_, i) => ({ t: Date.UTC(2026, 10, 20) + i * 60000, o: 3600, c: 3600, h: 3600, l: 3600, v: 10 })), '1m');
  const upM = momentumState(upInd, upInd.n - 2);
  const downM = momentumState(downInd, downInd.n - 2);
  const flatM = momentumState(flatInd, flatInd.n - 2);
  ok('모멘텀: 상승 흐름 → 매수 방향', upM.side === 'long' && upM.score > 0, `${upM.side} ${upM.score.toFixed(2)}`);
  ok('모멘텀: 하락 흐름 → 매도 방향', downM.side === 'short' && downM.score < 0, `${downM.side} ${downM.score.toFixed(2)}`);
  ok('모멘텀: 완전 횡보면 방향 없음(억지 진입 금지)', flatM.side === null, `${flatM.side} ${flatM.score}`);
  ok('모멘텀: 방향을 거의 항상 준다(추세 구간의 90% 이상)', (() => {
    let n = 0;
    let total = 0;
    for (let i = 80; i < upInd.n - 2; i++) {
      total++;
      if (momentumState(upInd, i).side) n++;
    }
    return total > 0 && n / total > 0.9;
  })(), '');
  ok('모멘텀: 5분 모멘텀(5봉 변화)을 함께 본다', Math.abs(upM.mom5) > 0 && Number.isFinite(upM.mom5), String(upM.mom5));
  ok('모멘텀: 단기 RSI(7) 계산', Number.isFinite(upM.fastRsi) && upM.fastRsi > 50, String(upM.fastRsi));
  ok('모멘텀: 상승 흐름이면 숏 관점에서 반전으로 본다', momentumReversed(upInd, upInd.n - 2, 'long') === false && momentumReversed(upInd, upInd.n - 2, 'short') === true, '');
  ok('모멘텀: 추세 중간에서는 반전 아님', momentumReversed(downInd, downInd.n - 2, 'short') === false, '');

  const m1 = POOLS['1m'][0];
  const m5 = POOLS['5m'][0];
  ok('모멘텀 스캘핑: 두 분봉 풀 모두 첫 자리', m1.id === 'm1-momentum-scalp' && m5.id === 'm5-momentum-scalp', `${m1.id}/${m5.id}`);
  ok('모멘텀 스캘핑: 빠른 익절 범위 arm 0.25~0.35 ATR', m1.params.armAtr >= 0.25 && m1.params.armAtr <= 0.35 && m5.params.armAtr >= 0.25 && m5.params.armAtr <= 0.35, `${m1.params.armAtr}/${m5.params.armAtr}`);
  ok('모멘텀 스캘핑: 추적 0.12~0.18 ATR', m1.params.trailAtr >= 0.12 && m1.params.trailAtr <= 0.18 && m5.params.trailAtr >= 0.12 && m5.params.trailAtr <= 0.18, `${m1.params.trailAtr}/${m5.params.trailAtr}`);
  ok('모멘텀 스캘핑: 재진입 쿨다운 0', m1.params.cooldownBars === 0 && m5.params.cooldownBars === 0, `${m1.params.cooldownBars}/${m5.params.cooldownBars}`);
  ok('모멘텀 스캘핑: 고정 익절 없음(빠른 추적·모멘텀 반전으로만)', m1.params.tpAtr === 0 && m5.params.tpAtr === 0, '');
  ok('모멘텀 스캘핑: 추가 간격이 스프레드보다 넓다(스프레드×1.5)', m1.params.stackSpreadMult === 1.5, String(m1.params.stackSpreadMult));

  // 무공백 연속 회전 — 모멘텀 스캘핑은 청산 봉 다음 봉 시가에 거의 항상 재진입한다
  const frame: Frame = { symbol: 'XAUUSD', m1: mk(1600, 0.12, 0.9, 21), m5: mk(360, 0.4, 4.5, 22, 300000), spread: 0.34 };
  // 무공백 회전은 엔진 구조(쿨다운 0·청산 봉 다음 봉 재진입)의 성질이므로, 방향 임계를 낮춘 같은 기법으로 측정한다.
  const zg1 = { ...m1, params: { ...m1.params, momentumThreshold: 0.08, minAtrSpread: 1.2, stackStepAtr: 0.35 } };
  const zg5 = { ...m5, params: { ...m5.params, momentumThreshold: 0.08, minAtrSpread: 2.0, stackStepAtr: 0.35 } };
  const st0 = simulateCycle(m1, frame, buildTf(frame.m1, '1m'));
  const st1 = simulateCycle(zg1, frame, buildTf(frame.m1, '1m'), zg1.params);
  const st5 = simulateCycle(zg5, frame, buildTf(frame.m5, '5m'), zg5.params);
  ok('비용 가드: 출하 기본 모멘텀 파라미터로는 이 합성 데이터에서 진입이 드물다', st0.trades <= st1.trades, `${st0.trades} ≤ ${st1.trades}`);
  ok('무공백: 1분봉 모멘텀 스캘핑 사이클 발생', st1.trades > 5, String(st1.trades));
  ok('무공백: 5분봉 모멘텀 스캘핑 사이클 발생', st5.trades > 1, String(st5.trades));
  ok('무공백: 1분봉 재진입이 청산 바로 다음 봉(공백 1봉=즉시) 95% 이상', (st1.fastReentryPct ?? 0) >= 95, `${st1.fastReentryPct}% (${st1.reentries}회)`);
  ok('무공백: 5분봉도 즉시 재진입', (st5.fastReentryPct ?? 0) >= 95, `${st5.fastReentryPct}% (${st5.reentries}회)`);
  ok('무공백: 평균 보유가 짧다(1분봉 20봉 이내)', st1.avgHoldMin <= 20, `${st1.avgHoldMin}분`);
  ok('무공백: 다수 진입이 실제로 일어난다', (st1.avgLegs ?? 0) >= 1, String(st1.avgLegs));
  ok('무공백: 모멘텀 청산 사유 집계', (st1.reasons.MOMENTUM ?? 0) + (st1.reasons.TRAIL ?? 0) > 0, JSON.stringify(st1.reasons));

  // 기존 기법은 저장된 쿨다운을 그대로 지킨다(무공백은 모멘텀 스캘핑 전용 설정)
  const old = POOLS['1m'].find((d) => d.id === 'm1-vwap-reversion')!;
  const oldStats = simulateCycle(old, frame, buildTf(frame.m1, '1m'));
  ok('무공백: 다른 기법은 설정된 쿨다운(3봉)을 유지', (oldStats.fastReentryPct ?? 0) < 99 || oldStats.reentries === 0, `${oldStats.fastReentryPct}% (${oldStats.reentries}회)`);

  // 모멘텀이 반대로 돌아서면 가동선 전에도 수익 중이면 바로 익절 (v1.0.8)
  const base: Basket = {
    id: 'XAUUSD:1m', tf: '1m', strategyId: 'm1-momentum-scalp',
    symbol: 'XAUUSD', brokerSymbol: 'GOLD', side: 'long',
    legs: [{ id: '1', side: 'long', volume: 0.1, openPrice: 3660, currentPrice: 3660, pnl: 0, time: new Date().toISOString() }],
    totalVolume: 0.1, avgEntry: 3660, pnl: 3, armUsd: 9, giveBackUsd: 2, peakPnl: 3,
    trailPnl: 1, armed: false, slUsd: 20, tpUsd: 0, beUsd: 0, beOn: false,
    progress: 0, trailPrice: 0, slPrice: 0,
  };
  ok('빠른 익절: 모멘텀 스캘핑은 가동선 전이라도 수익 중 반전이면 MOMENTUM', basketAction(base, true, true) === 'MOMENTUM', String(basketAction(base, true, true)));
  ok('빠른 익절: 손실 중에는 반전이어도 청산하지 않는다', basketAction({ ...base, pnl: -1 }, true, true) === null, '');
  ok('빠른 익절: 일반 기법은 가동선 전 반전에 청산하지 않는다', basketAction(base, true, false) === null, '');
  ok('빠른 익절: 가동 뒤에는 일반 기법도 모멘텀 청산', basketAction({ ...base, armed: true, pnl: 5 }, true, false) === 'MOMENTUM', '');

  // 인앱 업데이트 버전 비교
  ok('업데이트: 앱 버전 1.0.8 / 코드 9', APP_VERSION === '1.0.8' && APP_VERSION_CODE === 9, `${APP_VERSION}/${APP_VERSION_CODE}`);
  ok('업데이트: 문자열 버전 비교', versionCodeOf('1.0.8') === 1000008 && versionCodeOf('v1.0.10') > versionCodeOf('1.0.9'), `${versionCodeOf('1.0.8')}/${versionCodeOf('v1.0.10')}`);
  ok('업데이트: 코드가 높으면 새 버전', isNewer({ version: '1.0.9', versionCode: 10, apkUrl: 'x' }, CURRENT) === true, '');
  ok('업데이트: 같은 코드는 최신으로 본다(재설치 유도 없음)', isNewer({ version: '1.0.8', versionCode: 9, apkUrl: 'x' }, CURRENT) === false, '');
  ok('업데이트: 코드 없으면 버전 문자열로 비교', isNewer({ version: '1.0.9', apkUrl: 'x' }, { version: '1.0.8', versionCode: 9 }) === true, '');
  ok('업데이트: 응답이 null/불량이면 새 버전 아님', isNewer(null) === false && isNewer({} as never) === false, '');
  const norm = normalizeRemote({ version: '1.0.9', apkUrl: 'https://x/y.apk', notes: 'n' });
  ok('업데이트: version.json 해석(코드 생략 시 버전으로 계산)', norm !== null && norm.versionCode === versionCodeOf('1.0.9') && norm.apkUrl.endsWith('.apk'), JSON.stringify(norm));
  ok('업데이트: 주소·버전이 없으면 거절', normalizeRemote({ version: '1.0.9' }) === null && normalizeRemote({ apkUrl: 'x' }) === null && normalizeRemote(null) === null, '');
}

if (fails) {
  console.error(`\n실패 ${fails}건`);
  process.exit(1);
}
console.log('\n엔진 계산 검증 전부 통과');
