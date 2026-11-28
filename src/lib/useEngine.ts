import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountSnapshot, AppSettings, Basket, ConnectionState, HistoryEntry, LogEntry, SpreadQuote, SymbolKey } from './types';
import { SYMBOLS, spreadFor } from './types';
import { MetaApiError, fetchPositions, fetchPrice } from './metaapi';
import { brokerFor } from './broker';
import { SYMBOL_KEYS, isWeekend, resolveBrokerSymbols } from './symbols';
import {
  ADD_ATR,
  MARGIN_USE,
  basketAction,
  buildBaskets,
  canAffordLeg,
  capLotByMargin,
  dynamicBaseLot,
  entryDecision,
  lotFromBase,
  momentumBreak,
  shouldAdd,
  totalPnl,
  type Indicators,
} from './strategy';
import type { Candle } from './metaapi';

export interface EngineState {
  connection: ConnectionState;
  error: string | null;
  account: AccountSnapshot | null;
  baskets: Basket[];
  candles: Partial<Record<SymbolKey, Candle[]>>;
  indicators: Partial<Record<SymbolKey, Indicators>>;
  signals: Partial<Record<SymbolKey, 'long' | 'short' | null>>;
  /** 종목별 실제 스프레드 (실계좌는 current-price, 가상 데모는 실측 기본값) */
  quotes: Partial<Record<SymbolKey, SpreadQuote>>;
  /** 종목별 시세(캔들) 조회 실패 사유 — 화면에 그대로 보여 신호를 계산할 수 없음을 알린다 */
  feedIssues: Partial<Record<SymbolKey, string>>;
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
  quotes: {},
  feedIssues: {},
  lastSync: null,
  busy: false,
};

const PEAK_KEY = 'fxs.peaks.v2';

