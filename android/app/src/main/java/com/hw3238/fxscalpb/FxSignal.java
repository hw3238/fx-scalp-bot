package com.hw3238.fxscalpb;

/**
 * 볼린저밴드(20,2) + RSI(14) 역추세 진입, 마진 풀활용 랏, 트레일링 일괄 청산 계산.
 * 웹 전략 엔진(src/lib/strategy.ts)과 동일한 규칙을 Java로 옮긴 것.
 */
public final class FxSignal {
    private FxSignal() {}

    /** 고속 스캘핑 추가 진입 간격 (ATR 배수) */
    public static final double ADD_ATR = 0.3;
    /** 가용 증거금 중 주문에 쓰는 상한 (주문 거절 방지 최소 버퍼) */
    public static final double MARGIN_USE = 0.9;
    private static final double[] LEG_WEIGHTS = {1, 1, 1.5, 2, 2, 2};
    private static final double LEG_WEIGHT_SUM = 9.5;

    public static double[] bollinger(double[] c, int period, double mult) {
        if (c.length < period) return null;
        double sum = 0;
        for (int i = c.length - period; i < c.length; i++) sum += c[i];
        double mean = sum / period;
        double var = 0;
        for (int i = c.length - period; i < c.length; i++) var += (c[i] - mean) * (c[i] - mean);
        double sd = Math.sqrt(var / period);
        return new double[]{mean, mean + mult * sd, mean - mult * sd};
    }

    public static double rsi(double[] c, int period) {
        if (c.length < period + 1) return Double.NaN;
        double gain = 0, loss = 0;
        for (int i = 1; i <= period; i++) {
            double d = c[i] - c[i - 1];
            if (d > 0) gain += d; else loss -= d;
        }
        double ag = gain / period, al = loss / period;
        for (int i = period + 1; i < c.length; i++) {
            double d = c[i] - c[i - 1];
            ag = (ag * (period - 1) + Math.max(d, 0)) / period;
            al = (al * (period - 1) + Math.max(-d, 0)) / period;
        }
        if (al == 0) return 100;
        return 100 - 100 / (1 + ag / al);
    }

    public static double atr(double[] h, double[] l, double[] c, int period) {
        int n = c.length;
        if (n < period + 1) return Double.NaN;
        double sum = 0;
        for (int i = n - period; i < n; i++) {
            double tr = Math.max(h[i] - l[i], Math.max(Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])));
            sum += tr;
        }
        return sum / period;
    }

    /** 1 = 매수, -1 = 매도, 0 = 없음. 마지막 봉은 진행 중이므로 제외한다. */
    public static int signal(double[] closes) {
        if (closes.length < 31) return 0;
        double[] closed = new double[closes.length - 1];
        System.arraycopy(closes, 0, closed, 0, closed.length);
        double[] bb = bollinger(closed, 20, 2);
        double r = rsi(closed, 14);
        if (bb == null || Double.isNaN(r)) return 0;
        double last = closed[closed.length - 1];
        if (last < bb[2] && r < 30) return 1;
        if (last > bb[1] && r > 70) return -1;
        return 0;
    }

    /** 마지막 두 마감봉이 연속으로 포지션 반대 방향(음봉/양봉)이면 모멘텀이 꺾인 것으로 본다. */
    public static boolean momentumBreak(double[] opens, double[] closes, int side) {
        int n = closes.length;
        if (n < 4 || opens.length != n) return false;
        // 마지막 봉(n-1)은 진행 중 → n-2, n-3 사용
        double lastO = opens[n - 2], lastC = closes[n - 2];
        double prevO = opens[n - 3], prevC = closes[n - 3];
        if (side > 0) return lastC < lastO && prevC < prevO;
        if (side < 0) return lastC > lastO && prevC > prevO;
        return false;
    }

    /** 브로커가 돌려주는 레버리지가 비정상(0·과대)이면 표준 100배로 본다. */
    public static double sanitizeLeverage(double leverage) {
        return (leverage >= 1 && leverage <= 2000) ? leverage : 100;
    }

    /** 1랏의 증거금 (명목가 / 레버리지) */
    public static double marginPerLot(double contractSize, double price, double leverage) {
        double lev = sanitizeLeverage(leverage);
        if (price <= 0 || contractSize <= 0) return 0;
        return (contractSize * price) / lev;
    }

    /** 예산으로 살 수 있는 최대 랏 (0.01 단위로 내림) */
    public static double lotsForBudget(double contractSize, double price, double budget, double leverage) {
        double perLot = marginPerLot(contractSize, price, leverage);
        if (perLot <= 0 || budget <= 0) return 0;
        double raw = budget / perLot;
        return Math.max(0, Math.floor(raw * 100.0) / 100.0);
    }

    /** 자본 연동 첫 진입 랏: 가용 자본의 90%를 6단 가중치(합 9.5)로 나눈 1단 몫. */
    public static double baseLot(double equity, double contractSize, double price, double leverage) {
        double cap = equity > 0 ? equity : 10000;
        double capacity = lotsForBudget(contractSize, price, cap * MARGIN_USE, leverage);
        double raw = capacity / LEG_WEIGHT_SUM;
        return Math.max(0.01, Math.floor(raw * 100.0) / 100.0);
    }

    /** 기준 랏 × 단수 가중치 */
    public static double legLot(double baseLot, int legIndex) {
        int i = Math.max(0, Math.min(legIndex, LEG_WEIGHTS.length - 1));
        double raw = Math.max(0, baseLot) * LEG_WEIGHTS[i];
        return Math.max(0.01, Math.floor(raw * 100.0) / 100.0);
    }

    /** 다음 단 랏을 남은 가용 증거금 안으로 제한한다. 감당 불가면 0. */
    public static double capLotByMargin(double contractSize, double price, double lot, double freeMargin, double leverage) {
        double affordable = lotsForBudget(contractSize, price, Math.max(freeMargin, 0) * MARGIN_USE, leverage);
        if (affordable < 0.01) return 0;
        return Math.max(0.01, Math.min(lot, affordable));
    }

    /**
     * 고정 목표가 없는 트레일링 일괄 청산 계획.
     * 반환: {가동선, 되돌림 한도, 최고 수익, 청산 손익선, 손절 한도}
     */
    public static double[] trailPlan(double equity, double unitPerPrice, double atr, double peakInput) {
        double cap = equity > 0 ? equity : 10000;
        double atrUsd = (atr > 0 && unitPerPrice > 0) ? unitPerPrice * atr : 0;
        double arm = Math.max(cap * 0.0015, atrUsd * 0.5);
        double giveBack = atrUsd > 0
                ? Math.min(Math.max(atrUsd * 0.30, arm * 0.25), arm * 0.6)
                : arm * 0.4;
        double peak = Math.max(peakInput, 0);
        double sl = Math.min(cap * 0.25, Math.max(cap * 0.012, atrUsd * 1.2));
        return new double[]{arm, giveBack, peak, peak - giveBack, sl};
    }

    /** 합산 손익이 pnl이 되는 가격 */
    public static double priceForPnl(int side, double avgEntry, double unitPerPrice, double pnl) {
        if (unitPerPrice <= 0) return avgEntry;
        double delta = pnl / unitPerPrice;
        return side > 0 ? avgEntry + delta : avgEntry - delta;
    }
}
