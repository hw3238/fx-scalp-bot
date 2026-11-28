package com.hw3238.fxscalpb;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

/** 웹 UI ↔ 백그라운드 감시 서비스 브리지 */
@CapacitorPlugin(name = "FxAutoTrade")
public class FxAutoTradePlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        String raw = call.getString("config", "{}");
        try {
            JSONObject cfg = new JSONObject(raw);
            SharedPreferences sp = getContext().getSharedPreferences(FxAutoTradeService.PREFS, Context.MODE_PRIVATE);
            sp.edit()
                    .putString(FxAutoTradeService.KEY_TOKEN, cfg.optString("token", ""))
                    .putString(FxAutoTradeService.KEY_ACCOUNT, cfg.optString("activeAccountId", cfg.optString("accountId", "")))
                    .putString(FxAutoTradeService.KEY_REGION, cfg.optString("region", "london"))
                    .putString(FxAutoTradeService.KEY_SYMBOLS, enabledSymbols(cfg))
                    .putString(FxAutoTradeService.KEY_STRATEGY_1M, cfg.optString("strategy1m", FxStrategy.DEFAULT_1M))
                    .putString(FxAutoTradeService.KEY_STRATEGY_5M, cfg.optString("strategy5m", FxStrategy.DEFAULT_5M))
                    .putBoolean(FxAutoTradeService.KEY_STACKING, cfg.optBoolean("stacking", true))
                    .putBoolean(FxAutoTradeService.KEY_ENABLE_1M, cfg.optBoolean("enable1m", true))
                    .putBoolean(FxAutoTradeService.KEY_ENABLE_5M, cfg.optBoolean("enable5m", true))
                    .putBoolean(FxAutoTradeService.KEY_RUNNING, true)
                    .apply();

            Intent intent = new Intent(getContext(), FxAutoTradeService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) getContext().startForegroundService(intent);
            else getContext().startService(intent);

            JSObject ret = new JSObject();
            ret.put("running", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("백그라운드 감시를 시작하지 못했습니다: " + e.getMessage());
        }
    }

    private String enabledSymbols(JSONObject cfg) {
        JSONObject enabled = cfg.optJSONObject("enabled");
        JSONObject map = cfg.optJSONObject("symbolMap");
        StringBuilder sb = new StringBuilder();
        if (enabled != null) {
            java.util.Iterator<String> it = enabled.keys();
            while (it.hasNext()) {
                String key = it.next();
                if (!enabled.optBoolean(key, false)) continue;
                String broker = map != null ? map.optString(key, key) : key;
                if (sb.length() > 0) sb.append(',');
                sb.append(broker);
            }
        }
        return sb.length() == 0 ? "GOLD,BITCOIN" : sb.toString();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), FxAutoTradeService.class));
        getContext().getSharedPreferences(FxAutoTradeService.PREFS, Context.MODE_PRIVATE)
                .edit().putBoolean(FxAutoTradeService.KEY_RUNNING, false).apply();
        JSObject ret = new JSObject();
        ret.put("running", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void status(PluginCall call) {
        boolean running = getContext().getSharedPreferences(FxAutoTradeService.PREFS, Context.MODE_PRIVATE)
                .getBoolean(FxAutoTradeService.KEY_RUNNING, false);
        JSObject ret = new JSObject();
        ret.put("running", running);
        call.resolve(ret);
    }
}
