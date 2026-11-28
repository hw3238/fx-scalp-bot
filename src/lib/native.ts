import { Capacitor, registerPlugin } from '@capacitor/core';

export interface ApkInstallResult {
  started: boolean;
  needsPermission?: boolean;
  bytes?: number;
  path?: string;
}

export interface FxAutoTradePlugin {
  start(options: { config: string }): Promise<{ running: boolean }>;
  stop(): Promise<{ running: boolean }>;
  status(): Promise<{ running: boolean }>;
  /** 설치된 앱의 versionName/versionCode */
  appInfo(): Promise<{ versionName: string; versionCode: number; packageName: string }>;
  /** Android 8.0+ '출처를 알 수 없는 앱 설치' 허용 여부 */
  canInstallPackages(): Promise<{ allowed: boolean }>;
  /** 설치 허용 설정 화면 열기 */
  openInstallPermissionSettings(): Promise<{ opened: boolean }>;
  /** APK 다운로드 → 진행률(apkProgress 이벤트) → 설치 화면 */
  downloadAndInstallApk(options: { url: string; fileName?: string }): Promise<ApkInstallResult>;
  addListener(
    eventName: 'apkProgress',
    listener: (data: { progress: number; bytes: number; total: number }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

export const FxAutoTrade = registerPlugin<FxAutoTradePlugin>('FxAutoTrade');

export const isNative = (): boolean => Capacitor.isNativePlatform();

export async function startNativeService(config: unknown): Promise<boolean> {
  if (!isNative()) return false;
  try {
    const res = await FxAutoTrade.start({ config: JSON.stringify(config) });
    return Boolean(res?.running);
  } catch {
    return false;
  }
}

export async function stopNativeService(): Promise<boolean> {
  if (!isNative()) return false;
  try {
    await FxAutoTrade.stop();
    return true;
  } catch {
    return false;
  }
}

export async function nativeServiceStatus(): Promise<boolean> {
  if (!isNative()) return false;
  try {
    const res = await FxAutoTrade.status();
    return Boolean(res?.running);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * 인앱 APK 업데이트 브리지 (v1.0.8)
 * ------------------------------------------------------------------ */

/** 설치된 앱 정보 — 웹에서는 null */
export async function nativeAppInfo(): Promise<{ versionName: string; versionCode: number } | null> {
  if (!isNative()) return null;
  try {
    const info = await FxAutoTrade.appInfo();
    if (!info || !Number.isFinite(Number(info.versionCode))) return null;
    return { versionName: String(info.versionName ?? ''), versionCode: Number(info.versionCode) };
  } catch {
    return null;
  }
}

export async function canInstallApk(): Promise<boolean> {
  if (!isNative()) return false;
  try {
    const res = await FxAutoTrade.canInstallPackages();
    return Boolean(res?.allowed);
  } catch {
    return false;
  }
}

export async function openInstallPermissionSettings(): Promise<void> {
  if (!isNative()) return;
  try {
    await FxAutoTrade.openInstallPermissionSettings();
  } catch {
    /* 설정 화면을 열 수 없는 기기 */
  }
}

/**
 * 앱 안에서 APK 다운로드 → 설치 화면.
 * 진행률(0~100)은 onProgress 로 흘려보낸다. 설치 권한이 없으면 needsPermission=true 로 돌아온다.
 */
export async function downloadAndInstallApk(
  url: string,
  onProgress?: (pct: number) => void,
): Promise<ApkInstallResult> {
  if (!isNative()) {
    window.open(url, '_blank', 'noopener');
    return { started: false };
  }
  let handle: { remove: () => Promise<void> } | null = null;
  if (onProgress) {
    try {
      handle = await FxAutoTrade.addListener('apkProgress', (data) => {
        if (typeof data?.progress === 'number') onProgress(Math.max(0, Math.min(100, data.progress)));
      });
    } catch {
      handle = null;
    }
  }
  try {
    return await FxAutoTrade.downloadAndInstallApk({ url, fileName: 'fx-scalp-bot.apk' });
  } finally {
    if (handle) void handle.remove();
  }
}
