import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountSnapshot, AppSettings, Basket, ConnectionState, HistoryEntry, LogEntry, SpreadQuote, SymbolKey } from './types';
import { SYMBOLS, spreadFor, tfOn } from './types';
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
  DEFAULT_STRATEGY_IDS,
  STRATEGY_BY_ID,
  TIMEFRAMES,
  buildTf,
  canSwitch,
  diagnoseEntry,
  evaluatePool,
  judgePerformance,
  performance,
  pickReplacement,
  signalAt,
  strategyFor,
  tfOf,
  type PoolScore,
  type StrategyId,
  type SwitchRecord,
  type TfIndicators,
  type Timeframe,
  type TradeOutcome,
} from './strategies';

export interface ChannelState {
  tf: Timeframe;
  /** 이 채널에서 실행 중인 기법 */
  strategy: StrategyId;
  /** 활성 기법의 최근 실시간 성적 */
  perf: ReturnType<typeof performance>;
  /** 이 채널 풀의 실시간 백테스트 점수 */
  scores: PoolScore[];
  /** 이 채널의 종목별 진입 신호 */
  signals: Partial<Record<SymbolKey, 'long' | 'short' | null>>;
  /** 이 채널의 종목별 대기 사유 */
  waitNotes: Partial<Record<SymbolKey, string>>;
  /** 이 채널의 종목별 ATR·종가 */
  indicators: Partial<Record<SymbolKey, Indicators>>;
  switches: SwitchRecord[];
}

export interface EngineState {
  connection: ConnectionState;
  error: string | null;
  account: AccountSnapshot | null;
  baskets: Basket[];
  /** 5분봉 */
  candles: Partial<Record<SymbolKey, Candle[]>>;
  /** 1분봉 */
  candles1m: Partial<Record<SymbolKey, Candle[]>>;
  /** 종목별 두 채널 신호 (1분봉/5분봉 각각) */
  tfSignals: Partial<Record<SymbolKey, Record<Timeframe, 'long' | 'short' | null>>>;
  /** 채널별 상태 (1분봉·5분봉 독립) */
  channels: Record<Timeframe, ChannelState>;
  quotes: Partial<Record<SymbolKey, SpreadQuote>>;
  feedIssues: Partial<Record<SymbolKey, string>>;
  lastSync: number | null;
  /** v1.0.8 — 청산 직후 같은 틱에 다시 들어간 횟수와 마지막 공백(초) */
  reentries: number;
  lastGapSec: number | null;
  busy: boolean;
}

const emptyPerf = () => ({ trades: 0, wins: 0, winRate: 0, profitFactor: 0, streak: 0, netPnl: 0 });

const emptyChannel = (tf: Timeframe, strategy: StrategyId): ChannelState => ({
  tf,
  strategy,
  perf: emptyPerf(),
  scores: [],
  signals: {},
  waitNotes: {},
  indicators: {},
  switches: [],
});

const initialState: EngineState = {
  connection: 'idle',
  error: null,
  account: null,
  baskets: [],
  candles: {},
  candles1m: {},
  tfSignals: {},
  channels: {
    '1m': emptyChannel('1m', DEFAULT_STRATEGY_IDS['1m']),
    '5m': emptyChannel('5m', DEFAULT_STRATEGY_IDS['5m']),
  },
  quotes: {},
  feedIssues: {},
  lastSync: null,
  reentries: 0,
  lastGapSec: null,
  busy: false,
};

const PEAK_KEY = 'fxs.peaks.v3';
/** v1.0.8 — 기본 기법이 실시간 단기 모멘텀 스캘핑으로 바뀌어 저장 키를 올렸다. */
const CHANNEL_KEY = 'fxs.channels.v3';
const CHANNEL_KEY_LEGACY = 'fxs.channels.v2';
const OUTCOMES_KEY = 'fxs.outcomes.v2';
const MAX_OUTCOMES = 80;
/** 채널별 점수 계산 표본 — 1분봉 600봉(10시간), 5분봉 400봉(33시간) */
const SCORE_BARS: Record<Timeframe, number> = { '1m': 600, '5m': 400 };

interface ChannelStore {
  activeId: StrategyId;
  lastSwitchAt: number;
  switches: SwitchRecord[];
}

type ChannelStoreMap = Record<Timeframe, ChannelStore>;

