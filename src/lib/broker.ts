import { closeSymbolPositions, fetchAccount, fetchCandles, openOrder, type Candle } from './metaapi';
import type { AccountSnapshot, AppSettings, Position, SymbolKey } from './types';
import { SYMBOLS } from './types';

export interface Broker {
  label: string;
  kind: 'real' | 'demo' | 'virtual';
  account(): Promise<AccountSnapshot>;
  open(symbol: string, side: 'long' | 'short', volume: number, comment: string): Promise<void>;
  closeSymbol(symbol: string): Promise<number>;
  candles(symbol: string, limit?: number): Promise<Candle[]>;
}

export class MetaBroker implements Broker {
  kind: 'real' | 'demo';
  label: string;
  constructor(private opt: { token: string; accountId: string; region: string; label: string; kind: 'real' | 'demo' }) {
    this.label = opt.label;
    this.kind = opt.kind;
  }
  account() {
    return fetchAccount(this.opt);
  }
  async open(symbol: string, side: 'long' | 'short', volume: number, comment: string) {
    await openOrder(this.opt, { symbol, side, volume, comment });
  }
  async closeSymbol(symbol: string) {
    await closeSymbolPositions(this.opt, symbol);
    return 0;
  }
  candles(symbol: string, limit = 120) {
    return fetchCandles(this.opt, symbol, '5m', limit);
  }
}

interface VPos {
  id: string;
  symbol: SymbolKey;
  side: 'long' | 'short';
  volume: number;
  openPrice: number;
  time: string;
}

const BASE: Record<SymbolKey, number> = { XAUUSD: 3666.2, BTCUSD: 59920, EURUSD: 1.0842 };
const VOL: Record<SymbolKey, number> = { XAUUSD: 0.55, BTCUSD: 26, EURUSD: 0.00018 };

/** 내장 가상 데모 계좌 — 서버 없이 즉시 스캘핑 동작을 체험한다. */
export class VirtualBroker implements Broker {
  kind = 'virtual' as const;
  label = '가상 데모';
  private balance = 10000;
  private positions: VPos[] = [];
  private price: Record<SymbolKey, number> = { ...BASE };
  private seq = 0;
  private history: { side: 'long' | 'short'; volume: number; entry: number; exit: number; symbol: SymbolKey }[] = [];
  private tickCount = 0;

  constructor() {
    // 체험용 초기 포지션 (2단 분할 진행 중인 상태)
    const now = Date.now();
    this.positions.push(
      { id: 'v-seed-1', symbol: 'XAUUSD', side: 'long', volume: 0.02, openPrice: BASE.XAUUSD - 4.2, time: new Date(now - 9 * 60000).toISOString() },
      { id: 'v-seed-2', symbol: 'XAUUSD', side: 'long', volume: 0.02, openPrice: BASE.XAUUSD - 1.8, time: new Date(now - 4 * 60000).toISOString() },
      { id: 'v-seed-3', symbol: 'BTCUSD', side: 'long', volume: 0.13, openPrice: BASE.BTCUSD - 90, time: new Date(now - 6 * 60000).toISOString() },
    );
  }

  private step() {
    this.tickCount += 1;
    (Object.keys(BASE) as SymbolKey[]).forEach((k) => {
      const vol = VOL[k];
      const pull = (BASE[k] - this.price[k]) * 0.004; // 완만한 평균 회귀
      this.price[k] = Math.max(0.0001, this.price[k] + pull + (Math.random() - 0.5) * vol * 0.9);
    });
  }

