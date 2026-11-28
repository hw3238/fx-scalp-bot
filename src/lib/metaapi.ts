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

export interface RawCandle {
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
/** 일시적 실패(타임아웃·5xx)에 대한 재시도 횟수 — GET 계열만. 주문 POST 는 중복 체결을 막기 위해 재시도하지 않는다. */
const GET_RETRIES = 1;
const RETRY_DELAY_MS = 400;

export interface MetaApiOptions {
  token: string;
  accountId: string;
  region: string;
}

/** 재시도해도 되는 읽기 요청인가 (POST 주문은 절대 재시도하지 않는다) */
const isIdempotentRead = (init: RequestInit) => !init.method || init.method.toUpperCase() === 'GET';

export type Timeframe = '1m' | '5m';

const regionOf = (region: string) => (region || 'london').trim().toLowerCase();

/** 계좌·주문·현재가·현재 봉 — MetaApi 트레이딩 호스트 */
function baseUrl(region: string) {
  return `https://mt-client-api-v1.${regionOf(region)}.agiliumtrade.ai`;
}

/**
 * 5분봉 이력 — MetaApi 시세 전용 호스트 (v1.0.4)
 * `mt-client-api-v1` 의 `historical-market-data/...` 는 404 이고,
 * `mt-market-data-client-api-v1` 만 캔들 배열을 돌려준다. (GOLD·GOLD365·BITCOIN·EURUSD 200 OK)
 */
function marketDataUrl(region: string) {
  return `https://mt-market-data-client-api-v1.${regionOf(region)}.agiliumtrade.ai`;
}

async function request<T>(opt: MetaApiOptions, path: string, init: RequestInit = {}, host?: string, attempt = 0): Promise<T> {
  if (!opt.token) throw new MetaApiError('MetaApi 토큰이 없습니다. 설정에서 토큰을 입력해 주세요.', 0, 'NO_TOKEN');
  if (!opt.accountId) throw new MetaApiError('Account ID가 없습니다. 설정에서 계좌 ID를 입력해 주세요.', 0, 'NO_ACCOUNT');

  const retryable = isIdempotentRead(init) && attempt < GET_RETRIES;
  const pauseAndRetry = async (): Promise<T> => {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return request<T>(opt, path, init, host, attempt + 1);
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${host ?? baseUrl(opt.region)}${path}`, {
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
      // 5xx 는 계좌 연결 직후 흔한 일시 오류다 — 읽기 요청만 한 번 더 시도한다.
      if (retryable && res.status >= 500) return pauseAndRetry();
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
      if (retryable) return pauseAndRetry();
      throw new MetaApiError('응답 시간이 초과되었습니다. 네트워크 또는 계좌 연결 상태를 확인해 주세요.', 0, 'TIMEOUT');
    }
    if (retryable) return pauseAndRetry();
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
  const equity = num(info.equity);
  const freeMargin = num(info.freeMargin);
  const leverage = num(info.leverage, 100);
  return {
    balance: num(info.balance),
    equity,
    margin: num(info.margin),
    // freeMargin 이 빠진 응답이 오면 0으로 굳어 "증거금 부족"으로 진입이 막힌다 — equity 로 대신한다.
    freeMargin: Number.isFinite(freeMargin) && freeMargin > 0 ? freeMargin : equity,
    currency: String(info.currency ?? 'USD'),
    // 레버리지는 브로커가 준 값을 그대로 (무제한 2,000,000,000 포함). 값이 없거나 비정상일 때만 100배.
    leverage: Number.isFinite(leverage) && leverage >= 1 ? leverage : 100,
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

const candleKey = (r: RawCandle) => String(r.time ?? r.brokerTime ?? '');

function toCandle(r: RawCandle): Candle {
  return {
    t: Date.parse(String(r.time ?? r.brokerTime ?? '')) || 0,
    o: num(r.open),
    h: num(r.high),
    l: num(r.low),
    c: num(r.close),
    v: num(r.tickVolume ?? r.volume, 1),
  };
}

/** 과거 캔들 — 시세 전용 호스트. limit 이 1,000을 넘으면 startTime 으로 거슬러 올라가 이어 붙인다. */
async function fetchHistoricalCandles(
  opt: MetaApiOptions,
  symbol: string,
  timeframe: string,
  limit: number,
): Promise<RawCandle[]> {
  const page = 1000;
  let collected: RawCandle[] = [];
  let startTime: string | undefined;
  while (collected.length < limit) {
    const q = new URLSearchParams({ limit: String(Math.min(page, limit - collected.length)) });
    if (startTime) q.set('startTime', startTime);
    const rows = await request<RawCandle[]>(
      opt,
      `/users/current/accounts/${opt.accountId}/historical-market-data/symbols/${encodeURIComponent(symbol)}/timeframes/${encodeURIComponent(timeframe)}/candles?${q.toString()}`,
      {},
      marketDataUrl(opt.region),
    );
    if (!Array.isArray(rows) || rows.length === 0) break;
    const firstTime = candleKey(rows[0]);
    collected = [...rows, ...collected];
    if (!firstTime || firstTime === startTime) break;
    startTime = firstTime;
    if (rows.length < page) break;
  }
  return collected;
}

/** 진행 중인 최신 봉 — 트레이딩 호스트의 current-candles */
async function fetchCurrentCandle(opt: MetaApiOptions, symbol: string, timeframe: string): Promise<RawCandle | null> {
  try {
    const row = await request<RawCandle | RawCandle[]>(
      opt,
      `/users/current/accounts/${opt.accountId}/symbols/${encodeURIComponent(symbol)}/current-candles/${encodeURIComponent(timeframe)}`,
    );
    if (Array.isArray(row)) return row.length > 0 ? row[row.length - 1] : null;
    return row && typeof row === 'object' && num(row.close) > 0 ? row : null;
  } catch {
    return null;
  }
}

/**
 * 5분봉 이력 + 진행 중 봉 병합. 같은 timestamp 는 진행 중 봉(더 최신 close)으로 덮어쓴다.
 * 순수 함수 — 네트워크 없이 단위 검증한다.
 */
export function mergeCandleRows(history: RawCandle[], current: RawCandle | null): Candle[] {
  const byTime = new Map<string, RawCandle>();
  for (const r of history) {
    if (r && typeof r === 'object') byTime.set(candleKey(r), r);
  }
  if (current) byTime.set(candleKey(current), current);
  const out = [...byTime.values()]
    .map(toCandle)
    .filter((r) => r.c > 0 && r.t > 0)
    .sort((a, b) => a.t - b.t);
  // 같은 timestamp 가 두 번 들어오는 경로가 있어(브로커가 1초 오프셋 등) 시간 기준으로 한 번 더 정리한다. 뒤에 온 값을 남긴다.
  return out.filter((r, i) => i === out.length - 1 || r.t !== out[i + 1].t);
}

/**
 * 5분봉 이력 + 진행 중 봉 병합. 같은 timestamp 는 진행 중 봉(더 최신 close)으로 덮어쓴다.
 * 이력이 짧아도(휴장·신규 상장) 항상 있는 만큼을 시간순으로 돌려준다.
 */
export async function fetchCandles(opt: MetaApiOptions, symbol: string, timeframe: string = '5m', limit = 120): Promise<Candle[]> {
  const [history, current] = await Promise.all([
    fetchHistoricalCandles(opt, symbol, timeframe, limit),
    fetchCurrentCandle(opt, symbol, timeframe),
  ]);
  return mergeCandleRows(history, current);
}

/**
 * 멀티타임프레임 조회 (v1.0.5) — 5분봉(방향·변동성)과 1분봉(진입·청산 타점)을 함께 받는다.
 * 두 타임프레임 모두 시세 전용 호스트의 이력 + 트레이딩 호스트의 진행 중 봉을 병합한다.
 */
export async function fetchMtf(
  opt: MetaApiOptions,
  symbol: string,
  m1Limit = 240,
  m5Limit = 120,
): Promise<{ m1: Candle[]; m5: Candle[] }> {
  const [m1, m5] = await Promise.all([
    fetchCandles(opt, symbol, '1m', m1Limit),
    fetchCandles(opt, symbol, '5m', m5Limit),
  ]);
  return { m1, m5 };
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
