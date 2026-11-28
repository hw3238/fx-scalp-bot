package com.hw3238.fxscalpb;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** MetaApi REST 클라이언트 (백그라운드 서비스 전용 경량 구현) */
public class FxApi {
    private final String token;
    private final String accountId;
    /** 계좌·주문·현재가·현재 봉 */
    private final String base;
    /** 5분봉 이력 — 시세 전용 호스트 (v1.0.4) */
    private final String marketBase;

    public FxApi(String token, String accountId, String region) {
        this.token = token;
        this.accountId = accountId;
        String r = (region == null || region.isEmpty()) ? "london" : region;
        this.base = "https://mt-client-api-v1." + r + ".agiliumtrade.ai";
        this.marketBase = "https://mt-market-data-client-api-v1." + r + ".agiliumtrade.ai";
    }

    private String request(String host, String path, String method, String body) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(host + path).openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(12000);
        conn.setReadTimeout(15000);
        conn.setRequestProperty("auth-token", token);
        conn.setRequestProperty("Content-Type", "application/json");
        if (body != null) {
            conn.setDoOutput(true);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.getBytes(StandardCharsets.UTF_8));
            }
        }
        int code = conn.getResponseCode();
        InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (is != null) {
            try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
        }
        if (code < 200 || code >= 300) {
            throw new IOException("HTTP " + code + " " + sb);
        }
        return sb.toString();
    }

    private String request(String path, String method, String body) throws IOException {
        return request(base, path, method, body);
    }

    public JSONObject accountInformation() throws Exception {
        return new JSONObject(request("/users/current/accounts/" + accountId + "/account-information", "GET", null));
    }

    public JSONArray positions() throws Exception {
        String raw = request("/users/current/accounts/" + accountId + "/positions", "GET", null);
        return raw.isEmpty() ? new JSONArray() : new JSONArray(raw);
    }

    /** 5분봉 (이전 호출 호환) */
    public JSONArray candles(String symbol, int limit) throws Exception {
        return candles(symbol, "5m", limit);
    }

    /**
     * 캔들 — 과거 이력은 시세 전용 호스트(historical-market-data),
     * 진행 중 봉은 트레이딩 호스트(current-candles)에서 받아 시간순으로 병합한다.
     * 같은 timestamp 는 진행 중 봉으로 덮어쓴다. v1.0.5 는 1m·5m 둘 다 조회한다.
     */
    public JSONArray candles(String symbol, String timeframe, int limit) throws Exception {
        JSONArray history = new JSONArray();
        try {
            String path = "/users/current/accounts/" + accountId + "/historical-market-data/symbols/"
                    + symbol + "/timeframes/" + timeframe + "/candles?limit=" + limit;
            String raw = request(marketBase, path, "GET", null);
            if (!raw.isEmpty()) history = new JSONArray(raw);
        } catch (IOException e) {
            // 이력 호스트가 막혀도 현재 봉으로 계산을 이어 간다.
        }

        JSONObject current = null;
        try {
            String raw = request("/users/current/accounts/" + accountId + "/symbols/" + symbol + "/current-candles/" + timeframe, "GET", null);
            if (!raw.isEmpty()) {
                JSONObject one = new JSONObject(raw);
                if (one.has("close")) current = one;
            }
        } catch (IOException e) {
            // 현재 봉은 없어도 무방하다.
        }

        Map<String, JSONObject> byTime = new LinkedHashMap<>();
        for (int i = 0; i < history.length(); i++) {
            JSONObject c = history.optJSONObject(i);
            if (c == null) continue;
            byTime.put(c.optString("time", String.valueOf(i)), c);
        }
        if (current != null) {
            String t = current.optString("time", "");
            if (!t.isEmpty()) byTime.put(t, current);
        }

        List<JSONObject> rows = new ArrayList<>(byTime.values());
        Collections.sort(rows, new Comparator<JSONObject>() {
            @Override
            public int compare(JSONObject a, JSONObject b) {
                return a.optString("time", "").compareTo(b.optString("time", ""));
            }
        });
        JSONArray out = new JSONArray();
        String lastTime = null;
        for (JSONObject c : rows) {
            String t = c.optString("time", "");
            if (t.isEmpty() || t.equals(lastTime)) continue;
            lastTime = t;
            out.put(c);
        }
        return out;
    }

    public void open(String symbol, boolean buy, double volume, String comment) throws Exception {
        JSONObject body = new JSONObject();
        body.put("actionType", buy ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL");
        body.put("symbol", symbol);
        body.put("volume", round2(volume));
        body.put("comment", comment == null || comment.isEmpty() ? "FXS" : comment);
        request("/users/current/accounts/" + accountId + "/trade", "POST", body.toString());
    }

    public void closeSymbol(String symbol) throws Exception {
        JSONObject body = new JSONObject();
        body.put("actionType", "POSITIONS_CLOSE_SYMBOL");
        body.put("symbol", symbol);
        request("/users/current/accounts/" + accountId + "/trade", "POST", body.toString());
    }

    /** 지정한 포지션만 청산한다 — 1분봉·5분봉 묶음을 따로 닫기 위해서다. */
    public void closePositions(List<String> positionIds) throws Exception {
        if (positionIds == null) return;
        for (String id : positionIds) {
            if (id == null || id.isEmpty()) continue;
            JSONObject body = new JSONObject();
            body.put("actionType", "POSITION_CLOSE_ID");
            body.put("positionId", id);
            request("/users/current/accounts/" + accountId + "/trade", "POST", body.toString());
        }
    }

    public static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }
}
