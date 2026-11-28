import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountSnapshot, AppSettings, Basket, ConnectionState, HistoryEntry, LogEntry, SpreadQuote, SymbolKey } from './types';
import { SYMBOLS, spreadFor } from './types';
import { MetaApiError, fetchPositions, fetchPrice, type Candle } from './metaapi';
import { brokerFor } from './broker';
import { SYMBOL_KEYS, isWeekend, resolveBrokerSymbols } from './symbols';
import {
  ADD_ATR,
  basketAction,
  buildBaskets,
  canAffordLeg,
  capLotByMargin,
  dynamicBaseLot,
  lotFromBase,
  momentumBreak,
  totalPnl,
  type Indicators,
  type TrailingConfig,
} from './strategy';
import {
  DEFAULT_POLICY,
  STRATEGY_BY_ID,
  buildMtf,
  canSwitch,
  evaluatePool,
  judgePerformance,
  m5Trend,
  performance,
  pickReplacement,
  signalAt,
  type MtfIndicators,
  type PoolScore,
  type SignalDetail,
  type StrategyId,
  type SwitchRecord,
  type TradeOutcome,
  isStrategyId,
} from './strategies';

export interface TfSignal {
  /** 1분봉 트리거 (활성 기법의 방향) */
  m1: 'long' | 'short' | null;
  /** 5분봉 방향 */
  m5: 'up' | 'down' | 'flat';
}

export interface EngineState {
  connection: ConnectionState;
  error: string | null;
  account: AccountSnapshot | null;
  baskets: Basket[];
  /** 5분봉 (기존 화면 호환) */
  candles: Partial<Record<SymbolKey, Candle[]>>;
  /** 1분봉 (v1.0.5) */
  candles1m: Partial<Record<SymbolKey, Candle[]>>;
  indicators: Partial<Record<SymbolKey, Indicators>>;
  /** 활성 기법의 1분봉 신호 */
  signals: Partial<Record<SymbolKey, 'long' | 'short' | null>>;
  /** 1분봉·5분봉 신호 상태 */
  tfSignals: Partial<Record<SymbolKey, TfSignal>>;
  /** 종목별 실제 스프레드 (실계좌는 current-price, 가상 데모는 실측 기본값) */
  quotes: Partial<Record<SymbolKey, SpreadQuote>>;
  /** 종목별 시세(캔들) 조회 실패 사유 */
  feedIssues: Partial<Record<SymbolKey, string>>;
  /** 종목별 진입 대기 사유 (신호 없음·변동성 부족 등) */
  waitNotes: Partial<Record<SymbolKey, string>>;
  /** 현재 실행 중인 매매기법 */
  strategy: StrategyId;
  /** 활성 기법의 최근 실시간 성적 */
  strategyPerf: ReturnType<typeof performance>;
  /** 기법 풀 실시간 백테스트 점수 */
  strategyScores: PoolScore[];
  /** 자동·수동 교체 이력 (최신 순) */
  switches: SwitchRecord[];
  lastSync: number | null;
  busy: boolean;
}

const initialState: EngineState = {
  connection: 'idle',
  error: null,
  account: null,
  baskets: [],
  candles: {},
  candles1m: {},
  indicators: {},
  signals: {},
  tfSignals: {},
  quotes: {},
  feedIssues: {},
  waitNotes: {},
  strategy: 'bb-rsi-reversal',
  strategyPerf: { trades: 0, wins: 0, winRate: 0, profitFactor: 0, streak: 0, netPnl: 0 },
  strategyScores: [],
  switches: [],
  lastSync: null,
  busy: false,
};

const PEAK_KEY = 'fxs.peaks.v2';
const STRATEGY_KEY = 'fxs.strategy.v1';
const OUTCOMES_KEY = 'fxs.strategy.trades.v1';
const MAX_OUTCOMES = 60;
const SCORE_WINDOW_M1 = 600;

interface StrategyStore {
  activeId: StrategyId;
  lastSwitchAt: number;
  switches: SwitchRecord[];
}

const DEFAULT_STORE: StrategyStore = { activeId: 'bb-rsi-reversal', lastSwitchAt: 0, switches: [] };