  async account(): Promise<AccountSnapshot> {
    this.step();
    const positions: Position[] = this.positions.map((p) => {
      const meta = SYMBOLS[p.symbol];
      const cur = this.price[p.symbol];
      const diff = p.side === 'long' ? cur - p.openPrice : p.openPrice - cur;
      return {
        id: p.id,
        symbol: p.symbol,
        type: p.side === 'long' ? 'POSITION_TYPE_BUY' : 'POSITION_TYPE_SELL',
        volume: p.volume,
        openPrice: p.openPrice,
        currentPrice: cur,
        unrealizedProfit: Number((diff * p.volume * meta.contractSize).toFixed(2)),
        time: p.time,
        comment: '가상 데모',
      };
    });
    const floating = positions.reduce((a, p) => a + p.unrealizedProfit, 0);
    const leverage = 100;
    const margin = Number(positions.reduce((a, p) => a + (p.volume * SYMBOLS[p.symbol as SymbolKey].contractSize * p.currentPrice) / leverage, 0).toFixed(2));
    const equity = Number((this.balance + floating).toFixed(2));
    return {
      balance: Number(this.balance.toFixed(2)),
      equity,
      margin,
      freeMargin: Number(Math.max(0, equity - margin).toFixed(2)),
      currency: 'USD',
      leverage,
      login: 515860831,
      broker: '가상 데모',
      server: '내장 모의 서버',
      positions,
      updatedAt: Date.now(),
    };
  }

  async open(symbol: string, side: 'long' | 'short', volume: number, _comment: string): Promise<void> {
    const key = Object.keys(BASE).find((k) => SYMBOLS[k as SymbolKey].defaultSymbol === symbol || k === symbol) as SymbolKey | undefined;
    if (!key) throw new Error(`가상 데모에서 지원하지 않는 심볼입니다: ${symbol}`);
    this.seq += 1;
    this.positions.push({
      id: `v-${Date.now()}-${this.seq}`,
      symbol: key,
      side,
      volume,
      openPrice: Number(this.price[key].toFixed(SYMBOLS[key].digits)),
      time: new Date().toISOString(),
    });
  }

  async closeSymbol(symbol: string): Promise<number> {
    const key = Object.keys(BASE).find((k) => SYMBOLS[k as SymbolKey].defaultSymbol === symbol || k === symbol) as SymbolKey | undefined;
    if (!key) return 0;
    const rows = this.positions.filter((p) => p.symbol === key);
    let pnl = 0;
    for (const p of rows) {
      const diff = p.side === 'long' ? this.price[key] - p.openPrice : p.openPrice - this.price[key];
      const v = diff * p.volume * SYMBOLS[key].contractSize;
      pnl += v;
      this.history.push({ side: p.side, volume: p.volume, entry: p.openPrice, exit: this.price[key], symbol: key });
    }
    this.balance = Number((this.balance + pnl).toFixed(2));
    this.positions = this.positions.filter((p) => p.symbol !== key);
    return Number(pnl.toFixed(2));
  }

  /** 현재가를 끝점으로 하는 5분봉 120개를 합성 (지표 계산용). */
  async candles(symbol: string, limit = 120): Promise<Candle[]> {
    const key = Object.keys(BASE).find((k) => SYMBOLS[k as SymbolKey].defaultSymbol === symbol || k === symbol) as SymbolKey;
    if (!key) return [];
    const vol = VOL[key] * 1.6;
    const out: Candle[] = [];
    let price = this.price[key];
    const now = Date.now();
    for (let i = limit - 1; i >= 0; i--) {
      const o = price;
      const drift = (Math.random() - 0.5) * vol;
      const c = Math.max(0.0001, o + drift);
      out.push({
        t: now - i * 5 * 60000,
        o,
        c,
        h: Math.max(o, c) + Math.random() * vol * 0.3,
        l: Math.min(o, c) - Math.random() * vol * 0.3,
        v: 10 + Math.round(Math.random() * 90),
      });
      price = c;
    }
    return out;
  }
}

const virtual = new VirtualBroker();

export function brokerFor(settings: AppSettings): Broker {
  if (settings.mode === 'virtual') return virtual;
  const acc = settings.accounts.find((a) => a.id === settings.activeAccountId) ?? settings.accounts[0];
  return new MetaBroker({
    token: settings.token.trim(),
    accountId: (acc?.id ?? '').trim(),
    region: settings.region,
    label: acc?.alias ?? '실계좌',
    kind: acc?.kind ?? 'real',
  });
}

export function resetVirtual(): void {
  // eslint-disable-next-line no-new
  (virtual as unknown as { balance: number }).balance = 10000;
}
