import type { AccountSnapshot, Position } from './types';

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export class MetaApiError extends Error {
  status: number;
  code?: string;
  hint?: string;
  constructor(message: string, status = 0, code?: string, hint?: string) {
    super(message);
    this.name = 'MetaApiError';
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

interface RawCandle {
  time?: string;
  brokerTime?: string;
  open: number;
  high: number;
  low: number;
  close: number;
  tickVolume?: number;
  volume?: number;
}

interface RawPosition {
  id: string;
  symbol: string;
  type: string;
  volume: number;
  openPrice: number;
  currentPrice: number;
  unrealizedProfit: number;
  time: string;
  comment?: string;
}

const TIMEOUT_MS = 15000;

export interface MetaApiOptions {
  token: string;
  accountId: string;
  region: string;
}

function baseUrl(region: string) {
  const r = (region || 'london').trim().toLowerCase();
  return `https://mt-client-api-v1.${r}.agiliumtrade.ai`;
}

async function request<T>(opt: MetaApiOptions, path: string, init: RequestInit = {}): Promise<T> {
  if (!opt.token) throw new MetaApiError('MetaApi 토큰이 없습니다. 설정에서 토큰을 입력해 주세요.', 0, 'NO_TOKEN');
  if (!opt.accountId) throw new MetaApiError('Account ID가 없습니다. 설정에서 계좌 ID를 입력해 주세요.', 0, 'NO_ACCOUNT');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl(opt.region)}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: {
        'auth-token': opt.token,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    if (!res.ok) {
      const b = (body ?? {}) as { message?: string; error?: string; details?: string };
      const message = b.message || b.error || `요청 실패 (HTTP ${res.status})`;
      const hint =
        res.status === 401
          ? '토큰이 만료되었거나 잘못되었습니다. MetaApi에서 새 토큰을 발급받아 주세요.'
          : res.status === 504 || /not connected to broker|TimeoutError/i.test(message)
            ? '계좌가 아직 브로커에 연결(Deployed)되지 않았습니다. MetaApi 대시보드에서 계좌를 배포·연결해 주세요.'
            : res.status === 429
              ? '호출 한도를 초과했습니다. 잠시 후 다시 시도해 주세요.'
              : undefined;
      throw new MetaApiError(message, res.status, body && typeof body === 'object' ? (body as { error?: string }).error : undefined, hint);
    }
    return body as T;
  } catch (e) {
    if (e instanceof MetaApiError) throw e;
    if ((e as Error).name === 'AbortError') {
      throw new MetaApiError('응답 시간이 초과되었습니다. 네트워크 또는 계좌 연결 상태를 확인해 주세요.', 0, 'TIMEOUT');
    }
    throw new MetaApiError((e as Error).message || '네트워크 오류', 0, 'NETWORK');
  } finally {
    clearTimeout(timer);
  }
}

const num = (v: unknown, fallback = 0) => {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : fallback;
};

export async function fetchAccount(opt: MetaApiOptions): Promise<AccountSnapshot> {
  const [info, positions] = await Promise.all([
    request<Record<string, unknown>>(opt, `/users/current/accounts/${opt.accountId}/account-information`),
    fetchPositions(opt).catch(() => [] as Position[]),
  ]);
  return {
    balance: num(info.balance),
    equity: num(info.equity),
    margin: num(info.margin),
    freeMargin: num(info.freeMargin),
    currency: String(info.currency ?? 'USD'),
    leverage: num(info.leverage, 100),
    login: num(info.login),
    broker: String(info.broker ?? ''),
    server: String(info.server ?? ''),
    positions,
    updatedAt: Date.now(),
  };
}

export async function fetchPositions(opt: MetaApiOptions): Promise<Position[]> {
  const rows = await request<RawPosition[]>(opt, `/users/current/accounts/${opt.accountId}/positions`);
  if (!Array.isArray(rows)) return [];
  return rows.map((p) => ({
    id: String(p.id),
    symbol: String(p.symbol),
    type: p.type === 'POSITION_TYPE_SELL' ? 'POSITION_TYPE_SELL' : 'POSITION_TYPE_BUY',
    volume: num(p.volume),
    openPrice: num(p.openPrice),
    currentPrice: num(p.currentPrice, num(p.openPrice)),
    unrealizedProfit: num(p.unrealizedProfit),
    time: String(p.time ?? new Date().toISOString()),
    comment: p.comment,
  }));
}

export async function fetchCandles(opt: MetaApiOptions, symbol: string, timeframe = '5m', limit = 120): Promise<Candle[]> {
  const rows = await request<RawCandle[]>(
    opt,
    `/users/current/accounts/${opt.accountId}/symbols/${encodeURIComponent(symbol)}/candles?timeframe=${timeframe}&limit=${limit}`,
  );
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      t: Date.parse(String(r.time ?? r.brokerTime ?? '')) || 0,
      o: num(r.open),
      h: num(r.high),
      l: num(r.low),
      c: num(r.close),
      v: num(r.tickVolume ?? r.volume, 1),
    }))
    .filter((r) => r.c > 0)
    .sort((a, b) => a.t - b.t);
}

