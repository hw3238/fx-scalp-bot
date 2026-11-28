package com.hw3238.fxscalpb;

/**
 * 단기 모멘텀 즉시 진입, 마진 풀활용 랏, 트레일링 일괄 청산 계산.
 * 웹 전략 엔진(src/lib/strategy.ts)과 동일한 규칙을 Java로 옮긴 것.
 */
public final class FxSignal {
    private FxSignal() {}

    /** 고속 스캘핑 추가 진입 간격 (ATR 배수) */
    public static final double ADD_ATR = 0.2;
    /** 가용 증거금 중 주문에 쓰는 상한 (주문 거절 방지 최소 버퍼) */
    public static final double MARGIN_USE = 0.9;
    private static final double[] LEG_WEIGHTS = {1, 1.1, 1.2, 1.2, 1.2, 1.1, 1, 0.9, 0.8, 0.5};
    private static final double LEG_WEIGHT_SUM = 10.0;

    /** 마지막 n개 값의 EMA */
    public static double ema(double[] values, int n, int period) {
        if (n < period || values.length < n) return Double.NaN;
        double sum = 0;
        for (int i = 0; i < period; i++) sum += values[i];
        double prev = sum / period;
        double k = 2.0 / (period + 1);
        for (int i = period; i < n; i++) prev = values[i] * k + prev * (1 - k);
        return prev;
    }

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

    /**
     * 1 = 매수, -1 = 매도, 0 = 데이터 부족.
     * 볼린저·RSI 극단값을 기다리지 않고 EMA 9/21·현재가 위치·최신 마감봉 방향·직전 봉 대비 변화를 점수로 합산하며,
     * 중립이면 최신 봉 방향 → 직전 봉 대비 방향 → 매수 순으로 방향을 정한다(포지션이 없으면 즉시 진입).
     */
    public static int signal(double[] opens, double[] closes) {
        int n = closes.length;
        if (n < 31 || opens.length < n) return 0;
        int m = n - 1; // 진행 중인 마지막 봉 제외
        double[] closed = new double[m];
        System.arraycopy(closes, 0, closed, 0, m);
        double last = closed[m - 1];
        double prev = closed[m - 2];
        double e9 = ema(closed, m, 9);
        double e21 = ema(closed, m, 21);
        double r = rsi(closed, 14);
        double score = 0;
        if (!Double.isNaN(e9) && !Double.isNaN(e21)) {
            if (e9 > e21) score += 2; else if (e9 < e21) score -= 2;
            if (last > e9) score += 1; else if (last < e9) score -= 1;
        }
        double body = closes[m - 1] - opens[m - 1];
        if (body > 0) score += 1; else if (body < 0) score -= 1;
        if (last > prev) score += 1; else if (last < prev) score -= 1;
        if (!Double.isNaN(r)) {
            if (r > 55) score += 0.5; else if (r < 45) score -= 0.5;
        }
        if (score > 0) return 1;
        if (score < 0) return -1;
        if (body > 0) return 1;
        if (body < 0) return -1;
        if (last > prev) return 1;
        if (last < prev) return -1;
        return 1;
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

    /**
     * 브로커가 준 레버리지를 그대로 쓴다 (v1.0.7).
     * FxPro 무제한 레버리지(2,000,000,000)를 100배로 깎으면 $15.96 계좌가 0.01랏 증거금($36.64)에 막힌다.
     * 값이 없거나 0·음수일 때만 표준 100배로 본다.
     */
    public static double sanitizeLeverage(double leverage) {
        return (Double.isFinite(leverage) && leverage >= 1) ? leverage : 100;
    }

    /** 무제한 레버리지 판정 기준 — 이 이상이면 브로커가 증거금을 사실상 받지 않는다. */
    public static final double LEVERAGE_UNLIMITED_MIN = 10000;

    public static boolean isUnlimitedLeverage(double leverage) {
        return Double.isFinite(leverage) && leverage >= LEVERAGE_UNLIMITED_MIN;
    }

    /**
     * 랏 산정에만 쓰는 유효 레버리지 — 무제한이라도 1단이 자본의 약 2.7배 명목을 넘지 않게 한다.
     * ($15.96 골드 → 0.01랏에서 시작해 잔고가 늘면 랏도 비례해 커진다)
     */
    public static final double SIZING_LEVERAGE = 30;

    public static double sizingLeverage(double leverage) {
        double lev = sanitizeLeverage(leverage);
        return isUnlimitedLeverage(lev) ? SIZING_LEVERAGE : lev;
    }

    /** 1랏의 증거금 (명목가 / 브로커 레버리지) — 무제한이면 사실상 0 */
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

    /** 자본 연동 첫 진입 랏: 가용 자본의 90%를 10단 가중치(합 10)로 나눈 1단 몫. (무제한 레버리지는 랏 산정에서 30배로 정규화) */
    public static double baseLot(double equity, double contractSize, double price, double leverage) {
        double cap = equity > 0 ? equity : 10000;
        double capacity = lotsForBudget(contractSize, price, cap * MARGIN_USE, sizingLeverage(leverage));
        double raw = capacity / LEG_WEIGHT_SUM;
        return Math.max(0.01, Math.floor(raw * 100.0) / 100.0);
    }

    /** 기준 랏 × 단수 가중치 (10단 이후는 마지막 가중치로 계속 — 개수 상한 없음) */
    public static double legLot(double baseLot, int legIndex) {
        int i = Math.max(0, Math.min(legIndex, LEG_WEIGHTS.length - 1));
        double raw = Math.max(0, baseLot) * LEG_WEIGHTS[i];
        return Math.max(0.01, Math.floor(raw * 100.0) / 100.0);
    }

    /**
     * 다음 단 랏을 남은 가용 증거금 안으로 제한한다. 감당 불가면 0.
     * 무제한 레버리지 계좌는 0.01랏 증거금이 사실상 0이므로, 가용 마진이 0보다 크면 최소 단위를 막지 않는다.
     */
    public static double capLotByMargin(double contractSize, double price, double lot, double freeMargin, double leverage) {
        if (price <= 0 || !(freeMargin > 0)) return 0;
        if (isUnlimitedLeverage(sanitizeLeverage(leverage))) {
            return Math.max(0.01, Double.isFinite(lot) ? Math.max(0, lot) : 0);
        }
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
