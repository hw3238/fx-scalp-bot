package com.hw3238.fxscalpb;

/**
 * v1.0.8 기법 풀 — 1분봉 채널과 5분봉 채널을 완전히 분리한다.
 * 실시간 단기 모멘텀 스캘핑(m1/m5-momentum-scalp)을 목록 1번에 추가하고, 청산 직후 쿨다운 0으로 재진입한다.
 * 각 기법은 자기 분봉의 지표만 보고 진입하고, 여러 다리를 쌓은 뒤 합산 수익이 목표에 닿으면 전량 청산한다.
 * 웹(src/lib/strategies.ts)과 같은 규칙의 Java 구현이며, 화면이 꺼져 있어도 백그라운드 서비스가 같은 판단을 한다.
 */
public final class FxStrategy {
    private FxStrategy() {}

    public static final String[] IDS_1M = {
            "m1-momentum-scalp", "m1-vwap-reversion", "m1-bb-rsi-reversal", "m1-ema-pullback", "m1-donchian-breakout", "m1-supertrend-flip"
    };
    public static final String[] IDS_5M = {
            "m5-momentum-scalp", "m5-ema-pullback", "m5-bb-rsi-reversal", "m5-donchian-breakout", "m5-supertrend-flip", "m5-vwap-reversion"
    };
    public static final String[] SHORT_1M = { "모멘텀 스캘프", "VWAP 회귀", "볼린저+RSI", "EMA 눌림목", "돌파 모멘텀", "슈퍼트렌드" };
    public static final String[] SHORT_5M = { "모멘텀 스캘프", "EMA 눌림목", "볼린저+RSI", "돌파 모멘텀", "슈퍼트렌드", "VWAP 회귀" };

    /**
     * v1.0.8 기본 실행 기법 — 실측 플러스 VWAP 회귀(골드·비트코인 기준 5분봉 +8.3%).
     * 모멘텀 스캘프는 목록 1번(선택)이며 스프레드 비용으로 실측 순손실이었다 — 화면에 경고를 띄운다.
     */
    public static final String DEFAULT_1M = "m1-vwap-reversion";
    public static final String DEFAULT_5M = "m5-vwap-reversion";

    /**
     * {tp, sl, arm, be, trail, minAtrSpread, stackStepAtr, stackSpreadMult, legRiskPct, maxCycleLossPct, maxHoldBars, cooldownBars,
     *  armSpreadMult(12), momentumThreshold(13)}
     * — 웹 풀과 동일한 값. v1.0.7: 고정 익절(tp)·빠른 확정(quick)을 모두 없애고(tp 0), 변동성 게이트를 1분봉 1.2 · 5분봉 2.0 으로 낮췄다.
     */
    public static double[] params(String id) {
        // v1.0.8 — 빠른 익절(arm 0.3/0.35 ATR · trail 0.14/0.18 ATR) · 재진입 쿨다운 0 · 추가 간격 스프레드×1.5
        if ("m1-momentum-scalp".equals(id)) return new double[]{0, 0.9, 0.3, 0, 0.14, 4.0, 0.7, 1.5, 0.25, 1.0, 20, 0, 1.3, 1.0};
        if ("m5-momentum-scalp".equals(id)) return new double[]{0, 1.1, 0.35, 0, 0.18, 3.0, 0.7, 1.5, 0.25, 1.0, 12, 0, 1.3, 1.0};
        if ("m1-vwap-reversion".equals(id)) return new double[]{0, 1.5, 0.7, 0, 0.45, 1.2, 0.5, 2, 0.25, 1.0, 45, 3};
        if ("m1-bb-rsi-reversal".equals(id)) return new double[]{0, 0.8, 0.3, 0, 0.25, 1.2, 1.4, 2, 0.25, 1.0, 45, 3};
        if ("m1-ema-pullback".equals(id)) return new double[]{0, 1.5, 0.3, 0, 0.25, 1.2, 1.4, 2, 0.25, 1.0, 60, 3};
        if ("m1-donchian-breakout".equals(id)) return new double[]{0, 1.0, 0.7, 0, 0.45, 1.2, 0.5, 2, 0.25, 1.0, 90, 4};
        if ("m1-supertrend-flip".equals(id)) return new double[]{0, 1.5, 0.5, 0, 0.3, 1.2, 0.9, 2, 0.25, 1.0, 120, 4};
        if ("m5-ema-pullback".equals(id)) return new double[]{0, 1.0, 0.7, 0, 0.45, 2.0, 0.5, 2, 0.25, 1.0, 24, 1};
        if ("m5-bb-rsi-reversal".equals(id)) return new double[]{0, 1.5, 0.5, 0, 0.3, 2.0, 0.5, 2, 0.25, 1.0, 24, 1};
        if ("m5-donchian-breakout".equals(id)) return new double[]{0, 1.5, 0.3, 0, 0.25, 2.0, 0.5, 2, 0.25, 1.0, 48, 1};
        if ("m5-supertrend-flip".equals(id)) return new double[]{0, 1.5, 0.3, 0, 0.25, 2.0, 1.4, 2, 0.25, 1.0, 48, 1};
        if ("m5-vwap-reversion".equals(id)) return new double[]{0, 1.5, 0.7, 0, 0.45, 2.0, 0.9, 2, 0.25, 1.0, 24, 1};
        return new double[]{0, 0.8, 0.3, 0, 0.25, 2.0, 1.4, 2, 0.25, 1.0, 45, 3};
    }