export async function fetchPrice(opt: MetaApiOptions, symbol: string): Promise<{ bid: number; ask: number; time: number }> {
  const p = await request<{ bid: number; ask: number; time?: string }>(
    opt,
    `/users/current/accounts/${opt.accountId}/symbols/${encodeURIComponent(symbol)}/current-price`,
  );
  return { bid: num(p.bid), ask: num(p.ask), time: Date.parse(String(p.time ?? '')) || Date.now() };
}

export interface SymbolSpec {
  symbol: string;
  contractSize: number;
  minVolume: number;
  volumeStep: number;
  tickSize: number;
}

/**
 * 심볼 명세. MetaApi 는 `/symbols/{symbol}/specification` 을 쓴다.
 * (v1.0.2 의 `/symbols/{symbol}` 은 이 계좌에서 모든 심볼이 404 였다.)
 */
export async function fetchSymbolSpec(opt: MetaApiOptions, symbol: string): Promise<SymbolSpec> {
  const s = await request<{
    symbol?: string;
    contractSize?: number;
    minVolume?: number;
    volumeStep?: number;
    tickSize?: number;
  }>(opt, `/users/current/accounts/${opt.accountId}/symbols/${encodeURIComponent(symbol)}/specification`);
  return {
    symbol: String(s?.symbol ?? symbol),
    contractSize: num(s?.contractSize),
    minVolume: num(s?.minVolume),
    volumeStep: num(s?.volumeStep),
    tickSize: num(s?.tickSize),
  };
}

/** 심볼 존재 확인 — 명세를 먼저 보고, 막히면 현재가로 확인한다. */
export async function checkSymbol(opt: MetaApiOptions, symbol: string): Promise<{ found: boolean } & SymbolSpec> {
  try {
    const spec = await fetchSymbolSpec(opt, symbol);
    return { found: Boolean(spec.symbol) && spec.contractSize > 0, ...spec };
  } catch {
    const price = await fetchPrice(opt, symbol);
    const found = price.bid > 0 && price.ask > 0;
    return { found, symbol, contractSize: 0, minVolume: 0, volumeStep: 0, tickSize: 0 };
  }
}

export async function openOrder(
  opt: MetaApiOptions,
  args: { symbol: string; side: 'long' | 'short'; volume: number; comment?: string },
): Promise<{ orderId?: string }> {
  return request<{ orderId?: string }>(opt, `/users/current/accounts/${opt.accountId}/trade`, {
    method: 'POST',
    body: JSON.stringify({
      actionType: args.side === 'long' ? 'ORDER_TYPE_BUY' : 'ORDER_TYPE_SELL',
      symbol: args.symbol,
      volume: Number(args.volume.toFixed(2)),
      comment: args.comment ?? 'FXS',
    }),
  });
}

/** 바스켓 일괄 청산: 해당 심볼의 모든 포지션을 한 번에 닫는다. */
export async function closeSymbolPositions(opt: MetaApiOptions, symbol: string): Promise<void> {
  await request<unknown>(opt, `/users/current/accounts/${opt.accountId}/trade`, {
    method: 'POST',
    body: JSON.stringify({ actionType: 'POSITIONS_CLOSE_SYMBOL', symbol }),
  });
}

export async function closePosition(opt: MetaApiOptions, positionId: string): Promise<void> {
  await request<unknown>(opt, `/users/current/accounts/${opt.accountId}/trade`, {
    method: 'POST',
    body: JSON.stringify({ actionType: 'POSITION_CLOSE_ID', positionId }),
  });
}
