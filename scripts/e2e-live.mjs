#!/usr/bin/env node
/** 배포된 GitHub Pages 라이브 페이지 검증 */
import path from 'node:path';
import './lib/chromium-env.mjs';
import { chromium, devices } from 'playwright';

const BASE = process.env.LIVE_URL || 'https://hw3238.github.io/fx-scalp-bot/';
const SHOTS = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'docs', 'screenshots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.log(`✗ ${name} ${detail}`);
    fails.push(`${name} ${detail}`);
  }
};

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({
    ...devices['iPhone 14 Pro'],
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'ko-KR',
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));

  const res = await page.goto(`${BASE}?demo=1`, { waitUntil: 'networkidle', timeout: 60000 });
  check('페이지 응답 200', res?.status() === 200, String(res?.status()));
  await page.waitForSelector('[data-testid="equity"]', { timeout: 30000 });
  check('조종석 렌더', await page.getByTestId('equity').isVisible());
  const title = await page.title();
  check('앱 제목', title.includes('스캘프'), title);
  const equity = await page.getByTestId('equity').innerText();
  check('자산 표시', /\$/.test(equity), equity);

  await page.getByRole('button', { name: /전략 리포트/ }).evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await wait(600);
  const reportText = await page.locator('.app').innerText();
  check('리포트 전환', reportText.includes('전용 풀') && reportText.includes('1.0.8'), reportText.slice(0, 120));

  await page.getByRole('button', { name: /설정/ }).evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await wait(500);
  check('설정 전환', await page.locator('#token').isVisible());

  await page.getByTestId('account-pill').count().catch(() => 0);
  await page.goto(`${BASE}?demo=1`, { waitUntil: 'networkidle' });
  await wait(500);
  await page.screenshot({ path: path.join(SHOTS, '05-live-cockpit.png') });
  check('콘솔 에러 없음', errors.length === 0, errors.join(' | '));
  await ctx.close();
} finally {
  await browser.close();
}

if (fails.length) {
  console.error(`\n실패 ${fails.length}건`);
  process.exit(1);
}
console.log('\n라이브 페이지 검증 통과');
