export type SymbolKey = 'XAUUSD' | 'BTCUSD' | 'EURUSD';

/** 앱 버전 표기 (화면·설정·리포트 공통) */
export const APP_VERSION = '1.0.8';
/** Android versionCode — 인앱 업데이트가 version.json 과 비교하는 값 */
export const APP_VERSION_CODE = 9;

export type ConnectionState = 'idle' | 'connecting' | 'online' | 'error' | 'unconfigured';

export interface SymbolMeta {
  key: SymbolKey;
  name: string;
  glyph: string;
  accent: string;
  /** MetaApi(MT5) 실계좌에서 실제로 존재하는 심볼명. 브로커마다 다르므로 설정에서 덮어쓸 수 있다. */
  defaultSymbol: string;
  /** 휴장일 대체 심볼 (FxPro-MT5: GOLD는 주말 휴장 · GOLD365는 주말 전용) */
  weekendSymbol?: string;
  /** 1랏당 계약 크기 (골드 100oz, 비트코인 1BTC, 유로 100,000) */
  contractSize: number;
  digits: number;
  /** 첫 진입 랏 */
  baseLot: number;
  /** 최소 호가 단위 */
  lotStep: number;
  minLot: number;
  /**
   * FxPro-MT5(515860831) 실계좌 `current-price`에서 읽은 왕복 스프레드 (가격 단위).
   * 실계좌를 연결하지 않은 가상 데모·백테스트도 이 값을 쓴다.
   */
  spread: number;
  /** 스프레드 측정 출처·시각 */
  spreadNote: string;
}

const MEASURED = 'FxPro-MT5(515860831) current-price ask−bid, 2026-11-28 12:13 KST';

export const SYMBOLS: Record<SymbolKey, SymbolMeta> = {
  XAUUSD: {
    key: 'XAUUSD', name: '골드', glyph: 'Au', accent: '#D8B26A',
    defaultSymbol: 'GOLD', weekendSymbol: 'GOLD365', contractSize: 100, digits: 2,
    baseLot: 0.02, lotStep: 0.01, minLot: 0.01,
    spread: 0.34, spreadNote: `${MEASURED} · GOLD bid 3645.37 / ask 3645.71`,
  },
  BTCUSD: {
    key: 'BTCUSD', name: '비트코인', glyph: '₿', accent: '#E0A24C',
    defaultSymbol: 'BITCOIN', contractSize: 1, digits: 1,
    baseLot: 0.13, lotStep: 0.01, minLot: 0.01,
    spread: 15, spreadNote: `${MEASURED} · BITCOIN bid 59951.45 / ask 59966.45`,
  },
  EURUSD: {
    key: 'EURUSD', name: '유로', glyph: '€', accent: '#7C9DF5',
    defaultSymbol: 'EURUSD', contractSize: 100000, digits: 5,
    baseLot: 0.07, lotStep: 0.01, minLot: 0.01,
    spread: 0.00007, spreadNote: `${MEASURED} · EURUSD bid 1.09347 / ask 1.09354`,
  },
};

/** 휴장 대체 심볼의 실측 스프레드 (골드 주말용 GOLD365 = $0.45/oz 왕복) */
export const ALTERNATE_SYMBOLS: Partial<Record<SymbolKey, { symbol: string; spread: number; note: string }>> = {
  XAUUSD: {
    symbol: 'GOLD365',
    spread: 0.45,
    note: 'FxPro-MT5(515860831) current-price ask−bid, 2026-11-28 12:14 KST · GOLD365 bid 3670.26 / ask 3670.71',
  },
};

/** 화면·가상 데모가 함께 쓰는 스프레드 값 (가격 단위, 왕복) */
export function spreadFor(key: SymbolKey, brokerSymbol?: string): number {
  const alt = ALTERNATE_SYMBOLS[key];
  if (alt && brokerSymbol && brokerSymbol.trim().toUpperCase() === alt.symbol) return alt.spread;
  return SYMBOLS[key].spread;
}

export interface SpreadQuote {
  symbol: string;
  bid: number;
  ask: number;
  /** ask − bid (가격 단위, 왕복) */
  spread: number;
  at: number;
  source: 'live' | 'preset';
}

export interface Position {
  id: string;
  symbol: string;
  type: 'POSITION_TYPE_BUY' | 'POSITION_TYPE_SELL';
  volume: number;
  openPrice: number;
  currentPrice: number;
  unrealizedProfit: number;
  time: string;
  comment?: string;
}

export interface BasketLeg {
  id: string;
  /** 주문에 실린 코멘트 — 어느 분봉 채널의 다리인지 표시한다(FXS 1m / FXS 5m) */
  comment?: string;
  side: 'long' | 'short';
  volume: number;
  openPrice: number;
  currentPrice: number;
  pnl: number;
  time: string;
}