const defaultStore = (): ChannelStoreMap => ({
  // v1.0.8 — 기본은 실측 플러스인 VWAP 회귀. 모멘텀 스캘프는 풀 1번(선택)으로 두고 경고를 띄운다.
  '1m': { activeId: DEFAULT_STRATEGY_IDS['1m'], lastSwitchAt: 0, switches: [] },
  '5m': { activeId: DEFAULT_STRATEGY_IDS['5m'], lastSwitchAt: 0, switches: [] },
});

function loadChannelStore(): ChannelStoreMap {
  const fallback = defaultStore();
  try {
    const raw = window.localStorage.getItem(CHANNEL_KEY);
    if (!raw) return migrateChannelStore();
    const parsed = JSON.parse(raw) as Partial<ChannelStoreMap>;
    const out = defaultStore();
    for (const tf of TIMEFRAMES) {
      const row = parsed[tf];
      if (!row) continue;
      out[tf] = {
        activeId: strategyFor(tf, row.activeId).id,
        lastSwitchAt: Number.isFinite(row.lastSwitchAt) ? Number(row.lastSwitchAt) : 0,
        switches: Array.isArray(row.switches) ? row.switches.slice(0, 20) : [],
      };
    }
    return out;
  } catch {
    return fallback;
  }
}

/**
 * v1.0.7 이전 저장본에서 교체 이력만 이어받고, 실행 기법은 v1.0.8 기본(모멘텀 스캘핑)으로 올린다.
 * 사용자가 직접 고른 기법은 v3 저장본에 남으므로 여기서는 한 번만 쓰인다.
 */
