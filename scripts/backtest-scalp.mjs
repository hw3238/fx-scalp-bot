#!/usr/bin/env node
/**
 * FX 스캘핑 전략 백테스터 (실제 캔들 데이터)
 * ------------------------------------------------------------
 * 데이터: Bitget 공개 선물 캔들 API (XAUUSDT = 금, BTCUSDT = 비트코인)
 *        5분봉 2,000개 + 15분봉 1,000개 (검증용)
 * 대상: 5가지 이상 스캘핑 기법 × (골드 / 비트코인)
 * 산출: 바스켓 사이클 수, 승률, 평균 보유시간, 총수익률, MDD, PF
 *
 * 실행: node scripts/backtest-scalp.mjs [--refresh]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA_DIR = path.join(ROOT, 'data');
const DOCS_DIR = path.join(ROOT, 'docs');
const REFRESH = process.argv.includes('--refresh');

const BASE = 'https://api.bitget.com/api/v2/mix/market';
const PRODUCT = 'usdt-futures';

// ── 계좌/종목 가정 ---------------------------------------------------------
export const ACCOUNT = {
  balance: 10000,        // 기준 자본 $10,000 (FxPro-MT5 515860831 기준선, 선형 환산 가능)
  notionalPerLeg: 8000,  // 첫 진입 명목가 $8,000 (레버리지 1:100 → 증거금 $80)
  basketTP: 26,          // 바스켓 합산 익절 $26 (검증 조합)
  basketSL: 66,          // 바스켓 단위 손절 한도 $66 (TP의 2.5배)
  maxLegs: 3,            // 백테스트 분할 개수 (앱은 여유 증거금 기준 자동)
  dynamicTargets: true,  // 앱과 동일하게 자본·분할 수·ATR로 목표/손절을 매 봉 계산
  maxHoldMin: { '5m': 240, '15m': 600 },
};

export const SYMBOLS = {
  XAUUSD: {
    apiSymbol: 'XAUUSDT',
    label: '골드 (XAUUSD)',
    contractSize: 100,        // 1랏 = 100oz
    minLot: 0.01,
    lotStep: 0.01,
    costPerSide: 0.15,        // 스프레드+슬리피지 ($/oz)
    addAtr: 0.8,              // 추가 진입 간격 (ATR 배수) — 앱과 동일
    decimals: 2,
  },
  BTCUSD: {
    apiSymbol: 'BTCUSDT',
    label: '비트코인 (BTCUSD)',
    contractSize: 1,          // 1랏 = 1BTC
    minLot: 0.01,
    lotStep: 0.01,
    costPerSide: 1.2,         // 스프레드+슬리피지 ($/BTC)
    addAtr: 0.8,
    decimals: 1,
  },
};

const TFS = [
  { tf: '5m', bars: 4000, primary: true },   // 약 14일 — 앞 절반(OOS) / 최근 절반(IS) 분할 검증
  { tf: '15m', bars: 1000, primary: false }, // 약 10일 교차검증
];

// ── 데이터 수집 ------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpJson(url, attempt = 0) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (res.status === 429 && attempt < 6) {
    await sleep(1500 * (attempt + 1));
    return httpJson(url, attempt + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

async function fetchCandles(apiSymbol, tf, bars) {
  const out = [];
  let endTime = Date.now();
  const page = 200;
  while (out.length < bars) {
    const n = Math.min(page, bars - out.length);
    const url = `${BASE}/history-candles?symbol=${apiSymbol}&productType=${PRODUCT}&granularity=${tf}&limit=${n}` +
      (endTime ? `&endTime=${endTime - 1}` : '');
    const j = await httpJson(url);
    if (j.code !== '00000' || !Array.isArray(j.data) || j.data.length === 0) break;
    const rows = j.data
      .map((r) => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] }))
      .filter((r) => Number.isFinite(r.c));
    out.unshift(...rows);
    endTime = rows[0].t;
    await sleep(350);
    if (rows.length < n) break;
  }
  out.sort((a, b) => a.t - b.t);
  return out.slice(-bars);
}

export async function loadSeries(symbolKey, tf, bars) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = path.join(DATA_DIR, `${symbolKey}_${tf}.json`);
  if (!REFRESH && fs.existsSync(file)) {
    const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cached.candles?.length >= bars * 0.9) return cached;
  }
  const apiSymbol = SYMBOLS[symbolKey].apiSymbol;
  const candles = await fetchCandles(apiSymbol, tf, bars);
  if (candles.length < 300) throw new Error(`${symbolKey} ${tf} 데이터 부족: ${candles.length}`);
  const payload = { symbol: symbolKey, apiSymbol, tf, fetchedAt: new Date().toISOString(), candles };
  fs.writeFileSync(file, JSON.stringify(payload));
  return payload;
}

// ── 지표 ----------------------------------------------------------------
const sma = (arr, p, i) => { if (i < p - 1) return NaN; let s = 0; for (let k = i - p + 1; k <= i; k++) s += arr[k]; return s / p; };

function emaSeries(vals, p) {
  const k = 2 / (p + 1), out = new Array(vals.length).fill(NaN);
  let prev = NaN;
  for (let i = 0; i < vals.length; i++) {
    if (i === p - 1) { let s = 0; for (let j = 0; j < p; j++) s += vals[j]; prev = s / p; out[i] = prev; }
    else if (i >= p) { prev = vals[i] * k + prev * (1 - k); out[i] = prev; }
  }
  return out;
}

function rsiSeries(closes, p = 14) {
  const out = new Array(closes.length).fill(NaN);
  let ag = 0, al = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= p) { ag += g; al += l; if (i === p) { ag /= p; al /= p; out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al); } continue; }
    ag = (ag * (p - 1) + g) / p; al = (al * (p - 1) + l) / p;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

function atrSeries(c, p = 14) {
  const tr = new Array(c.length).fill(NaN);
  for (let i = 1; i < c.length; i++) {
    tr[i] = Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
  }
  const out = new Array(c.length).fill(NaN);
  let prev = NaN;
  for (let i = 1; i < c.length; i++) {
    if (i === p) { let s = 0; for (let j = 1; j <= p; j++) s += tr[j]; prev = s / p; out[i] = prev; }
    else if (i > p) { prev = (prev * (p - 1) + tr[i]) / p; out[i] = prev; }
  }
  return out;
}

function bollinger(closes, p = 20, m = 2) {
  const mid = new Array(closes.length).fill(NaN), up = new Array(closes.length).fill(NaN), lo = new Array(closes.length).fill(NaN);
  for (let i = p - 1; i < closes.length; i++) {
    let s = 0, s2 = 0;
    for (let j = i - p + 1; j <= i; j++) { s += closes[j]; s2 += closes[j] * closes[j]; }
    const mean = s / p, sd = Math.sqrt(Math.max(s2 / p - mean * mean, 0));
    mid[i] = mean; up[i] = mean + m * sd; lo[i] = mean - m * sd;
  }
  return { mid, up, lo };
}

function vwapDaily(c) {
  // 세션(UTC 00:00) 앵커 VWAP
  const out = new Array(c.length).fill(NaN);
  let day = null, pv = 0, vv = 0;
  for (let i = 0; i < c.length; i++) {
    const d = Math.floor(c[i].t / 86400000);
    if (d !== day) { day = d; pv = 0; vv = 0; }
    const tp = (c[i].h + c[i].l + c[i].c) / 3;
    pv += tp * (c[i].v || 1); vv += (c[i].v || 1);
    out[i] = pv / vv;
  }
  return out;
}

function supertrend(c, period = 10, mult = 3) {
  const atr = atrSeries(c, period);
  const dir = new Array(c.length).fill(NaN);
  const st = new Array(c.length).fill(NaN);
  let upTrend = true, finalUp = NaN, finalLo = NaN;
  for (let i = period + 1; i < c.length; i++) {
    if (!Number.isFinite(atr[i])) continue;
    const hl2 = (c[i].h + c[i].l) / 2;
    let up = hl2 - mult * atr[i], lo = hl2 + mult * atr[i];
    if (Number.isFinite(finalUp)) {
      if (c[i - 1].c > finalUp) up = Math.max(up, finalUp);
      if (c[i - 1].c < finalLo) lo = Math.min(lo, finalLo);
    }
    if (c[i].c > finalLo) upTrend = true;
    else if (c[i].c < finalUp) upTrend = false;
    if (upTrend) { finalLo = lo; finalUp = NaN; }
    else { finalUp = up; finalLo = NaN; }
    dir[i] = upTrend ? 1 : -1;
    st[i] = upTrend ? lo : up;
  }
  return { dir, st, atr };
}

function stochRsi(closes, rsiP = 14, stochP = 14) {
  const r = rsiSeries(closes, rsiP);
  const k = new Array(closes.length).fill(NaN);
  for (let i = rsiP + stochP; i < closes.length; i++) {
    let mn = Infinity, mx = -Infinity;
    for (let j = i - stochP + 1; j <= i; j++) { if (!Number.isFinite(r[j])) { mn = NaN; break; } mn = Math.min(mn, r[j]); mx = Math.max(mx, r[j]); }
    if (!Number.isFinite(mn)) continue;
    k[i] = mx === mn ? 50 : ((r[i] - mn) / (mx - mn)) * 100;
  }
  const d = new Array(closes.length).fill(NaN);
  for (let i = 0; i < closes.length; i++) { let s = 0, n = 0; for (let j = i - 2; j <= i; j++) if (i >= 0 && Number.isFinite(k[j])) { s += k[j]; n++; } if (n === 3) d[i] = s / 3; }
  return { k, d };
}

function donchian(c, p = 20) {
  const up = new Array(c.length).fill(NaN), lo = new Array(c.length).fill(NaN);
  for (let i = p; i < c.length; i++) {
    let mx = -Infinity, mn = Infinity;
    for (let j = i - p; j < i; j++) { mx = Math.max(mx, c[j].h); mn = Math.min(mn, c[j].l); }
    up[i] = mx; lo[i] = mn;
  }
  return { up, lo };
}

// ── 전략 정의 ------------------------------------------------------------
// signal(ctx, i) → +1 매수 / -1 매도 / 0 없음
export const STRATEGIES = [
  {
    id: 'ema_vwap_rsi',
    name: 'EMA 9/21 + VWAP/RSI 모멘텀 스캘핑',
    note: '스캘퍼 최다 사용 기본형. 추세 방향으로만 진입, 불리한 움직임에 분할 추가.',
    prepare(c) {
      const closes = c.map((x) => x.c);
      const ema9 = emaSeries(closes, 9), ema21 = emaSeries(closes, 21);
      const rsi = rsiSeries(closes, 14), vwap = vwapDaily(c), atr = atrSeries(c, 14);
      return {
        atr,
        signal: (i) => {
          if (!Number.isFinite(ema21[i]) || !Number.isFinite(vwap[i]) || !Number.isFinite(rsi[i])) return 0;
          const crossUp = ema9[i] > ema21[i] && ema9[i - 1] <= ema21[i - 1];
          const crossDn = ema9[i] < ema21[i] && ema9[i - 1] >= ema21[i - 1];
          if (crossUp && c[i].c > vwap[i] && rsi[i] > 50 && rsi[i] < 72) return 1;
          if (crossDn && c[i].c < vwap[i] && rsi[i] < 50 && rsi[i] > 28) return -1;
          return 0;
        },
        flip: (i) => {
          if (!Number.isFinite(ema21[i])) return 0;
          if (ema9[i] < ema21[i]) return -1;
          if (ema9[i] > ema21[i]) return 1;
          return 0;
        },
      };
    },
  },
  {
    id: 'bb_rsi_dca',
    name: '볼린저밴드 + RSI 역추세 다중 분할 (DCA + 바스켓 익절)',
    note: '밴드 이탈 + RSI 과매수/과매도에서 역방향 진입, 0.6 ATR마다 최대 4단 물타기 후 합산 익절.',
    prepare(c) {
      const closes = c.map((x) => x.c);
      const bb = bollinger(closes, 20, 2), rsi = rsiSeries(closes, 14), atr = atrSeries(c, 14);
      return {
        atr,
        signal: (i) => {
          if (!Number.isFinite(bb.lo[i]) || !Number.isFinite(rsi[i])) return 0;
          if (c[i].c < bb.lo[i] && rsi[i] < 30) return 1;
          if (c[i].c > bb.up[i] && rsi[i] > 70) return -1;
          return 0;
        },
        flip: () => 0,
      };
    },
  },
  {
    id: 'supertrend_stochrsi',
    name: '슈퍼트렌드 + 스토캐스틱 RSI 분할 스캘핑',
    note: '슈퍼트렌드 추세 방향 + 스토캐스틱 RSI 눌림 반전 진입, 추세 유지 시 분할 추가, 바스켓 익절.',
    prepare(c) {
      const closes = c.map((x) => x.c);
      const st = supertrend(c, 10, 3), sr = stochRsi(closes, 14, 14);
      return {
        atr: st.atr,
        signal: (i) => {
          if (!Number.isFinite(st.dir[i]) || !Number.isFinite(sr.k[i]) || !Number.isFinite(sr.k[i - 1])) return 0;
          const long = st.dir[i] > 0 && sr.k[i] > sr.d[i] && sr.k[i - 1] <= sr.d[i - 1] && sr.k[i] < 55;
          const short = st.dir[i] < 0 && sr.k[i] < sr.d[i] && sr.k[i - 1] >= sr.d[i - 1] && sr.k[i] > 45;
          return long ? 1 : short ? -1 : 0;
        },
        flip: (i) => (Number.isFinite(st.dir[i]) ? st.dir[i] : 0),
      };
    },
  },
  {
    id: 'atr_channel_dca',
    name: 'ATR 채널 이탈 + 2~4단 분할 물타기 (Basket TP)',
    note: 'ATR 채널(EMA20 ± 1.5ATR) 이탈 시 역방향 진입, 0.8 ATR마다 4단까지 분할, 합산 목표에서 일괄 청산.',
    prepare(c) {
      const closes = c.map((x) => x.c);
      const ema20 = emaSeries(closes, 20), atr = atrSeries(c, 14);
      return {
        atr,
        signal: (i) => {
          if (!Number.isFinite(ema20[i]) || !Number.isFinite(atr[i])) return 0;
          const up = ema20[i] + 1.5 * atr[i], lo = ema20[i] - 1.5 * atr[i];
          if (c[i].c > up && c[i - 1].c <= up) return -1;   // 상단 이탈 → 역방향(숏)
          if (c[i].c < lo && c[i - 1].c >= lo) return 1;    // 하단 이탈 → 역방향(롱)
          return 0;
        },
        flip: () => 0,
      };
    },
  },
  {
    id: 'bb_grid_rapid',
    name: '볼린저+RSI 연타 그리드 (촘촘한 분할 · 전량 일괄 청산)',
    note: '볼린저 이탈·RSI 과매수/과매도 타점에서 시작해 0.3 ATR마다 촘촘히 같은 방향 소액 랏을 연속 진입, 전 포지션이 수익인 상태에서 합산 목표 도달 시 전량 청산.',
    addMode: 'adverse',
    addStep: 0.3,
    maxLegs: 6,
    requireAllGreen: true,
    prepare(c) {
      const closes = c.map((x) => x.c);
      const bb = bollinger(closes, 20, 2), rsi = rsiSeries(closes, 14), atr = atrSeries(c, 14);
      return {
        atr,
        signal: (i) => {
          if (!Number.isFinite(bb.lo[i]) || !Number.isFinite(rsi[i])) return 0;
          if (c[i].c < bb.lo[i] && rsi[i] < 32) return 1;
          if (c[i].c > bb.up[i] && rsi[i] > 68) return -1;
          return 0;
        },
        flip: () => 0,
      };
    },
  },
  {
    id: 'rapid_pyramid',
    name: '고속 연타 그리드 (모멘텀 피라미딩 + 동적 일괄 청산)',
    note: 'EMA 9/21 모멘텀 타점에서 시작해 0.2 ATR 간격으로 같은 방향 소액 랏을 연속 진입하고, 전 포지션이 수익인 상태에서 합산 목표에 닿으면 전량 청산.',
    addMode: 'pyramid',
    addStep: 0.2,
    maxLegs: 6,
    requireAllGreen: true,
    prepare(c) {
      const closes = c.map((x) => x.c);
      const ema9 = emaSeries(closes, 9), ema21 = emaSeries(closes, 21);
      const rsi = rsiSeries(closes, 14), atr = atrSeries(c, 14);
      return {
        atr,
        signal: (i) => {
          if (!Number.isFinite(ema21[i]) || !Number.isFinite(rsi[i])) return 0;
          const up = ema9[i] > ema21[i] && ema9[i - 1] <= ema21[i - 1] && rsi[i] > 52;
          const dn = ema9[i] < ema21[i] && ema9[i - 1] >= ema21[i - 1] && rsi[i] < 48;
          return up ? 1 : dn ? -1 : 0;
        },
        flip: (i) => {
          if (!Number.isFinite(ema21[i])) return 0;
          return ema9[i] > ema21[i] ? 1 : ema9[i] < ema21[i] ? -1 : 0;
        },
      };
    },
  },
  {
    id: 'session_breakout',
    name: 'London/NY 세션 오프닝 돌파 + 분할 추가',
    note: '런던(07:00 UTC)·뉴욕(13:30 UTC) 오프닝 전 30분 레인지 돌파 시 진입, 돌파 방향 유지 시 분할 추가.',
    prepare(c) {
      const atr = atrSeries(c, 14);
      const hh = new Array(c.length).fill(NaN), ll = new Array(c.length).fill(NaN);
      return {
        atr,
        signal: (i, tf) => {
          const t = new Date(c[i].t);
          const mins = t.getUTCHours() * 60 + t.getUTCMinutes();
          const inWindow = (mins >= 420 && mins <= 450) || (mins >= 810 && mins <= 840); // 07:00~07:30, 13:30~14:00
          if (!inWindow) return 0;
          const look = tf === '15m' ? 2 : 6; // 오프닝 전 30분 레인지
          let mx = -Infinity, mn = Infinity;
          for (let j = i - look; j < i; j++) { if (!Number.isFinite(c[j].h)) return 0; mx = Math.max(mx, c[j].h); mn = Math.min(mn, c[j].l); }
          if (c[i].c > mx) return 1;
          if (c[i].c < mn) return -1;
          return 0;
        },
        flip: () => 0,
      };
    },
  },
  {
    id: 'vwap_reversion',
    name: 'VWAP 이격 회귀 + RSI 필터 스캘핑',
    note: '세션 VWAP에서 1.2 ATR 이상 이격된 뒤 RSI 반전 시 VWAP 회귀를 노리는 진입, 분할 추가 후 바스켓 익절.',
    prepare(c) {
      const closes = c.map((x) => x.c);
      const vwap = vwapDaily(c), atr = atrSeries(c, 14), rsi = rsiSeries(closes, 14);
      return {
        atr,
        signal: (i) => {
          if (!Number.isFinite(vwap[i]) || !Number.isFinite(atr[i]) || !Number.isFinite(rsi[i])) return 0;
          const d = (c[i].c - vwap[i]) / atr[i];
          if (d < -1.2 && rsi[i] > rsi[i - 1] && rsi[i] < 45) return 1;
          if (d > 1.2 && rsi[i] < rsi[i - 1] && rsi[i] > 55) return -1;
          return 0;
        },
        flip: () => 0,
      };
    },
  },
];

// ── 백테스트 엔진 ---------------------------------------------------------
export function dynamicTargets(equity, unitPerPrice, legs, atrValue, fallbackTp, fallbackSl) {
  if (!ACCOUNT.dynamicTargets) return { tp: fallbackTp, sl: fallbackSl };
  const cap = equity > 0 ? equity : ACCOUNT.balance;
  const n = Math.max(1, legs);
  const base = cap * (0.0022 + 0.0003 * n);
  const atrUsd = atrValue > 0 ? unitPerPrice * atrValue : 0;
  const lo = Math.max(cap * 0.0015, atrUsd * 0.35);
  const hi = Math.max(lo, Math.min(cap * 0.012, atrUsd > 0 ? atrUsd * 1.6 : cap * 0.012));
  const tp = Math.min(hi, Math.max(lo, base));
  return { tp: +tp.toFixed(2), sl: +Math.min(cap * 0.02, tp * 2.4).toFixed(2) };
}

function lotForLeg(sym, c, legIndex) {
  const sz = SYMBOLS[sym];
  const baseLots = ACCOUNT.notionalPerLeg / c;
  const mult = [1, 1, 1.5, 2][Math.min(legIndex, 3)];
  const raw = (baseLots * mult) / sz.contractSize;
  return Math.max(sz.minLot, Math.round(Math.round(raw / sz.lotStep) * sz.lotStep * 100) / 100);
}

function basketFloating(basket, price, sym) {
  const cs = SYMBOLS[sym].contractSize;
  return basket.legs.reduce((s, l) => s + l.lot * cs * (basket.dir === 1 ? price - l.entry : l.entry - price), 0);
}

// 합산 손익이 목표가 되는 가격
function priceForPnl(basket, targetUsd, sym) {
  const cs = SYMBOLS[sym].contractSize;
  const totalLot = basket.legs.reduce((s, l) => s + l.lot, 0);
  const avgEntry = basket.legs.reduce((s, l) => s + l.entry * l.lot, 0) / totalLot;
  const delta = targetUsd / (totalLot * cs);
  return basket.dir === 1 ? avgEntry + delta : avgEntry - delta;
}

export function runBacktest({ candles, sym, strat, tf }) {
  const s = SYMBOLS[sym];
  const ctx = strat.prepare(candles);
  const atr = ctx.atr;
  const cost = s.costPerSide;
  const maxBars = Math.round(ACCOUNT.maxHoldMin[tf] / (tf === '5m' ? 5 : 15));
  const addAtr = s.addAtr;
  let balance = ACCOUNT.balance;
  let peak = balance, mdd = 0;
  const cycles = [];
  let basket = null;
  const equity = [];

  const closeBasket = (price, i, reason) => {
    const gross = basketFloating(basket, price, sym);
    const totalLot = basket.legs.reduce((a, l) => a + l.lot, 0);
    const fees = totalLot * s.contractSize * cost; // 진입 스프레드(편도분) + 청산(편도분) 근사
    const net = gross - fees;
    balance += net;
    cycles.push({
      dir: basket.dir, legs: basket.legs.length, totalLot: +totalLot.toFixed(2),
      avgEntry: +(basket.legs.reduce((a, l) => a + l.entry * l.lot, 0) / totalLot).toFixed(s.decimals + 1),
      exit: +price.toFixed(s.decimals + 1), net: +net.toFixed(2),
      holdMin: (candles[i].t - basket.openedAt) / 60000, reason,
      openedAt: new Date(basket.openedAt).toISOString(), closedAt: new Date(candles[i].t).toISOString(),
    });
    basket = null;
  };

  for (let i = 60; i < candles.length; i++) {
    const bar = candles[i];
    const a = Number.isFinite(atr[i]) ? atr[i] : (Number.isFinite(atr[i - 1]) ? atr[i - 1] : 0);

    if (basket) {
      // 1) 손절 먼저 (보수적)
      const totalLotNow = basket.legs.reduce((x, l) => x + l.lot, 0);
      const dyn = dynamicTargets(balance, totalLotNow * s.contractSize, basket.legs.length, a, ACCOUNT.basketTP, ACCOUNT.basketSL);
      basket.tpUsd = dyn.tp;
      basket.slUsd = dyn.sl;
      const slPrice = priceForPnl(basket, -dyn.sl, sym);
      const tpPrice = priceForPnl(basket, dyn.tp, sym);
      let closed = false;
      const allGreen = strat.requireAllGreen
        ? basket.legs.every((l) => (basket.dir === 1 ? bar.c : bar.c) >= l.entry)
        : true;
      if (basket.dir === 1) {
        if (bar.l <= slPrice) { closeBasket(slPrice, i, 'SL'); closed = true; }
        else if (bar.h >= tpPrice && allGreen) { closeBasket(tpPrice, i, 'TP'); closed = true; }
      } else {
        if (bar.h >= slPrice) { closeBasket(slPrice, i, 'SL'); closed = true; }
        else if (bar.l <= tpPrice && allGreen) { closeBasket(tpPrice, i, 'TP'); closed = true; }
      }
      if (!closed) {
        // 2) 추가 진입 — 역추세는 불리한 방향(물타기), 모멘텀 연타는 유리한 방향(피라미딩)
        const legCap = strat.maxLegs ?? ACCOUNT.maxLegs;
        const pyramid = strat.addMode === 'pyramid';
        const step = a * (strat.addStep ?? (pyramid ? 0.2 : addAtr));
        if (basket.legs.length < legCap && a > 0) {
          const last = basket.legs[basket.legs.length - 1].entry;
          if (basket.dir === 1) {
            const addPrice = pyramid ? last + step : last - step;
            const hit = pyramid ? bar.h >= addPrice : bar.l <= addPrice;
            if (hit) {
              basket.legs.push({ entry: addPrice + cost, lot: lotForLeg(sym, basket.refPrice, basket.legs.length) });
              basket.lastAddAt = i;
            }
          } else {
            const addPrice = pyramid ? last - step : last + step;
            const hit = pyramid ? bar.l <= addPrice : bar.h >= addPrice;
            if (hit) {
              basket.legs.push({ entry: addPrice - cost, lot: lotForLeg(sym, basket.refPrice, basket.legs.length) });
              basket.lastAddAt = i;
            }
          }
        }
        // 3) 시간 손절
        const held = Math.round((bar.t - basket.openedAt) / ((tf === '5m' ? 5 : 15) * 60000));
        if (!closed && held >= maxBars) { closeBasket(bar.c, i, 'TIME'); closed = true; }
        // 4) 추세 반전 청산
        if (!closed && ctx.flip) {
          const f = ctx.flip(i);
          if (f !== 0 && f !== basket.dir) { closeBasket(bar.c, i, 'FLIP'); closed = true; }
        }
      }
    }

    if (!basket) {
      const sig = ctx.signal(i, tf);
      if (sig !== 0) {
        const lot = lotForLeg(sym, bar.c, 0);
        basket = {
          dir: sig, legs: [{ entry: bar.c + (sig === 1 ? cost : -cost), lot }],
          openedAt: bar.t, refPrice: bar.c, lastAddAt: i,
        };
      }
    }

    const floating = basket ? basketFloating(basket, bar.c, sym) : 0;
    const eq = balance + floating;
    peak = Math.max(peak, eq);
    mdd = Math.max(mdd, (peak - eq) / peak);
    equity.push(eq);
  }

  if (basket) closeBasket(candles[candles.length - 1].c, candles.length - 1, 'END');

  const wins = cycles.filter((c) => c.net > 0);
  const losses = cycles.filter((c) => c.net <= 0);
  const grossWin = wins.reduce((a, c) => a + c.net, 0);
  const grossLoss = Math.abs(losses.reduce((a, c) => a + c.net, 0));
  const net = cycles.reduce((a, c) => a + c.net, 0);

  return {
    strategyId: strat.id,
    strategy: strat.name,
    symbol: sym,
    timeframe: tf,
    bars: candles.length,
    period: { from: new Date(candles[0].t).toISOString(), to: new Date(candles[candles.length - 1].t).toISOString() },
    cycles: cycles.length,
    wins: wins.length,
    winRate: cycles.length ? +((wins.length / cycles.length) * 100).toFixed(2) : 0,
    avgHoldMin: cycles.length ? +(cycles.reduce((a, c) => a + c.holdMin, 0) / cycles.length).toFixed(1) : 0,
    totalReturnPct: +((net / ACCOUNT.balance) * 100).toFixed(2),
    netUsd: +net.toFixed(2),
    mddPct: +(mdd * 100).toFixed(2),
    profitFactor: grossLoss > 0 ? +(grossWin / grossLoss).toFixed(2) : (grossWin > 0 ? 99 : 0),
    avgLegs: cycles.length ? +(cycles.reduce((a, c) => a + c.legs, 0) / cycles.length).toFixed(2) : 0,
    avgWin: wins.length ? +(grossWin / wins.length).toFixed(2) : 0,
    avgLoss: losses.length ? +(-grossLoss / losses.length).toFixed(2) : 0,
    tpCount: cycles.filter((c) => c.reason === 'TP').length,
    slCount: cycles.filter((c) => c.reason === 'SL').length,
    timeCount: cycles.filter((c) => c.reason === 'TIME').length,
    flipCount: cycles.filter((c) => c.reason === 'FLIP').length,
    trades: cycles,
  };
}

// ── 실행 ---------------------------------------------------------------
export function scoreRow(r) {
  const wr = r.winRate / 100;
  const pf = Math.min(r.profitFactor, 4) / 4;
  const dd = Math.max(0, 1 - r.mddPct / 15);
  return +(wr * 0.42 + pf * 0.33 + dd * 0.25).toFixed(4);
}

async function main() {
  const results = [];
  const datasets = [];
  for (const [symKey] of Object.entries(SYMBOLS)) {
    for (const { tf, bars } of TFS) {
      const series = await loadSeries(symKey, tf, bars);
      const candles = series.candles;
      datasets.push({
        symbol: symKey, tf, bars: candles.length,
        from: new Date(candles[0].t).toISOString(),
        to: new Date(candles[candles.length - 1].t).toISOString(),
        source: 'Bitget USDT-M futures public candles',
        apiSymbol: series.apiSymbol, path: `data/${symKey}_${tf}.json`,
      });

      // 세그먼트: 5분봉은 앞 절반(구간외 OOS) / 최근 절반(구간내 IS) / 전체(FULL)
      const segments = [];
      if (tf === '5m') {
        const half = Math.floor(candles.length / 2);
        segments.push({ seg: 'OOS', slice: candles.slice(0, half) });
        segments.push({ seg: 'IS', slice: candles.slice(half) });
        segments.push({ seg: 'FULL', slice: candles });
      } else {
        segments.push({ seg: 'TF15', slice: candles });
      }

      for (const { seg, slice } of segments) {
        for (const strat of STRATEGIES) {
          const r = runBacktest({ candles: slice, sym: symKey, strat, tf });
          r.segment = seg;
          r.score = scoreRow(r);
          results.push(r);
          console.log(
            `${symKey} ${tf.padEnd(3)} ${seg.padEnd(4)} ${strat.id.padEnd(22)} cycles=${String(r.cycles).padStart(3)} ` +
            `win=${String(r.winRate).padStart(5)}% ret=${String(r.totalReturnPct).padStart(7)}% ` +
            `mdd=${String(r.mddPct).padStart(5)}% pf=${String(r.profitFactor).padStart(5)} hold=${r.avgHoldMin}m`,
          );
        }
      }
    }
  }

  // ── 순위: 5분봉 FULL 성과 + 구간외(OOS)·15분봉 일관성 ────────────────
  const key = (r) => `${r.strategyId}|${r.symbol}|${r.segment}`;
  const idx = new Map(results.map((r) => [key(r), r]));
  const byStrat = {};
  for (const r of results) (byStrat[r.strategyId] ||= { strategyId: r.strategyId, name: r.strategy, rows: [] }).rows.push(r);

  const ranking = Object.values(byStrat).map((s) => {
    const full = s.rows.filter((r) => r.timeframe === '5m' && r.segment === 'FULL');
    const oos = s.rows.filter((r) => r.timeframe === '5m' && r.segment === 'OOS');
    const tf15 = s.rows.filter((r) => r.timeframe === '15m');
    const avg = (arr, f) => arr.length ? arr.reduce((a, r) => a + r[f], 0) / arr.length : 0;
    const avgScore = avg(full, 'score');
    const oosScore = avg(oos, 'score');
    const tf15Score = avg(tf15, 'score');
    const minCycles = Math.min(...full.map((r) => r.cycles));
    const sampleFactor = Math.min(1, minCycles / 20);
    // 구간외·15분봉이 모두 살아남는 전략에 가중 (과최적화 방지)
    const consistency = (oos.filter((r) => r.profitFactor >= 1 && r.winRate >= 55).length / (oos.length || 1)) * 0.5 +
      (tf15.filter((r) => r.profitFactor >= 1 && r.winRate >= 55).length / (tf15.length || 1)) * 0.5;
    const composite = (avgScore * 0.55 + oosScore * 0.25 + tf15Score * 0.10 + consistency * 0.10) * sampleFactor;
    return {
      strategyId: s.strategyId, name: s.name,
      compositeScore: +composite.toFixed(4),
      fullScore: +avgScore.toFixed(4), oosScore: +oosScore.toFixed(4), tf15Score: +tf15Score.toFixed(4),
      consistency: +consistency.toFixed(2),
      avgWinRate: +avg(full, 'winRate').toFixed(2),
      avgProfitFactor: +avg(full, 'profitFactor').toFixed(2),
      worstMdd: +Math.max(...full.map((r) => r.mddPct), 0).toFixed(2),
      totalCycles: full.reduce((a, r) => a + r.cycles, 0),
      avgHoldMin: +avg(full, 'avgHoldMin').toFixed(1),
      winRateOOS: +avg(oos, 'winRate').toFixed(2),
      pfOOS: +avg(oos, 'profitFactor').toFixed(2),
      winRate15m: +avg(tf15, 'winRate').toFixed(2),
      pf15m: +avg(tf15, 'profitFactor').toFixed(2),
      perSymbol: Object.fromEntries(full.map((r) => [r.symbol, {
        cycles: r.cycles, winRate: r.winRate, totalReturnPct: r.totalReturnPct,
        mddPct: r.mddPct, profitFactor: r.profitFactor, avgHoldMin: r.avgHoldMin,
      }])),
    };
  }).sort((a, b) => b.compositeScore - a.compositeScore);
  ranking.forEach((r, i) => { r.rank = i + 1; });

  const winner = ranking[0];
  const report = {
    generatedAt: new Date().toISOString(),
    engine: 'fx-scalp-bot basket scalper v1.0',
    accountAssumptions: ACCOUNT,
    costModel: Object.fromEntries(Object.entries(SYMBOLS).map(([k, v]) => [k, {
      contractSize: v.contractSize, costPerSide: v.costPerSide, addAtr: v.addAtr,
    }])),
    datasets,
    ranking,
    winner: {
      strategyId: winner.strategyId, name: winner.name,
      reason: `5분봉 전체 승률 ${winner.avgWinRate}% · PF ${winner.avgProfitFactor} · 최악 MDD ${winner.worstMdd}%, ` +
        `구간외(OOS) 승률 ${winner.winRateOOS}% · PF ${winner.pfOOS}, 15분봉 승률 ${winner.winRate15m}% · PF ${winner.pf15m} — 승률·안정성·일관성 종합 1위`,
    },
    results: results.map((r) => ({ ...r, trades: r.trades.slice(0, 200) })),
    allCyclesCount: results.reduce((a, r) => a + r.cycles, 0),
  };

  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.writeFileSync(path.join(DOCS_DIR, 'backtest-report.json'), JSON.stringify(report, null, 2));

  const md = [];
  md.push('# FX 스캘핑 전략 백테스트 리포트');
  md.push('', `생성: ${report.generatedAt}`, '');
  md.push('## 데이터');
  for (const d of datasets) md.push(`- ${d.symbol} ${d.tf}: ${d.bars}봉 (${d.from} ~ ${d.to}) — ${d.source} ${d.apiSymbol}`);
  md.push('', '## 전략 순위 (5분봉 전체 성과 + 구간외·15분봉 일관성)');
  md.push('', '| 순위 | 전략 | 승률 | PF | 최악 MDD | OOS 승률/PF | 15분 승률/PF | 사이클 | 종합점수 |');
  md.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of ranking) md.push(`| ${r.rank} | ${r.name} | ${r.avgWinRate}% | ${r.avgProfitFactor} | ${r.worstMdd}% | ${r.winRateOOS}% / ${r.pfOOS} | ${r.winRate15m}% / ${r.pf15m} | ${r.totalCycles} | ${r.compositeScore} |`);
  md.push('', '## 종목별 상세 (5분봉 전체 구간)');
  md.push('', '| 전략 | 종목 | 사이클 | 승률 | 총수익률 | MDD | PF | 평균보유 | 평균 분할 |');
  md.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of results.filter((x) => x.timeframe === '5m' && x.segment === 'FULL')) {
    md.push(`| ${r.strategy} | ${r.symbol} | ${r.cycles} | ${r.winRate}% | ${r.totalReturnPct}% | ${r.mddPct}% | ${r.profitFactor} | ${r.avgHoldMin}분 | ${r.avgLegs} |`);
  }
  md.push('', '## 종목별 상세 (15분봉 검증)');
  md.push('', '| 전략 | 종목 | 사이클 | 승률 | 총수익률 | MDD | PF |');
  md.push('|---|---|---|---|---|---|---|');
  for (const r of results.filter((x) => x.timeframe === '15m')) {
    md.push(`| ${r.strategy} | ${r.symbol} | ${r.cycles} | ${r.winRate}% | ${r.totalReturnPct}% | ${r.mddPct}% | ${r.profitFactor} |`);
  }
  md.push('', `## 선정: ${winner.name}`, winner.reason);
  fs.writeFileSync(path.join(DOCS_DIR, 'backtest-report.md'), md.join('\n'));

  console.log('\n=== 순위 ===');
  for (const r of ranking) console.log(`${r.rank}. ${r.name} score=${r.compositeScore} wr=${r.avgWinRate}% pf=${r.avgProfitFactor} mdd=${r.worstMdd}% oos=${r.winRateOOS}%/${r.pfOOS} 15m=${r.winRate15m}%/${r.pf15m}`);
  console.log(`\n우승: ${winner.name}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
