import { Capacitor, registerPlugin } from '@capacitor/core';

export interface FxAutoTradePlugin {
  start(options: { config: string }): Promise<{ running: boolean }>;
  stop(): Promise<{ running: boolean }>;
  status(): Promise<{ running: boolean }>;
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