export interface Basket {
  /** `${symbol}:${tf}` — 1분봉·5분봉 포지션을 따로 관리하는 키 */
  id: string;
  /** 이 묶음이 어느 분봉 채널의 포지션인지 */
  tf: '1m' | '5m';
  /** 이 묶음을 연 기법 */
  strategyId?: string;
  symbol: SymbolKey;
  brokerSymbol: string;
  side: 'long' | 'short';
  legs: BasketLeg[];
  totalVolume: number;
  avgEntry: number;
  pnl: number;
  /** 트레일링(수익 추적)을 켜는 최소 합산 수익 */
  armUsd: number;
  /** 최고 합산 수익 대비 허용 되돌림 */
  giveBackUsd: number;
  /** 지금까지 관측된 최고 합산 수익 */
  peakPnl: number;
  /** 이 수익 아래로 내려오면 전량 일괄 청산 */
  trailPnl: number;
  /** 가동선을 넘어 추적 중인지 */
  armed: boolean;
  /** 엔진이 계산한 손절 한도 */
  slUsd: number;
  /** 기법 익절선 (0 = 고정 익절 없음 — v1.0.7 은 항상 0) */
  tpUsd: number;
  /** 본전 손절이 켜지는 이익 */
  beUsd: number;
  /** 본전 손절이 켜졌는지 */
  beOn: boolean;
  /** 가동선 대비 진행 비율(0~100). 추적 중이면 100 */
  progress: number;
  /** 트레일링 청산가 (평균 진입 기준) */
  trailPrice: number;
  slPrice: number;
}

export interface AccountSnapshot {
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  currency: string;
  leverage: number;
  login: number;
  broker: string;
  server: string;
  positions: Position[];
  updatedAt: number;
}

export interface HistoryEntry {
  id: string;
  symbol: SymbolKey;
  side: 'long' | 'short';
  legs: number;
  volume: number;
  avgEntry: number;
  exitPrice: number;
  pnl: number;
  reason: 'TP' | 'TRAIL' | 'MOMENTUM' | 'SL' | 'MANUAL' | 'TIME';
  /** 이 청산이 어느 매매기법의 거래였는지 (실시간 승률 집계용) */
  strategyId?: string;
  /** 어느 분봉 채널의 거래였는지 (v1.0.6) */
  tf?: '1m' | '5m';
  openedAt: number;
  closedAt: number;
}

export interface AccountRef {
  id: string;
  alias: string;
  kind: 'real' | 'demo';
  login?: string;
}

export type AccountMode = 'live' | 'virtual';

export interface AppSettings {
  token: string;
  accounts: AccountRef[];
  activeAccountId: string;
  /** live = MetaApi 계좌(실계좌·MT5 데모), virtual = 내장 가상 데모 */
  mode: AccountMode;
  region: string;
  enabled: Record<SymbolKey, boolean>;
  /** 브로커 심볼명 (FxPro-MT5 실계좌 기준: GOLD · BITCOIN · EURUSD) */
  symbolMap: Record<SymbolKey, string>;
  /** 휴장(주말)에 쓸 대체 심볼명 — 골드는 GOLD365 */
  weekendSymbolMap: Record<SymbolKey, string>;
  /** 휴장일에 대체 심볼로 자동 전환할지 */
  useWeekendSymbol: boolean;
  pollSec: number;
  autoTrade: boolean;
  /** 1분봉 채널 사용 (v1.0.7 — 끄면 그 분봉의 신규·추가 진입이 즉시 멈춘다) */
  enable1m: boolean;
  /** 5분봉 채널 사용 */
  enable5m: boolean;
  /** 다수 포지션 연속 진입(물타기·피라미딩) — v1.0.6 기본 켜짐, 개수 제한 없음(마진 한도) */
  stacking: boolean;
}

/** 분봉 채널이 켜져 있는지 — 저장된 옛 설정(값 없음)은 켜짐으로 본다. */
export function tfOn(settings: AppSettings, tf: '1m' | '5m'): boolean {
  const v = tf === '1m' ? settings.enable1m : settings.enable5m;
  return v !== false;
}

export const DEFAULT_ACCOUNT: AccountRef = {
  id: 'c62e79ec-f797-49ce-b9a5-5db15468857c',
  alias: '실계좌',
  kind: 'real',
  login: '515860831',
};

export const DEFAULT_SETTINGS: AppSettings = {
  token: '',
  accounts: [DEFAULT_ACCOUNT],
  activeAccountId: DEFAULT_ACCOUNT.id,
  mode: 'live',
  region: 'london',
  enabled: { XAUUSD: true, BTCUSD: true, EURUSD: false },
  symbolMap: { XAUUSD: 'GOLD', BTCUSD: 'BITCOIN', EURUSD: 'EURUSD' },
  weekendSymbolMap: { XAUUSD: 'GOLD365', BTCUSD: '', EURUSD: '' },
  useWeekendSymbol: true,
  pollSec: 3,
  autoTrade: false,
  enable1m: true,
  enable5m: true,
  stacking: true,
};

/** v1.0.2까지 쓰던 브로커 심볼명 — 이 계좌에는 존재하지 않는다(XAUUSD·BTCUSD 404). */
export const LEGACY_SYMBOL_NAMES: Partial<Record<SymbolKey, string[]>> = {
  XAUUSD: ['', 'XAUUSD'],
  BTCUSD: ['', 'BTCUSD'],
  EURUSD: [''],
};

export interface LogEntry {
  id: string;
  at: number;
  level: 'info' | 'warn' | 'error' | 'trade';
  message: string;
}
