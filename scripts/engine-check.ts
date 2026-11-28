import {
  ADD_ATR,
  LEG_WEIGHT_SUM,
  MARGIN_USE,
  basketAction,
  buildBaskets,
  capLotByMargin,
  dynamicBaseLot,
  dynamicLegLimit,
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
ok('랏: $10,000·100배 골드 첫 진입 0.25랏', baseGold === 0.25, String(baseGold));
ok('랏: 자본 2배 → 랏 2배', dynamicBaseLot('XAUUSD', 3666, 20000, 100) === 0.51, String(dynamicBaseLot('XAUUSD', 3666, 20000, 100)));
ok('랏: 레버리지 5배 → 랏 5배 규모', dynamicBaseLot('XAUUSD', 3666, 10000, 500) >= baseGold * 4.9, String(dynamicBaseLot('XAUUSD', 3666, 10000, 500)));
ok('랏: 명목가 = 자본 상한 없음(첫 진입 명목가 > 자본)', lotForLeg('XAUUSD', 0, 3666, 10000, 100) * 3666 * 100 > 10000, '');
const legs = [0, 1, 2, 3, 4, 5].map((i) => lotForLeg('XAUUSD', i, 3666, 10000, 100));
const totalMargin = legs.reduce((a, l) => a + l * 3666 * 100 / 100, 0);
ok('분할: 6단 합계 증거금이 자본의 90% 이하', totalMargin <= 10000 * MARGIN_USE + 1, `${totalMargin.toFixed(0)} / ${(10000 * MARGIN_USE).toFixed(0)}`);
ok('분할: 6단 합계 증거금이 80% 이상', totalMargin >= 10000 * 0.8, `${totalMargin.toFixed(0)}`);
ok('분할: 가중치 합 9.5', LEG_WEIGHT_SUM === 9.5, String(LEG_WEIGHT_SUM));
ok('분할: 3단은 1단보다 크다', lotFromBase('XAUUSD', 0.25, 2) > lotFromBase('XAUUSD', 0.25, 1), '');
ok('랏: 자본 미확인 시 $10,000 기준으로 산정', dynamicBaseLot('XAUUSD', 3666, 0, 100) === 0.25, String(dynamicBaseLot('XAUUSD', 3666, 0, 100)));

// ── 1-1) 비정상 레버리지 방어 ────────────────────────────────────
ok('레버리지: 0 → 100배', sanitizeLeverage(0) === 100, String(sanitizeLeverage(0)));
ok('레버리지: 2,000,000,000 → 100배', sanitizeLeverage(2000000000) === 100, String(sanitizeLeverage(2000000000)));
ok('레버리지: 500배 유지', sanitizeLeverage(500) === 500, '');
ok('레버리지: 비정상값이면 랏도 표준 기준', dynamicBaseLot('XAUUSD', 3666, 10000, 2000000000) === 0.25, String(dynamicBaseLot('XAUUSD', 3666, 10000, 2000000000)));

// ── 2) 분할 한도는 마진이 정한다 (고정 상한 없음) ─────────────────
const rich = { freeMargin: 1000000, leverage: 100, equity: 1000000 };
ok('분할 한도: 고정 6단 상한 없음', dynamicLegLimit(rich, 'XAUUSD', 3666, 0.25) > 6, String(dynamicLegLimit(rich, 'XAUUSD', 3666, 0.25)));
const thin = { freeMargin: 500, leverage: 100, equity: 10000 };
ok('분할 한도: 여유 없으면 0', dynamicLegLimit(thin, 'XAUUSD', 3666, 0.25) === 0, String(dynamicLegLimit(thin, 'XAUUSD', 3666, 0.25)));
ok('분할 한도: 계좌 없으면 0', dynamicLegLimit(null, 'XAUUSD', 3666, 0.25) === 0, '');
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

// ── 5) 고속 분할 간격 (0.3 ATR) ──────────────────────────────────
const adder: Basket = { ...b, pnl: 10, legs: [{ ...b.legs[0], openPrice: 3666, volume: 0.25, currentPrice: 3666, pnl: 10 }], peakPnl: 0, armed: false };
const atr = 4;
ok('간격: 0.3 ATR', ADD_ATR === 0.3, String(ADD_ATR));
ok('추가: 0.3 ATR 아래면 진입', shouldAdd(adder, 3666 - atr * 0.3 - 0.05, atr, 3), '');
ok('추가: 0.2 ATR에서는 아직 대기', !shouldAdd(adder, 3666 - atr * 0.2, atr, 3), '');
ok('추가: 마진 한도 도달 시 중단', !shouldAdd(adder, 3600, atr, 1), '');
ok('추가: 숏은 위로 0.3 ATR', shouldAdd({ ...adder, side: 'short' }, 3666 + atr * 0.3 + 0.05, atr, 3), '');

// ── 6) 모멘텀 꺾임 판정 ──────────────────────────────────────────
const candle = (o: number, c: number, i: number): Candle => ({ t: i * 300000, o, c, h: Math.max(o, c), l: Math.min(o, c), v: 10 });
const down2 = [candle(10, 10, 0), candle(10, 10, 1), candle(10, 9, 2), candle(9, 8, 3), candle(8, 8.5, 4)];
ok('모멘텀: 롱에서 연속 음봉이면 꺾임', momentumBreak(down2, 'long') === true, '');
ok('모멘텀: 숏에서는 꺾임 아님', momentumBreak(down2, 'short') === false, '');
const up2 = [candle(10, 10, 0), candle(10, 10, 1), candle(9, 10, 2), candle(10, 11, 3), candle(11, 11.5, 4)];
ok('모멘텀: 숏에서 연속 양봉이면 꺾임', momentumBreak(up2, 'short') === true, '');
ok('모멘텀: 봉이 모자라면 false', momentumBreak([candle(1, 1, 0)], 'long') === false, '');

// ── 7) 가격 환산 ────────────────────────────────────────────────
ok('가격: 롱 +손익은 위쪽', near(priceForPnl('long', 3659, unit, 238), 3660, 0.001), '');
ok('가격: 숏 +손익은 아래쪽', near(priceForPnl('short', 3659, unit, 238), 3658, 0.001), '');
ok('가격: 계약 단위 100(골드)', SYMBOLS.XAUUSD.contractSize === 100, '');

if (fails) {
  console.error(`\n실패 ${fails}건`);
  process.exit(1);
}
console.log('\n엔진 계산 검증 전부 통과');
