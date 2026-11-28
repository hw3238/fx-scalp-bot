#!/usr/bin/env node
/**
 * 무공백 회전 실동작 확인 (가상 데모) — 모멘텀 스캘프를 켜고 자동매매를 돌려
 * "청산 직후 x.x초 공백 재진입" 로그와 화면 카운터가 실제로 올라가는지 본다.
 *
 * 실행: node scripts/zerogap-demo.mjs
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import './lib/chromium-env.mjs';
import { chromium, devices } from 'playwright';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PORT = 4184;
const BASE = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
for (let i = 0; i < 80; i++) {
  try {
    if ((await fetch(BASE)).ok) break;
  } catch {
    /* 준비 중 */
  }
  await wait(300);
}

const fails = [];
const reentriesSeen = async (page) => {
  const logs = await page.evaluate(() => JSON.parse(window.localStorage.getItem('fxs.logs.v1') || '[]').map((l) => l.message));
  return logs.some((m) => typeof m === 'string' && m.includes('재진입'));
};
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.log(`✗ ${name} ${detail}`);
    fails.push(`${name} ${detail}`);
  }
};

let browser;
try {
  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 14 Pro'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`${BASE}/?demo=1&noupdate=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="equity"]');
  // 두 분봉 모두 모멘텀 스캘프로 바꾼다(무공백 회전 확인용).
  await page.evaluate(() => {
    window.localStorage.setItem('fxs.channels.v3', JSON.stringify({
      '1m': { activeId: 'm1-momentum-scalp', lastSwitchAt: 0, switches: [] },
      '5m': { activeId: 'm5-momentum-scalp', lastSwitchAt: 0, switches: [] },
    }));
    window.localStorage.setItem('fxs.settings.v1', JSON.stringify({ ...JSON.parse(window.localStorage.getItem('fxs.settings.v1') || '{}'), mode: 'virtual', pollSec: 2 }));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="strategy-card"]');
  await wait(2500);
  check('모멘텀 스캘프가 1분봉 활성', (await page.getByTestId('active-strategy-1m').innerText()).includes('모멘텀'), await page.getByTestId('active-strategy-1m').innerText());
  check('실측 경고 배지 표시', await page.getByTestId('momentum-warn-1m').isVisible());
  check('무공백 카운터 표시', await page.getByTestId('zero-gap').isVisible());

  await page.getByTestId('auto-power').evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await wait(2000);
  check('자동매매 가동', (await page.getByTestId('auto-state').innerText()).includes('가동'), '');

  // 자동매매로 포지션이 잡힌 뒤, 한 묶음을 청산해 같은 틱 재진입을 확인한다.
  await wait(6000);
  const closeBtn = page.locator('button', { hasText: '이 묶음만 청산' }).first();
  const hadBasket = (await closeBtn.count()) > 0;
  check('청산할 묶음이 있음', hadBasket);
  if (hadBasket) {
    await closeBtn.evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
    await wait(8000);
  }
  const zero = await page.getByTestId('zero-gap').innerText();
  const logs = await page.evaluate(() => JSON.parse(window.localStorage.getItem('fxs.logs.v1') || '[]').map((l) => l.message));
  const closes = logs.filter((m) => typeof m === 'string' && m.includes('청산'));
  const reentries = logs.filter((m) => typeof m === 'string' && m.includes('재진입'));
  check('청산이 실제로 일어남', closes.length > 0, `${closes.length}건`);
  check('청산 직후 재진입 로그', reentries.length > 0, JSON.stringify(reentries.slice(0, 2)));
  check('화면 무공백 카운터 증가', /즉시 재진입 \d+회/.test(zero), zero.replace(/\n/g, ' '));
  console.log('   청산', closes.length, '건 · 재진입', reentries.length, '건');
  console.log('   최근 로그:', JSON.stringify(logs.slice(0, 8)));
  check('페이지 에러 없음', errors.length === 0, errors.join(' | '));
  await page.screenshot({ path: path.join(ROOT, 'docs', 'screenshots', '11-zero-gap-demo.png') });
  await ctx.close();
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

if (fails.length) {
  console.error(`\n실패 ${fails.length}건`);
  process.exit(1);
}
console.log('\n무공백 회전 실동작 확인 통과');