function loadPeaks(): Partial<Record<SymbolKey, number>> {
  try {
    const raw = window.localStorage.getItem(PEAK_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<Record<SymbolKey, number>>;
    const out: Partial<Record<SymbolKey, number>> = {};
    (Object.keys(SYMBOLS) as SymbolKey[]).forEach((k) => {
      const v = parsed[k];
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    });
    return out;
  } catch {
    return {};
  }
}

function savePeaks(peaks: Partial<Record<SymbolKey, number>>) {
  try {
    window.localStorage.setItem(PEAK_KEY, JSON.stringify(peaks));
  } catch {
    /* 저장 실패는 치명적이지 않다 */
  }
}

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
  const signalSideRef = useRef<Partial<Record<SymbolKey, 'long' | 'short'>>>({});
  const candlesRef = useRef<Partial<Record<SymbolKey, Candle[]>>>({});
  const priceRef = useRef<Partial<Record<SymbolKey, number>>>({});
  const peaksRef = useRef<Partial<Record<SymbolKey, number>>>(loadPeaks());
  const startingBaskets = useRef<Set<SymbolKey>>(new Set());
  const lastMarginWarn = useRef<Partial<Record<SymbolKey, number>>>({});
  const accountIdRef = useRef<string>(settings.activeAccountId);
  const lastQuoteAt = useRef<Partial<Record<SymbolKey, number>>>({});
  const lastCandleErr = useRef<Partial<Record<SymbolKey, number>>>({});
  const weekendLogged = useRef<string>('');

  const log = useCallback(
    (level: LogEntry['level'], message: string) =>
      onLog({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now(), level, message }),
    [onLog],
  );

  const warnNoMargin = useCallback(
    (key: SymbolKey, text: string) => {
      const now = Date.now();
      const last = lastMarginWarn.current[key] ?? 0;
      if (now - last < 60000) return;
      lastMarginWarn.current[key] = now;
      log('warn', text);
    },
    [log],
  );

  // 휴장일에는 대체 심볼로 바뀐다(예: 주말 골드 GOLD365). 하루 단위로만 값이 바뀌므로 문자열 키로 고정한다.
  const dayKey = isWeekend() ? 'weekend' : 'weekday';
  const resolved = useMemo(
    () => resolveBrokerSymbols(settings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.symbolMap, settings.weekendSymbolMap, settings.useWeekendSymbol, dayKey],
  );
  const brokerSymbols = useMemo(() => {
    const map = {} as Record<SymbolKey, string>;
    for (const k of SYMBOL_KEYS) map[k] = resolved[k].symbol;
    return map;
  }, [resolved]);

  useEffect(() => {
    if (dayKey !== 'weekend' || weekendLogged.current === dayKey) return;
    weekendLogged.current = dayKey;
    const switched = SYMBOL_KEYS.filter((k) => resolved[k].weekend);
    if (switched.length === 0) return;
    log(
      'info',
      `주말 휴장 — ${switched.map((k) => `${SYMBOLS[k].name} ${resolved[k].base}→${resolved[k].symbol}`).join(', ')} 로 자동 전환했습니다.`,
    );
  }, [dayKey, log, resolved]);

  const enabledKeys = useMemo(
    () => (Object.keys(SYMBOLS) as SymbolKey[]).filter((k) => settings.enabled[k]),
    [settings.enabled],
  );

  // 계좌를 바꾸면 이전 계좌의 트레일링 기준(최고 수익)을 버린다.
  useEffect(() => {
    if (accountIdRef.current === settings.activeAccountId) return;
    accountIdRef.current = settings.activeAccountId;
    peaksRef.current = {};
    savePeaks(peaksRef.current);
  }, [settings.activeAccountId]);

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
      delete peaksRef.current[basket.symbol];
      savePeaks(peaksRef.current);
      log(
        'trade',
        `${SYMBOLS[basket.symbol].name} 전량 일괄 청산 · ${reason === 'TRAIL' ? `최고 수익 대비 되돌림 (최고 ${basket.peakPnl.toFixed(2)} → ${basket.pnl.toFixed(2)} USD)` : reason === 'MOMENTUM' ? '모멘텀 꺾임' : reason === 'SL' ? '손절 한도 도달' : '수동 청산'} (${basket.pnl.toFixed(2)} USD)`,
      );
    },
    // 표시 문구는 순수 문자열이므로 의존성에서 제외
    [log, recordClose],
  );

  const loadCandles = useCallback(
    async (key: SymbolKey, force = false) => {
      const s = settingsRef.current;
      const last = candleSeen.current[key] ?? 0;
      const isVirtual = s.mode === 'virtual';
      if (!force && !isVirtual && Date.now() - last < 30000) {
        const cached = indicatorsRef.current[key];
        const cachedSide = signalSideRef.current[key];
        return cached && cachedSide ? { side: cachedSide, ind: cached } : null;
      }
      candleSeen.current[key] = Date.now();
      try {
        const candles = await brokerFor(s).candles(brokerSymbols[key], 120);
        const sig = entryDecision(candles);
        if (!sig) return null;
        indicatorsRef.current[key] = sig.ind;
        signalSideRef.current[key] = sig.side;
        candlesRef.current[key] = candles;
        const lastClose = candles[candles.length - 1]?.c;
        if (Number.isFinite(lastClose)) priceRef.current[key] = lastClose as number;
        setState((prev) => ({
          ...prev,
          candles: { ...prev.candles, [key]: candles },
          indicators: { ...prev.indicators, [key]: sig.ind },
          signals: { ...prev.signals, [key]: sig.side },
          feedIssues: { ...prev.feedIssues, [key]: undefined },
        }));
        return sig;
      } catch (e) {
        const msg = errText(e);
        // 같은 실패를 매 주기로 쏟지 않는다(종목·5분에 한 번).
        if (Date.now() - (lastCandleErr.current[key] ?? 0) > 300000) {
          lastCandleErr.current[key] = Date.now();
          log('error', `${SYMBOLS[key].name} 시세(캔들) 조회 실패 — ${msg}`);
        }
        setState((prev) => ({ ...prev, feedIssues: { ...prev.feedIssues, [key]: msg } }));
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

      // 실제 스프레드 — 실계좌는 current-price 의 ask−bid, 가상 데모는 FxPro 실측 기본값.
      // 8초에 한 번만 조회해 호출 한도를 지키고, 실패해도 매매를 막지 않는다.
      const quoteKeys = new Set<SymbolKey>(enabledKeys);
      for (const p of account.positions) {
        for (const k of SYMBOL_KEYS) if (brokerSymbols[k] === p.symbol) quoteKeys.add(k);
      }
      const quoteUpdates: Partial<Record<SymbolKey, SpreadQuote>> = {};
      for (const key of quoteKeys) {
        const symbol = brokerSymbols[key];
        if (s.mode === 'live') {
          if (Date.now() - (lastQuoteAt.current[key] ?? 0) < 8000) continue;
          lastQuoteAt.current[key] = Date.now();
          try {
            const acc = s.accounts.find((a) => a.id === s.activeAccountId) ?? s.accounts[0];
            const q = await fetchPrice(
              { token: s.token.trim(), accountId: (acc?.id ?? s.activeAccountId).trim(), region: s.region },
              symbol,
            );
            if (q.ask > 0 && q.bid > 0) {
              quoteUpdates[key] = {
                symbol,
                bid: q.bid,
                ask: q.ask,
                spread: Number((q.ask - q.bid).toFixed(6)),
                at: Date.now(),
                source: 'live',
              };
            }
          } catch {
            /* 스프레드 표시만 건너뛴다 */
          }
        } else {
          const spread = spreadFor(key, symbol);
          quoteUpdates[key] = { symbol, bid: 0, ask: 0, spread, at: Date.now(), source: 'preset' };
        }
      }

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

      const baskets = buildBaskets(enabledKeys, account.positions, brokerSymbols, {
        equity: account.equity,
        atrs,
        peaks: peaksRef.current,
        leverage: account.leverage,
      });

      // 관측된 최고 합산 수익을 종목별로 이어서 기억한다(트레일링 기준).
      const nextPeaks: Partial<Record<SymbolKey, number>> = {};
      for (const basket of baskets) nextPeaks[basket.symbol] = basket.peakPnl;
      peaksRef.current = nextPeaks;
      savePeaks(nextPeaks);

      setState((prev) => ({
        ...prev,
        connection: 'online',
        error: null,
        account,
        baskets,
        quotes: Object.keys(quoteUpdates).length > 0 ? { ...prev.quotes, ...quoteUpdates } : prev.quotes,
        lastSync: Date.now(),
      }));

      if (!s.autoTrade) return;

      // 1) 트레일링 되돌림 · 모멘텀 꺾임 · 손절 한도 → 전량 일괄 청산
      let closedThisTick = false;
      for (const basket of baskets) {
        const momentum = momentumBreak(candlesRef.current[basket.symbol] ?? [], basket.side);
        const action = basketAction(basket, momentum);
        if (!action) continue;
        try {
          await closeBasket(basket, action);
          closedThisTick = true;
        } catch (e) {
          log('error', `${SYMBOLS[basket.symbol].name} 청산 실패 — ${errText(e)}`);
        }
      }
      if (closedThisTick) return;

      // 2) 유리한 방향(피라미딩)·불리한 방향(물타기) 모두 0.2 ATR마다 연속 진입
      //    단수 상한 없음 — 가용 증거금으로 0.01랏을 살 수 있는 한 계속 쌓는다.
      for (const basket of baskets) {
        const price = basket.legs[basket.legs.length - 1]?.currentPrice ?? 0;
        const ind = indicatorsRef.current[basket.symbol];
        if (!ind || price <= 0) continue;
        const affordable = canAffordLeg(basket.symbol, price, account.freeMargin, account.leverage);
        if (!shouldAdd(basket, price, ind.atr, affordable)) {
          if (!affordable) warnNoMargin(basket.symbol, `${SYMBOLS[basket.symbol].name} 가용 증거금 부족 — 추가 진입을 건너뜁니다.`);
          continue;
        }
        const lastOpen = basket.legs[basket.legs.length - 1]?.openPrice ?? price;
        const favorable = basket.side === 'long' ? price > lastOpen : price < lastOpen;
        const base = dynamicBaseLot(basket.symbol, price, account.equity, account.leverage);
        const wanted = lotFromBase(basket.symbol, base, basket.legs.length);
        const nextLot = capLotByMargin(basket.symbol, price, wanted, account.freeMargin, account.leverage);
        if (!(nextLot > 0)) {
          warnNoMargin(basket.symbol, `${SYMBOLS[basket.symbol].name} 가용 증거금 부족 — 추가 진입을 건너뜁니다.`);
          continue;
        }
        try {
          await broker.open(basket.brokerSymbol, basket.side, nextLot, 'FXS add');
          log(
            'trade',
            `${SYMBOLS[basket.symbol].name} ${basket.legs.length + 1}단 추가 진입 · ${nextLot}랏 (${ADD_ATR} ATR ${favorable ? '순행 피라미딩' : '역행 물타기'})`,
          );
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
        const refPrice = freshSignals[key]?.ind.close ?? priceRef.current[key] ?? 0;
        if (!(refPrice > 0)) continue;
        const wanted = lotFromBase(key, dynamicBaseLot(key, refPrice, account.equity, account.leverage), 0);
        const volume = capLotByMargin(key, refPrice, wanted, account.freeMargin, account.leverage);
        if (!(volume > 0)) {
          warnNoMargin(key, `${SYMBOLS[key].name} 가용 증거금 부족 — 진입을 건너뜁니다.`);
          continue;
        }
        startingBaskets.current.add(key);
        try {
          await broker.open(brokerSymbols[key], sig.side, volume, 'FXS entry');
          peaksRef.current[key] = 0;
          log('trade', `${SYMBOLS[key].name} ${sig.side === 'long' ? '매수' : '매도'} 즉시 진입 · ${volume}랏 (단기 모멘텀 · 마진 ${Math.round(MARGIN_USE * 100)}% 풀활용)`);
        } catch (e) {
          log('error', `${SYMBOLS[key].name} 진입 실패 — ${errText(e)}`);
        } finally {
          window.setTimeout(() => startingBaskets.current.delete(key), 3500);
        }
      }
    } catch (e) {
      setState((prev) => ({ ...prev, connection: 'error', error: errText(e) }));
    } finally {
      inFlight.current = false;
    }
  }, [brokerSymbols, closeBasket, enabledKeys, loadCandles, log, warnNoMargin]);

  // 주기 동기화
  useEffect(() => {
    const s = settingsRef.current;
    if (s.mode === 'live' && (!s.token.trim() || !s.activeAccountId.trim())) {
      setState((prev) => ({ ...prev, connection: 'unconfigured', account: null, baskets: [] }));
      return;
    }
    setState((prev) => ({ ...prev, connection: prev.account ? 'online' : 'connecting' }));
    void tick();
    const ms = Math.max(2, Math.min(60, settings.pollSec || 3)) * 1000;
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
      peaksRef.current = {};
      savePeaks(peaksRef.current);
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
    const leverage = state.account?.leverage ?? 100;
    // 잔고가 0이면 실제로 태울 수 있는 랏이 없으므로 표시하지 않는다.
    if (state.account && !(state.account.equity > 0)) return out;
    const equity = state.account?.equity ?? 10000;
    const priceOf = (k: SymbolKey) => {
      const cached = state.candles[k];
      const last = cached?.[cached.length - 1]?.c;
      if (Number.isFinite(last)) return last as number;
      const basket = state.baskets.find((b) => b.symbol === k);
      return basket?.legs[basket.legs.length - 1]?.currentPrice ?? NaN;
    };
    (Object.keys(SYMBOLS) as SymbolKey[]).forEach((k) => {
      const p = priceOf(k);
      if (Number.isFinite(p) && p > 0) out[k] = dynamicBaseLot(k, p as number, equity, leverage);
    });
    return out;
  }, [state.baskets, state.candles, state.account]);

  return { state, tick, connect, emergencyClose, closeOne, pnl, brokerSymbols, resolved, enabledKeys, baseLots };
}