    public static boolean isKnown(String id) {
        for (String s : IDS_1M) if (s.equals(id)) return true;
        for (String s : IDS_5M) if (s.equals(id)) return true;
        return false;
    }

    public static String tfOf(String id) {
        return id != null && id.startsWith("m5-") ? "5m" : "1m";
    }

    public static String[] idsOf(String tf) {
        return "5m".equals(tf) ? IDS_5M : IDS_1M;
    }

    public static String defaultOf(String tf) {
        return "5m".equals(tf) ? DEFAULT_5M : DEFAULT_1M;
    }

    public static String shortName(String id) {
        for (int i = 0; i < IDS_1M.length; i++) if (IDS_1M[i].equals(id)) return SHORT_1M[i];
        for (int i = 0; i < IDS_5M.length; i++) if (IDS_5M[i].equals(id)) return SHORT_5M[i];
        return id;
    }

    // ── 지표 ────────────────────────────────────────────────────────────

    static double[] nanArr(int n) {
        double[] a = new double[n];
        for (int i = 0; i < n; i++) a[i] = Double.NaN;
        return a;
    }

    public static double[] ema(double[] v, int period) {
        int n = v.length;
        double[] out = nanArr(n);
        if (n < period || period <= 0) return out;
        double sum = 0;
        for (int i = 0; i < period; i++) sum += v[i];
        double prev = sum / period;
        out[period - 1] = prev;
        double k = 2.0 / (period + 1);
        for (int i = period; i < n; i++) {
            prev = v[i] * k + prev * (1 - k);
            out[i] = prev;
        }
        return out;
    }

    public static double[] rsi(double[] v, int period) {
        int n = v.length;
        double[] out = nanArr(n);
        if (n < period + 1) return out;
        double gain = 0, loss = 0;
        for (int i = 1; i <= period; i++) {
            double d = v[i] - v[i - 1];
            if (d > 0) gain += d; else loss -= d;
        }
        double ag = gain / period, al = loss / period;
        out[period] = al == 0 ? 100 : 100 - 100 / (1 + ag / al);
        for (int i = period + 1; i < n; i++) {
            double d = v[i] - v[i - 1];
            ag = (ag * (period - 1) + Math.max(d, 0)) / period;
            al = (al * (period - 1) + Math.max(-d, 0)) / period;
            out[i] = al == 0 ? 100 : 100 - 100 / (1 + ag / al);
        }
        return out;
    }

