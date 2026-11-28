#!/usr/bin/env node
/**
 * 인앱 APK 업데이트 E2E (v1.0.8)
 * - Capacitor 네이티브 플랫폼(android)을 페이지 안에서 모킹해 웹 UI → 브리지 호출을 검증한다.
 * - version.json 을 라우트로 가로채 새 버전(v1.0.9 / code 10)을 알려 주고:
 *   ① 상단 배지 표시 ② 설정의 '앱 내 바로 업데이트' ③ 설치 권한 없음 → 설정 안내
 *   ④ 권한 허용 후 다운로드 진행률 0→100% 표시 ⑤ 설치 화면 열림 안내
 *   ⑥ 같은 버전(code 9)이면 배지 없음·"최신 버전" 을 확인한다.
 *
 * 실행: npm run e2e:update
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import './lib/chromium-env.mjs';
import { chromium, devices } from 'playwright';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PORT = 4182;
const BASE = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const NATIVE_MOCK = () => {
  window.__native = { calls: [], listeners: {}, allowInstall: false };
  window.__native.emit = (event, data) => {
    const cb = window.__native.listeners[event];
    if (typeof cb === 'function') cb(data);
  };
  const handlers = {
    appInfo: async () => ({ versionName: '1.0.8', versionCode: 9, packageName: 'com.hw3238.fxscalpb' }),
    canInstallPackages: async () => ({ allowed: window.__native.allowInstall }),
    openInstallPermissionSettings: async () => {
      window.__native.calls.push('openInstallPermissionSettings');
      return { opened: true };
    },
    downloadAndInstallApk: async (opts) => {
      window.__native.calls.push(['downloadAndInstallApk', opts?.url]);
      for (const pct of [0, 20, 55, 90, 100]) {
        await new Promise((r) => setTimeout(r, 400));
        window.__native.emit('apkProgress', { progress: pct, bytes: pct * 1000, total: 100000 });
      }
      return { started: true, bytes: 3282671 };
    },
    status: async () => ({ running: false }),
    start: async () => ({ running: true }),
    stop: async () => ({ running: false }),
  };
  // Capacitor core 는 CapacitorPlatforms.currentPlatform 의 registerPlugin/isNativePlatform 을 먼저 본다.
  window.CapacitorCustomPlatform = { name: 'android', isNativePlatform: () => true };
  window.CapacitorPlatforms = {
    currentPlatform: {
      name: 'android',
      getPlatform: () => 'android',
      isNativePlatform: () => true,
      registerPlugin: () =>
      new Proxy(
        {},
        {
          get: (_, prop) => {
            if (prop === '$$typeof') return undefined;
            if (prop === 'toJSON') return () => ({});
            if (prop === 'addListener') {
              return async (event, cb) => {
                window.__native.listeners[event] = cb;
                return { remove: async () => {} };
              };
            }
            if (prop === 'removeListener') return async () => {};
            return async (opts) => {
              const fn = handlers[prop];
              if (!fn) return {};
              return fn(opts);
            };
          },
        },
      ),
    },
  };
};

const fails = [];
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.log(`✗ ${name} ${detail}`);
    fails.push(`${name} ${detail}`);
  }
};

const server = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  cwd: ROOT,
  stdio: 'ignore',
});
for (let i = 0; i < 80; i++) {
  try {
    const r = await fetch(BASE);
    if (r.ok) break;
  } catch {
    /* 준비 중 */
  }
  await wait(300);
}

