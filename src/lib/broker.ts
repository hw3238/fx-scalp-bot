import { closePosition, closeSymbolPositions, fetchAccount, fetchCandles, fetchMtf, openOrder, type Candle, type Timeframe } from './metaapi';
import type { AccountSnapshot, AppSettings, Position, SymbolKey } from './types';
import { SYMBOLS, spreadFor } from './types';
import { keyForBrokerSymbol, resolveBrokerSymbols, SYMBOL_KEYS } from './symbols';
import { aggregateTo5m } from './strategies';

export interface Broker {
  label: string;
  kind: 'real' | 'demo' | 'virtual';
  account(): Promise<AccountSnapshot>;
  open(symbol: string, side: 'long' | 'short', volume: number, comment: string): Promise<void>;
  closeSymbol(symbol: string): Promise<number>;
  /** 지정한 포지션만 청산한다(1분봉·5분봉 묶음을 따로 닫기 위해) */
  closePositions(ids: string[]): Promise<number>;
  /** 단일 타임프레임 (이전 호출 호환) */
  candles(symbol: string, timeframe?: Timeframe, limit?: number): Promise<Candle[]>;
  /** 1분봉 + 5분봉 멀티타임프레임 (v1.0.5) */
  mtf(symbol: string, m1Limit?: number, m5Limit?: number): Promise<{ m1: Candle[]; m5: Candle[] }>;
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
  async closePositions(ids: string[]) {
    let closed = 0;
    for (const id of ids) {
      await closePosition(this.opt, id);
      closed += 1;
    }
    return closed;
  }
  candles(symbol: string, timeframe: Timeframe = '5m', limit = 120) {
    return fetchCandles(this.opt, symbol, timeframe, limit);
  }
  mtf(symbol: string, m1Limit = 240, m5Limit = 120) {
    return fetchMtf(this.opt, symbol, m1Limit, m5Limit);
  }
}

interface VPos {
  id: string;
  symbol: SymbolKey;
  side: 'long' | 'short';
  volume: number;
  openPrice: number;
  time: string;
  comment: string;
}

/** FxPro-MT5 실계좌의 현재 호가 수준을 가상 데모의 시작 가격으로 쓴다. */
const BASE: Record<SymbolKey, number> = { XAUUSD: 3645.37, BTCUSD: 59951.45, EURUSD: 1.09347 };
const VOL: Record<SymbolKey, number> = { XAUUSD: 0.55, BTCUSD: 26, EURUSD: 0.00018 };
/**
 * 가상 데모 캔들 변동폭 — 실계좌 1분봉의 ATR/스프레드 비율(골드 약 1.5~4배 · 비트코인 약 2~7.6배)에 맞춰
 * 변동성을 키웠다. v1.0.7 기법의 변동성 게이트(1분봉 1.2배 · 5분봉 2.0배)를 통과해야 데모에서도 진입을 체험할 수 있다.
 */
const CANDLE_VOL: Record<SymbolKey, number> = { XAUUSD: 4.6, BTCUSD: 140, EURUSD: 0.0006 };

const half = (spread: number) => (Number.isFinite(spread) && spread > 0 ? spread / 2 : 0);

/**
 * 내장 가상 데모 계좌 — 서버 없이 즉시 스캘핑 동작을 체험한다.
 * 체결·평가에 실제 스프레드를 넣는다: 매수는 ask(중간가 + 편도), 매도는 bid(중간가 − 편도),
 * 청산은 반대쪽 호가로 계산하므로 왕복 스프레드만큼 손익이 먼저 깎인다.
 */
export class VirtualBroker implements Broker {
  kind = 'virtual' as const;
  label = '가상 데모';
  private balance = 10000;
  private positions: VPos[] = [];
  private price: Record<SymbolKey, number> = { ...BASE };
  private seq = 0;
  private history: { side: 'long' | 'short'; volume: number; entry: number; exit: number; symbol: SymbolKey }[] = [];
  private spreads: Record<SymbolKey, number>;
  private settings?: AppSettings;

