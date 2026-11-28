import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountSnapshot, AppSettings, Basket, ConnectionState, HistoryEntry, LogEntry, SymbolKey } from './types';
import { SYMBOLS } from './types';
import { MetaApiError, fetchPositions } from './metaapi';
import { brokerFor } from './broker';
import { basketAction, buildBaskets, dynamicBaseLot, dynamicLegLimit, entrySignal, lotForLeg, shouldAdd, totalPnl, type Indicators } from './strategy';
import type { Candle } from './metaapi';

export interface EngineState {
  connection: ConnectionState;
  error: string | null;
  account: AccountSnapshot | null;
  baskets: Basket[];
  candles: Partial<Record<SymbolKey, Candle[]>>;
  indicators: Partial<Record<SymbolKey, Indicators>>;
  signals: Partial<Record<SymbolKey, 'long' | 'short' | null>>;
  legLimits: Partial<Record<SymbolKey, number>>;
  lastSync: number | null;
  busy: boolean;
}

const initialState: EngineState = {
  connection: 'idle',
  error: null,
  account: null,
  baskets: [],
  candles: {},
  indicators: {},
  signals: {},
  legLimits: {},
  lastSync: null,
  busy: false,
};

function errText(e: unknown): string {
  if (e instanceof MetaApiError) return e.hint ? `${e.message} — ${e.hint}` : e.message;
  return e instanceof Error ? e.message : '알 수 없는 오류';
}

