package com.hw3238.fxscalpb;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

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

    /* ------------------------------------------------------------------ *
     * 인앱 APK 업데이트 (v1.0.8)
     *  - 앱 안에서 최신 APK를 내려받아 Android 설치 화면을 연다.
     *  - 진행률은 'apkProgress' 이벤트(0~100)로 웹에 전달한다.
     *  - 업데이트해도 SharedPreferences(fxs_native)·localStorage 의 토큰·계좌·기법 설정은 그대로 남는다.
     * ------------------------------------------------------------------ */

    /** 설치된 앱의 versionName / versionCode */
    @PluginMethod
    public void appInfo(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
            JSObject ret = new JSObject();
            ret.put("versionName", info.versionName);
            ret.put("versionCode", code);
            ret.put("packageName", ctx.getPackageName());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("앱 버전을 읽지 못했습니다: " + e.getMessage());
        }
    }

    /** Android 8.0+ '출처를 알 수 없는 앱 설치' 허용 여부 */
    @PluginMethod
    public void canInstallPackages(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("allowed", isInstallAllowed());
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            openInstallSettings();
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("설정 화면을 열지 못했습니다: " + e.getMessage());
        }
    }

    private boolean isInstallAllowed() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        try {
            return getContext().getPackageManager().canRequestPackageInstalls();
        } catch (Exception e) {
            return false;
        }
    }

    private void openInstallSettings() {
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        } else {
            intent = new Intent(Settings.ACTION_SECURITY_SETTINGS);
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
    }

    /**
     * APK를 앱 캐시에 내려받아 설치 화면을 연다.
     * 설치 권한이 없으면 needsPermission=true 로 응답하고 설정 화면을 띄운다.
     */
    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url required");
            return;
        }
        final String fileName = call.getString("fileName", "fx-scalp-bot.apk");
        if (!isInstallAllowed()) {
            try {
                openInstallSettings();
            } catch (Exception ignored) {
                /* 설정 화면을 못 열어도 결과는 돌려준다 */
            }
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                File dir = new File(getContext().getCacheDir(), "apk-update");
                if (!dir.exists() && !dir.mkdirs()) {
                    throw new Exception("다운로드 폴더를 만들 수 없습니다");
                }
                File target = new File(dir, fileName);

                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                conn.setRequestProperty("User-Agent", "FXScalp-Android");
                conn.setRequestProperty("Accept", "application/vnd.android.package-archive,*/*");
                int code = conn.getResponseCode();
                // http → https 리다이렉트는 자동으로 따라가지 않으므로 몇 단계 직접 따라간다.
                int hops = 0;
                while (code >= 300 && code < 400 && hops < 4) {
                    String location = conn.getHeaderField("Location");
                    if (location == null) break;
                    URL base = conn.getURL();
                    conn.disconnect();
                    conn = (HttpURLConnection) new URL(base, location).openConnection();
                    conn.setInstanceFollowRedirects(true);
                    conn.setConnectTimeout(20000);
                    conn.setReadTimeout(60000);
                    conn.setRequestProperty("User-Agent", "FXScalp-Android");
                    code = conn.getResponseCode();
                    hops += 1;
                }
                if (code != HttpURLConnection.HTTP_OK) {
                    throw new Exception("HTTP " + code);
                }
                long total = conn.getContentLengthLong();
                long downloaded = 0;
                int lastPct = -1;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(target)) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) > 0) {
                        out.write(buffer, 0, read);
                        downloaded += read;
                        int pct = total > 0 ? (int) Math.min(100, downloaded * 100 / total) : -1;
                        if (pct >= 0 && pct != lastPct) {
                            lastPct = pct;
                            notifyApkProgress(pct, downloaded, total);
                        }
                    }
                    out.flush();
                }
                if (target.length() <= 0) {
                    throw new Exception("내려받은 파일이 비어 있습니다");
                }
                notifyApkProgress(100, target.length(), target.length());

                Uri uri = FileProvider.getUriForFile(
                        getContext(),
                        getContext().getPackageName() + ".fileprovider",
                        target
                );
                Intent install = new Intent(Intent.ACTION_VIEW);
                install.setDataAndType(uri, "application/vnd.android.package-archive");
                install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(install);

                JSObject ret = new JSObject();
                ret.put("started", true);
                ret.put("needsPermission", false);
                ret.put("bytes", target.length());
                ret.put("path", target.getAbsolutePath());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("APK 다운로드 실패: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    /** 진행률 이벤트(0~100%) */
    private void notifyApkProgress(int pct, long bytes, long total) {
        JSObject data = new JSObject();
        data.put("progress", pct);
        data.put("bytes", bytes);
        data.put("total", total);
        notifyListeners("apkProgress", data);
    }
}