  constructor(spreads?: Partial<Record<SymbolKey, number>>) {
    this.spreads = { ...Object.fromEntries(SYMBOL_KEYS.map((k) => [k, SYMBOLS[k].spread])), ...(spreads ?? {}) } as Record<SymbolKey, number>;
    // 체험용 초기 포지션 (2단 분할 진행 중인 상태)
    const now = Date.now();
    this.positions.push(
      { id: 'v-seed-1', symbol: 'XAUUSD', side: 'long', volume: 0.02, openPrice: Number((BASE.XAUUSD - 4.2).toFixed(2)), time: new Date(now - 9 * 60000).toISOString(), comment: 'FXS 1m' },
      { id: 'v-seed-2', symbol: 'XAUUSD', side: 'long', volume: 0.02, openPrice: Number((BASE.XAUUSD - 1.8).toFixed(2)), time: new Date(now - 4 * 60000).toISOString(), comment: 'FXS 1m' },
      { id: 'v-seed-3', symbol: 'BTCUSD', side: 'long', volume: 0.13, openPrice: Number((BASE.BTCUSD - 90).toFixed(2)), time: new Date(now - 6 * 60000).toISOString(), comment: 'FXS 5m' },
    );
  }

  /** 설정·스프레드를 갱신한다(가상 데모는 계좌 상태를 유지한 채 값만 바꾼다). */
  configure(settings: AppSettings, spreads: Partial<Record<SymbolKey, number>>) {
    this.settings = settings;
    this.spreads = { ...this.spreads, ...spreads } as Record<SymbolKey, number>;
  }

  private keyOf(symbol: string): SymbolKey | undefined {
    return keyForBrokerSymbol(symbol, this.settings);
  }

  /** 포지션에 실을 브로커 심볼명 — 엔진이 브로커 심볼로 묶음을 찾으므로 실제 이름을 돌려준다. */
  private symbolNameOf(key: SymbolKey): string {
    if (this.settings) return resolveBrokerSymbols(this.settings)[key].symbol;
    return SYMBOLS[key].defaultSymbol;
  }

  private spreadOf(key: SymbolKey): number {
    return this.spreads[key] ?? SYMBOLS[key].spread;
  }

  /** 매도 호가(bid) — 롱 포지션의 평가·청산 가격 */
  private bidOf(key: SymbolKey): number {
    return this.price[key] - half(this.spreadOf(key));
  }

  /** 매수 호가(ask) — 숏 포지션의 평가·청산 가격 */
  private askOf(key: SymbolKey): number {
    return this.price[key] + half(this.spreadOf(key));
  }

