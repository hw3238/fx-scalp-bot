#!/usr/bin/env node
/**
 * 실계좌 라이브 검증 (v1.0.6) — FxPro-MT5(515860831)
 * 토큰은 .env.local 에서 읽어 localStorage 에만 넣고, 화면 상태로 결과를 확인한다.
 * v1.0.6 핵심: 1분봉·5분봉 채널이 각자 신호를 계산하고, 매매기법 카드가 두 채널의 활성 기법·실시간 승률을 따로 보여 주는지.
 *
 * 실행: node scripts/live-real-check.mjs  (npm run build 후)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, devices } from 'playwright';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PORT = 4183;
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const env = Object.fromEntries(
  fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => {
    const i = l.indexOf('=');
    return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
  }),
);

async function waitForServer(url) {
  for (let i = 0; i < 80; i++) {
    try { const res = await fetch(url); if (res.ok) return; } catch { /* 준비 중 */ }
    await wait(250);
  }
  throw new Error('preview 서버 시작 실패');
}

const server = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });

let browser;
const fails = [];
const check = (name, cond, detail = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) fails.push(name);
};

try {
  await waitForServer(BASE);
  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 14 Pro'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  const page = await ctx.newPage();
  const errors = [];
  const httpFails = [];   // 4xx/5xx 응답
  const candleCalls = []; // 시세 요청 기록
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    const u = r.url();
    if (r.status() >= 400) httpFails.push(`${r.status()} ${u.slice(0, 150)}`);
    if (u.includes('historical-market-data') || u.includes('current-candles')) candleCalls.push(`${r.status()} ${u.replace(/https:\/\/[^/]+/, '')}`);
  });

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ token, accountId, region }) => {
    localStorage.setItem('fxs.settings.v1', JSON.stringify({
      token,
      accounts: [{ id: accountId, alias: '실계좌', kind: 'real', login: '515860831' }],
      activeAccountId: accountId,
      mode: 'live',
      region,
      enabled: { XAUUSD: true, BTCUSD: true, EURUSD: true },
      // v1.0.2에서 저장된 값 그대로 — 마이그레이션이 GOLD·BITCOIN으로 바꿔야 한다.
      symbolMap: { XAUUSD: 'XAUUSD', BTCUSD: 'BTCUSD', EURUSD: 'EURUSD' },
      pollSec: 5,
      autoTrade: false,
    }));
  }, { token: env.METAAPI_TOKEN, accountId: env.METAAPI_ACCOUNT_ID, region: env.METAAPI_REGION || 'london' });

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="equity"]');
  await wait(15000); // 계좌 정보 + 스프레드 + 1분봉·5분봉 조회

  const pill = await page.getByTestId('account-pill').innerText();
  check('실계좌 배지(로그인 515860831)', pill.includes('515860831'), pill);
  const cockpit = await page.locator('.app').innerText();
  check('저장된 XAUUSD가 GOLD로 마이그레이션', cockpit.includes('GOLD') && !cockpit.includes('XAUUSD 스프레드'), '');
  check('비트코인은 BITCOIN으로 주문', cockpit.includes('BITCOIN'), '');
  const gold = await page.getByTestId('spread-XAUUSD').innerText();
  check('골드 실시간 스프레드 표시', /스프레드\s*\$0\.(34|45)/.test(gold), gold);
  const btc = await page.getByTestId('spread-BTCUSD').innerText();
  check('비트코인 실시간 스프레드 표시', /스프레드\s*\$15\.00/.test(btc), btc);
  const eur = await page.getByTestId('spread-EURUSD').innerText();
  check('유로 실시간 스프레드 표시', /스프레드\s*0\.0000/.test(eur), eur);
  check('연결 오류 없음', !cockpit.includes('연결 오류'), '');

  // v1.0.4 핵심 — 5분봉 이력이 와서 신호가 계산되고, 404 안내가 사라졌는지
  check('캔들 실패 안내 없음(feed-issue 미표시)', (await page.getByTestId('feed-issue').count()) === 0 || !(await page.getByTestId('feed-issue').isVisible()), '');
  for (const [key, name] of [['XAUUSD', '골드'], ['BTCUSD', '비트코인'], ['EURUSD', '유로']]) {
    const el1 = page.getByTestId(`signal-${key}`);
    const el5 = page.getByTestId(`signal5-${key}`);
    const visible = (await el1.count()) > 0 && (await el1.isVisible()) && (await el5.count()) > 0 && (await el5.isVisible());
    const text = visible ? `${await el1.innerText()} / ${await el5.innerText()}` : '';
    check(`${name} 1분봉·5분봉 신호 칩`, visible && text.includes('1m') && text.includes('5m'), text || '칩 없음');
  }

  // v1.0.7 — 무제한 레버리지 표시 · 분봉별 대기 사유
  const lev = await page.getByTestId('leverage').innerText();
  check('레버리지 무제한 표기', lev.includes('무제한') || lev.includes('∞'), lev);
  check('1분봉 채널 토글 표시', await page.getByTestId('tf-toggle-1m').isVisible(), '');
  const note1 = await page.getByTestId('note-1m-XAUUSD').innerText();
  const note5 = await page.getByTestId('note-5m-XAUUSD').innerText();
  check('골드 1분봉 대기 사유 표시', note1.length > 1, note1);
  check('골드 5분봉 대기 사유 표시', note5.length > 1, note5);
  check('5분봉은 변동성 게이트에 막히지 않음(실측 3.3배 > 2.0배)', !note5.includes('변동성 부족'), note5);
  const btcNote5 = await page.getByTestId('note-5m-BTCUSD').innerText();
  check('비트코인 5분봉도 게이트 통과(실측 6.4배 > 2.0배)', !btcNote5.includes('변동성 부족'), btcNote5);

  // v1.0.6 — 두 채널 독립 카드
  check('매매기법 카드 표시', await page.getByTestId('strategy-card').isVisible());
  check('1분봉 기법 블록', await page.getByTestId('strategy-1m').isVisible());
  check('5분봉 기법 블록', await page.getByTestId('strategy-5m').isVisible());
  const name1 = await page.getByTestId('active-strategy-1m').innerText();
  const name5 = await page.getByTestId('active-strategy-5m').innerText();
  check('1분봉 활성 기법 이름', name1.length > 2, name1);
  check('5분봉 활성 기법 이름', name5.length > 2, name5);
  check('채널별 실시간 승률 자리', (await page.getByTestId('strategy-winrate-1m').isVisible()) && (await page.getByTestId('strategy-winrate-5m').isVisible()), '');
  const stratText = await page.getByTestId('strategy-card').innerText();
  check('독립 실행·다수 진입 안내', stratText.includes('서로의 방향을 보지 않습니다') && stratText.includes('다리를 쌓'), '');
  check('자동 교체 조건 안내', stratText.includes('3연패') || stratText.includes('50%'), '');

  const candle200 = candleCalls.filter((c) => c.startsWith('200 '));
  check('시세 전용 호스트 5분봉 이력 200 수신', candle200.some((c) => c.includes('historical-market-data') && c.includes('5m')), candle200.join(' | ').slice(0, 300));
  check('시세 전용 호스트 1분봉 이력 200 수신', candle200.some((c) => c.includes('historical-market-data') && c.includes('1m')), '');
  check('1분봉 진행 중 봉(current-candles/1m) 200 수신', candle200.some((c) => c.includes('current-candles/1m')), '');
  check('5분봉 진행 중 봉(current-candles/5m) 200 수신', candle200.some((c) => c.includes('current-candles/5m')), '');
  check('4xx/5xx 응답 0건', httpFails.length === 0, httpFails.join(' | ').slice(0, 300));
  const hardErrors = errors.filter((t) => !t.includes('Failed to load resource'));
  check('예상 밖 콘솔 에러 없음', hardErrors.length === 0, hardErrors.join(' | ').slice(0, 200));
  await page.screenshot({ path: path.join(SHOTS, '08-live-real-account.png') });

  await page.goto(`${BASE}?tab=settings`, { waitUntil: 'domcontentloaded' });
  await wait(2500);
  const setGold = await page.getByTestId('set-spread-XAUUSD').innerText();
  check('설정: 실계좌 실시간 스프레드', setGold.includes('실계좌 실시간') || setGold.includes('실측 기본값'), setGold);
  const body = await page.locator('.app').innerText();
  check('설정: 없는 심볼 경고 없음(마이그레이션 후)', !body.includes('실계좌에 없는 심볼'), '');
  check('설정: v1.0.7 표기', body.includes('1.0.7'), '');

  // 로그에 캔들 조회 실패가 없어야 한다.
  const logs = await page.locator('.log').allInnerTexts().catch(() => []);
  check('로그에 시세 조회 실패 없음', !logs.some((t) => t.includes('시세(1분·5분봉) 조회 실패')), logs.filter((t) => t.includes('시세')).join(' | ').slice(0, 200));

  await ctx.close();
} catch (e) {
  console.error('예외:', e.message);
  fails.push(e.message);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}
console.log(fails.length ? `실패 ${fails.length}건` : '실계좌 라이브 검증 통과');
if (fails.length) process.exit(1);
