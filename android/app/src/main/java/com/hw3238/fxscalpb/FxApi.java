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

/** MetaApi REST 클라이언트 (백그라운드 서비스 전용 경량 구현) */
public class FxApi {
    private final String token;
    private final String accountId;
    private final String base;

    public FxApi(String token, String accountId, String region) {
        this.token = token;
        this.accountId = accountId;
        String r = (region == null || region.isEmpty()) ? "london" : region;
        this.base = "https://mt-client-api-v1." + r + ".agiliumtrade.ai";
    }

    private String request(String path, String method, String body) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(base + path).openConnection();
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

    public JSONObject accountInformation() throws Exception {
        return new JSONObject(request("/users/current/accounts/" + accountId + "/account-information", "GET", null));
    }

    public JSONArray positions() throws Exception {
        String raw = request("/users/current/accounts/" + accountId + "/positions", "GET", null);
        return raw.isEmpty() ? new JSONArray() : new JSONArray(raw);
    }

    public JSONArray candles(String symbol, int limit) throws Exception {
        String path = "/users/current/accounts/" + accountId + "/symbols/" + symbol + "/candles?timeframe=5m&limit=" + limit;
        String raw = request(path, "GET", null);
        return raw.isEmpty() ? new JSONArray() : new JSONArray(raw);
    }

    public void open(String symbol, boolean buy, double volume) throws Exception {
        JSONObject body = new JSONObject();
        body.put("actionType", buy ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL");
        body.put("symbol", symbol);
        body.put("volume", round2(volume));
        body.put("comment", "FXS");
        request("/users/current/accounts/" + accountId + "/trade", "POST", body.toString());
    }

    public void closeSymbol(String symbol) throws Exception {
        JSONObject body = new JSONObject();
        body.put("actionType", "POSITIONS_CLOSE_SYMBOL");
        body.put("symbol", symbol);
        request("/users/current/accounts/" + accountId + "/trade", "POST", body.toString());
    }

    public static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }
}