let browser;
let nextVersion = { version: '1.0.9', versionCode: 10, apkUrl: 'https://hw3238.github.io/fx-scalp-bot/releases/fx-scalp-bot-public-v1.0.9.apk', notes: '테스트 배포' };
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ ...devices['iPhone 14 Pro'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  await context.addInitScript(NATIVE_MOCK);
  await context.route('**/version.json*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(nextVersion) }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });

  await page.goto(`${BASE}/?demo=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="equity"]');
  await page.waitForSelector('[data-testid="update-badge"]', { timeout: 12000 });
  check('새 버전 감지 → 상단 배지 표시', (await page.getByTestId('update-badge').innerText()).includes('v1.0.9'), await page.getByTestId('update-badge').innerText());

  await page.getByTestId('update-badge').evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await page.waitForSelector('[data-testid="update-card"]');
  const card = await page.getByTestId('update-card').innerText();
  check('설정 업데이트 카드 — 설치 버전 표시', card.includes('설치 버전 v1.0.8'), card.slice(0, 120));
  check('설정 업데이트 카드 — 새 버전 안내', card.includes('v1.0.9'), card.slice(0, 160));
  check('업데이트 버튼 라벨', (await page.getByTestId('update-install').innerText()).includes('앱 내 바로 업데이트 (v1.0.9)'), await page.getByTestId('update-install').innerText());

  // 설치 권한 없음 → 설정 안내 + 설정 화면 호출
  await page.getByTestId('update-install').evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await page.waitForSelector('[data-testid="update-note"]');
  const permNote = await page.getByTestId('update-note').innerText();
  check('설치 권한 없으면 설정 안내', permNote.includes('앱 설치 허용'), permNote);
  const calls1 = await page.evaluate(() => window.__native?.calls ?? null);
  console.log('   [debug] native calls =', JSON.stringify(calls1));
  check('설치 허용 설정 화면 호출', Array.isArray(calls1) && calls1.includes('openInstallPermissionSettings'), JSON.stringify(calls1));

  // 권한 허용 → 다운로드 진행률 → 설치 화면
  await page.evaluate(() => {
    window.__native.allowInstall = true;
    window.__native.calls = [];
  });
  await page.getByTestId('update-install').evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await page.waitForSelector('[data-testid="update-progress"]', { timeout: 8000 });
  const mid = await page.getByTestId('update-install').innerText();
  check('진행률 표시 중', /내려받는 중 \d+%/.test(mid), mid);
  await page.waitForFunction(() => document.querySelector('[data-testid="update-note"]')?.textContent?.includes('설치'), null, { timeout: 15000 });
  const note = await page.getByTestId('update-note').innerText();
  check('다운로드 완료 후 설치 화면 안내', note.includes('설치 화면을 열었습니다'), note);
  const calls2 = await page.evaluate(() => window.__native.calls);
  const dl = calls2.find((c) => Array.isArray(c) && c[0] === 'downloadAndInstallApk');
  check('브리지 downloadAndInstallApk 호출 + APK URL', Boolean(dl) && String(dl[1]).includes('fx-scalp-bot-public-v1.0.9.apk'), JSON.stringify(calls2));
  check('진행률 이벤트가 화면에 반영', (await page.getByTestId('update-install').innerText()).includes('내려받는') || note.includes('설치 화면'), await page.getByTestId('update-install').innerText());

  // 같은 버전이면 배지 없음
  nextVersion = { version: '1.0.8', versionCode: 9, apkUrl: 'https://hw3238.github.io/fx-scalp-bot/releases/fx-scalp-bot-public-v1.0.8.apk', notes: '현재' };
  await page.goto(`${BASE}/?demo=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="equity"]');
  await wait(2500);
  check('같은 버전이면 업데이트 배지 없음', (await page.locator('[data-testid="update-badge"]').count()) === 0, '');
  await page.getByRole('button', { name: /설정/ }).evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await page.waitForSelector('[data-testid="update-card"]');
  await page.getByTestId('update-check').evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await page.waitForFunction(() => document.querySelector('[data-testid="update-result"]')?.textContent?.includes('최신'), null, { timeout: 8000 });
  check('업데이트 확인 → 최신 버전 안내', (await page.getByTestId('update-result').innerText()).includes('최신 버전입니다'), await page.getByTestId('update-result').innerText());

  check('콘솔·페이지 에러 없음', errors.length === 0, errors.join(' | '));

  // 공개 APK로 덮어쓰기 업데이트해도 저장된 토큰·설정이 유지되는지 (localStorage 병합 확인)
  //  — 가짜 토큰으로 실계좌를 조회하므로 이후 401 응답은 정상이다.
  await page.evaluate(() => {
    const raw = window.localStorage.getItem('fxs.settings.v1');
    const s = raw ? JSON.parse(raw) : {};
    window.localStorage.setItem('fxs.settings.v1', JSON.stringify({ ...s, token: 'TEST-TOKEN-123', mode: 'live' }));
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="equity"]');
  await page.getByRole('button', { name: /^설정$/ }).last().evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await page.waitForSelector('#token');
  check('업데이트 후에도 저장된 토큰 유지', (await page.locator('#token').inputValue()) === 'TEST-TOKEN-123', await page.locator('#token').inputValue());

  await context.close();
} catch (e) {
  console.error('E2E 예외:', e.message);
  fails.push(`exception: ${e.message}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

if (fails.length) {
  console.error(`\n실패 ${fails.length}건`);
  process.exit(1);
}
console.log('\n인앱 업데이트 E2E 전부 통과');