export function useEngine(
  settings: AppSettings,
  onLog: (entry: LogEntry) => void,
  onBasketClosed: (entry: HistoryEntry) => void,
) {
  const [state, setState] = useState<EngineState>(initialState);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const basketsRef = useRef<Basket[]>([]);
  basketsRef.current = state.baskets;
  const inFlight = useRef(false);
  const candleSeen = useRef<Partial<Record<SymbolKey, number>>>({});
  const indicatorsRef = useRef<Partial<Record<SymbolKey, Indicators>>>({});
  const priceRef = useRef<Partial<Record<SymbolKey, number>>>({});
  const startingBaskets = useRef<Set<SymbolKey>>(new Set());

  const log = useCallback(
    (level: LogEntry['level'], message: string) =>
      onLog({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now(), level, message }),
    [onLog],
  );

  const brokerSymbols = useMemo(() => {
    const map = {} as Record<SymbolKey, string>;
    (Object.keys(SYMBOLS) as SymbolKey[]).forEach((k) => {
      map[k] = (settings.symbolMap[k] || SYMBOLS[k].defaultSymbol).trim();
    });
    return map;
  }, [settings.symbolMap]);

  const enabledKeys = useMemo(
    () => (Object.keys(SYMBOLS) as SymbolKey[]).filter((k) => settings.enabled[k]),
    [settings.enabled],
  );

  const recordClose = useCallback(
    (basket: Basket, reason: HistoryEntry['reason']) => {
      const exitPrice = basket.legs.reduce((a, l) => a + l.currentPrice * l.volume, 0) / (basket.totalVolume || 1);
      onBasketClosed({
        id: `${basket.symbol}-${Date.now()}`,
        symbol: basket.symbol,
        side: basket.side,
        legs: basket.legs.length,
        volume: basket.totalVolume,
        avgEntry: basket.avgEntry,
        exitPrice,
        pnl: basket.pnl,
        reason,
        openedAt: Date.parse(basket.legs[0]?.time ?? '') || Date.now(),
        closedAt: Date.now(),
      });
    },
    [onBasketClosed],
  );

  const closeBasket = useCallback(
    async (basket: Basket, reason: HistoryEntry['reason']) => {
      const s = settingsRef.current;
      await brokerFor(s).closeSymbol(basket.brokerSymbol);
      recordClose(basket, reason);
      log(
        'trade',
        `${SYMBOLS[basket.symbol].name} 전량 일괄 청산 · ${reason === 'TP' ? '합산 목표 달성' : reason === 'SL' ? '손절 한도 도달' : '수동 청산'} (${basket.pnl.toFixed(2)} USD)`,
      );
    },
    [log, recordClose],
  );

  const loadCandles = useCallback(
    async (key: SymbolKey, force = false) => {
      const s = settingsRef.current;
      const last = candleSeen.current[key] ?? 0;
      const isVirtual = s.mode === 'virtual';
      if (!force && !isVirtual && Date.now() - last < 45000) {
        const cached = indicatorsRef.current[key];
        return cached ? { side: null as 'long' | 'short' | null, ind: cached } : null;
      }
      candleSeen.current[key] = Date.now();
      try {
        const candles = await brokerFor(s).candles(brokerSymbols[key], 120);
        const sig = entrySignal(candles);
        if (!sig) return null;
        indicatorsRef.current[key] = sig.ind;
        const lastClose = candles[candles.length - 1]?.c;
        if (Number.isFinite(lastClose)) priceRef.current[key] = lastClose as number;
        setState((prev) => ({
          ...prev,
          candles: { ...prev.candles, [key]: candles },
          indicators: { ...prev.indicators, [key]: sig.ind },
          signals: { ...prev.signals, [key]: sig.side },
        }));
        return sig;
      } catch (e) {
        log('error', `${SYMBOLS[key].name} 시세 조회 실패 — ${errText(e)}`);
        return null;
      }
    },
    [brokerSymbols, log],
  );

  /** 한 번 동기화 + 자동매매 판단 */
  const tick = useCallback(async () => {
    const s = settingsRef.current;
    if (inFlight.current) return;
    if (s.mode === 'live' && (!s.token.trim() || !s.activeAccountId.trim())) {
      setState((prev) => (prev.connection === 'unconfigured' ? prev : { ...prev, connection: 'unconfigured', error: null }));
      return;
    }
    inFlight.current = true;
    try {
      const broker = brokerFor(s);
      const account = await broker.account();

      // 시세(변동성)는 활성·보유 종목에 대해 주기적으로 갱신
      const needKeys = new Set<SymbolKey>(enabledKeys);
      for (const p of account.positions) {
        (Object.keys(SYMBOLS) as SymbolKey[]).forEach((k) => {
          if (brokerSymbols[k] === p.symbol) needKeys.add(k);
        });
      }
      const freshSignals: Partial<Record<SymbolKey, { side: 'long' | 'short' | null; ind: Indicators } | null>> = {};
      for (const key of needKeys) freshSignals[key] = await loadCandles(key);

      const atrs: Partial<Record<SymbolKey, number>> = {};
      (Object.keys(indicatorsRef.current) as SymbolKey[]).forEach((k) => {
        const ind = indicatorsRef.current[k];
        if (ind) atrs[k] = ind.atr;
      });

      const baskets = buildBaskets(enabledKeys, account.positions, brokerSymbols, { equity: account.equity, atrs });

      const legLimits: Partial<Record<SymbolKey, number>> = {};
      for (const basket of baskets) {
        const price = basket.legs[basket.legs.length - 1]?.currentPrice ?? basket.avgEntry;
        legLimits[basket.symbol] = dynamicLegLimit(account, basket.symbol, price, lotForLeg(basket.symbol, basket.legs.length, price, account.equity));
      }

      setState((prev) => ({
        ...prev,
        connection: 'online',
        error: null,
        account,
        baskets,
        legLimits,
        lastSync: Date.now(),
      }));

      if (!s.autoTrade) return;

      // 1) 합산 목표/손절 도달 → 전량 일괄 청산
      let closedThisTick = false;
      for (const basket of baskets) {
        const action = basketAction(basket);
        if (!action) continue;
        try {
          await closeBasket(basket, action);
          closedThisTick = true;
        } catch (e) {
          log('error', `${SYMBOLS[basket.symbol].name} 청산 실패 — ${errText(e)}`);
        }
      }
      if (closedThisTick) return;

      // 2) 불리한 방향이면 자동 유동 분할 추가
      for (const basket of baskets) {
        const price = basket.legs[basket.legs.length - 1]?.currentPrice ?? 0;
        const ind = indicatorsRef.current[basket.symbol];
        if (!ind || price <= 0) continue;
        const limit = legLimits[basket.symbol] ?? 1;
        if (!shouldAdd(basket, price, ind.atr, limit)) continue;
        try {
          const nextLot = lotForLeg(basket.symbol, basket.legs.length, price, account.equity);
          await broker.open(basket.brokerSymbol, basket.side, nextLot, 'FXS add');
          log('trade', `${SYMBOLS[basket.symbol].name} ${basket.legs.length + 1}단 추가 진입 · ${nextLot}랏`);
        } catch (e) {
          log('error', `${SYMBOLS[basket.symbol].name} 추가 진입 실패 — ${errText(e)}`);
        }
      }

      // 3) 비어 있는 종목은 진입 신호 확인
      const openSymbols = new Set(baskets.map((b) => b.symbol));
      for (const key of enabledKeys) {
        if (openSymbols.has(key) || startingBaskets.current.has(key)) continue;
        const sig = freshSignals[key];
        if (!sig || !sig.side) continue;
        startingBaskets.current.add(key);
        try {
          const refPrice = freshSignals[key]?.ind.close ?? priceRef.current[key] ?? 0;
          if (!(refPrice > 0)) continue;
          const volume = lotForLeg(key, 0, refPrice, account.equity);
          await broker.open(brokerSymbols[key], sig.side, volume, 'FXS entry');
          log('trade', `${SYMBOLS[key].name} ${sig.side === 'long' ? '매수' : '매도'} 진입 · ${volume}랏 (RSI ${sig.ind.rsi.toFixed(1)})`);
        } catch (e) {
          log('error', `${SYMBOLS[key].name} 진입 실패 — ${errText(e)}`);
        } finally {
          window.setTimeout(() => startingBaskets.current.delete(key), 20000);
        }
      }
    } catch (e) {
      setState((prev) => ({ ...prev, connection: 'error', error: errText(e) }));
    } finally {
      inFlight.current = false;
    }
  }, [brokerSymbols, closeBasket, enabledKeys, loadCandles, log]);

  // 주기 동기화
  useEffect(() => {
    const s = settingsRef.current;
    if (s.mode === 'live' && (!s.token.trim() || !s.activeAccountId.trim())) {
      setState((prev) => ({ ...prev, connection: 'unconfigured', account: null, baskets: [] }));
      return;
    }
    setState((prev) => ({ ...prev, connection: prev.account ? 'online' : 'connecting' }));
    void tick();
    const ms = Math.max(3, Math.min(60, settings.pollSec || 5)) * 1000;
    const id = window.setInterval(() => void tick(), ms);
    return () => window.clearInterval(id);
  }, [settings.token, settings.activeAccountId, settings.mode, settings.region, settings.pollSec, tick]);

  const connect = useCallback(async () => {
    setState((prev) => ({ ...prev, connection: 'connecting', error: null }));
    candleSeen.current = {};
    await tick();
  }, [tick]);

  const emergencyClose = useCallback(async () => {
    setState((prev) => ({ ...prev, busy: true }));
    try {
      const s = settingsRef.current;
      const broker = brokerFor(s);
      for (const basket of basketsRef.current) {
        try {
          await closeBasket(basket, 'MANUAL');
        } catch (e) {
          log('error', `${SYMBOLS[basket.symbol].name} 청산 실패 — ${errText(e)}`);
        }
      }
      if (s.mode === 'live') {
        const acc = s.accounts.find((a) => a.id === s.activeAccountId);
        const positions = await fetchPositions({ token: s.token, accountId: acc?.id ?? s.activeAccountId, region: s.region });
        const left = positions.filter((p) => Object.values(brokerSymbols).includes(p.symbol));
        if (left.length === 0) log('info', '모든 포지션이 청산되었습니다.');
        else log('warn', `정리되고 남은 포지션 ${left.length}건이 있습니다.`);
      } else {
        log('info', `${broker.label} 모드에서 모든 포지션을 청산했습니다.`);
      }
      await tick();
    } catch (e) {
      log('error', `전량 청산 실패 — ${errText(e)}`);
    } finally {
      setState((prev) => ({ ...prev, busy: false }));
    }
  }, [brokerSymbols, closeBasket, log, tick]);

  const closeOne = useCallback(
    async (basket: Basket) => {
      try {
        await closeBasket(basket, 'MANUAL');
        await tick();
      } catch (e) {
        log('error', `${SYMBOLS[basket.symbol].name} 청산 실패 — ${errText(e)}`);
      }
    },
    [closeBasket, log, tick],
  );

  const pnl = totalPnl(state.baskets);
  const baseLots = useMemo(() => {
    const out = {} as Partial<Record<SymbolKey, number>>;
    const priceOf = (k: SymbolKey) => {
      const cached = state.candles[k];
      const last = cached?.[cached.length - 1]?.c;
      if (Number.isFinite(last)) return last as number;
      const basket = state.baskets.find((b) => b.symbol === k);
      return basket?.legs[basket.legs.length - 1]?.currentPrice ?? NaN;
    };
    (Object.keys(SYMBOLS) as SymbolKey[]).forEach((k) => {
      const p = priceOf(k);
      if (Number.isFinite(p) && p > 0) out[k] = dynamicBaseLot(k, p as number, state.account?.equity ?? 10000);
    });
    return out;
  }, [state.baskets, state.candles, state.account]);

  return { state, tick, connect, emergencyClose, closeOne, pnl, brokerSymbols, enabledKeys, baseLots };
}
