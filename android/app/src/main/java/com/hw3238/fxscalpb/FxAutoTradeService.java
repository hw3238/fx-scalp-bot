package com.hw3238.fxscalpb;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 화면이 꺼져 있어도 8초마다 MetaApi를 폴링해
 * 5분봉 방향 + 1분봉 트리거가 맞을 때만 진입하고, 기법별 익절·손절·본전·추적 손절로 청산한다.
 * 실행 중 기법의 최근 승률이 기준 아래로 떨어지면 최근 캔들 점수가 가장 높은 기법으로 자동 교체한다(v1.0.5).
 */
public class FxAutoTradeService extends Service {
    public static final String PREFS = "fxs_native";
    public static final String KEY_TOKEN = "token";
    public static final String KEY_ACCOUNT = "accountId";
    public static final String KEY_REGION = "region";
    public static final String KEY_SYMBOLS = "symbols";
    public static final String KEY_RUNNING = "running";
    /** 종목별 최고 합산 수익(트레일링 기준) 저장 접두어 */
    private static final String KEY_PEAK = "peak_";
    /** 실행 중 매매기법 */
    static final String KEY_STRATEGY = "strategy";
    /** 종목별 진입 기법 */
    private static final String KEY_SYM_STRATEGY = "symstrategy_";
    /** 최근 청산 결과(JSON) · 연속 손실 · 마지막 교체 시각 */
    private static final String KEY_OUTCOMES = "outcomes";
    private static final String KEY_LAST_SWITCH = "lastSwitch";
    private static final String KEY_SWITCH_LOG = "switchLog";

    private static final String CHANNEL_ID = "fxscalp_auto";
    private static final int NOTI_ID = 4101;
    private static final long INTERVAL_MS = 8000L;
    private static final long SWITCH_COOLDOWN_MS = 10 * 60 * 1000L;
    private static final int MAX_OUTCOMES = 60;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private boolean loop = false;
    private String lastLine = "감시 준비";

