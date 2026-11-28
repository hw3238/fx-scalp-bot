const usd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function money(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '—';
  return digits === 0 ? `$${usd0.format(n)}` : `$${usd.format(n)}`;
}

export function signedMoney(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '—';
  const s = money(Math.abs(n), digits);
  return n >= 0 ? `+${s}` : `-${s}`;
}

export function num(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function signedPct(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(digits)}%`;
}

export function timeHM(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function timeAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}초 전`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}분 전`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}시간 전`;
  return `${Math.round(h / 24)}일 전`;
}

export function holdMinutes(from: number, to: number): string {
  const m = Math.max(0, Math.round((to - from) / 60000));
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

/**
 * 계좌 레버리지 표기 — 브로커가 주는 값을 그대로 보여 준다.
 * FxPro 무제한 레버리지(2,000,000,000)는 `1:무제한` 으로 표기한다.
 */
export function leverageText(leverage: number): string {
  if (!Number.isFinite(leverage) || leverage < 1) return '—';
  if (leverage >= 10000) return '무제한 (1:∞)';
  return `1:${Math.round(leverage).toLocaleString('en-US')}`;
}