function loadStrategyStore(): StrategyStore {
  try {
    const raw = window.localStorage.getItem(STRATEGY_KEY);
    if (!raw) return DEFAULT_STORE;
    const parsed = JSON.parse(raw) as Partial<StrategyStore>;
    return {
      activeId: isStrategyId(parsed.activeId) ? parsed.activeId : DEFAULT_STORE.activeId,
      lastSwitchAt: Number.isFinite(parsed.lastSwitchAt) ? Number(parsed.lastSwitchAt) : 0,
      switches: Array.isArray(parsed.switches) ? parsed.switches.slice(0, 20) : [],
    };
  } catch {
    return DEFAULT_STORE;
  }
}

function saveStrategyStore(store: StrategyStore) {
  try {
    window.localStorage.setItem(STRATEGY_KEY, JSON.stringify(store));
  } catch {
    /* 저장 실패는 치명적이지 않다 */
  }
}

function loadOutcomes(): TradeOutcome[] {
  try {
    const raw = window.localStorage.getItem(OUTCOMES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as TradeOutcome[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((o) => o && typeof o.pnl === 'number' && typeof o.at === 'number')
      .map((o) => ({ ...o, strategyId: isStrategyId(o.strategyId) ? o.strategyId : 'bb-rsi-reversal' }))
      .slice(-MAX_OUTCOMES);
  } catch {
    return [];
  }
}

function saveOutcomes(rows: TradeOutcome[]) {
  try {
    window.localStorage.setItem(OUTCOMES_KEY, JSON.stringify(rows.slice(-MAX_OUTCOMES)));
  } catch {
    /* 저장 실패는 치명적이지 않다 */
  }
}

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

const cfgOf = (id: StrategyId): TrailingConfig => {
  const p = STRATEGY_BY_ID[id].params;
  return { tpAtr: p.tpAtr, slAtr: p.slAtr, armAtr: p.armAtr, giveBackAtr: p.giveBackAtr, beAtr: p.beAtr, trailAtr: p.trailAtr };
};

export function useEngine(
  settings: AppSettings,
  onLog: (entry: LogEntry) => void,
  onBasketClosed: (entry: HistoryEntry) => void,
) {
  const store = useRef<StrategyStore>(loadStrategyStore());
  const outcomes = useRef<TradeOutcome[]>(loadOutcomes());
  const [state, setState] = useState<EngineState>(() => ({
    ...initialState,
    strategy: store.current.activeId,
    switches: store.current.switches,
    strategyPerf: performance(outcomes.current.filter((o) => o.strategyId === store.current.activeId)),
  }));
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const basketsRef = useRef<Basket[]>([]);
  basketsRef.current = state.baskets;
  const inFlight = useRef(false);
  const candleSeen = useRef<Partial<Record<SymbolKey, number>>>({});
  const indicatorsRef = useRef<Partial<Record<SymbolKey, Indicators>>>({});
  const signalSideRef = useRef<Partial<Record<SymbolKey, 'long' | 'short'>>>({});
  const candlesRef = useRef<Partial<Record<SymbolKey, Candle[]>>>({});
  const candles1mRef = useRef<Partial<Record<SymbolKey, Candle[]>>>({});
  const mtfRef = useRef<Partial<Record<SymbolKey, MtfIndicators>>>({});
  const quotesRef = useRef<Partial<Record<SymbolKey, SpreadQuote>>>({});
  const basketStrategyRef = useRef<Partial<Record<SymbolKey, StrategyId>>>({});
  const priceRef = useRef<Partial<Record<SymbolKey, number>>>({});
  const peaksRef = useRef<Partial<Record<SymbolKey, number>>>(loadPeaks());
  const basketCfgRef = useRef<Partial<Record<SymbolKey, TrailingConfig>>>({});
  const startingBaskets = useRef<Set<SymbolKey>>(new Set());
  const lastMarginWarn = useRef<Partial<Record<SymbolKey, number>>>({});
  const accountIdRef = useRef<string>(settings.activeAccountId);
  const lastQuoteAt = useRef<Partial<Record<SymbolKey, number>>>({});
  const lastCandleErr = useRef<Partial<Record<SymbolKey, number>>>({});
  const weekendLogged = useRef<string>('');
  const lastScoreAt = useRef(0);
  const scoresRef = useRef<PoolScore[]>([]);
  const strategyRef = useRef<StrategyId>(store.current.activeId);
  strategyRef.current = state.strategy;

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

  useEffect(() => {
    if (accountIdRef.current === settings.activeAccountId) return;
    accountIdRef.current = settings.activeAccountId;
    peaksRef.current = {};
    savePeaks(peaksRef.current);
  }, [settings.activeAccountId]);

  /** 활성 기법 신호를 캐시된 지표에서 다시 계산한다(교체 직후 호출). */
  const refreshSignals = useCallback(() => {
    const id = strategyRef.current;
    const sigs: Partial<Record<SymbolKey, 'long' | 'short' | null>> = {};
    const tfs: Partial<Record<SymbolKey, TfSignal>> = {};
    const notes: Partial<Record<SymbolKey, string>> = {};
    for (const key of SYMBOL_KEYS) {
      const ind = mtfRef.current[key];
      if (!ind) continue;
      const idx = ind.n >= 2 ? ind.n - 2 : -1;
      const detail: SignalDetail = idx >= 0 ? signalAt(id, ind, idx) : { side: null, trend: 'flat', trigger: false };
      sigs[key] = detail.side;
      tfs[key] = { m1: detail.side, m5: detail.trend };
      if (!detail.side) {
        notes[key] = detail.trend === 'up' || detail.trend === 'down' ? '1분봉 트리거 대기' : '5분봉 방향 확인 중';
      }
    }
    setState((prev) => ({ ...prev, signals: sigs, tfSignals: tfs, waitNotes: notes }));
  }, []);

  /** 기법 교체 (자동·수동 공통) */
  const applySwitch = useCallback(
    (to: StrategyId, reason: string, mode: SwitchRecord['mode'], challenger?: PoolScore, now = Date.now()) => {
      const from = strategyRef.current;
      if (from === to) return;
      const perf = performance(outcomes.current.filter((o) => o.strategyId === from));
      const record: SwitchRecord = {
        at: now,
        from,
        to,
        reason,
        challengerScore: challenger ? Number(challenger.score.toFixed(1)) : 0,
        challengerWinRate: challenger ? Number((challenger.winRate * 100).toFixed(1)) : 0,
        fromWinRate: Number((perf.winRate * 100).toFixed(1)),
        fromTrades: perf.trades,
        mode,
      };
      store.current = { activeId: to, lastSwitchAt: now, switches: [record, ...store.current.switches].slice(0, 20) };
      saveStrategyStore(store.current);
      strategyRef.current = to;
      setState((prev) => ({
        ...prev,
        strategy: to,
        switches: store.current.switches,
        strategyPerf: performance(outcomes.current.filter((o) => o.strategyId === to)),
      }));
      refreshSignals();
      log(
        mode === 'auto' ? 'warn' : 'info',
        `${mode === 'auto' ? '매매기법 자동 교체' : '매매기법 변경'} — ${STRATEGY_BY_ID[from].short} → ${STRATEGY_BY_ID[to].short} · ${reason}` +
          (challenger ? ` (새 기법 최근 백테스트 승률 ${(challenger.winRate * 100).toFixed(1)}% · 점수 ${challenger.score.toFixed(1)})` : ''),
      );
    },
    [log, refreshSignals],
  );

  /** 수동 교체 (화면에서) */
  const switchStrategy = useCallback(
    (to: StrategyId) => {
      if (to === strategyRef.current) return;
      applySwitch(to, '사용자 선택', 'manual');
    },
    [applySwitch],
  );

  const recordClose = useCallback(
    (basket: Basket, reason: HistoryEntry['reason'], strategyId: StrategyId) => {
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
        strategyId,
        openedAt: Date.parse(basket.legs[0]?.time ?? '') || Date.now(),
        closedAt: Date.now(),
      });
      // 기법 성적 — 수동 청산은 기법의 결과가 아니므로 제외한다.
      if (reason !== 'MANUAL') {
        const rows = [
          ...outcomes.current,
          { strategyId, symbol: basket.symbol, win: basket.pnl > 0, pnl: basket.pnl, at: Date.now() },
        ].slice(-MAX_OUTCOMES);
        outcomes.current = rows;
        saveOutcomes(rows);
        setState((prev) => ({ ...prev, strategyPerf: performance(rows.filter((o) => o.strategyId === strategyRef.current)) }));
      }
    },
    [onBasketClosed],
  );

  const closeBasket = useCallback(
    async (basket: Basket, reason: HistoryEntry['reason']) => {
      const s = settingsRef.current;
      const strategyId = basketStrategyRef.current[basket.symbol] ?? strategyRef.current;
      await brokerFor(s).closeSymbol(basket.brokerSymbol);
      recordClose(basket, reason, strategyId);
      delete peaksRef.current[basket.symbol];
      delete basketCfgRef.current[basket.symbol];
      delete basketStrategyRef.current[basket.symbol];
      savePeaks(peaksRef.current);
      const why =
        reason === 'TP'
          ? `기법 익절선 도달 (${basket.tpUsd.toFixed(2)} USD)`
          : reason === 'TRAIL'
            ? `최고 수익 대비 되돌림 (최고 ${basket.peakPnl.toFixed(2)} → ${basket.pnl.toFixed(2)} USD)`
            : reason === 'MOMENTUM'
              ? '모멘텀 꺾임'
              : reason === 'SL'
                ? '손절 한도 도달'
                : '수동 청산';
      log('trade', `${SYMBOLS[basket.symbol].name} 전량 일괄 청산 · ${why} (${basket.pnl.toFixed(2)} USD)`);
    },
    // 표시 문구는 순수 문자열이므로 의존성에서 제외
    [log, recordClose],
  );

  /** 1분봉 + 5분봉 동시 조회 · 활성 기법 신호 계산 */
  const loadMtf = useCallback(
    async (key: SymbolKey, force = false) => {
      const s = settingsRef.current;
      const last = candleSeen.current[key] ?? 0;
      const isVirtual = s.mode === 'virtual';
      const ttl = isVirtual ? 0 : 15000;
      if (!force && Date.now() - last < ttl) {
        const ind = mtfRef.current[key];
        if (!ind) return null;
        const idx = ind.n >= 2 ? ind.n - 2 : -1;
        return idx >= 0 ? signalAt(strategyRef.current, ind, idx) : null;
      }
      candleSeen.current[key] = Date.now();
      try {
        const broker = brokerFor(s);
        const { m1, m5 } = await broker.mtf(brokerSymbols[key], 240, 120);
        if (m1.length < 60 || m5.length < 30) {
          setState((prev) => ({ ...prev, feedIssues: { ...prev.feedIssues, [key]: '1분봉·5분봉 데이터가 부족합니다.' } }));
          return null;
        }
        const ind = buildMtf(m1, m5);
        mtfRef.current[key] = ind;
        candlesRef.current[key] = m5;
        candles1mRef.current[key] = m1;
        const idx = m1.length - 2;
        const detail = signalAt(strategyRef.current, ind, idx);
        const atr1 = ind.m1.atr[idx];
        const close = ind.m1.close[idx];
        if (Number.isFinite(atr1)) {
          indicatorsRef.current[key] = {
            bbMid: ind.m1.bbMid[idx],
            bbUpper: ind.m1.bbUpper[idx],
            bbLower: ind.m1.bbLower[idx],
            rsi: ind.m1.rsi[idx],
            atr: atr1,
            close,
          };
        }
        if (detail.side) signalSideRef.current[key] = detail.side;
        else delete signalSideRef.current[key];
        if (Number.isFinite(close)) priceRef.current[key] = close;
        setState((prev) => ({
          ...prev,
          candles: { ...prev.candles, [key]: m5 },
          candles1m: { ...prev.candles1m, [key]: m1 },
          indicators: { ...prev.indicators, [key]: indicatorsRef.current[key] as Indicators },
          signals: { ...prev.signals, [key]: detail.side },
          tfSignals: { ...prev.tfSignals, [key]: { m1: detail.side, m5: detail.trend } },
          waitNotes: {
            ...prev.waitNotes,
            [key]: detail.side
              ? '진입 신호'
              : detail.trend === 'up' || detail.trend === 'down'
                ? '1분봉 트리거 대기'
                : '5분봉 방향 확인 중',
          },
          feedIssues: { ...prev.feedIssues, [key]: undefined },
        }));
        return detail;
      } catch (e) {
        const msg = errText(e);
        if (Date.now() - (lastCandleErr.current[key] ?? 0) > 300000) {
          lastCandleErr.current[key] = Date.now();
          log('error', `${SYMBOLS[key].name} 시세(1분·5분봉) 조회 실패 — ${msg}`);
        }
        setState((prev) => ({ ...prev, feedIssues: { ...prev.feedIssues, [key]: msg } }));
        return null;
      }
    },
    [brokerSymbols, log],
  );

  /** 기법 풀 실시간 점수 — 최근 1분봉으로 각 기법을 다시 돌려 순위를 낸다. */
  const scorePool = useCallback(() => {
    const frames = [];
    for (const key of enabledKeys) {
      if (!mtfRef.current[key]) continue;
      const m1 = candles1mRef.current[key];
      const m5 = candlesRef.current[key];
      if (!m1 || !m5 || m1.length < 120 || m5.length < 40) continue;
      const quote = quotesRef.current[key];
      const spread = quote?.spread ?? spreadFor(key, brokerSymbols[key]);
      frames.push({ symbol: key, m1: m1.slice(-SCORE_WINDOW_M1), m5, spread });
    }
    if (frames.length === 0) return;
    try {
      const scores = evaluatePool(frames, { warmup: 60 });
      scoresRef.current = scores;
      setState((prev) => ({ ...prev, strategyScores: scores }));
    } catch {
      /* 점수 계산 실패는 매매를 막지 않는다 */
    }
  }, [brokerSymbols, enabledKeys]);

  /** 청산 직후 승률 판정 → 필요하면 즉시 고승률 기법으로 교체 */
  const checkAutoSwitch = useCallback(() => {
    const activeId = strategyRef.current;
    const rows = outcomes.current.filter((o) => o.strategyId === activeId);
    const judgement = judgePerformance(rows, DEFAULT_POLICY);
    if (!judgement.shouldSwitch) return;
    if (!canSwitch(store.current.lastSwitchAt, Date.now(), DEFAULT_POLICY)) {
      log('warn', `승률 저하 감지(${judgement.reason}) — 쿨다운 중이라 잠시 뒤 다시 판정합니다.`);
      return;
    }
    const pick = pickReplacement(scoresRef.current, activeId, DEFAULT_POLICY);
    if (!pick) {
      log('warn', `승률 저하 감지(${judgement.reason}) — 더 높은 점수의 대기 기법이 없어 유지합니다.`);
      return;
    }
    const challenger = scoresRef.current.find((s) => s.id === pick.id);
    applySwitch(pick.id, judgement.reason, 'auto', challenger);
  }, [applySwitch, log]);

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

      if (Object.keys(quoteUpdates).length > 0) quotesRef.current = { ...quotesRef.current, ...quoteUpdates };

      const needKeys = new Set<SymbolKey>(enabledKeys);
      for (const p of account.positions) {
        (Object.keys(SYMBOLS) as SymbolKey[]).forEach((k) => {
          if (brokerSymbols[k] === p.symbol) needKeys.add(k);
        });
      }
      const freshSignals: Partial<Record<SymbolKey, SignalDetail | null>> = {};
      for (const key of needKeys) freshSignals[key] = await loadMtf(key);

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
        trail: cfgOf(strategyRef.current),
        plans: basketCfgRef.current,
      });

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

      if (s.autoTrade) {
        let closedThisTick = false;
        for (const basket of baskets) {
          const momentum = momentumBreak(candles1mRef.current[basket.symbol] ?? [], basket.side);
          const action = basketAction(basket, momentum);
          if (!action) continue;
          try {
            await closeBasket(basket, action);
            closedThisTick = true;
          } catch (e) {
            log('error', `${SYMBOLS[basket.symbol].name} 청산 실패 — ${errText(e)}`);
          }
        }
        if (closedThisTick) {
          // 청산이 끝나면 최신 점수로 승률을 다시 판정한다.
          scorePool();
          checkAutoSwitch();
          return;
        }
      }

      // 기법 풀 점수는 30초에 한 번만 다시 계산한다.
      if (Date.now() - lastScoreAt.current > 30000) {
        lastScoreAt.current = Date.now();
        scorePool();
      }

      if (!s.autoTrade) return;

      // 연속 추가 진입은 설정에서 켰을 때만 (v1.0.5 기본 꺼짐 — 기법 성적을 흐리지 않게)
      if (s.stacking) {
        for (const basket of baskets) {
          const price = basket.legs[basket.legs.length - 1]?.currentPrice ?? 0;
          const ind = indicatorsRef.current[basket.symbol];
          if (!ind || price <= 0) continue;
          const quote = quotesRef.current[basket.symbol];
          const spread = quote?.spread ?? spreadFor(basket.symbol, basket.brokerSymbol);
          // 추가 간격은 스프레드보다 좁아지지 않게 — 0.2 ATR 이 스프레드보다 작으면 벌어진다.
          const gapAtr = Math.max(ADD_ATR * ind.atr, spread * 1.5);
          const affordable = canAffordLeg(basket.symbol, price, account.freeMargin, account.leverage);
          const moved = Math.abs(price - (basket.legs[basket.legs.length - 1]?.openPrice ?? price)) >= gapAtr - 1e-9;
          if (!moved || !affordable) {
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
              `${SYMBOLS[basket.symbol].name} ${basket.legs.length + 1}단 추가 진입 · ${nextLot}랏 (${favorable ? '순행 피라미딩' : '역행 물타기'})`,
            );
          } catch (e) {
            log('error', `${SYMBOLS[basket.symbol].name} 추가 진입 실패 — ${errText(e)}`);
          }
        }
      }

      // 비어 있는 종목은 활성 기법 신호로 진입
      const activeDef = STRATEGY_BY_ID[strategyRef.current];
      const openSymbols = new Set(baskets.map((b) => b.symbol));
      const notes: Partial<Record<SymbolKey, string>> = {};
      for (const key of enabledKeys) {
        if (openSymbols.has(key) || startingBaskets.current.has(key)) continue;
        const sig = freshSignals[key];
        if (!sig || !sig.side) {
          notes[key] = sig?.trend === 'up' || sig?.trend === 'down' ? '1분봉 트리거 대기' : '5분봉 방향 확인 중';
          continue;
        }
        const ind = indicatorsRef.current[key];
        const spread = quotesRef.current[key]?.spread ?? spreadFor(key, brokerSymbols[key]);
        if (!ind || !(ind.atr > 0)) {
          notes[key] = '지표 계산 대기';
          continue;
        }
        const ratio = spread > 0 ? ind.atr / spread : 99;
        if (ratio < activeDef.params.minAtrSpread) {
          notes[key] = `변동성 부족 (ATR ${ratio.toFixed(1)}× 스프레드 < 기준 ${activeDef.params.minAtrSpread}×)`;
          continue;
        }
        const refPrice = freshSignals[key]?.side ? ind.close : priceRef.current[key] ?? 0;
        if (!(refPrice > 0)) continue;
        const wanted = lotFromBase(key, dynamicBaseLot(key, refPrice, account.equity, account.leverage), 0);
        const volume = capLotByMargin(key, refPrice, wanted, account.freeMargin, account.leverage);
        if (!(volume > 0)) {
          warnNoMargin(key, `${SYMBOLS[key].name} 가용 증거금 부족 — 진입을 건너뜁니다.`);
          continue;
        }
        startingBaskets.current.add(key);
        try {
          await broker.open(brokerSymbols[key], sig.side, volume, `FXS ${activeDef.id}`);
          peaksRef.current[key] = 0;
          basketCfgRef.current[key] = cfgOf(strategyRef.current);
          basketStrategyRef.current[key] = strategyRef.current;
          log(
            'trade',
            `${SYMBOLS[key].name} ${sig.side === 'long' ? '매수' : '매도'} 진입 · ${volume}랏 · ${activeDef.short} (5분봉 ${sig.trend === 'up' ? '상승' : sig.trend === 'down' ? '하락' : '중립'} · 1분봉 트리거)`,
          );
        } catch (e) {
          log('error', `${SYMBOLS[key].name} 진입 실패 — ${errText(e)}`);
        } finally {
          window.setTimeout(() => startingBaskets.current.delete(key), 3500);
        }
      }
      if (Object.keys(notes).length > 0) setState((prev) => ({ ...prev, waitNotes: notes }));
    } catch (e) {
      setState((prev) => ({ ...prev, connection: 'error', error: errText(e) }));
    } finally {
      inFlight.current = false;
    }
  }, [
    brokerSymbols,
    checkAutoSwitch,
    closeBasket,
    enabledKeys,
    loadMtf,
    log,
    scorePool,
    warnNoMargin,
  ]);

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
    if (state.account && !(state.account.equity > 0)) return out;
    const equity = state.account?.equity ?? 10000;
    const priceOf = (k: SymbolKey) => {
      const cached = state.candles1m[k];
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
  }, [state.baskets, state.candles1m, state.account]);

  return {
    state,
    tick,
    connect,
    emergencyClose,
    closeOne,
    switchStrategy,
    pnl,
    brokerSymbols,
    resolved,
    enabledKeys,
    baseLots,
    m5TrendOf: (key: SymbolKey) => {
      const ind = mtfRef.current[key];
      if (!ind) return 'flat' as const;
      return m5Trend(ind, ind.n - 2);
    },
  };
}