    public static double[] atr(double[] h, double[] l, double[] c, int period) {
        int n = c.length;
        double[] out = nanArr(n);
        if (n < period + 1) return out;
        double sum = 0;
        for (int i = 1; i <= period; i++) {
            double tr = Math.max(h[i] - l[i], Math.max(Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])));
            sum += tr;
        }
        double prev = sum / period;
        out[period] = prev;
        for (int i = period + 1; i < n; i++) {
            double tr = Math.max(h[i] - l[i], Math.max(Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])));
            prev = (prev * (period - 1) + tr) / period;
            out[i] = prev;
        }
        return out;
    }

    static double[][] bollinger(double[] c, int period, double mult) {
        int n = c.length;
        double[] mid = nanArr(n), up = nanArr(n), lo = nanArr(n);
        for (int i = period - 1; i < n; i++) {
            double sum = 0;
            for (int k = i - period + 1; k <= i; k++) sum += c[k];
            double mean = sum / period;
            double var = 0;
            for (int k = i - period + 1; k <= i; k++) var += (c[k] - mean) * (c[k] - mean);
            double sd = Math.sqrt(var / period);
            mid[i] = mean;
            up[i] = mean + mult * sd;
            lo[i] = mean - mult * sd;
        }
        return new double[][]{mid, up, lo};
    }

    static double[][] donchian(double[] h, double[] l, int period) {
        int n = h.length;
        double[] up = nanArr(n), lo = nanArr(n);
        for (int i = period; i < n; i++) {
            double hi = -Double.MAX_VALUE, low = Double.MAX_VALUE;
            for (int k = i - period; k < i; k++) {
                if (h[k] > hi) hi = h[k];
                if (l[k] < low) low = l[k];
            }
            up[i] = hi;
            lo[i] = low;
        }
        return new double[][]{up, lo};
    }

    static double[][] vwap(double[] h, double[] l, double[] c, double[] v, long[] t) {
        int n = c.length;
        double[] vw = nanArr(n), sd = nanArr(n);
        long day = Long.MIN_VALUE;
        double pv = 0, vv = 0, p2v = 0;
        for (int i = 0; i < n; i++) {
            long d = t[i] / 86400000L;
            if (d != day) {
                day = d;
                pv = 0;
                vv = 0;
                p2v = 0;
            }
            double typical = (h[i] + l[i] + c[i]) / 3;
            double vol = v[i] > 0 ? v[i] : 1;
            pv += typical * vol;
            vv += vol;
            p2v += typical * typical * vol;
            if (vv > 0) {
                double m = pv / vv;
                vw[i] = m;
                sd[i] = Math.sqrt(Math.max(p2v / vv - m * m, 0));
            }
        }
        return new double[][]{vw, sd};
    }

    static double[][] supertrend(double[] h, double[] l, double[] c, int period, double mult) {
        int n = c.length;
        double[] atr = atr(h, l, c, period);
        double[] dir = new double[n];
        double[] flip = new double[n];
        double prevUpper = Double.NaN, prevLower = Double.NaN;
        double prevDir = 1;
        for (int i = 0; i < n; i++) {
            if (Double.isNaN(atr[i])) {
                dir[i] = 0;
                continue;
            }
            double hl2 = (h[i] + l[i]) / 2;
            double basicUpper = hl2 + mult * atr[i];
            double basicLower = hl2 - mult * atr[i];
            double prevClose = i > 0 ? c[i - 1] : c[i];
            double finalUpper = Double.isNaN(prevUpper) ? basicUpper
                    : (basicUpper < prevUpper || prevClose > prevUpper ? basicUpper : prevUpper);
            double finalLower = Double.isNaN(prevLower) ? basicLower
                    : (basicLower > prevLower || prevClose < prevLower ? basicLower : prevLower);
            double d = prevDir;
            if (!Double.isNaN(prevUpper) && !Double.isNaN(prevLower)) {
                if (prevDir > 0 && c[i] < finalLower) d = -1;
                else if (prevDir < 0 && c[i] > finalUpper) d = 1;
            }
            dir[i] = d;
            flip[i] = i > 0 && d != prevDir ? d : 0;
            prevUpper = finalUpper;
            prevLower = finalLower;
            prevDir = d;
        }
        return new double[][]{dir, flip};
    }

    /** 한 타임프레임의 지표 묶음 — 그 분봉 캔들만 쓴다. */
    public static final class Series {
        public final int n;
        public final double[] o, c, h, l, v;
        public final long[] t;
        public final double[] ema9, ema20, ema21, ema50, ema200, rsi, rsi7, bbMid, bbUp, bbLo, atr, vwap, vwapSd, dcUp, dcLo, stDir, stFlip;

        public Series(double[] o, double[] c, double[] h, double[] l, double[] v, long[] t) {
            this.o = o;
            this.c = c;
            this.h = h;
            this.l = l;
            this.v = v;
            this.t = t;
            this.n = c.length;
            ema9 = ema(c, 9);
            ema20 = ema(c, 20);
            ema21 = ema(c, 21);
            ema50 = ema(c, 50);
            ema200 = ema(c, 200);
            rsi = rsi(c, 14);
            rsi7 = rsi(c, 7);
            double[][] bb = bollinger(c, 20, 2);
            bbMid = bb[0];
            bbUp = bb[1];
            bbLo = bb[2];
            atr = atr(h, l, c, 14);
            double[][] vw = vwap(h, l, c, v, t);
            vwap = vw[0];
            vwapSd = vw[1];
            double[][] dc = donchian(h, l, 20);
            dcUp = dc[0];
            dcLo = dc[1];
            double[][] st = supertrend(h, l, c, 10, 3);
            stDir = st[0];
            stFlip = st[1];
        }

        public boolean valid(int i) {
            return i >= 1 && i < n && !Double.isNaN(atr[i]) && atr[i] > 0;
        }
    }

    // ── 신호 (그 분봉만 본다) ──────────────────────────────────────────

    public static String trend(Series s, int i) {
        if (i < 0 || i >= s.n) return "flat";
        double e9 = s.ema9[i], e21 = s.ema21[i];
        if (Double.isNaN(e9) || Double.isNaN(e21)) return "flat";
        if (e9 > e21 * 1.00002) return "up";
        if (e9 < e21 * 0.99998) return "down";
        return "flat";
    }

    /**
     * 실시간 단기 모멘텀 판정 (v1.0.8) — 웹 momentumState 와 같은 규칙.
     * 반환: {방향(1/0/−1), 점수, EMA 기울기, 3봉 종가 변화, 5봉 모멘텀} 모두 ATR 배수.
     */
    public static double[] momentum(Series s, int i) {
        return momentum(s, i, 0.08);
    }

    public static double[] momentum(Series s, int i, double threshold) {
        if (i < 6 || i >= s.n) return new double[]{0, 0, 0, 0, 0};
        double atr = s.atr[i];
        double close = s.c[i];
        if (!(atr > 0) || Double.isNaN(close)) return new double[]{0, 0, 0, 0, 0};
        double e9 = s.ema9[i], e9p = s.ema9[i - 3];
        double slope = (!Double.isNaN(e9) && !Double.isNaN(e9p)) ? (e9 - e9p) / atr : 0;
        double change = (close - s.c[i - 3]) / atr;
        double mom5 = (close - s.c[i - 5]) / atr;
        double fastRsi = s.rsi7[i];
        double body = close - s.o[i];
        boolean flat = Math.abs(slope) < 1e-9 && Math.abs(change) < 1e-9 && Math.abs(mom5) < 1e-9;
        double score = 0;
        score += clamp(slope * 3, -0.6, 0.6);
        score += clamp(change * 2, -0.5, 0.5);
        score += clamp(mom5, -0.4, 0.4);
        if (!Double.isNaN(fastRsi) && !flat) score += clamp((fastRsi - 50) / 50, -1, 1) * 0.4;
        score += body > 0 ? 0.15 : body < 0 ? -0.15 : 0;
        double side = score >= threshold ? 1 : score <= -threshold ? -1 : 0;
        return new double[]{side, score, slope, change, mom5};
    }

    /** 보유 방향과 반대로 모멘텀이 돌아섰는가 */
    public static boolean reversed(Series s, int i, boolean longSide) {
        double side = momentum(s, i)[0];
        if (side == 0) return false;
        return longSide ? side < 0 : side > 0;
    }

    public static double clamp(double v, double lo, double hi) {
        if (Double.isNaN(v)) return 0;
        return Math.min(hi, Math.max(lo, v));
    }

    /** 1 = 매수, -1 = 매도, 0 = 신호 없음. i 는 마감된 봉 인덱스. */
    public static int signal(String id, Series s, int i) {
        if (i < 1 || i >= s.n) return 0;
        double atr = s.atr[i];
        if (Double.isNaN(atr) || atr <= 0) return 0;
        double close = s.c[i], open = s.o[i], prevClose = s.c[i - 1];
        if (Double.isNaN(close) || Double.isNaN(prevClose)) return 0;
        String family = id.startsWith("m1-") || id.startsWith("m5-") ? id.substring(3) : id;
        // v1.0.8 — 실시간 단기 모멘텀 스캘핑: 다른 필터 없이 지금 겁힌 방향으로 바로 진입
        if ("momentum-scalp".equals(family)) {
            double[] prm = params(id);
            double thr = prm.length > 13 && prm[13] > 0 ? prm[13] : 0.08;
            return (int) momentum(s, i, thr)[0];
        }
        double e200 = s.ema200[i];
        boolean above200 = Double.isNaN(e200) || close > e200;
        boolean below200 = Double.isNaN(e200) || close < e200;

        if ("ema-pullback".equals(family)) {
            double e9 = s.ema9[i], e20 = s.ema20[i], e20p = s.ema20[i - 1], e21 = s.ema21[i], e50 = s.ema50[i];
            if (Double.isNaN(e20) || Double.isNaN(e20p) || Double.isNaN(e50)) return 0;
            boolean upTrend = !Double.isNaN(e9) && !Double.isNaN(e21) && e9 > e21 && e20 > e50;
            boolean downTrend = !Double.isNaN(e9) && !Double.isNaN(e21) && e9 < e21 && e20 < e50;
            boolean touchLong = s.l[i - 1] <= e20p && prevClose < e20p;
            boolean turnLong = close > e20 && close > open && close > prevClose;
            if (upTrend && above200 && touchLong && turnLong && s.rsi[i] > 33 && s.rsi[i] < 66) return 1;
            boolean touchShort = s.h[i - 1] >= e20p && prevClose > e20p;
            boolean turnShort = close < e20 && close < open && close < prevClose;
            if (downTrend && below200 && touchShort && turnShort && s.rsi[i] > 34 && s.rsi[i] < 67) return -1;
            return 0;
        }
        if ("bb-rsi-reversal".equals(family)) {
            if (Double.isNaN(s.bbUp[i]) || Double.isNaN(s.bbLo[i])) return 0;
            boolean lng = s.c[i - 1] < s.bbLo[i - 1] && close > s.bbLo[i] && close > open
                    && s.rsi[i - 1] < 32 && s.rsi[i] > s.rsi[i - 1];
            if (lng) return 1;
            boolean sht = s.c[i - 1] > s.bbUp[i - 1] && close < s.bbUp[i] && close < open
                    && s.rsi[i - 1] > 68 && s.rsi[i] < s.rsi[i - 1];
            if (sht) return -1;
            return 0;
        }
        if ("donchian-breakout".equals(family)) {
            double e20 = s.ema20[i], e50 = s.ema50[i];
            if (Double.isNaN(s.dcUp[i]) || Double.isNaN(s.dcLo[i]) || Double.isNaN(e20) || Double.isNaN(e50)) return 0;
            boolean lng = above200 && close > s.dcUp[i] && close > open && e20 > e50 && s.rsi[i] > 52;
            if (lng) return 1;
            boolean sht = below200 && close < s.dcLo[i] && close < open && e20 < e50 && s.rsi[i] < 48;
            if (sht) return -1;
            return 0;
        }
        if ("vwap-reversion".equals(family)) {
            double vw = s.vwap[i], sd = s.vwapSd[i];
            if (Double.isNaN(vw) || Double.isNaN(sd) || sd <= 0) return 0;
            double below = (vw - close) / sd;
            double above = (close - vw) / sd;
            if (below >= 1.5 && s.rsi[i] < 40 && close > open) return 1;
            if (above >= 1.5 && s.rsi[i] > 60 && close < open) return -1;
            return 0;
        }
        // supertrend-flip
        double e50 = s.ema50[i];
        if (Double.isNaN(e50)) return 0;
        if (s.stFlip[i] == 1 && close > e50 && above200) return 1;
        if (s.stFlip[i] == -1 && close < e50 && below200) return -1;
        return 0;
    }

    // ── 실시간 백테스트 점수 (다수 진입 + 빠른 청산) ────────────────────

    public static final class Score {
        public final String id;
        public final int trades;
        public final double winRate;
        public final double profitFactor;
        public final double netPct;
        public final double score;

        Score(String id, int trades, double winRate, double pf, double netPct, double score) {
            this.id = id;
            this.trades = trades;
            this.winRate = winRate;
            this.profitFactor = pf;
            this.netPct = netPct;
            this.score = score;
        }
    }

    public static double scoreOf(double winRate, double pf, double netPct, int trades) {
        double p = Math.min(Math.max(pf, 0), 3);
        double r = Math.min(Math.max(netPct, -30), 30);
        double raw = winRate * 100 * 0.55 + p * 25 * 0.35 + r * 0.6;
        double penalty = trades < 10 ? (10 - trades) * 3 : 0;
        return Math.round((raw - penalty) * 100.0) / 100.0;
    }

    /**
     * 최근 캔들로 한 기법을 다시 돌려 점수를 낸다 — 웹 simulateCycle 과 같은 규칙.
     * 여러 다리를 쌓고 합산 수익이 빠른 목표/추적선에 닿으면 전량 청산한다. 수익률은 가격 대비 %로 정규화.
     */
    public static Score score(String id, Series s, double spread, double contract) {
        double[] p = params(id);
        // v1.0.7 파라미터 순서: {tp, sl, arm, be, trail, gate, step, spreadMult, legRisk, maxLoss, maxHold, cooldown}
        double tp = p[0], sl = p[1], arm = p[2], trail = p[4], gate = p[5], step = p[6], spreadMult = p[7];
        double legRisk = p[8], maxLoss = p[9], maxHold = p[10], cooldown = p[11];
        int trades = 0, wins = 0;
        double gw = 0, gl = 0, net = 0;
        int i = 60;
        int n = s.n;
        while (i < n - 2) {
            int side = signal(id, s, i);
            double atr = s.atr[i];
            if (side == 0 || atr <= 0 || (spread > 0 && atr < spread * gate)) {
                i++;
                continue;
            }
            double entry = s.o[i + 1];
            if (entry <= 0) {
                i++;
                continue;
            }
            double basis = atr;
            double slDist = Math.max(sl * basis, spread * 2);
            double tpDist = tp > 0 ? Math.max(tp * basis, spread * 2.5) : 0;
            int legs = 1;
            double baseLot = Math.max(0.01, Math.min(legRisk * 100, 1) / 10.0);
            double totalLot = baseLot;
            double avg = entry;
            double lastEntry = entry;
            double peakPnl = 0;
            double stepDist = Math.max(step * basis, spread * spreadMult);
            int startIdx = i + 1;
            int j = i + 1;
            double exit = Double.NaN;
            String reason = "";
            double unit = contract * totalLot;
            for (; j < n; j++) {
                double c = s.c[j], h = s.h[j], l = s.l[j];
                double tpPrice = side > 0 ? avg + tpDist : avg - tpDist;
                double slPrice = side > 0 ? avg - slDist : avg + slDist;
                boolean hitSl = side > 0 ? l <= slPrice : h >= slPrice;
                boolean hitTp = tpDist > 0 && (side > 0 ? h >= tpPrice : l <= tpPrice);
                double pnlClose = ((side > 0 ? c - avg : avg - c) - spread) * unit;
                double fav = side > 0 ? h : l;
                double pnlPeak = Math.max(peakPnl, ((side > 0 ? fav - avg : avg - fav) - spread) * unit);
                if (hitSl) {
                    exit = slPrice;
                    reason = "SL";
                    break;
                }
                if (hitTp) {
                    exit = tpPrice;
                    reason = "TP";
                    break;
                }
                if (pnlClose <= -maxLoss) {
                    exit = c;
                    reason = "SL";
                    break;
                }
                if (pnlPeak >= arm * basis * unit && pnlClose <= pnlPeak - trail * basis * unit) {
                    exit = c;
                    reason = "TRAIL";
                    break;
                }
                if (j - startIdx >= maxHold) {
                    exit = c;
                    reason = "TIME";
                    break;
                }
                peakPnl = pnlPeak;
                if (Math.abs(c - lastEntry) >= stepDist - 1e-9) {
                    legs++;
                    avg = (avg * (legs - 1) + c) / legs;
                    totalLot = baseLot * legs;
                    lastEntry = c;
                    unit = contract * totalLot;
                }
            }
            if (Double.isNaN(exit)) break;
            double gross = side > 0 ? exit - avg : avg - exit;
            double pnl = ((gross - spread) / avg) * 100 * totalLot;
            trades++;
            net += pnl;
            if (pnl > 0) {
                wins++;
                gw += pnl;
            } else {
                gl += -pnl;
            }
            i = Math.max(j, i + 1) + (int) cooldown;
            if (reason.isEmpty()) continue;
        }
        double winRate = trades > 0 ? (double) wins / trades : 0;
        double pf = gl > 0 ? gw / gl : (gw > 0 ? 99 : 0);
        return new Score(id, trades, winRate, Math.round(pf * 100.0) / 100.0, Math.round(net * 1000.0) / 1000.0,
                scoreOf(winRate, pf, net, trades));
    }

    /** 현재 기법보다 충분히 높은 점수의 대기 기법 (같은 분봉 풀 안에서만) */
    public static Score pick(Score[] scores, String activeId) {
        Score active = null;
        Score best = null;
        String tf = tfOf(activeId);
        for (Score s : scores) {
            if (s == null) continue;
            if (!tf.equals(tfOf(s.id))) continue;
            if (s.id.equals(activeId)) active = s;
            else if (s.trades >= 5 && (best == null || s.score > best.score)) best = s;
        }
        if (best == null) return null;
        double activeScore = active != null ? active.score : -1e9;
        return best.score >= activeScore + 3 ? best : null;
    }

    /** 최근 성적 판정 — 최근 8건 승률 50% 미만 · 3연패 · 손익비 0.85 미만 */
    public static String judge(int trades, double winRate, double pf, int streak) {
        if (trades < 5) return null;
        if (streak >= 3) return streak + "연패 (최근 " + trades + "건 승률 " + Math.round(winRate * 100) + "%)";
        if (winRate < 0.5) return "최근 " + trades + "건 승률 " + Math.round(winRate * 100) + "% (기준 50%)";
        if (pf > 0 && pf < 0.85) return "손익비 " + Math.round(pf * 100) / 100.0 + " 급락";
        return null;
    }
}
