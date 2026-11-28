import { useCallback, useEffect, useRef, useState } from 'react';
import type { HistoryEntry, LogEntry, Position } from './types';
import { SYMBOLS, type AppSettings, type SymbolKey } from './types';

const rnd = (seed: number) => {
  let s = seed;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
};

export function demoPositions(now = Date.now()): Position[] {
  return [
    {
      id: 'demo-1', symbol: 'XAUUSD', type: 'POSITION_TYPE_BUY', volume: 0.02,
      openPrice: 3661.4, currentPrice: 3665.2, unrealizedProfit: 3.6,
      time: new Date(now - 11 * 60000).toISOString(), comment: 'FXS',
    },
    {
      id: 'demo-2', symbol: 'XAUUSD', type: 'POSITION_TYPE_BUY', volume: 0.02,
      openPrice: 3657.8, currentPrice: 3665.2, unrealizedProfit: 9.1,
      time: new Date(now - 7 * 60000).toISOString(), comment: 'FXS',
    },
    {
      id: 'demo-3', symbol: 'BTCUSD', type: 'POSITION_TYPE_BUY', volume: 0.13,
      openPrice: 59720, currentPrice: 59948, unrealizedProfit: 13.4,
      time: new Date(now - 3 * 60000).toISOString(), comment: 'FXS',
    },
  ];
}

export function demoCandles(symbol: SymbolKey, now = Date.now()) {
  const base: Record<SymbolKey, number> = { XAUUSD: 3665, BTCUSD: 59900, EURUSD: 1.0842 };
  const vol: Record<SymbolKey, number> = { XAUUSD: 2.4, BTCUSD: 90, EURUSD: 0.0012 };
  const rand = rnd(symbol === 'XAUUSD' ? 7 : symbol === 'BTCUSD' ? 21 : 3);
  const out = [];
  let price = base[symbol] - vol[symbol] * 4;
  for (let i = 120; i > 0; i--) {
    const o = price;
    const drift = (rand() - 0.48) * vol[symbol];
    const c = o + drift;
    const h = Math.max(o, c) + rand() * vol[symbol] * 0.4;
    const l = Math.min(o, c) - rand() * vol[symbol] * 0.4;
    out.push({ t: now - i * 5 * 60000, o, h, l, c, v: Math.round(rand() * 100) + 10 });
    price = c;
  }
  return out;
}

export function useDemoHistory(now = Date.now()): HistoryEntry[] {
  return [
    { id: 'h1', symbol: 'XAUUSD', side: 'long', legs: 2, volume: 0.04, avgEntry: 3652.1, exitPrice: 3658.4, pnl: 26.0, reason: 'TRAIL', openedAt: now - 46 * 60000, closedAt: now - 31 * 60000 },
    { id: 'h2', symbol: 'BTCUSD', side: 'short', legs: 1, volume: 0.13, avgEntry: 60110, exitPrice: 59918, pnl: 24.96, reason: 'TRAIL', openedAt: now - 92 * 60000, closedAt: now - 74 * 60000 },
    { id: 'h3', symbol: 'XAUUSD', side: 'long', legs: 3, volume: 0.05, avgEntry: 3641.2, exitPrice: 3638.9, pnl: 26.0, reason: 'TRAIL', openedAt: now - 160 * 60000, closedAt: now - 128 * 60000 },
  ];
}

export function usePersistentState<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return initial;
      const parsed = JSON.parse(raw) as T;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !Array.isArray(initial)) {
        return { ...(initial as object), ...(parsed as object) } as T;
      }
      return parsed;
    } catch {
      return initial;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* 저장 공간 부족 등은 무시 */
    }
  }, [key, value]);

  return [value, setValue];
}

export function useClock(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function useNowRef() {
  const ref = useRef(Date.now());
  ref.current = Date.now();
  return ref;
}

export const symbolKeys = Object.keys(SYMBOLS) as SymbolKey[];

export function mkLog(level: LogEntry['level'], message: string): LogEntry {
  return { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: Date.now(), level, message };
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function useSafeCallback<A extends unknown[]>(fn: (...args: A) => void | Promise<void>): (...args: A) => void {
  return useCallback((...args: A) => {
    void Promise.resolve()
      .then(() => fn(...args))
      .catch(() => undefined);
  }, [fn]);
}

export type { AppSettings };
