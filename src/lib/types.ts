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
  reason: 'TRAIL' | 'MOMENTUM' | 'SL' | 'MANUAL' | 'TIME';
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
  pollSec: 3,
  autoTrade: false,
};

export interface LogEntry {
  id: string;
  at: number;
  level: 'info' | 'warn' | 'error' | 'trade';
  message: string;
}