  private step() {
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
      const cur = p.side === 'long' ? this.bidOf(p.symbol) : this.askOf(p.symbol);
      const diff = p.side === 'long' ? cur - p.openPrice : p.openPrice - cur;
      return {
        id: p.id,
        symbol: this.symbolNameOf(p.symbol),
        type: p.side === 'long' ? 'POSITION_TYPE_BUY' : 'POSITION_TYPE_SELL',
        volume: p.volume,
        openPrice: p.openPrice,
        currentPrice: Number(cur.toFixed(meta.digits)),
        unrealizedProfit: Number((diff * p.volume * meta.contractSize).toFixed(2)),
        time: p.time,
        comment: p.comment,
      };
    });
    const floating = positions.reduce((a, p) => a + p.unrealizedProfit, 0);
    const leverage = 100;
    const margin = Number(
      this.positions
        .reduce((a, p) => a + (p.volume * SYMBOLS[p.symbol].contractSize * p.openPrice) / leverage, 0)
        .toFixed(2),
    );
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

  async open(symbol: string, side: 'long' | 'short', volume: number, comment: string): Promise<void> {
    const key = this.keyOf(symbol);
    if (!key) throw new Error(`가상 데모에서 지원하지 않는 심볼입니다: ${symbol}`);
    this.seq += 1;
    const meta = SYMBOLS[key];
    // 매수는 ask, 매도는 bid 로 체결한다(편도 스프레드만큼 불리하게 시작).
    const fill = side === 'long' ? this.askOf(key) : this.bidOf(key);
    this.positions.push({
      id: `v-${Date.now()}-${this.seq}`,
      symbol: key,
      side,
      volume,
      openPrice: Number(fill.toFixed(meta.digits)),
      time: new Date().toISOString(),
      comment: comment || 'FXS',
    });
  }

  /** 지정한 포지션만 청산한다(가상 데모). */
  async closePositions(ids: string[]): Promise<number> {
    const wanted = new Set(ids);
    let pnl = 0;
    const keep: VPos[] = [];
    for (const p of this.positions) {
      if (!wanted.has(p.id)) {
        keep.push(p);
        continue;
      }
      const exit = p.side === 'long' ? this.bidOf(p.symbol) : this.askOf(p.symbol);
      const diff = p.side === 'long' ? exit - p.openPrice : p.openPrice - exit;
      const v = diff * p.volume * SYMBOLS[p.symbol].contractSize;
      pnl += v;
      this.history.push({ side: p.side, volume: p.volume, entry: p.openPrice, exit, symbol: p.symbol });
    }
    this.positions = keep;
    this.balance = Number((this.balance + pnl).toFixed(2));
    return Number(pnl.toFixed(2));
  }

  async closeSymbol(symbol: string): Promise<number> {
    const key = this.keyOf(symbol);
    if (!key) return 0;
    const rows = this.positions.filter((p) => p.symbol === key);
    let pnl = 0;
    for (const p of rows) {
      const exit = p.side === 'long' ? this.bidOf(key) : this.askOf(key);
      const diff = p.side === 'long' ? exit - p.openPrice : p.openPrice - exit;
      const v = diff * p.volume * SYMBOLS[key].contractSize;
      pnl += v;
      this.history.push({ side: p.side, volume: p.volume, entry: p.openPrice, exit, symbol: key });
    }
    this.balance = Number((this.balance + pnl).toFixed(2));
    this.positions = this.positions.filter((p) => p.symbol !== key);
    return Number(pnl.toFixed(2));
  }

  /** 현재가를 끝점으로 하는 1분봉 시리즈 (분 단위로 고정 — 같은 순간에는 1분·5분봉이 서로 맞물린다). */
  private m1Cache: Partial<Record<SymbolKey, { minute: number; bars: Candle[] }>> = {};

  private m1Series(key: SymbolKey, count = 300): Candle[] {
    const minute = Math.floor(Date.now() / 60000);
    const cached = this.m1Cache[key];
    if (cached && cached.minute === minute && cached.bars.length >= count) return cached.bars.slice(-count);
    const meta = SYMBOLS[key];
    const unit = CANDLE_VOL[key]; // 1분봉 변동폭
    // 심볼·분 단위로 고정된 시드 — 같은 분 안에서는 같은 캔들이 보인다.
    let seed = (key.charCodeAt(0) * 7919 + key.length * 104729 + minute * 31) % 2147483647;
    const rand = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const bars: Candle[] = [];
    let price = this.price[key];
    const startIdx = count - 1;
    const forward: number[] = [];
    let p = price;
    for (let i = 0; i <= startIdx; i++) {
      const phase = Math.floor((i + 5) / 25) % 4;
      const drift = phase === 0 ? unit * 0.55 : phase === 1 ? -unit * 0.45 : phase === 3 ? unit * 0.2 : -unit * 0.05;
      const o = p;
      const c = Math.max(meta.digits === 5 ? 0.0001 : 1, o + drift + (rand() - 0.5) * unit * 2.2);
      forward.push(c);
      p = c;
    }
    const shift = price - forward[forward.length - 1];
    let prev = forward[0] + shift - (forward[1] - forward[0]);
    for (let i = 0; i < count; i++) {
      const o = i === 0 ? prev : bars[i - 1].c;
      const c = forward[i] + shift;
      const wick = Math.abs(c - o) * 0.6 + unit * 0.25 * rand();
      bars.push({
        t: (minute - (count - 1 - i)) * 60000,
        o,
        c,
        h: Math.max(o, c) + wick,
        l: Math.min(o, c) - wick,
        v: Math.round(20 + rand() * 80),
      });
      prev = c;
    }
    this.m1Cache[key] = { minute, bars };
    return bars.slice(-count);
  }

  async candles(symbol: string, timeframe: Timeframe = '5m', limit = 120): Promise<Candle[]> {
    const key = this.keyOf(symbol);
    if (!key) return [];
    if (timeframe === '1m') return this.m1Series(key, Math.max(limit, 240)).slice(-limit);
    const m1 = this.m1Series(key, Math.max(limit * 5 + 5, 400));
    return aggregateTo5m(m1).slice(-limit);
  }

  async mtf(symbol: string, m1Limit = 240, m5Limit = 120): Promise<{ m1: Candle[]; m5: Candle[] }> {
    const key = this.keyOf(symbol);
    if (!key) return { m1: [], m5: [] };
    const m1 = this.m1Series(key, Math.max(m1Limit, m5Limit * 5 + 5));
    return { m1: m1.slice(-m1Limit), m5: aggregateTo5m(m1).slice(-m5Limit) };
  }
}

const virtual = new VirtualBroker();

export function brokerFor(settings: AppSettings): Broker {
  if (settings.mode === 'virtual') {
    const resolved = resolveBrokerSymbols(settings);
    const spreads = {} as Record<SymbolKey, number>;
    for (const key of SYMBOL_KEYS) spreads[key] = spreadFor(key, resolved[key].symbol);
    virtual.configure(settings, spreads);
    return virtual;
  }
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