function migrateChannelStore(): ChannelStoreMap {
  const out = defaultStore();
  try {
    const raw = window.localStorage.getItem(CHANNEL_KEY_LEGACY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as Partial<ChannelStoreMap>;
    for (const tf of TIMEFRAMES) {
      const row = parsed[tf];
      if (!row) continue;
      out[tf] = {
        ...out[tf],
        lastSwitchAt: 0,
        switches: Array.isArray(row.switches) ? row.switches.slice(0, 20) : [],
      };
    }
  } catch {
    return out;
  }
  return out;
}

function saveChannelStore(store: ChannelStoreMap) {
  try {
    window.localStorage.setItem(CHANNEL_KEY, JSON.stringify(store));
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
      .map((o): TradeOutcome => ({ ...o, tf: o.tf === '5m' ? '5m' : '1m' }))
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

function loadPeaks(): Partial<Record<string, number>> {
  try {
    const raw = window.localStorage.getItem(PEAK_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<Record<string, number>>;
    const out: Partial<Record<string, number>> = {};
    Object.entries(parsed).forEach(([k, v]) => {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    });
    return out;
  } catch {
    return {};
  }
}

function savePeaks(peaks: Partial<Record<string, number>>) {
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
  return {
    tpAtr: p.tpAtr,
    slAtr: p.slAtr,
    armAtr: p.armAtr,
    giveBackAtr: p.giveBackAtr,
    beAtr: p.beAtr,
    trailAtr: p.trailAtr,
    armSpreadMult: p.armSpreadMult ?? 0,
  };
};

/** 포지션 주문 코멘트에서 채널을 읽는다 — 엔진이 남긴 `FXS 1m` / `FXS 5m` */
export const channelOfPosition = (comment?: string): Timeframe =>
  comment && /FXS\s*5m/i.test(comment) ? '5m' : '1m';

export function useEngine(
  settings: AppSettings,
  onLog: (entry: LogEntry) => void,
  onBasketClosed: (entry: HistoryEntry) => void,
) {
  const store = useRef<ChannelStoreMap>(loadChannelStore());
  const outcomes = useRef<TradeOutcome[]>(loadOutcomes());
  const [state, setState] = useState<EngineState>(() => {
    const channels = {
      '1m': emptyChannel('1m', store.current['1m'].activeId),
      '5m': emptyChannel('5m', store.current['5m'].activeId),
    };
    for (const tf of TIMEFRAMES) {
      channels[tf].switches = store.current[tf].switches;
      channels[tf].perf = performance(outcomes.current.filter((o) => o.tf === tf && o.strategyId === store.current[tf].activeId));
    }
    return { ...initialState, channels };
  });
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const basketsRef = useRef<Basket[]>([]);
  basketsRef.current = state.baskets;
  const inFlight = useRef(false);
  const candleSeen = useRef<Partial<Record<SymbolKey, number>>>({});
  const candlesRef = useRef<Partial<Record<SymbolKey, Candle[]>>>({});
  const candles1mRef = useRef<Partial<Record<SymbolKey, Candle[]>>>({});
  const seriesRef = useRef<Partial<Record<SymbolKey, Record<Timeframe, TfIndicators>>>>({});
  const quotesRef = useRef<Partial<Record<SymbolKey, SpreadQuote>>>({});
  const priceRef = useRef<Partial<Record<SymbolKey, number>>>({});
  const peaksRef = useRef<Partial<Record<string, number>>>(loadPeaks());
  const basketCfgRef = useRef<Partial<Record<string, TrailingConfig>>>({});
  const basketStrategyRef = useRef<Partial<Record<string, StrategyId>>>({});
  /** 같은 진입을 중복으로 내지 않기 위한 짧은 잠금 — 청산되면 즉시 풀린다(3.5초 락 폐지, v1.0.8) */
  const entryGuard = useRef<Partial<Record<string, number>>>({});
  /** 청산 시각 — 청산 → 재진입 공백 측정용 */
  const closedAt = useRef<Partial<Record<string, number>>>({});
  const lastMarginWarn = useRef<Partial<Record<string, number>>>({});
  const accountIdRef = useRef<string>(settings.activeAccountId);
  const lastQuoteAt = useRef<Partial<Record<SymbolKey, number>>>({});
  const lastCandleErr = useRef<Partial<Record<SymbolKey, number>>>({});
  const weekendLogged = useRef<string>('');
  const lastScoreAt = useRef(0);
  const scoresRef = useRef<Record<Timeframe, PoolScore[]>>({ '1m': [], '5m': [] });
  const activeRef = useRef<Record<Timeframe, StrategyId>>({
    '1m': store.current['1m'].activeId,
    '5m': store.current['5m'].activeId,
  });
  activeRef.current = { '1m': state.channels['1m'].strategy, '5m': state.channels['5m'].strategy };

  const log = useCallback(
    (level: LogEntry['level'], message: string) =>
      onLog({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now(), level, message }),
    [onLog],
  );

  const warnNoMargin = useCallback(
    (key: string, text: string) => {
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

  /** 채널의 활성 기법 신호를 캐시된 지표에서 다시 계산한다(교체 직후 호출). */
  const refreshSignals = useCallback(() => {
    setState((prev) => {
      const channels = { ...prev.channels };
      const tfSignals = { ...prev.tfSignals };
      for (const tf of TIMEFRAMES) {
        const id = activeRef.current[tf];
        const def = STRATEGY_BY_ID[id];
        const signals: Partial<Record<SymbolKey, 'long' | 'short' | null>> = {};
        const notes: Partial<Record<SymbolKey, string>> = {};
        for (const key of SYMBOL_KEYS) {
          const ind = seriesRef.current[key]?.[tf];
          if (!ind) continue;
          const idx = ind.n >= 2 ? ind.n - 2 : -1;
          const detail = idx >= 0 ? signalAt(def, ind, idx) : { side: null, trend: 'flat' as const, trigger: false };
          signals[key] = detail.side;
          if (!detail.side) notes[key] = detail.trend !== 'flat' ? '진입 자리 대기' : '추세 확인 중';
          tfSignals[key] = { ...(tfSignals[key] ?? { '1m': null, '5m': null }), [tf]: detail.side };
        }
        channels[tf] = { ...channels[tf], signals, waitNotes: notes };
      }
      return { ...prev, channels, tfSignals };
    });
  }, []);

  /** 채널 기법 교체 (자동·수동 공통) */
  const applySwitch = useCallback(
    (tf: Timeframe, to: StrategyId, reason: string, mode: SwitchRecord['mode'], challenger?: PoolScore, now = Date.now()) => {
      const from = activeRef.current[tf];
      if (from === to) return;
      const perf = performance(outcomes.current.filter((o) => o.tf === tf && o.strategyId === from));
      const record: SwitchRecord = {
        at: now,
        tf,
        from,
        to,
        reason,
        challengerScore: challenger ? Number(challenger.score.toFixed(1)) : 0,
        challengerWinRate: challenger ? Number((challenger.winRate * 100).toFixed(1)) : 0,
        fromWinRate: Number((perf.winRate * 100).toFixed(1)),
        fromTrades: perf.trades,
        mode,
      };
      store.current = {
        ...store.current,
        [tf]: { activeId: to, lastSwitchAt: now, switches: [record, ...store.current[tf].switches].slice(0, 20) },
      };
      saveChannelStore(store.current);
      activeRef.current = { ...activeRef.current, [tf]: to };
      setState((prev) => ({
        ...prev,
        channels: {
          ...prev.channels,
          [tf]: {
            ...prev.channels[tf],
            strategy: to,
            switches: store.current[tf].switches,
            perf: performance(outcomes.current.filter((o) => o.tf === tf && o.strategyId === to)),
          },
        },
      }));
      refreshSignals();
      log(
        mode === 'auto' ? 'warn' : 'info',
        `${tf === '1m' ? '1분봉' : '5분봉'} 기법 ${mode === 'auto' ? '자동 교체' : '변경'} — ${STRATEGY_BY_ID[from].short} → ${STRATEGY_BY_ID[to].short} · ${reason}` +
          (challenger ? ` (새 기법 백테스트 승률 ${(challenger.winRate * 100).toFixed(1)}% · 점수 ${challenger.score.toFixed(1)})` : ''),
      );
    },
    [log, refreshSignals],
  );

  /** 수동 교체 (화면에서, 채널별) */
  const switchStrategy = useCallback(
    (tf: Timeframe, to: StrategyId) => {
      if (to === activeRef.current[tf]) return;
      applySwitch(tf, to, '사용자 선택', 'manual');
    },
    [applySwitch],
  );

  const recordClose = useCallback(
    (basket: Basket, reason: HistoryEntry['reason'], strategyId: StrategyId) => {
      const exitPrice = basket.legs.reduce((a, l) => a + l.currentPrice * l.volume, 0) / (basket.totalVolume || 1);
      onBasketClosed({
        id: `${basket.id}-${Date.now()}`,
        symbol: basket.symbol,
        tf: basket.tf,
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
      if (reason !== 'MANUAL') {
        const rows: TradeOutcome[] = [
          ...outcomes.current,
          { strategyId, tf: basket.tf, symbol: basket.symbol, win: basket.pnl > 0, pnl: basket.pnl, at: Date.now() },
        ].slice(-MAX_OUTCOMES);
        outcomes.current = rows;
        saveOutcomes(rows);
        setState((prev) => ({
          ...prev,
          channels: {
            ...prev.channels,
            [basket.tf]: {
              ...prev.channels[basket.tf],
              perf: performance(rows.filter((o) => o.tf === basket.tf && o.strategyId === activeRef.current[basket.tf])),
            },
          },
        }));
      }
    },
    [onBasketClosed],
  );

  const closeBasket = useCallback(
    async (basket: Basket, reason: HistoryEntry['reason']) => {
      const s = settingsRef.current;
      const strategyId = basketStrategyRef.current[basket.id] ?? basket.strategyId ?? activeRef.current[basket.tf];
      await brokerFor(s).closePositions(basket.legs.map((l) => l.id));
      recordClose(basket, reason, strategyId as StrategyId);
      delete peaksRef.current[basket.id];
      delete basketCfgRef.current[basket.id];
      delete basketStrategyRef.current[basket.id];
      // 청산되면 진입 잠금을 즉시 풀고 청산 시각을 남긴다 — 같은 틱에서 바로 재진입하기 위해서다.
      delete entryGuard.current[basket.id];
      closedAt.current[basket.id] = Date.now();
      savePeaks(peaksRef.current);
      const why =
        reason === 'TP'
          ? `기법 익절선 도달 (${basket.tpUsd.toFixed(2)} USD)`
          : reason === 'TRAIL'
            ? `수익 확정 (${basket.armed ? `최고 ${basket.peakPnl.toFixed(2)} → ` : ''}${basket.pnl.toFixed(2)} USD)`
            : reason === 'MOMENTUM'
              ? '모멘텀 꺾임'
              : reason === 'SL'
                ? '손절 한도 도달'
                : '수동 청산';
      log('trade', `${SYMBOLS[basket.symbol].name} ${basket.tf === '1m' ? '1분봉' : '5분봉'} 묶음 ${basket.legs.length}단 일괄 청산 · ${why}`);
    },
    [log, recordClose],
  );

  /** 1분봉 + 5분봉 동시 조회 · 두 채널의 신호를 각자의 분봉 지표로 계산 */
  const loadMtf = useCallback(
    async (key: SymbolKey, force = false) => {
      const s = settingsRef.current;
      const last = candleSeen.current[key] ?? 0;
      const isVirtual = s.mode === 'virtual';
      const ttl = isVirtual ? 0 : 15000;
      if (!force && Date.now() - last < ttl) {
        return seriesRef.current[key] ?? null;
      }
      candleSeen.current[key] = Date.now();
      try {
        const broker = brokerFor(s);
        const { m1, m5 } = await broker.mtf(brokerSymbols[key], 400, 240);
        if (m1.length < 60 || m5.length < 40) {
          setState((prev) => ({ ...prev, feedIssues: { ...prev.feedIssues, [key]: '1분봉·5분봉 데이터가 부족합니다.' } }));
          return null;
        }
        const series = { '1m': buildTf(m1, '1m'), '5m': buildTf(m5, '5m') } as Record<Timeframe, TfIndicators>;
        seriesRef.current[key] = series;
        candlesRef.current[key] = m5;
        candles1mRef.current[key] = m1;
        setState((prev) => {
          const channels = { ...prev.channels };
          const tfSignals = { ...prev.tfSignals };
          for (const tf of TIMEFRAMES) {
            const def = STRATEGY_BY_ID[activeRef.current[tf]];
            const ind = series[tf];
            const idx = ind.n - 2;
            const detail = idx >= 0 ? signalAt(def, ind, idx) : { side: null, trend: 'flat' as const, trigger: false };
            const atr = ind.atr[idx];
            const close = ind.close[idx];
            const indicators = { ...prev.channels[tf].indicators };
            if (Number.isFinite(atr)) {
              indicators[key] = {
                bbMid: ind.bbMid[idx],
                bbUpper: ind.bbUpper[idx],
                bbLower: ind.bbLower[idx],
                rsi: ind.rsi[idx],
                atr,
                close,
              };
            }
            channels[tf] = {
              ...prev.channels[tf],
              signals: { ...prev.channels[tf].signals, [key]: detail.side },
              indicators,
              waitNotes: {
                ...prev.channels[tf].waitNotes,
                [key]: detail.side ? '진입 신호' : detail.trend !== 'flat' ? '진입 자리 대기' : '추세 확인 중',
              },
            };
            tfSignals[key] = { ...(tfSignals[key] ?? { '1m': null, '5m': null }), [tf]: detail.side };
          }
          return {
            ...prev,
            candles: { ...prev.candles, [key]: m5 },
            candles1m: { ...prev.candles1m, [key]: m1 },
            channels,
            tfSignals,
            feedIssues: { ...prev.feedIssues, [key]: undefined },
          };
        });
        if (Number.isFinite(series['1m'].close[series['1m'].n - 2])) priceRef.current[key] = series['1m'].close[series['1m'].n - 2];
        return series;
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

  /** 채널별 기법 풀 점수 — 그 채널 분봉의 최근 캔들로 각 기법을 다시 돌린다. */
  const scorePool = useCallback(() => {
    const framesByTf: Record<Timeframe, { symbol: SymbolKey; m1: Candle[]; m5: Candle[]; spread: number }[]> = { '1m': [], '5m': [] };
    for (const key of enabledKeys) {
      const m1 = candles1mRef.current[key];
      const m5 = candlesRef.current[key];
      if (!m1 || !m5 || m1.length < 120 || m5.length < 60) continue;
      const quote = quotesRef.current[key];
      const spread = quote?.spread ?? spreadFor(key, brokerSymbols[key]);
      framesByTf['1m'].push({ symbol: key, m1: m1.slice(-SCORE_BARS['1m']), m5, spread });
      framesByTf['5m'].push({ symbol: key, m1: m1.slice(0, 10), m5: m5.slice(-SCORE_BARS['5m']), spread });
    }
    for (const tf of TIMEFRAMES) {
      if (!framesByTf[tf].length) continue;
      if (!tfOn(settingsRef.current, tf)) continue;
      try {
        const scores = evaluatePool(framesByTf[tf], tf, { warmup: 60, mode: 'wave' });
        scoresRef.current[tf] = scores;
        setState((prev) => ({ ...prev, channels: { ...prev.channels, [tf]: { ...prev.channels[tf], scores } } }));
      } catch {
        /* 점수 계산 실패는 매매를 막지 않는다 */
      }
    }
  }, [brokerSymbols, enabledKeys]);

  /** 청산 직후 채널 승률 판정 → 필요하면 같은 채널의 고승률 기법으로 교체 */
  const checkAutoSwitch = useCallback(
    (tf: Timeframe) => {
      const activeId = activeRef.current[tf];
      const rows = outcomes.current.filter((o) => o.tf === tf && o.strategyId === activeId);
      const judgement = judgePerformance(rows, DEFAULT_POLICY);
      if (!judgement.shouldSwitch) return;
      if (!canSwitch(store.current[tf].lastSwitchAt, Date.now(), DEFAULT_POLICY)) {
        log('warn', `${tf} 승률 저하 감지(${judgement.reason}) — 쿨다운 중이라 잠시 뒤 다시 판정합니다.`);
        return;
      }
      const pick = pickReplacement(scoresRef.current[tf], activeId, DEFAULT_POLICY);
      if (!pick) {
        log('warn', `${tf} 승률 저하 감지(${judgement.reason}) — 더 높은 점수의 대기 기법이 없어 유지합니다.`);
        return;
      }
      const challenger = scoresRef.current[tf].find((s) => s.id === pick.id);
      applySwitch(tf, pick.id, judgement.reason, 'auto', challenger);
    },
    [applySwitch, log],
  );

  /** 한 번 동기화 + 자동매매 판단 */
  const tick = useCallback(async () => {
    const s = settingsRef.current;    if (inFlight.current) return;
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
              quoteUpdates[key] = { symbol, bid: q.bid, ask: q.ask, spread: Number((q.ask - q.bid).toFixed(6)), at: Date.now(), source: 'live' };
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
      for (const key of needKeys) await loadMtf(key);

      // 두 채널의 ATR·스프레드를 묶음 키(${symbol}:${tf})로 넘긴다.
      const atrs: Record<string, number> = {};
      const spreads: Record<string, number> = {};
      for (const key of needKeys) {
        const series = seriesRef.current[key];
        const quote = quotesRef.current[key];
        const spread = quote?.spread ?? spreadFor(key, brokerSymbols[key]);
        for (const tf of TIMEFRAMES) {
          const atr = series?.[tf]?.atr[series[tf].n - 2];
          if (Number.isFinite(atr)) atrs[`${key}:${tf}`] = atr as number;
          spreads[`${key}:${tf}`] = spread;
        }
      }

      const baskets = buildBaskets(
        enabledKeys,
        account.positions,
        brokerSymbols,
        {
          equity: account.equity,
          atrs,
          peaks: peaksRef.current as Record<string, number>,
          leverage: account.leverage,
          trail: cfgOf(activeRef.current['1m']),
          plans: basketCfgRef.current as Record<string, TrailingConfig>,
          spreads,
          strategies: {
            // 진입할 때 기록한 기법이 없으면(앱 재시작) 그 분봉의 현재 기법으로 본다 — 빠른 청산 규칙이 그대로 적용된다.
            '1m': activeRef.current['1m'],
            '5m': activeRef.current['5m'],
            ...(basketStrategyRef.current as Record<string, string>),
          },
        },
        (p) => channelOfPosition(p.comment),
      );

      const nextPeaks: Partial<Record<string, number>> = {};
      for (const basket of baskets) nextPeaks[basket.id] = basket.peakPnl;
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

      const closedIds = new Set<string>();
      if (s.autoTrade) {
        const switched = new Set<Timeframe>();
        for (const basket of [...baskets]) {
          const candles = basket.tf === '1m' ? candles1mRef.current[basket.symbol] : candlesRef.current[basket.symbol];
          const momentum = momentumBreak(candles ?? [], basket.side);
          const strat = basketStrategyRef.current[basket.id] ?? basket.strategyId ?? activeRef.current[basket.tf];
          const fastScalp = strat.startsWith('m1-momentum-scalp') || strat.startsWith('m5-momentum-scalp');
          const action = basketAction(basket, momentum, fastScalp);
          if (!action) continue;
          try {
            await closeBasket(basket, action);
            closedIds.add(basket.id);
            switched.add(basket.tf);
          } catch (e) {
            log('error', `${SYMBOLS[basket.symbol].name} ${basket.tf} 청산 실패 — ${errText(e)}`);
          }
        }
        if (switched.size > 0) {
          scorePool();
          switched.forEach((tf) => checkAutoSwitch(tf));
          // v1.0.8 — 여기서 return 하지 않는다. 청산된 자리는 바로 아래 진입 판단에서
          // 같은 틱·쿨다운 0으로 다시 채워진다(무공백 연속 회전).
        }
      }

      if (Date.now() - lastScoreAt.current > 30000) {
        lastScoreAt.current = Date.now();
        scorePool();
      }

      // ── 진입 진단 — 분봉별로 "왜 대기 중인지"를 한 번에 계산해 각 채널 카드에 그대로 보여 준다 ──
      //    (v1.0.7: 1분봉·5분봉 사유를 따로 담아 서로 덮어쓰지 않는다. 자동매매가 꺼져 있어도 진단은 한다.)
      const openKeys = new Set(baskets.filter((b) => !closedIds.has(b.id)).map((b) => b.id));
      const notesByTf: Record<Timeframe, Partial<Record<SymbolKey, string>>> = { '1m': {}, '5m': {} };
      const entries: { tf: Timeframe; key: SymbolKey; side: 'long' | 'short'; lot: number }[] = [];
      for (const tf of TIMEFRAMES) {
        const def = STRATEGY_BY_ID[activeRef.current[tf]];
        const on = tfOn(s, tf);
        for (const key of enabledKeys) {
          const id = `${key}:${tf}`;
          if (!on) {
            // 꺼 둔 채널 — 엔진은 진입을 시도하지 않고 화면에도 '꺼짐'으로 표시한다.
            notesByTf[tf][key] = '꺼짐';
            continue;
          }
          const ind = seriesRef.current[key]?.[tf];
          if (!ind) {
            notesByTf[tf][key] = '시세 대기';
            continue;
          }
          if (openKeys.has(id)) {
            notesByTf[tf][key] = '보유 중';
            continue;
          }
          const d = diagnoseEntry({
            symbol: key,
            def,
            ind,
            spread: spreads[id] ?? spreadFor(key, brokerSymbols[key]),
            equity: account.equity,
            freeMargin: account.freeMargin,
            leverage: account.leverage,
            virtual: s.mode === 'virtual',
          });
          notesByTf[tf][key] = d.note;
          if (d.state === 'margin') {
            warnNoMargin(id, `${SYMBOLS[key].name} ${tf === '1m' ? '1분봉' : '5분봉'} 증거금 부족 — ${d.note}`);
          }
          if (d.ready && d.side && d.lot > 0) entries.push({ tf, key, side: d.side, lot: d.lot });
        }
      }
      setState((prev) => {
        const channels = { ...prev.channels };
        for (const tf of TIMEFRAMES) channels[tf] = { ...channels[tf], waitNotes: notesByTf[tf] };
        return { ...prev, channels };
      });

      if (!s.autoTrade) return;

      // ── 다수 포지션 연속 진입 (기본 켜짐 · 개수 상한 없음, 가용 마진 한도) ──
      //    꺼 둔 분봉 채널은 새 다리를 쌓지 않는다(열린 포지션 청산 감시는 위에서 계속된다).
      if (s.stacking) {
        for (const basket of baskets) {
          if (closedIds.has(basket.id)) continue;
          if (!tfOn(s, basket.tf)) continue;
          const series = seriesRef.current[basket.symbol]?.[basket.tf];
          const atr = series?.atr[series.n - 2];
          if (!atr || !(atr > 0)) continue;
          const last = basket.legs[basket.legs.length - 1];
          const price = last?.currentPrice ?? 0;
          if (!(price > 0)) continue;
          const def = STRATEGY_BY_ID[basketStrategyRef.current[basket.id] ?? activeRef.current[basket.tf]];
          const spread = spreads[`${basket.symbol}:${basket.tf}`] ?? spreadFor(basket.symbol, basket.brokerSymbol);
          // 추가 간격 = max(기법 간격 × ATR, 스프레드 × 하한배수) — 비용보다 좁게 쌓지 않는다.
          const gap = Math.max(def.params.stackStepAtr * atr, spread * def.params.stackSpreadMult, ADD_ATR * atr * 0.5);
          const moved = Math.abs(price - (last?.openPrice ?? price)) >= gap - 1e-9;
          const affordable = canAffordLeg(basket.symbol, price, account.freeMargin, account.leverage);
          if (!moved) continue;
          if (!affordable) {
            warnNoMargin(basket.id, `${SYMBOLS[basket.symbol].name} ${basket.tf} 가용 증거금 부족 — 추가 진입을 건너뜁니다.`);
            continue;
          }
          const base = dynamicBaseLot(basket.symbol, price, account.equity, account.leverage);
          const wanted = lotFromBase(basket.symbol, base, 0);
          const nextLot = capLotByMargin(basket.symbol, price, wanted, account.freeMargin, account.leverage);
          if (!(nextLot > 0)) {
            warnNoMargin(basket.id, `${SYMBOLS[basket.symbol].name} ${basket.tf} 가용 증거금 부족 — 추가 진입을 건너뜁니다.`);
            continue;
          }
          const favorable = basket.side === 'long' ? price > (last?.openPrice ?? price) : price < (last?.openPrice ?? price);
          try {
            await broker.open(basket.brokerSymbol, basket.side, nextLot, `FXS ${basket.tf}`);
            log(
              'trade',
              `${SYMBOLS[basket.symbol].name} ${basket.tf} ${basket.legs.length + 1}단 추가 진입 · ${nextLot}랏 (${favorable ? '순행 피라미딩' : '역행 물타기'})`,
            );
          } catch (e) {
            log('error', `${SYMBOLS[basket.symbol].name} 추가 진입 실패 — ${errText(e)}`);
          }
        }
      }

      // ── 채널별 첫 진입 — 각 분봉의 기법이 진입 자리를 만들면 다른 분봉을 기다리지 않는다 ──
      //    v1.0.8: 청산 직후에도 같은 틱에서 그대로 실행된다(3.5초 락·청산 후 return 폐지).
      for (const entry of entries) {
        const id = `${entry.key}:${entry.tf}`;
        const guard = entryGuard.current[id];
        // 방금 낸 주문이 아직 포지션 목록에 안 보일 수 있다 — 4초만 중복을 막고, 청산되면 그 즉시 풀린다.
        if (guard && Date.now() - guard < 4000) continue;
        entryGuard.current[id] = Date.now();
        const def = STRATEGY_BY_ID[activeRef.current[entry.tf]];
        const gapMs = closedAt.current[id] ? Date.now() - closedAt.current[id]! : null;
        try {
          await broker.open(brokerSymbols[entry.key], entry.side, entry.lot, `FXS ${entry.tf}`);
          peaksRef.current[id] = 0;
          basketCfgRef.current[id] = cfgOf(activeRef.current[entry.tf]);
          basketStrategyRef.current[id] = activeRef.current[entry.tf];
          delete closedAt.current[id];
          const ch = entry.tf === '1m' ? '1분봉' : '5분봉';
          // 청산 후 20초 안에 같은 자리를 다시 채웠으면 '무공백 재진입'으로 센다(자동·수동 청산 공통).
          const quickReentry = gapMs !== null && gapMs <= 20000;
          log(
            'trade',
            `${SYMBOLS[entry.key].name} ${ch} ${entry.side === 'long' ? '매수' : '매도'} 진입 · ${entry.lot}랏 · ${def.short} (${entry.tf} 신호)` +
              (quickReentry ? ` — 청산 직후 ${(gapMs! / 1000).toFixed(1)}초 공백 재진입` : ''),
          );
          if (quickReentry) {
            setState((prev) => ({ ...prev, reentries: prev.reentries + 1, lastGapSec: Number((gapMs! / 1000).toFixed(1)) }));
          }
        } catch (e) {
          delete entryGuard.current[id];
          log('error', `${SYMBOLS[entry.key].name} ${entry.tf} 진입 실패 — ${errText(e)}`);
        }
      }
    } catch (e) {
      setState((prev) => ({ ...prev, connection: 'error', error: errText(e) }));
    } finally {
      inFlight.current = false;
    }
  }, [brokerSymbols, checkAutoSwitch, closeBasket, enabledKeys, loadMtf, log, scorePool, warnNoMargin]);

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
  }, [settings.token, settings.activeAccountId, settings.mode, settings.region, settings.pollSec, settings.enable1m, settings.enable5m, tick]);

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
          log('error', `${SYMBOLS[basket.symbol].name} ${basket.tf} 청산 실패 — ${errText(e)}`);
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
        log('error', `${SYMBOLS[basket.symbol].name} ${basket.tf} 청산 실패 — ${errText(e)}`);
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

  const channelStrategy = useCallback((tf: Timeframe) => strategyFor(tf, activeRef.current[tf]), []);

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
    channelStrategy,
    activeIds: { '1m': state.channels['1m'].strategy, '5m': state.channels['5m'].strategy } as Record<Timeframe, StrategyId>,
  };
}

export { tfOf };
