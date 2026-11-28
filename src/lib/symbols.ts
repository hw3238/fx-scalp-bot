import {
  ALTERNATE_SYMBOLS,
  DEFAULT_SETTINGS,
  LEGACY_SYMBOL_NAMES,
  SYMBOLS,
  type AppSettings,
  type SymbolKey,
} from './types';

export const SYMBOL_KEYS = Object.keys(SYMBOLS) as SymbolKey[];

/** FxPro-MT5 서버 시간(UTC+2) 기준으로 금·외환 휴장일(토·일)인지 본다. */
export function isWeekend(now = Date.now(), serverOffsetHours = 2): boolean {
  const day = new Date(now + serverOffsetHours * 3600_000).getUTCDay();
  return day === 0 || day === 6;
}

export function weekendSymbolFor(key: SymbolKey, settings: AppSettings): string {
  if (!settings.useWeekendSymbol) return '';
  const configured = (settings.weekendSymbolMap?.[key] ?? '').trim();
  if (configured) return configured.toUpperCase();
  return ALTERNATE_SYMBOLS[key]?.symbol ?? '';
}

export interface ResolvedSymbol {
  /** 실제로 주문·시세 조회에 쓰는 브로커 심볼명 */
  symbol: string;
  /** 휴장 대체 심볼로 바뀌었는지 */
  weekend: boolean;
  /** 사용자가 지정한(휴장 전) 심볼명 */
  base: string;
}

/**
 * 화면·엔진이 함께 쓰는 심볼 해석.
 * FxPro-MT5(515860831)에는 XAUUSD·BTCUSD가 없고 GOLD·BITCOIN·EURUSD가 있다.
 * 골드는 주말에 GOLD가 휴장이라 GOLD365로 자동 전환한다(설정에서 끌 수 있다).
 */
export function resolveBrokerSymbols(settings: AppSettings, now = Date.now()): Record<SymbolKey, ResolvedSymbol> {
  const weekend = isWeekend(now);
  const out = {} as Record<SymbolKey, ResolvedSymbol>;
  for (const key of SYMBOL_KEYS) {
    const raw = (settings.symbolMap?.[key] || SYMBOLS[key].defaultSymbol).trim().toUpperCase();
    // v1.0.2에서 저장된 XAUUSD·BTCUSD는 이 계좌에 없다 — 마이그레이션 전이라도 실제 심볼로 해석한다.
    const base = (LEGACY_SYMBOL_NAMES[key] ?? []).includes(raw) || !raw ? SYMBOLS[key].defaultSymbol : raw;
    const alt = weekend ? weekendSymbolFor(key, settings) : '';
    out[key] = alt
      ? { symbol: alt, weekend: true, base }
      : { symbol: base, weekend: false, base };
  }
  return out;
}

/** 브로커 심볼명 → 앱 종목 키 (가상 데모·포지션 되짚기에 쓴다) */
export function keyForBrokerSymbol(symbol: string, settings?: AppSettings): SymbolKey | undefined {
  const name = symbol.trim().toUpperCase();
  const resolved = settings ? resolveBrokerSymbols(settings) : null;
  for (const key of SYMBOL_KEYS) {
    if (resolved && resolved[key].symbol === name) return key;
    if (SYMBOLS[key].defaultSymbol === name) return key;
    const alt = ALTERNATE_SYMBOLS[key];
    if (alt && alt.symbol === name) return key;
    if ((settings?.symbolMap?.[key] ?? '').trim().toUpperCase() === name) return key;
    // v1.0.2까지 이 계좌에 없는 이름(XAUUSD·BTCUSD)으로 쌓인 포지션도 같은 종목으로 본다.
    if (name && (LEGACY_SYMBOL_NAMES[key] ?? []).includes(name)) return key;
  }
  return undefined;
}

/**
 * 저장된 설정을 현재 기본값에 맞춘다.
 * v1.0.2까지 저장된 symbolMap(XAUUSD·BTCUSD)은 이 계좌에 없는 심볼이므로 GOLD·BITCOIN으로 옮긴다.
 */
export function migrateSettings(settings: AppSettings): AppSettings {
  const symbolMap = { ...DEFAULT_SETTINGS.symbolMap, ...(settings.symbolMap ?? {}) };
  const weekendSymbolMap = { ...DEFAULT_SETTINGS.weekendSymbolMap, ...(settings.weekendSymbolMap ?? {}) };
  let changed = !settings.weekendSymbolMap || settings.useWeekendSymbol === undefined;
  for (const key of SYMBOL_KEYS) {
    const value = (symbolMap[key] ?? '').trim().toUpperCase();
    const legacy = LEGACY_SYMBOL_NAMES[key] ?? [];
    if (legacy.includes(value)) {
      symbolMap[key] = SYMBOLS[key].defaultSymbol;
      changed = true;
    } else {
      symbolMap[key] = value;
    }
    if (!weekendSymbolMap[key]) weekendSymbolMap[key] = DEFAULT_SETTINGS.weekendSymbolMap[key] ?? '';
  }
  if (!changed) {
    return settings.enable1m === undefined || settings.enable5m === undefined
      ? { ...settings, enable1m: settings.enable1m ?? true, enable5m: settings.enable5m ?? true }
      : settings;
  }
  return {
    ...settings,
    symbolMap,
    weekendSymbolMap,
    useWeekendSymbol: settings.useWeekendSymbol ?? true,
    enable1m: settings.enable1m ?? true,
    enable5m: settings.enable5m ?? true,
  };
}

/** 설정에 없는 예전 심볼명이 남아 있는지 (FxPro 실계좌에서 404가 나는 이름) */
export function legacySymbolWarnings(settings: AppSettings): { key: SymbolKey; value: string; fix: string }[] {
  const out: { key: SymbolKey; value: string; fix: string }[] = [];
  for (const key of SYMBOL_KEYS) {
    const value = (settings.symbolMap?.[key] ?? '').trim().toUpperCase();
    if ((LEGACY_SYMBOL_NAMES[key] ?? []).includes(value)) {
      out.push({ key, value: value || '(빈 값)', fix: SYMBOLS[key].defaultSymbol });
    }
  }
  return out;
}

/** 스프레드를 화면에 쓸 문자열로 (골드 $0.34 · 유로 0.00007 · 비트코인 $15.00) */
export function spreadText(key: SymbolKey, spread: number): string {
  if (!Number.isFinite(spread) || spread <= 0) return '—';
  if (key === 'XAUUSD') return `$${spread.toFixed(2)}`;
  if (key === 'BTCUSD') return `$${spread.toFixed(2)}`;
  return spread.toFixed(5);
}

/** 스프레드를 계약 단위 손익(USD)으로 — 1랏 기준 왕복 비용 */
export function spreadCostPerLot(key: SymbolKey, spread: number): number {
  return spread * SYMBOLS[key].contractSize;
}
