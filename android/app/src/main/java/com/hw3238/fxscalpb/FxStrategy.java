package com.hw3238.fxscalpb;

/**
 * v1.0.5 기법 풀 (1분봉 진입 + 5분봉 방향) — 웹(src/lib/strategies.ts)과 같은 규칙의 Java 구현.
 * 백그라운드 서비스가 화면이 꺼져 있어도 같은 신호·익절/손절·자동 교체를 수행한다.
 */
public final class FxStrategy {
    private FxStrategy() {}

    public static final String[] IDS = {
            "mtf-ema-pullback", "bb-rsi-reversal", "momentum-breakout", "vwap-reversion", "supertrend-scout"
    };
    public static final String[] NAMES = {
            "1m/5m MTF EMA 눌림목", "볼린저(20,2)+RSI 반전", "1m Donchian 돌파 모멘텀", "1m VWAP 이격 회귀", "1m 슈퍼트렌드 전환"
    };

    public static final String DEFAULT_ID = "bb-rsi-reversal";

    /** {tp, sl, arm, be, trail, minAtrSpread} — ATR 배수 */
    public static double[] params(String id) {
        if ("mtf-ema-pullback".equals(id)) return new double[]{3.2, 1.8, 0.5, 0.4, 0.5, 5};
        if ("momentum-breakout".equals(id)) return new double[]{3.2, 1.8, 0.6, 0.6, 0.5, 5};
        if ("vwap-reversion".equals(id)) return new double[]{3.2, 1.8, 0.4, 0.4, 0.5, 4};
        if ("supertrend-scout".equals(id)) return new double[]{3.2, 1.8, 0.5, 0.6, 0.5, 5};
        return new double[]{3.2, 1.8, 0.45, 0.4, 0.5, 5}; // bb-rsi-reversal
    }

    public static boolean isKnown(String id) {
        for (String s : IDS) if (s.equals(id)) return true;
        return false;
    }

