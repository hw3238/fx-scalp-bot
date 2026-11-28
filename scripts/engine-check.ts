import {
  ADD_ATR,
  LEG_WEIGHTS,
  LEG_WEIGHT_SUM,
  MARGIN_USE,
  basketAction,
  buildBaskets,
  canAffordLeg,
  capLotByMargin,
  dynamicBaseLot,
  entryDecision,
  entrySignal,
  lotForLeg,
  lotFromBase,
  marginPerLot,
  momentumBreak,
  priceForPnl,
  sanitizeLeverage,
  shouldAdd,
  trailPlan,
} from '../src/lib/strategy';
import type { Basket, Position, SymbolKey } from '../src/lib/types';
import { SYMBOLS } from '../src/lib/types';
import type { Candle } from '../src/lib/metaapi';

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

// ── 1-1) 비정상 레버리지 방어 ────────────────────────────────────
ok('레버리지: 0 → 100배', sanitizeLeverage(0) === 100, String(sanitizeLeverage(0)));
ok('레버리지: 2,000,000,000 → 100배', sanitizeLeverage(2000000000) === 100, String(sanitizeLeverage(2000000000)));
ok('레버리지: 500배 유지', sanitizeLeverage(500) === 500, '');
ok('레버리지: 비정상값이면 랏도 표준 기준', dynamicBaseLot('XAUUSD', 3666, 10000, 2000000000) === 0.24, String(dynamicBaseLot('XAUUSD', 3666, 10000, 2000000000)));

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
  atrs: { XAUUSD: 4 },
  leverage: 100,
  peaks: { XAUUSD: 600 },
});
ok('바스켓: 1개 생성', baskets.length === 1, String(baskets.length));
const b = baskets[0];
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

if (fails) {
  console.error(`\n실패 ${fails}건`);
  process.exit(1);
}
console.log('\n엔진 계산 검증 전부 통과');
