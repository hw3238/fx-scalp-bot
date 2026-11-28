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

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 화면이 꺼져 있어도 8초마다 MetaApi를 폴링한다 (v1.0.6).
 * 1분봉 채널과 5분봉 채널이 서로를 기다리지 않고 각자의 기법으로 진입하고,
 * 가격이 간격만큼 움직일 때마다 다리를 쌓은 뒤 합산 수익이 목표에 닿으면 그 자리에서 전량 청산한다.
 * 채널별 승률이 기준 아래로 떨어지면 같은 분봉 풀에서 점수가 가장 높은 기법으로 자동 교체한다.
 */
public class FxAutoTradeService extends Service {
    public static final String PREFS = "fxs_native";
    public static final String KEY_TOKEN = "token";
    public static final String KEY_ACCOUNT = "accountId";
    public static final String KEY_REGION = "region";
    public static final String KEY_SYMBOLS = "symbols";
    public static final String KEY_RUNNING = "running";
    public static final String KEY_STACKING = "stacking";
    /** 분봉 채널 ON/OFF (v1.0.7) — 꺼진 분봉은 신규·추가 진입을 하지 않고 청산 감시만 한다. */
    public static final String KEY_ENABLE_1M = "enable1m";
    public static final String KEY_ENABLE_5M = "enable5m";
    static final String KEY_STRATEGY_1M = "strategy1m";
    static final String KEY_STRATEGY_5M = "strategy5m";
    private static final String KEY_PEAK = "peak_";
    private static final String KEY_ENTRY_AT = "entryAt_";
    private static final String KEY_OUTCOMES = "outcomes";
    private static final String KEY_LAST_SWITCH = "lastSwitch_";
    private static final String KEY_SWITCH_LOG = "switchLog_";

    private static final String CHANNEL_ID = "fxscalp_auto";
    private static final int NOTI_ID = 4101;
    private static final long INTERVAL_MS = 8000L;
    private static final long SWITCH_COOLDOWN_MS = 10 * 60 * 1000L;
    private static final int MAX_OUTCOMES = 80;
    private static final String[] TFS = { "1m", "5m" };

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private boolean loop = false;
    private String lastLine = "감시 준비";

