package com.hw3238.fxscalpb;

/**
 * 볼린저밴드(20,2) + RSI(14) 역추세 진입 신호와 동적 목표/랏 계산.
 * 웹 전략 엔진(src/lib/strategy.ts)과 동일한 규칙을 Java로 옮긴 것.
 */
public final class FxSignal {
    private FxSignal() {}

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

    /** 동적 합산 목표: 자본 × (0.22% + 0.03%×분할)을 변동성 범위로 제한. */
    public static double dynamicTarget(double equity, int legs, double unitPerPrice, double atr) {
        double cap = equity > 0 ? equity : 10000;
        int n = Math.max(1, legs);
        double base = cap * (0.0022 + 0.0003 * n);
        double atrUsd = (atr > 0) ? unitPerPrice * atr : 0;
        double lo = Math.max(cap * 0.0015, atrUsd * 0.35);
        double hi = Math.max(lo, Math.min(cap * 0.012, atrUsd > 0 ? atrUsd * 1.6 : cap * 0.012));
        return Math.min(hi, Math.max(lo, base));
    }

    /** 잔고 연동 유동 랏: 명목가 = 자본, 0.01 단위, 최소 0.01. */
    public static double baseLot(double equity, double contractSize, double price) {
        if (price <= 0 || contractSize <= 0) return 0.01;
        double raw = equity / (contractSize * price);
        double stepped = Math.round(raw * 100.0) / 100.0;
        return Math.min(40, Math.max(0.01, stepped));
    }

    public static double legLot(double equity, double contractSize, double price, int legIndex) {
        double mult = legIndex <= 1 ? 1 : (legIndex == 2 ? 1.5 : 2);
        double stepped = Math.round(baseLot(equity, contractSize, price) * mult * 100.0) / 100.0;
        return Math.min(40, Math.max(0.01, stepped));
    }
}
