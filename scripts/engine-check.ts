import { buildBaskets, basketAction, dynamicBaseLot, dynamicLegLimit, dynamicTargets, lotForLeg, shouldAdd } from '../src/lib/strategy';
import type { Position, SymbolKey } from '../src/lib/types';

let fails = 0;
const ok = (name: string, cond: boolean, detail = '') => {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.log(`✗ ${name} ${detail}`);
    fails++;
  }
};
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol;

// 1) 잔고 연동 랏
ok('랏: $10,000 골드 0.03', dynamicBaseLot('XAUUSD', 3666, 10000) === 0.03, String(dynamicBaseLot('XAUUSD', 3666, 10000)));
ok('랏: $500 골드 최소 0.01', dynamicBaseLot('XAUUSD', 3666, 500) === 0.01, String(dynamicBaseLot('XAUUSD', 3666, 500)));
ok('랏: 잔고 2배 → 랏 2배(0.01 단위)', dynamicBaseLot('BTCUSD', 60000, 20000) >= dynamicBaseLot('BTCUSD', 60000, 10000) * 1.8, '');
ok('랏: 2단은 1단의 1.5배', lotForLeg('XAUUSD', 2, 3666, 10000) >= dynamicBaseLot('XAUUSD', 3666, 10000) * 1.4, '');

// 2) 동적 목표
const t1 = dynamicTargets(10000, 100 * 0.04, 2, 2.4);
ok('목표: 최소 $15 이상', t1.tpUsd >= 15, String(t1.tpUsd));
const t2 = dynamicTargets(20000, 100 * 0.08, 2, 2.4);
ok('목표: 잔고 2배면 커진다', t2.tpUsd > t1.tpUsd, `${t1.tpUsd} → ${t2.tpUsd}`);
ok('손절: 목표의 2.4배', near(t1.slUsd, Math.min(10000 * 0.02, t1.tpUsd * 2.4), 0.02), `${t1.slUsd}`);
ok('손절: 자본 2% 상한', dynamicTargets(10000, 1, 6, 100).slUsd <= 200.001, '');

// 3) 동적 분할 한도
const acct = { freeMargin: 1000, leverage: 100, equity: 10000 };
ok('분할 한도: 최소 1', dynamicLegLimit(acct, 'XAUUSD', 3666, 0.03) >= 1, '');
ok('분할 한도: 최대 6', dynamicLegLimit({ freeMargin: 100000, leverage: 100, equity: 200000 }, 'XAUUSD', 3666, 0.01) === 6, '');
ok('분할 한도: 시세 없으면 1', dynamicLegLimit(acct, 'XAUUSD', 0, 0.03) === 1, '');

// 4) 바스켓 계산과 청산 조건
const positions: Position[] = [
  { id: '1', symbol: 'XAUUSD', type: 'POSITION_TYPE_BUY', volume: 0.02, openPrice: 3660, currentPrice: 3666, unrealizedProfit: 12, time: new Date().toISOString() },
  { id: '2', symbol: 'XAUUSD', type: 'POSITION_TYPE_BUY', volume: 0.02, openPrice: 3658, currentPrice: 3666, unrealizedProfit: 16, time: new Date().toISOString() },
];
const baskets = buildBaskets(['XAUUSD', 'BTCUSD', 'EURUSD'] as SymbolKey[], positions, { XAUUSD: 'XAUUSD', BTCUSD: 'BTCUSD', EURUSD: 'EURUSD' }, { equity: 10000, atrs: { XAUUSD: 2.4 } });
ok('바스켓: 1개 생성', baskets.length === 1, String(baskets.length));
const b = baskets[0];
ok('바스켓: 평균 진입 3659', near(b.avgEntry, 3659, 0.001), String(b.avgEntry));
ok('바스켓: 합산 손익 28', near(b.pnl, 28, 0.001), String(b.pnl));
ok('바스켓: 전 포지션 수익', b.legs.every((l) => l.pnl > 0), '');
ok('바스켓: 목표 달성 → TP', basketAction(b) === 'TP', `${b.pnl} / ${b.tpUsd}`);
const loser = { ...b, pnl: -b.slUsd - 1, legs: b.legs.map((l) => ({ ...l, pnl: -1 })) };
ok('바스켓: 손절 한도 → SL', basketAction(loser) === 'SL', '');
const oneRed = { ...b, pnl: b.tpUsd + 5, legs: [b.legs[0], { ...b.legs[1], pnl: -0.5 }] };
ok('바스켓: 한 다리라도 손실이면 TP 보류', basketAction(oneRed) === null, '');

// 5) 추가 진입 판단
const adder = { ...b, pnl: 2, legs: [{ ...b.legs[0], openPrice: 3666 }], tpUsd: 20, slUsd: 48 };
ok('추가: 0.8 ATR 아래면 진입', shouldAdd(adder, 3666 - 2.4 * 0.8 - 0.1, 2.4, 4), '');
ok('추가: 아직 멀면 대기', !shouldAdd(adder, 3666 - 0.5, 2.4, 4), '');
ok('추가: 한도 도달 시 중단', !shouldAdd(adder, 3600, 2.4, 1), '');

if (fails) {
  console.error(`\n실패 ${fails}건`);
  process.exit(1);
}
console.log('\n엔진 계산 검증 전부 통과');