    private static final Map<String, Double> CONTRACT = new HashMap<>();
    private static final Map<String, Double> SPREAD = new HashMap<>();
    static {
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
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(NOTI_ID, buildNotification("자동매매 감시 중", "8초마다 1분봉·5분봉을 따로 확인합니다"));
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

    private static FxStrategy.Series buildSeries(JSONArray rows, int min) {
        int n = rows.length();
        if (n < min) return null;
        double[] o = new double[n], c = new double[n], h = new double[n], l = new double[n], v = new double[n];
        parse(o, rows, "open", 0);
        parse(c, rows, "close", 0);
        parse(h, rows, "high", 0);
        parse(l, rows, "low", 0);
        parse(v, rows, "tickVolume", 1);
        return new FxStrategy.Series(o, c, h, l, v, times(rows));
    }

    private static String channelOf(String comment) {
        return comment != null && comment.toLowerCase().replace(" ", "").contains("5m") ? "5m" : "1m";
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
        boolean stacking = sp.getBoolean(KEY_STACKING, true);
        boolean enable1m = sp.getBoolean(KEY_ENABLE_1M, true);
        boolean enable5m = sp.getBoolean(KEY_ENABLE_5M, true);
        Set<String> enabled = new HashSet<>();
        for (String s : symbolsCsv.split(",")) if (!s.trim().isEmpty()) enabled.add(s.trim());

        Map<String, String> active = new HashMap<>();
        for (String tf : TFS) {
            String id = sp.getString("5m".equals(tf) ? KEY_STRATEGY_5M : KEY_STRATEGY_1M, FxStrategy.defaultOf(tf));
            if (!FxStrategy.isKnown(id) || !tf.equals(FxStrategy.tfOf(id))) id = FxStrategy.defaultOf(tf);
            active.put(tf, id);
        }

        FxApi api = new FxApi(token, accountId, region);
        JSONObject acc = api.accountInformation();
        double equity = acc.optDouble("equity", 10000);
        double freeMargin = acc.optDouble("freeMargin", equity);
        double leverage = acc.optDouble("leverage", 100);
        // JSON 에 NaN/누락이 오면 계산이 통째로 망가진다 — 유한값으로 보정한다.
        if (!Double.isFinite(equity) || equity <= 0) equity = 10000;
        if (!Double.isFinite(freeMargin) || freeMargin < 0) freeMargin = equity;
        if (!(leverage >= 1)) leverage = 100;

        JSONArray positions = api.positions();
        // symbol|tf 별 묶음
        Map<String, Double> pnl = new HashMap<>();
        Map<String, Double> volume = new HashMap<>();
        Map<String, Integer> legs = new HashMap<>();
        Map<String, Double> lastOpen = new HashMap<>();
        Map<String, String> lastTime = new HashMap<>();
        Map<String, Boolean> isBuy = new HashMap<>();
        Map<String, List<String>> ids = new HashMap<>();
        for (int i = 0; i < positions.length(); i++) {
            JSONObject p = positions.getJSONObject(i);
            String symbol = p.optString("symbol", "");
            if (!enabled.contains(symbol)) continue;
            String key = symbol + "|" + channelOf(p.optString("comment", ""));
            pnl.put(key, pnl.getOrDefault(key, 0.0) + p.optDouble("unrealizedProfit", 0));
            volume.put(key, volume.getOrDefault(key, 0.0) + p.optDouble("volume", 0));
            legs.put(key, legs.getOrDefault(key, 0) + 1);
            List<String> list = ids.get(key);
            if (list == null) {
                list = new ArrayList<>();
                ids.put(key, list);
            }
            list.add(p.optString("id", ""));
            String t = p.optString("time", "");
            if (t.compareTo(lastTime.getOrDefault(key, "")) >= 0) {
                lastTime.put(key, t);
                lastOpen.put(key, p.optDouble("openPrice", 0));
            }
            isBuy.put(key, "POSITION_TYPE_BUY".equals(p.optString("type", "")));
        }

        // 종목별 1분봉·5분봉 지표를 한 번씩 만든다.
        Map<String, FxStrategy.Series> m1 = new HashMap<>();
        Map<String, FxStrategy.Series> m5 = new HashMap<>();
        for (String symbol : enabled) {
            try {
                m1.put(symbol, buildSeries(api.candles(symbol, "1m", 400), 60));
                m5.put(symbol, buildSeries(api.candles(symbol, "5m", 240), 60));
            } catch (Exception e) {
                lastLine = symbol + " 시세 조회 실패: " + e.getMessage();
            }
        }

        Set<String> closedTf = new HashSet<>();
        for (String symbol : enabled) {
            double contract = CONTRACT.getOrDefault(symbol, 1.0);
            double spread = SPREAD.getOrDefault(symbol, 0.0);
            for (String tf : TFS) {
                boolean tfEnabled = "5m".equals(tf) ? enable5m : enable1m;
                FxStrategy.Series s = "5m".equals(tf) ? m5.get(symbol) : m1.get(symbol);
                if (s == null) continue;
                int idx = s.n - 2;
                if (idx < 1) continue;
                double atr = s.atr[idx];
                if (!(atr > 0)) continue;
                String id = active.get(tf);
                double[] prm = FxStrategy.params(id);
                String key = symbol + "|" + tf;
                long barMs = "5m".equals(tf) ? 300000L : 60000L;

                boolean justClosed = false;
                if (legs.containsKey(key)) {
                    double totalVolume = volume.getOrDefault(key, 0.0);
                    double unit = contract * totalVolume;
                    double currentPnl = pnl.getOrDefault(key, 0.0);
                    double atrUsd = unit * atr;
                    double tpUsd = atrUsd * prm[0];
                    double slUsd = Math.min(Math.max(atrUsd * prm[1], 0.01), equity * 0.25);
                    double cycleLoss = equity * (prm[9] / 100.0);
                    // 가동선 = max(arm×ATR, 왕복 스프레드×armSpreadMult) — 비용을 넘긴 수익만 익절로 센다 (v1.0.8)
                    double armSpreadMult = prm.length > 12 ? prm[12] : 0;
                    double armUsd = Math.max(atrUsd * prm[2], spread * armSpreadMult * unit);
                    double trailUsd = atrUsd * prm[4];
                    boolean fastScalp = id.startsWith("m1-momentum-scalp") || id.startsWith("m5-momentum-scalp");
                    String peakKey = KEY_PEAK + key;
                    double storedPeak = sp.getFloat(peakKey, 0f);
                    double peak = Math.max(currentPnl, storedPeak);
                    if (peak > storedPeak) sp.edit().putFloat(peakKey, (float) peak).apply();
                    boolean trailOn = armUsd > 0 && peak >= armUsd;
                    long entryAt = sp.getLong(KEY_ENTRY_AT + key, 0);
                    long ageMs = entryAt > 0 ? System.currentTimeMillis() - entryAt : 0;
                    String reason = null;
                    if (currentPnl <= -Math.min(slUsd, cycleLoss)) reason = "SL";
                    else if (tpUsd > 0 && currentPnl >= tpUsd) reason = "TP";
                    else if (trailOn && currentPnl <= peak - trailUsd) reason = "TRAIL";
                    // v1.0.8 — 모멘텀 스캘핑은 가동선 전이라도 수익 중 단기 모멘텀이 반대로 돌아서면 바로 익절
                    else if (fastScalp && currentPnl > 0 && FxStrategy.reversed(s, idx, isBuy.getOrDefault(key, true))) reason = "MOMENTUM";
                    else if (prm[10] > 0 && ageMs >= (long) prm[10] * barMs) reason = "TIME";

                    if (reason != null) {
                        api.closePositions(ids.get(key));
                        sp.edit().remove(peakKey).remove(KEY_ENTRY_AT + key).apply();
                        recordOutcome(sp, tf, id, currentPnl);
                        closedTf.add(tf);
                        legs.remove(key);
                        volume.remove(key);
                        pnl.remove(key);
                        ids.remove(key);
                        justClosed = true;
                        lastLine = symbol + " " + tf + " " + FxStrategy.shortName(id) + " " + reason + " · "
                                + FxApi.round2(currentPnl) + " USD 청산";
                        // v1.0.8 — 여기서 continue 하지 않는다. 같은 루프에서 바로 재진입을 판단한다(무공백).
                    } else {
                        // 다수 포지션 연속 진입 — 간격만큼 움직였으면 한 단 더. (꺼 둔 분봉은 추가하지 않는다)
                        boolean stacked = false;
                        if (stacking && tfEnabled) {
                            double lastEntry = lastOpen.getOrDefault(key, 0.0);
                            double price = s.c[idx];
                            double gap = Math.max(prm[6] * atr, spread * prm[7]);
                            if (price > 0 && lastEntry > 0 && Math.abs(price - lastEntry) >= gap - 1e-9) {
                                double base = FxSignal.baseLot(equity, contract, price, leverage);
                                double lot = FxSignal.capLotByMargin(contract, price, base, freeMargin, leverage);
                                if (lot > 0) {
                                    boolean buy = isBuy.getOrDefault(key, true);
                                    api.open(symbol, buy, lot, "FXS " + tf);
                                    lastLine = symbol + " " + tf + " " + (legs.get(key) + 1) + "단 추가 · " + lot + "랏";
                                    stacked = true;
                                }
                            }
                        }
                        if (!stacked) {
                            lastLine = symbol + " " + tf + " " + FxStrategy.shortName(id)
                                    + (trailOn ? " 추적 중 · 최고 " + FxApi.round2(peak) : " 보유 " + legs.get(key) + "단")
                                    + " " + FxApi.round2(currentPnl) + " USD";
                        }
                        continue;
                    }
                }

                int sig = FxStrategy.signal(id, s, idx);
                if (!tfEnabled) {
                    // 꺼 둔 채널 — 신규 진입만 막고, 위의 보유 포지션 청산 감시는 그대로 돌아간다.
                    lastLine = symbol + " " + tf + " 꺼짐 — 신규·추가 진입 없음";
                    continue;
                }
                if (sig == 0) continue;
                if (spread > 0 && atr < spread * prm[5]) {
                    lastLine = symbol + " " + tf + " 변동성 부족 (ATR " + FxApi.round2(atr / spread) + "× 스프레드) 대기";
                    continue;
                }
                double price = s.c[idx];
                if (price <= 0) continue;
                double base = FxSignal.baseLot(equity, contract, price, leverage);
                double lot = FxSignal.capLotByMargin(contract, price, FxSignal.legLot(base, 0), freeMargin, leverage);
                if (lot > 0) {
                    api.open(symbol, sig > 0, lot, "FXS " + tf);
                    sp.edit()
                            .putFloat(KEY_PEAK + key, 0f)
                            .putLong(KEY_ENTRY_AT + key, System.currentTimeMillis())
                            .apply();
                    lastLine = symbol + " " + tf + " " + (sig > 0 ? "매수" : "매도") + " 진입 · " + lot + "랏 · " + FxStrategy.shortName(id)
                            + (justClosed ? " (청산 직후 즉시 재진입)" : "");
                } else {
                    lastLine = symbol + " " + tf + " 가용 증거금 부족 · 진입 대기";
                }
            }
        }

        for (String tf : closedTf) maybeSwitch(sp, tf, active.get(tf), "5m".equals(tf) ? m5 : m1);
    }

    /** 같은 분봉 풀 안에서 최근 청산 성적이 기준 아래면 점수가 가장 높은 기법으로 교체한다. */
    private void maybeSwitch(SharedPreferences sp, String tf, String active, Map<String, FxStrategy.Series> series) {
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
            if (o == null || !tf.equals(o.optString("tf", "1m")) || !active.equals(o.optString("s", ""))) continue;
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
            if (o == null || !tf.equals(o.optString("tf", "1m")) || !active.equals(o.optString("s", ""))) continue;
            if (o.optDouble("pnl", 0) <= 0) streak++;
            else break;
        }
        double winRate = trades > 0 ? (double) wins / trades : 0;
        double pf = gl > 0 ? gw / gl : (gw > 0 ? 99 : 0);
        String why = FxStrategy.judge(trades, winRate, pf, streak);
        if (why == null) return;
        long last = sp.getLong(KEY_LAST_SWITCH + tf, 0);
        if (System.currentTimeMillis() - last < SWITCH_COOLDOWN_MS) return;

        String[] pool = FxStrategy.idsOf(tf);
        FxStrategy.Score[] scores = new FxStrategy.Score[pool.length];
        for (int i = 0; i < pool.length; i++) {
            double bestScore = -1e9;
            int totalTrades = 0;
            double wr = 0, p = 0;
            for (Map.Entry<String, FxStrategy.Series> e : series.entrySet()) {
                String symbol = e.getKey();
                FxStrategy.Score sc = FxStrategy.score(pool[i], e.getValue(),
                        SPREAD.getOrDefault(symbol, 0.0), CONTRACT.getOrDefault(symbol, 1.0));
                if (sc.score > bestScore) bestScore = sc.score;
                totalTrades += sc.trades;
                wr += sc.winRate * sc.trades;
                p = sc.profitFactor;
            }
            scores[i] = new FxStrategy.Score(pool[i], totalTrades, totalTrades > 0 ? wr / totalTrades : 0, p, 0, bestScore);
        }
        FxStrategy.Score pick = FxStrategy.pick(scores, active);
        if (pick == null) return;

        sp.edit()
                .putString("5m".equals(tf) ? KEY_STRATEGY_5M : KEY_STRATEGY_1M, pick.id)
                .putLong(KEY_LAST_SWITCH + tf, System.currentTimeMillis())
                .apply();
        try {
            JSONArray logArr = new JSONArray(sp.getString(KEY_SWITCH_LOG + tf, "[]"));
            JSONObject row = new JSONObject();
            row.put("at", System.currentTimeMillis());
            row.put("tf", tf);
            row.put("from", active);
            row.put("to", pick.id);
            row.put("reason", why);
            row.put("winRate", FxApi.round2(pick.winRate * 100));
            JSONArray next = new JSONArray();
            next.put(row);
            for (int i = 0; i < Math.min(logArr.length(), 9); i++) next.put(logArr.get(i));
            sp.edit().putString(KEY_SWITCH_LOG + tf, next.toString()).apply();
        } catch (Exception ignore) {
            /* 기록 실패는 교체를 막지 않는다 */
        }
        lastLine = tf + " 기법 자동 교체 · " + FxStrategy.shortName(active) + " → " + FxStrategy.shortName(pick.id) + " (" + why + ")";
    }

    private void recordOutcome(SharedPreferences sp, String tf, String strategyId, double pnl) {
        try {
            JSONArray arr = new JSONArray(sp.getString(KEY_OUTCOMES, "[]"));
            JSONObject row = new JSONObject();
            row.put("s", strategyId);
            row.put("tf", tf);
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
            ch.setDescription("화면이 꺼져 있어도 1분봉·5분봉 기법 신호와 합산 손익을 감시합니다");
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
