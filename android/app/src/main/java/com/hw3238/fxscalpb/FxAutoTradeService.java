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
 * 화면이 꺼져 있어도 20초마다 MetaApi를 폴링해
 * 분할 추가 진입과 합산 목표/손절 도달 시 전량 일괄 청산을 수행한다.
 */
public class FxAutoTradeService extends Service {
    public static final String PREFS = "fxs_native";
    public static final String KEY_TOKEN = "token";
    public static final String KEY_ACCOUNT = "accountId";
    public static final String KEY_REGION = "region";
    public static final String KEY_SYMBOLS = "symbols";
    public static final String KEY_RUNNING = "running";

    private static final String CHANNEL_ID = "fxscalp_auto";
    private static final int NOTI_ID = 4101;
    private static final long INTERVAL_MS = 20000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private boolean loop = false;
    private String lastLine = "감시 준비";

    private static final Map<String, Double> CONTRACT = new HashMap<>();
    private static final Map<String, Integer> DIGITS = new HashMap<>();
    static {
        CONTRACT.put("XAUUSD", 100.0);
        CONTRACT.put("BTCUSD", 1.0);
        CONTRACT.put("EURUSD", 100000.0);
        DIGITS.put("XAUUSD", 2);
        DIGITS.put("BTCUSD", 1);
        DIGITS.put("EURUSD", 5);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(NOTI_ID, buildNotification("자동매매 감시 중", "20초마다 합산 손익을 확인합니다"));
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

    private void runOnce() throws Exception {
        SharedPreferences sp = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String token = sp.getString(KEY_TOKEN, "");
        String accountId = sp.getString(KEY_ACCOUNT, "");
        String region = sp.getString(KEY_REGION, "london");
        String symbolsCsv = sp.getString(KEY_SYMBOLS, "XAUUSD,BTCUSD");
        if (token.isEmpty() || accountId.isEmpty()) {
            lastLine = "토큰 또는 계좌 ID가 없습니다";
            return;
        }
        Set<String> enabled = new HashSet<>();
        for (String s : symbolsCsv.split(",")) {
            if (!s.trim().isEmpty()) enabled.add(s.trim());
        }

        FxApi api = new FxApi(token, accountId, region);
        JSONObject acc = api.accountInformation();
        double equity = acc.optDouble("equity", 10000);

        JSONArray positions = api.positions();
        Map<String, Double> pnl = new HashMap<>();
        Map<String, Double> volume = new HashMap<>();
        Map<String, Integer> legs = new HashMap<>();
        Map<String, Double> lastOpen = new HashMap<>();
        Map<String, Boolean> isBuy = new HashMap<>();

        for (int i = 0; i < positions.length(); i++) {
            JSONObject p = positions.getJSONObject(i);
            String symbol = p.optString("symbol", "");
            if (!enabled.contains(symbol)) continue;
            double v = p.optDouble("volume", 0);
            pnl.put(symbol, pnl.getOrDefault(symbol, 0.0) + p.optDouble("unrealizedProfit", 0));
            volume.put(symbol, volume.getOrDefault(symbol, 0.0) + v);
            legs.put(symbol, legs.getOrDefault(symbol, 0) + 1);
            lastOpen.put(symbol, p.optDouble("openPrice", 0));
            isBuy.put(symbol, "POSITION_TYPE_BUY".equals(p.optString("type", "")));
        }

        for (String symbol : enabled) {
            double contract = CONTRACT.getOrDefault(symbol, 100.0);
            JSONArray candles = api.candles(symbol, 120);
            int n = candles.length();
            double[] closes = new double[n], high = new double[n], low = new double[n];
            for (int i = 0; i < n; i++) {
                JSONObject c = candles.getJSONObject(i);
                closes[i] = c.optDouble("close", 0);
                high[i] = c.optDouble("high", closes[i]);
                low[i] = c.optDouble("low", closes[i]);
            }
            double atr = n > 15 ? FxSignal.atr(high, low, closes, 14) : 0;
            double price = n > 0 ? closes[n - 1] : 0;

            if (legs.containsKey(symbol)) {
                double totalVolume = volume.getOrDefault(symbol, 0.0);
                double unit = contract * totalVolume;
                double target = FxSignal.dynamicTarget(equity, legs.get(symbol), unit, atr);
                double currentPnl = pnl.getOrDefault(symbol, 0.0);
                boolean allGreen = allLegsGreen(positions, symbol);
                if (currentPnl >= target && allGreen) {
                    api.closeSymbol(symbol);
                    lastLine = symbol + " 합산 목표 달성 · " + FxApi.round2(currentPnl) + " USD 청산";
                    continue;
                }
                if (currentPnl <= -target * 2.4) {
                    api.closeSymbol(symbol);
                    lastLine = symbol + " 손절 한도 · " + FxApi.round2(currentPnl) + " USD 청산";
                    continue;
                }
                // 불리한 방향 추가 진입 (여유 증거금 고려: 최대 4단)
                double open = lastOpen.getOrDefault(symbol, price);
                boolean buy = Boolean.TRUE.equals(isBuy.get(symbol));
                double gap = atr * 0.8;
                boolean adverse = buy ? price <= open - gap : price >= open + gap;
                if (adverse && atr > 0 && legs.get(symbol) < 6) {
                    int leg = legs.get(symbol);
                    double lot = FxSignal.legLot(equity, contract, price, leg);
                    api.open(symbol, buy, lot);
                    lastLine = symbol + " " + (leg + 1) + "단 추가 진입";
                    continue;
                }
            } else if (n > 30) {
                int sig = FxSignal.signal(closes);
                if (sig != 0 && price > 0) {
                    double lot = FxSignal.legLot(equity, contract, price, 0);
                    api.open(symbol, sig > 0, lot);
                    lastLine = symbol + (sig > 0 ? " 매수" : " 매도") + " 진입 · " + lot + "랏";
                }
            }
        }
    }

    /** 해당 심볼의 모든 포지션이 수익 구간인지 (전량 일괄 청산 조건) */
    private boolean allLegsGreen(JSONArray positions, String symbol) {
        try {
            boolean any = false;
            for (int i = 0; i < positions.length(); i++) {
                JSONObject p = positions.getJSONObject(i);
                if (!symbol.equals(p.optString("symbol", ""))) continue;
                any = true;
                if (p.optDouble("unrealizedProfit", 0) <= 0) return false;
            }
            return any;
        } catch (Exception e) {
            return false;
        }
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "자동매매 감시", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("화면이 꺼져 있어도 합산 손익을 감시합니다");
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
