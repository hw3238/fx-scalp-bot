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
 * 마진이 허용하는 만큼 고속 분할 진입하고, 트레일링 되돌림·모멘텀 꺾임·손절 한도에서 전량 일괄 청산한다.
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

    private static final String CHANNEL_ID = "fxscalp_auto";
    private static final int NOTI_ID = 4101;
    private static final long INTERVAL_MS = 8000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private boolean loop = false;
    private String lastLine = "감시 준비";

    private static final Map<String, Double> CONTRACT = new HashMap<>();
    private static final Map<String, Integer> DIGITS = new HashMap<>();
    static {
        // FxPro-MT5(515860831) 실계좌의 실제 심볼명과 계약 단위.
        CONTRACT.put("GOLD", 100.0);
        CONTRACT.put("GOLD365", 100.0);
        CONTRACT.put("BITCOIN", 1.0);
        CONTRACT.put("EURUSD", 100000.0);
        // v1.0.2까지 쓰던 이름(이 계좌에는 없음) — 남아 있는 포지션 해석용
        CONTRACT.put("XAUUSD", 100.0);
        CONTRACT.put("BTCUSD", 1.0);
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
        startForeground(NOTI_ID, buildNotification("자동매매 감시 중", "8초마다 합산 손익을 확인합니다"));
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
        String symbolsCsv = sp.getString(KEY_SYMBOLS, "GOLD,BITCOIN");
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
        double freeMargin = acc.optDouble("freeMargin", equity);
        double leverage = acc.optDouble("leverage", 100);

        JSONArray positions = api.positions();
        Map<String, Double> pnl = new HashMap<>();
        Map<String, Double> volume = new HashMap<>();
        Map<String, Integer> legs = new HashMap<>();
        Map<String, Double> lastOpen = new HashMap<>();
        Map<String, String> lastTime = new HashMap<>();
        Map<String, Double> avgEntry = new HashMap<>();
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
            avgEntry.put(symbol, avgEntry.getOrDefault(symbol, 0.0) + p.optDouble("openPrice", 0) * v);
            isBuy.put(symbol, "POSITION_TYPE_BUY".equals(p.optString("type", "")));
        }

        for (String symbol : enabled) {
            double contract = CONTRACT.getOrDefault(symbol, 1.0);
            JSONArray candles = api.candles(symbol, 120);
            int n = candles.length();
            double[] opens = new double[n], closes = new double[n], high = new double[n], low = new double[n];
            for (int i = 0; i < n; i++) {
                JSONObject c = candles.getJSONObject(i);
                opens[i] = c.optDouble("open", 0);
                closes[i] = c.optDouble("close", 0);
                high[i] = c.optDouble("high", closes[i]);
                low[i] = c.optDouble("low", closes[i]);
            }
            double atr = n > 15 ? FxSignal.atr(high, low, closes, 14) : 0;
            double price = n > 0 ? closes[n - 1] : 0;

            if (legs.containsKey(symbol)) {
                double totalVolume = volume.getOrDefault(symbol, 0.0);
                double unit = contract * totalVolume;
                double currentPnl = pnl.getOrDefault(symbol, 0.0);
                double storedPeak = sp.getFloat(KEY_PEAK + symbol, 0f);
                double[] plan = FxSignal.trailPlan(equity, unit, atr, Math.max(currentPnl, storedPeak));
                double arm = plan[0], giveBack = plan[1], peak = plan[2], trailPnl = plan[3], sl = plan[4];
                if (peak > storedPeak) {
                    sp.edit().putFloat(KEY_PEAK + symbol, (float) peak).apply();
                }
                boolean armed = peak >= arm;
                boolean buy = Boolean.TRUE.equals(isBuy.get(symbol));
                boolean momentum = FxSignal.momentumBreak(opens, closes, buy ? 1 : -1);

                if (currentPnl <= -sl) {
                    api.closeSymbol(symbol);
                    sp.edit().remove(KEY_PEAK + symbol).apply();
                    lastLine = symbol + " 손절 한도 · " + FxApi.round2(currentPnl) + " USD 청산";
                    continue;
                }
                if (armed && currentPnl <= trailPnl) {
                    api.closeSymbol(symbol);
                    sp.edit().remove(KEY_PEAK + symbol).apply();
                    lastLine = symbol + " 트레일링 · 최고 " + FxApi.round2(peak) + " → " + FxApi.round2(currentPnl) + " USD 청산";
                    continue;
                }
                if (armed && momentum && currentPnl > 0) {
                    api.closeSymbol(symbol);
                    sp.edit().remove(KEY_PEAK + symbol).apply();
                    lastLine = symbol + " 모멘텀 꺾임 · " + FxApi.round2(currentPnl) + " USD 청산";
                    continue;
                }

                // 양방향 촘촘한 연속 분할 추가 진입 (마지막 진입가 대비 0.2 ATR · 단수 제한 없음 · 마진이 정한다)
                double open = lastOpen.getOrDefault(symbol, price);
                double gap = atr * FxSignal.ADD_ATR;
                boolean favorable = buy ? price > open : price < open;
                boolean moved = atr > 0 && Math.abs(price - open) >= gap;
                if (moved) {
                    int leg = legs.get(symbol);
                    double base = FxSignal.baseLot(equity, contract, price, leverage);
                    double want = FxSignal.legLot(base, leg);
                    double lot = FxSignal.capLotByMargin(contract, price, want, freeMargin, leverage);
                    if (lot > 0) {
                        api.open(symbol, buy, lot);
                        lastLine = symbol + " " + (leg + 1) + "단 추가 진입 · " + lot + "랏 (" + (favorable ? "순행" : "역행") + ")";
                    } else {
                        lastLine = symbol + " 가용 증거금 부족 · 추가 진입 대기";
                    }
                    continue;
                }
                lastLine = symbol + (armed ? " 수익 추적 중 · 최고 " + FxApi.round2(peak) + " USD" : " 관찰 중 · " + FxApi.round2(currentPnl) + " USD");
            } else if (n > 30) {
                int sig = FxSignal.signal(opens, closes);
                if (sig != 0 && price > 0) {
                    double base = FxSignal.baseLot(equity, contract, price, leverage);
                    double lot = FxSignal.capLotByMargin(contract, price, FxSignal.legLot(base, 0), freeMargin, leverage);
                    if (lot > 0) {
                        api.open(symbol, sig > 0, lot);
                        sp.edit().putFloat(KEY_PEAK + symbol, 0f).apply();
                        lastLine = symbol + (sig > 0 ? " 매수" : " 매도") + " 진입 · " + lot + "랏";
                    } else {
                        lastLine = symbol + " 가용 증거금 부족 · 진입 대기";
                    }
                }
            }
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
