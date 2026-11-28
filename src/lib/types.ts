export type SymbolKey = 'XAUUSD' | 'BTCUSD' | 'EURUSD';

export type ConnectionState = 'idle' | 'connecting' | 'online' | 'error' | 'unconfigured';

export interface SymbolMeta {
  key: SymbolKey;
  name: string;
  glyph: string;
  accent: string;
  /** MetaApi(MT5) 에서 쓰는 심볼명. 브로커마다 다를 수 있어 설정에서 덮어쓸 수 있다. */
  defaultSymbol: string;
  /** 1랏당 계약 크기 (XAU 100oz, BTC 1BTC, EUR 100,000) */
  contractSize: number;
  digits: number;
  /** 첫 진입 랏 */
  baseLot: number;
  /** 최소 호가 단위 */
  lotStep: number;
  minLot: number;
}

export const SYMBOLS: Record<SymbolKey, SymbolMeta> = {
  XAUUSD: {
    key: 'XAUUSD', name: '골드', glyph: 'Au', accent: '#D8B26A',
    defaultSymbol: 'XAUUSD', contractSize: 100, digits: 2,
    baseLot: 0.02, lotStep: 0.01, minLot: 0.01,
  },
  BTCUSD: {
    key: 'BTCUSD', name: '비트코인', glyph: '₿', accent: '#E0A24C',
    defaultSymbol: 'BTCUSD', contractSize: 1, digits: 1,
    baseLot: 0.13, lotStep: 0.01, minLot: 0.01,
  },
  EURUSD: {
    key: 'EURUSD', name: '유로', glyph: '€', accent: '#7C9DF5',
    defaultSymbol: 'EURUSD', contractSize: 100000, digits: 5,
    baseLot: 0.07, lotStep: 0.01, minLot: 0.01,
  },
};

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
  side: 'long' | 'short';
  volume: number;
  openPrice: number;
  currentPrice: number;
  pnl: number;
  time: string;
}

export interface Basket {
  symbol: SymbolKey;
  brokerSymbol: string;
  side: 'long' | 'short';
  legs: BasketLeg[];
  totalVolume: number;
  avgEntry: number;
  pnl: number;
  /** 엔진이 자본·분할 수·변동성으로 계산한 합산 목표 수익 */
  tpUsd: number;
  /** 엔진이 계산한 손절 한도 */
  slUsd: number;
  /** 합산 목표까지 진행 비율(0~100). 이미 넘었으면 100 */
  progress: number;
  tpPrice: number;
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
  reason: 'TP' | 'SL' | 'MANUAL' | 'TIME';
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
  symbolMap: Record<SymbolKey, string>;
  pollSec: number;
  autoTrade: boolean;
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
  symbolMap: { XAUUSD: 'XAUUSD', BTCUSD: 'BTCUSD', EURUSD: 'EURUSD' },
  pollSec: 5,
  autoTrade: false,
};

export interface LogEntry {
  id: string;
  at: number;
  level: 'info' | 'warn' | 'error' | 'trade';
  message: string;
}