    private static final Map<String, Double> CONTRACT = new HashMap<>();
    private static final Map<String, Double> SPREAD = new HashMap<>();
    private static final Map<String, Integer> DIGITS = new HashMap<>();
    static {
        // FxPro-MT5(515860831) 실계좌의 실제 심볼명·계약 단위·실측 왕복 스프레드
        CONTRACT.put("GOLD", 100.0);
        CONTRACT.put("GOLD365", 100.0);
        CONTRACT.put("BITCOIN", 1.0);
        CONTRACT.put("EURUSD", 100000.0);
        CONTRACT.put("XAUUSD", 100.0);
        CONTRACT.put("BTCUSD", 1.0);
        SPREAD.put("GOLD", 0.34);
        SPREAD.put("GOLD365", 0.45);
        SPREAD.put("BITCOIN", 15.0);
        SPREAD.put("EURUSD", 0.00007);
        SPREAD.put("XAUUSD", 0.34);
        SPREAD.put("BTCUSD", 15.0);
        DIGITS.put("GOLD", 2);
        DIGITS.put("GOLD365", 2);
        DIGITS.put("BITCOIN", 2);
        DIGITS.put("EURUSD", 5);
        DIGITS.put("XAUUSD", 2);
        DIGITS.put("BTCUSD", 1);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(NOTI_ID, buildNotification("자동매매 감시 중", "8초마다 1분봉·5분봉을 확인합니다"));
        if (!loop) {
            loop = true;
            handler.post(tick);
        }
        return START_STICKY;
    }

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            pool.execute(() -> {
                try {
                    runOnce();
                } catch (Exception e) {
                    lastLine = "오류: " + e.getMessage();
                } finally {
                    updateNotification();
                    if (loop) handler.postDelayed(tick, INTERVAL_MS);
                }
            });
        }
    };

    private static double[] parse(double[] target, JSONArray rows, String field, double fallback) {
        int n = Math.min(target.length, rows.length());
        for (int i = 0; i < n; i++) {
            JSONObject c = rows.optJSONObject(i);
            target[i] = c == null ? fallback : c.optDouble(field, fallback);
        }
        return target;
    }

    private static long[] times(JSONArray rows) {
        long[] t = new long[rows.length()];
        for (int i = 0; i < rows.length(); i++) {
            JSONObject c = rows.optJSONObject(i);
            t[i] = c == null ? 0 : parseTime(c.optString("time", ""));
        }
        return t;
    }

    /** ISO8601 → epoch ms (minSdk 22 에서도 동작하도록 SimpleDateFormat 사용) */
    private static long parseTime(String iso) {
        if (iso == null || iso.isEmpty()) return 0;
        String[] patterns = {"yyyy-MM-dd'T'HH:mm:ss.SSSXXX", "yyyy-MM-dd'T'HH:mm:ssXXX", "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", "yyyy-MM-dd'T'HH:mm:ss'Z'"};
        for (String pattern : patterns) {
            try {
                java.text.SimpleDateFormat f = new java.text.SimpleDateFormat(pattern, java.util.Locale.US);
                f.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
                java.util.Date d = f.parse(iso);
                if (d != null) return d.getTime();
            } catch (Exception ignore) {
                /* 다음 형식 시도 */
            }
        }
        return 0;
    }

    private static FxStrategy.Series buildSeries(JSONArray m1, JSONArray m5) {
        int n1 = m1.length();
        int n5 = m5.length();
        if (n1 < 60 || n5 < 30) return null;
        double[] o = new double[n1], c = new double[n1], h = new double[n1], l = new double[n1], v = new double[n1];
        parse(o, m1, "open", 0);
        parse(c, m1, "close", 0);
        parse(h, m1, "high", 0);
        parse(l, m1, "low", 0);
        parse(v, m1, "tickVolume", 1);
        double[] c5 = new double[n5], h5 = new double[n5], l5 = new double[n5];
        parse(c5, m5, "close", 0);
        parse(h5, m5, "high", 0);
        parse(l5, m5, "low", 0);
        return new FxStrategy.Series(o, c, h, l, v, times(m1), c5, h5, l5, times(m5));
    }

    private void runOnce() throws Exception {
        SharedPreferences sp = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String token = sp.getString(KEY_TOKEN, "");
        String accountId = sp.getString(KEY_ACCOUNT, "");
        String region = sp.getString(KEY_REGION, "london");
        String symbolsCsv = sp.getString(KEY_SYMBOLS, "GOLD,BITCOIN");
        if (token.isEmpty() || accountId.isEmpty()) {
            lastLine = "토큰 또는 계좌 ID가 없습니다";
            return;
        }
        Set<String> enabled = new HashSet<>();
        for (String s : symbolsCsv.split(",")) {
            if (!s.trim().isEmpty()) enabled.add(s.trim());
        }
        String active = sp.getString(KEY_STRATEGY, FxStrategy.DEFAULT_ID);
        if (!FxStrategy.isKnown(active)) active = FxStrategy.DEFAULT_ID;

        FxApi api = new FxApi(token, accountId, region);
        JSONObject acc = api.accountInformation();
        double equity = acc.optDouble("equity", 10000);
        double freeMargin = acc.optDouble("freeMargin", equity);
        double leverage = acc.optDouble("leverage", 100);

        JSONArray positions = api.positions();
        Map<String, Double> pnl = new HashMap<>();
        Map<String, Double> volume = new HashMap<>();
        Map<String, Integer> legs = new HashMap<>();
        Map<String, Double> lastOpen = new HashMap<>();
        Map<String, String> lastTime = new HashMap<>();
        Map<String, Boolean> isBuy = new HashMap<>();

        for (int i = 0; i < positions.length(); i++) {
            JSONObject p = positions.getJSONObject(i);
            String symbol = p.optString("symbol", "");
            if (!enabled.contains(symbol)) continue;
            double v = p.optDouble("volume", 0);
            pnl.put(symbol, pnl.getOrDefault(symbol, 0.0) + p.optDouble("unrealizedProfit", 0));
            volume.put(symbol, volume.getOrDefault(symbol, 0.0) + v);
            legs.put(symbol, legs.getOrDefault(symbol, 0) + 1);
            String t = p.optString("time", "");
            if (t.compareTo(lastTime.getOrDefault(symbol, "")) >= 0) {
                lastTime.put(symbol, t);
                lastOpen.put(symbol, p.optDouble("openPrice", 0));
            }
            isBuy.put(symbol, "POSITION_TYPE_BUY".equals(p.optString("type", "")));
        }

        // 1분봉(진입 타점) + 5분봉(방향·변동성)을 모두 받아 지표를 만든다.
        Map<String, FxStrategy.Series> series = new HashMap<>();
        for (String symbol : enabled) {
            try {
                JSONArray m1 = api.candles(symbol, "1m", 240);
                JSONArray m5 = api.candles(symbol, "5m", 120);
                FxStrategy.Series s = buildSeries(m1, m5);
                if (s != null) series.put(symbol, s);
            } catch (Exception e) {
                lastLine = symbol + " 시세 조회 실패: " + e.getMessage();
            }
        }

        boolean closedSomething = false;
        for (String symbol : enabled) {
            FxStrategy.Series s = series.get(symbol);
            if (s == null) continue;
            double contract = CONTRACT.getOrDefault(symbol, 1.0);
            double spread = SPREAD.getOrDefault(symbol, 0.0);
            int idx = s.n - 2;
            double atr = idx >= 0 ? s.atr1[idx] : 0;
            String symStrategy = sp.getString(KEY_SYM_STRATEGY + symbol, active);
            if (!FxStrategy.isKnown(symStrategy)) symStrategy = active;
            double[] prm = FxStrategy.params(symStrategy);

            if (legs.containsKey(symbol)) {
                double totalVolume = volume.getOrDefault(symbol, 0.0);
                double unit = contract * totalVolume;
                double currentPnl = pnl.getOrDefault(symbol, 0.0);
                double atrUsd = atr > 0 ? unit * atr : 0;
                double tpUsd = atrUsd * prm[0];
                double slUsd = Math.max(atrUsd * prm[1], 0.01);
                double beUsd = atrUsd * prm[3];
                double armUsd = atrUsd * prm[2];
                double trailUsd = atrUsd * prm[4];
                double storedPeak = sp.getFloat(KEY_PEAK + symbol, 0f);
                double peak = Math.max(currentPnl, storedPeak);
                if (peak > storedPeak) sp.edit().putFloat(KEY_PEAK + symbol, (float) peak).apply();
                boolean beOn = beUsd > 0 && peak >= beUsd;
                boolean trailOn = armUsd > 0 && peak >= armUsd;
                String reason = null;
                if (currentPnl <= -slUsd) reason = "SL";
                else if (tpUsd > 0 && currentPnl >= tpUsd) reason = "TP";
                else if (beOn && currentPnl <= 0) reason = "BE";
                else if (trailOn && currentPnl <= peak - trailUsd) reason = "TRAIL";

                if (reason != null) {
                    api.closeSymbol(symbol);
                    sp.edit().remove(KEY_PEAK + symbol).apply();
                    recordOutcome(sp, symStrategy, currentPnl);
                    closedSomething = true;
                    lastLine = symbol + " " + FxStrategy.shortName(symStrategy) + " " + reason + " · "
                            + FxApi.round2(currentPnl) + " USD 청산";
                    continue;
                }

                // 연속 추가 진입은 웹 설정과 별개로 백그라운드에서 하지 않는다(기법 성적 유지).
                lastLine = symbol + " " + FxStrategy.shortName(symStrategy)
                        + (trailOn ? " 추적 중 · 최고 " + FxApi.round2(peak) : " 보유") + " " + FxApi.round2(currentPnl) + " USD";
                continue;
            }

            if (idx < 1 || atr <= 0) continue;
            int sig = FxStrategy.signal(active, s, idx);
            if (sig == 0) {
                lastLine = symbol + " " + FxStrategy.shortName(active) + " 신호 대기";
                continue;
            }
            if (spread > 0 && atr < spread * prm[5]) {
                lastLine = symbol + " 변동성 부족 (ATR " + FxApi.round2(atr / spread) + "× 스프레드) 대기";
                continue;
            }
            double price = s.c1[idx];
            if (price <= 0) continue;
            double base = FxSignal.baseLot(equity, contract, price, leverage);
            double lot = FxSignal.capLotByMargin(contract, price, FxSignal.legLot(base, 0), freeMargin, leverage);
            if (lot > 0) {
                api.open(symbol, sig > 0, lot);
                sp.edit().putFloat(KEY_PEAK + symbol, 0f).putString(KEY_SYM_STRATEGY + symbol, active).apply();
                lastLine = symbol + (sig > 0 ? " 매수" : " 매도") + " 진입 · " + lot + "랏 · " + FxStrategy.shortName(active);
            } else {
                lastLine = symbol + " 가용 증거금 부족 · 진입 대기";
            }
        }

        if (closedSomething) maybeSwitch(sp, active, series);
    }

    /** 최근 청산 성적이 기준 아래면 최근 캔들 점수가 가장 높은 기법으로 교체한다. */
    private void maybeSwitch(SharedPreferences sp, String active, Map<String, FxStrategy.Series> series) {
        JSONArray arr;
        try {
            arr = new JSONArray(sp.getString(KEY_OUTCOMES, "[]"));
        } catch (Exception e) {
            arr = new JSONArray();
        }
        int trades = 0, wins = 0, streak = 0;
        double gw = 0, gl = 0;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null || !active.equals(o.optString("s", ""))) continue;
            trades++;
            double p = o.optDouble("pnl", 0);
            if (p > 0) {
                wins++;
                gw += p;
            } else {
                gl += -p;
            }
        }
        for (int i = arr.length() - 1; i >= 0; i--) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null || !active.equals(o.optString("s", ""))) continue;
            if (o.optDouble("pnl", 0) <= 0) streak++;
            else break;
        }
        double winRate = trades > 0 ? (double) wins / trades : 0;
        double pf = gl > 0 ? gw / gl : (gw > 0 ? 99 : 0);
        String why = FxStrategy.judge(trades, winRate, pf, streak);
        if (why == null) return;
        long last = sp.getLong(KEY_LAST_SWITCH, 0);
        if (System.currentTimeMillis() - last < SWITCH_COOLDOWN_MS) return;

        FxStrategy.Score[] scores = new FxStrategy.Score[FxStrategy.IDS.length];
        for (int i = 0; i < FxStrategy.IDS.length; i++) {
            double bestScore = -1e9;
            int totalTrades = 0;
            double wr = 0, p = 0;
            for (Map.Entry<String, FxStrategy.Series> e : series.entrySet()) {
                String symbol = e.getKey();
                FxStrategy.Score sc = FxStrategy.score(FxStrategy.IDS[i], e.getValue(),
                        SPREAD.getOrDefault(symbol, 0.0), CONTRACT.getOrDefault(symbol, 1.0));
                if (sc.score > bestScore) bestScore = sc.score;
                totalTrades += sc.trades;
                wr += sc.winRate * sc.trades;
                p = sc.profitFactor;
            }
            scores[i] = new FxStrategy.Score(FxStrategy.IDS[i], totalTrades, totalTrades > 0 ? wr / totalTrades : 0, p, 0, bestScore);
        }
        FxStrategy.Score pick = FxStrategy.pick(scores, active);
        if (pick == null) return;

        sp.edit().putString(KEY_STRATEGY, pick.id).putLong(KEY_LAST_SWITCH, System.currentTimeMillis()).apply();
        String log = sp.getString(KEY_SWITCH_LOG, "[]");
        try {
            JSONArray logArr = new JSONArray(log);
            JSONObject row = new JSONObject();
            row.put("at", System.currentTimeMillis());
            row.put("from", active);
            row.put("to", pick.id);
            row.put("reason", why);
            row.put("winRate", FxApi.round2(pick.winRate * 100));
            JSONArray next = new JSONArray();
            next.put(row);
            for (int i = 0; i < Math.min(logArr.length(), 9); i++) next.put(logArr.get(i));
            sp.edit().putString(KEY_SWITCH_LOG, next.toString()).apply();
        } catch (Exception ignore) {
            /* 기록 실패는 교체를 막지 않는다 */
        }
        lastLine = "매매기법 자동 교체 · " + FxStrategy.shortName(active) + " → " + FxStrategy.shortName(pick.id)
                + " (" + why + ")";
    }

    private void recordOutcome(SharedPreferences sp, String strategyId, double pnl) {
        try {
            JSONArray arr = new JSONArray(sp.getString(KEY_OUTCOMES, "[]"));
            JSONObject row = new JSONObject();
            row.put("s", strategyId);
            row.put("pnl", FxApi.round2(pnl));
            row.put("at", System.currentTimeMillis());
            JSONArray next = new JSONArray();
            next.put(row);
            for (int i = 0; i < Math.min(arr.length(), MAX_OUTCOMES - 1); i++) next.put(arr.get(i));
            sp.edit().putString(KEY_OUTCOMES, next.toString()).apply();
        } catch (Exception ignore) {
            /* 기록 실패는 매매를 막지 않는다 */
        }
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "자동매매 감시", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("화면이 꺼져 있어도 기법 신호와 합산 손익을 감시합니다");
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotification(String title, String text) {
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open,
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setContentTitle(title)
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setOngoing(true)
                .setContentIntent(pi);
        return b.build();
    }

    private void updateNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTI_ID, buildNotification("자동매매 감시 중", lastLine));
    }

    @Override
    public void onDestroy() {
        loop = false;
        handler.removeCallbacksAndMessages(null);
        pool.shutdownNow();
        getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_RUNNING, false).apply();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
