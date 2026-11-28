#!/usr/bin/env node
/** 화면별 깨끗한 스크린샷 캡처 (토스트·전환 흔적 없이 새 페이지에서) */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, devices } from 'playwright';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PORT = 4181;
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(url) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* 준비 중 */ }
    await wait(250);
  }
  throw new Error('preview 서버 시작 실패');
}

const server = spawn(
  process.execPath,
  [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
  { cwd: ROOT, stdio: 'ignore' },
);

let browser;
try {
  await waitForServer(BASE);
  fs.mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch();
  const ctx = await browser.newContext({
    ...devices['iPhone 14 Pro'],
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  });
  const page = await ctx.newPage();

  await page.goto(`${BASE}/?demo=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="equity"]');
  await wait(2000);
  await page.screenshot({ path: path.join(SHOTS, '01-cockpit.png') });
  await page.screenshot({ path: path.join(SHOTS, '01-cockpit-full.png'), fullPage: true });
  await page.getByTestId('strategy-card').screenshot({ path: path.join(SHOTS, '09-strategy-card.png') });

  await page.getByTestId('account-pill').click();
  await wait(450);
  await page.screenshot({ path: path.join(SHOTS, '04-accounts.png') });
  await page.keyboard.press('Escape').catch(() => {});
  await page.mouse.click(195, 60);
  await wait(300);

  await page.goto(`${BASE}/?demo=1&tab=report`, { waitUntil: 'domcontentloaded' });
  await wait(1200);
  await page.screenshot({ path: path.join(SHOTS, '02-report.png') });
  await page.screenshot({ path: path.join(SHOTS, '10-report-v105.png'), fullPage: true });

  await page.goto(`${BASE}/?demo=1&tab=settings`, { waitUntil: 'domcontentloaded' });
  await wait(1200);
  await page.screenshot({ path: path.join(SHOTS, '03-settings.png') });

  await ctx.close();
  console.log('스크린샷 완료:', fs.readdirSync(SHOTS).join(', '));
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}