    public static String shortName(String id) {
        for (int i = 0; i < IDS.length; i++) if (IDS[i].equals(id)) return NAMES[i];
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

    /** 1분봉·5분봉 지표를 한 번에 계산한다. */
    public static final class Series {
        public final int n;
        public final double[] o1, c1, h1, l1, v1;
        public final long[] t1;
        public final double[] ema20, ema50, rsi1, bbMid, bbUp, bbLo, atr1, vwap, vwapSd, dcUp, dcLo, stDir, stFlip;
        public final int m5n;
        public final double[] c5, ema9, ema21, ema50_5, atr5, dcUp5, dcLo5;
        public final int[] m5At;

        public Series(double[] o1, double[] c1, double[] h1, double[] l1, double[] v1, long[] t1,
                      double[] c5, double[] h5, double[] l5, long[] t5) {
            this.n = c1.length;
            this.o1 = o1;
            this.c1 = c1;
            this.h1 = h1;
            this.l1 = l1;
            this.v1 = v1;
            this.t1 = t1;
            ema20 = ema(c1, 20);
            ema50 = ema(c1, 50);
            rsi1 = rsi(c1, 14);
            double[][] bb = bollinger(c1, 20, 2);
            bbMid = bb[0];
            bbUp = bb[1];
            bbLo = bb[2];
            atr1 = atr(h1, l1, c1, 14);
            double[][] vw = vwap(h1, l1, c1, v1, t1);
            vwap = vw[0];
            vwapSd = vw[1];
            double[][] dc = donchian(h1, l1, 20);
            dcUp = dc[0];
            dcLo = dc[1];
            double[][] st = supertrend(h1, l1, c1, 10, 3);
            stDir = st[0];
            stFlip = st[1];

            this.c5 = c5;
            this.m5n = c5.length;
            ema9 = ema(c5, 9);
            ema21 = ema(c5, 21);
            ema50_5 = ema(c5, 50);
            atr5 = atr(h5, l5, c5, 14);
            double[][] dc5 = donchian(h5, l5, 20);
            dcUp5 = dc5[0];
            dcLo5 = dc5[1];

            m5At = new int[n];
            // 5분봉 마감 = 봉 시작 + 5분. 1분봉 시각(ms)과 비교해 "완전히 마감된" 5분봉만 쓴다.
            int j = 0;
            for (int i = 0; i < n; i++) {
                while (j < m5n && j < t5.length && t5[j] + 300000L <= t1[i]) j++;
                m5At[i] = j - 1;
            }
        }
    }

    // ── 신호 ────────────────────────────────────────────────────────────

    public static String m5Trend(Series s, int i) {
        int j = i >= 0 && i < s.m5At.length ? s.m5At[i] : -1;
        if (j < 0 || j >= s.m5n) return "flat";
        double e9 = s.ema9[j], e21 = s.ema21[j];
        if (Double.isNaN(e9) || Double.isNaN(e21)) return "flat";
        if (e9 > e21 * 1.00002) return "up";
        if (e9 < e21 * 0.99998) return "down";
        return "flat";
    }

    /** 1 = 매수, -1 = 매도, 0 = 신호 없음. i 는 마감된 1분봉 인덱스. */
    public static int signal(String id, Series s, int i) {
        if (i < 1 || i >= s.n) return 0;
        double atr = s.atr1[i];
        if (Double.isNaN(atr) || atr <= 0) return 0;
        double close = s.c1[i], open = s.o1[i], prevClose = s.c1[i - 1];
        if (Double.isNaN(close) || Double.isNaN(prevClose)) return 0;
        int j = s.m5At[i];
        String trend = m5Trend(s, i);
        double m5atr = j >= 0 ? s.atr5[j] : Double.NaN;
        double m5gap = j >= 0 ? Math.abs(s.ema9[j] - s.ema21[j]) : Double.NaN;
        boolean range = !Double.isNaN(m5atr) && m5atr > 0 && !Double.isNaN(m5gap) && m5gap < m5atr * 1.2;

        if ("mtf-ema-pullback".equals(id)) {
            double e20 = s.ema20[i], e20p = s.ema20[i - 1];
            if (Double.isNaN(e20) || Double.isNaN(e20p)) return 0;
            boolean strong = !Double.isNaN(m5gap) && !Double.isNaN(m5atr) && m5gap > m5atr * 0.12;
            boolean touchLong = s.l1[i - 1] <= e20p && s.c1[i - 1] < e20p;
            boolean turnLong = close > e20 && close > open && close > prevClose;
            if ("up".equals(trend) && strong && touchLong && turnLong && s.rsi1[i] > 32 && s.rsi1[i] < 60) return 1;
            boolean touchShort = s.h1[i - 1] >= e20p && s.c1[i - 1] > e20p;
            boolean turnShort = close < e20 && close < open && close < prevClose;
            if ("down".equals(trend) && strong && touchShort && turnShort && s.rsi1[i] > 40 && s.rsi1[i] < 68) return -1;
            return 0;
        }
        if ("bb-rsi-reversal".equals(id)) {
            if (Double.isNaN(s.bbUp[i]) || Double.isNaN(s.bbLo[i]) || !range) return 0;
            boolean lng = s.c1[i - 1] < s.bbLo[i - 1] && close > s.bbLo[i] && close > open
                    && s.rsi1[i - 1] < 32 && s.rsi1[i] > s.rsi1[i - 1];
            if (lng) return 1;
            boolean sht = s.c1[i - 1] > s.bbUp[i - 1] && close < s.bbUp[i] && close < open
                    && s.rsi1[i - 1] > 68 && s.rsi1[i] < s.rsi1[i - 1];
            if (sht) return -1;
            return 0;
        }
        if ("momentum-breakout".equals(id)) {
            if (Double.isNaN(s.dcUp[i]) || Double.isNaN(s.dcLo[i])) return 0;
            double hi5 = j >= 0 ? s.dcUp5[j] : Double.NaN;
            double lo5 = j >= 0 ? s.dcLo5[j] : Double.NaN;
            double c5 = j >= 0 ? s.c5[j] : Double.NaN;
            boolean lng = "up".equals(trend) && close > s.dcUp[i] && close > open
                    && !Double.isNaN(s.ema50[i]) && close > s.ema50[i] && !Double.isNaN(hi5) && c5 > hi5;
            if (lng) return 1;
            boolean sht = "down".equals(trend) && close < s.dcLo[i] && close < open
                    && !Double.isNaN(s.ema50[i]) && close < s.ema50[i] && !Double.isNaN(lo5) && c5 < lo5;
            if (sht) return -1;
            return 0;
        }
        if ("vwap-reversion".equals(id)) {
            double vw = s.vwap[i], sd = s.vwapSd[i];
            if (Double.isNaN(vw) || Double.isNaN(sd) || sd <= 0) return 0;
            double below = (vw - close) / sd;
            double above = (close - vw) / sd;
            if (below >= 2 && s.rsi1[i] < 40 && !"down".equals(trend)) return 1;
            if (above >= 2 && s.rsi1[i] > 60 && !"up".equals(trend)) return -1;
            return 0;
        }
        // supertrend-scout
        if (s.stFlip[i] == 1 && "up".equals(trend)) return 1;
        if (s.stFlip[i] == -1 && "down".equals(trend)) return -1;
        return 0;
    }

    // ── 실시간 백테스트 점수 ────────────────────────────────────────────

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

    /** 최근 캔들로 한 기법을 다시 돌려 점수를 낸다(웹 evaluatePool 과 같은 규칙, 손절/익절·본전·추적 포함). */
    public static Score score(String id, Series s, double spread, double contract) {
        double[] p = params(id);
        double tp = p[0], sl = p[1], arm = p[2], be = p[3], trail = p[4], minAtrSpread = p[5];
        int trades = 0, wins = 0;
        double gw = 0, gl = 0, net = 0;
        int i = 60;
        int n = s.n;
        while (i < n - 2) {
            int side = signal(id, s, i);
            double atr = s.atr1[i];
            if (side == 0 || Double.isNaN(atr) || atr <= 0 || (spread > 0 && atr < spread * minAtrSpread)) {
                i++;
                continue;
            }
            double entry = s.o1[i + 1];
            if (entry <= 0) {
                i++;
                continue;
            }
            double slDist = Math.max(sl * atr, spread * 2);
            double tpDist = Math.max(tp * atr, spread * 2.5);
            double stop = side > 0 ? entry - slDist : entry + slDist;
            double target = side > 0 ? entry + tpDist : entry - tpDist;
            double best = entry;
            boolean beOn = false, trailOn = false;
            int j = i + 1;
            double exit = Double.NaN;
            for (; j < n; j++) {
                double c = s.c1[j], h = s.h1[j], l = s.l1[j];
                boolean hitSl = side > 0 ? l <= stop : h >= stop;
                boolean hitTp = side > 0 ? h >= target : l <= target;
                if (hitSl) {
                    exit = stop;
                    break;
                }
                if (hitTp) {
                    exit = target;
                    break;
                }
                if (j - (i + 1) >= 120) {
                    exit = c;
                    break;
                }
                double fav = side > 0 ? h - entry : entry - l;
                if (be > 0 && !beOn && fav >= be * atr) {
                    double b = side > 0 ? entry + spread : entry - spread;
                    stop = side > 0 ? Math.max(stop, b) : Math.min(stop, b);
                    beOn = true;
                }
                if (trail > 0 && fav >= arm * atr) {
                    trailOn = true;
                    best = side > 0 ? Math.max(best, h) : Math.min(best, l);
                    double tr = side > 0 ? best - trail * atr : best + trail * atr;
                    stop = side > 0 ? Math.max(stop, tr) : Math.min(stop, tr);
                }
            }
            if (Double.isNaN(exit)) break;
            double gross = side > 0 ? exit - entry : entry - exit;
            // 가격 대비 수익률(%)로 정규화 — 종목·계약 단위가 달라도 같은 자로 비교한다.
            double pnl = ((gross - spread) / entry) * 100;
            trades++;
            net += pnl;
            if (pnl > 0) {
                wins++;
                gw += pnl;
            } else {
                gl += -pnl;
            }
            i = Math.max(j, i + 1) + 5;
        }
        double winRate = trades > 0 ? (double) wins / trades : 0;
        double pf = gl > 0 ? gw / gl : (gw > 0 ? 99 : 0);
        double netPct = net; // 0.01랏 고정 · 상대값
        return new Score(id, trades, winRate, Math.round(pf * 100.0) / 100.0, Math.round(netPct * 1000.0) / 1000.0,
                scoreOf(winRate, pf, netPct, trades));
    }

    /** 현재 기법보다 충분히 높은 점수의 대기 기법 (없으면 null) */
    public static Score pick(Score[] scores, String activeId) {
        Score active = null;
        Score best = null;
        for (Score s : scores) {
            if (s == null) continue;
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
