#!/usr/bin/env node
/**
 * Playwright E2E + 스크린샷
 * - vite preview 서버를 띄우고 모바일 뷰포트(iPhone 14 Pro)로 3개 화면을 검증
 * - 콘솔 에러/페이지 에러 0건 확인, 데모 모드에서 수치·토글·청산 흐름 확인
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, devices } from 'playwright';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PORT = 4180;
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = path.join(ROOT, 'docs', 'screenshots');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* 아직 준비 안 됨 */
    }
    await wait(250);
  }
  throw new Error('preview 서버가 뜨지 않았습니다');
}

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

let browser;
try {
  await waitForServer(BASE);
  fs.mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch();
  const context = await browser.newContext({ ...devices['iPhone 14 Pro'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

  // 1) 조종석 (데모)
  await page.goto(`${BASE}/?demo=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="equity"]');
  await page.waitForSelector('[data-testid="basket-XAUUSD"]', { timeout: 20000 });
  await wait(600);

  check('계좌 배지', (await page.getByTestId('account-pill').innerText()).includes('가상 데모'), '');

  const equity = await page.getByTestId('equity').innerText();
  check('총 자산 표시', equity.includes('$'), equity);
  const pnl = await page.getByTestId('pnl').innerText();
  check('합산 손익 표시', /[+-]\$/.test(pnl), pnl);
  check('자동매매 상태 문구', (await page.getByTestId('auto-state').innerText()).includes('중지'), '');
  check('포지션 3건', (await page.locator('.metric').nth(2).innerText()).includes('3건'), '');
  check('골드 묶음 표시', await page.getByTestId('basket-XAUUSD').isVisible());
  check('비트코인 묶음 표시', await page.getByTestId('basket-BTCUSD').isVisible());
  const basketText = await page.getByTestId('basket-XAUUSD').innerText();
  check('트레일링 가동선 표시', basketText.includes('가동선'), basketText);
  check('가동선·청산 조건 표시', basketText.includes('가동선') && basketText.includes('트레일링가'), basketText);
  const cockpitAll = await page.locator('.app').innerText();
  check('마진 풀활용 안내', cockpitAll.includes('마진 풀활용'), '');
  check('단수 무제한 안내', cockpitAll.includes('포지션 개수 제한은 없습니다'), '');
  check('고정 목표 문구 없음', !cockpitAll.includes('자동 목표'), '');
  check('즉시 진입 안내', cockpitAll.includes('즉시 진입') || cockpitAll.includes('단기 모멘텀'), '');
  check('포지션 개수 상한 문구 없음', !/최대\s*\d+\s*단/.test(cockpitAll), '');
  check('실계좌 심볼명 표시(GOLD·BITCOIN)', cockpitAll.includes('GOLD') && cockpitAll.includes('BITCOIN'), '');
  const goldSpread = await page.getByTestId('spread-XAUUSD').innerText();
  check('골드 스프레드 표시', goldSpread.includes('스프레드') && /\$0\.(34|45)/.test(goldSpread), goldSpread);
  const btcSpread = await page.getByTestId('spread-BTCUSD').innerText();
  check('비트코인 스프레드 $15.00 표시', btcSpread.includes('$15.00'), btcSpread);
  await page.screenshot({ path: path.join(SHOTS, '01-cockpit.png') });
  await page.screenshot({ path: path.join(SHOTS, '01-cockpit-full.png'), fullPage: true });

  // 자동매매 토글
  await page.getByTestId('auto-power').click();
  await wait(400);
  check('자동매매 켜짐', (await page.getByTestId('auto-state').innerText()).includes('가동'), '');
  await page.getByTestId('auto-power').click();
  await wait(300);

  // 종목 토글
  const toggle = page.getByTestId('toggle-EURUSD');
  const before = await toggle.getAttribute('aria-checked');
  await toggle.click();
  await wait(250);
  const after = await toggle.getAttribute('aria-checked');
  check('종목 토글 동작', before !== after, `${before} -> ${after}`);
  await toggle.click();

  // 전량 청산 (2단계 확인)
  await page.getByTestId('emergency').click();
  await wait(200);
  check('청산 2단계 확인', (await page.getByTestId('emergency').innerText()).includes('다시'), '');
  await page.getByTestId('emergency').click();
  await wait(700);
  check('청산 후 토스트', await page.locator('.toast').isVisible());

  // 계좌 전환 시트
  await page.getByTestId('account-pill').click();
  await wait(300);
  check('계좌 시트 열림', await page.getByTestId('account-sheet').isVisible());
  await page.screenshot({ path: path.join(SHOTS, '04-accounts.png') });
  check('실계좌 항목', await page.getByTestId('account-real').isVisible());
  check('가상 데모 항목', await page.getByTestId('account-virtual').isVisible());
  await page.getByTestId('account-real').click();
  await wait(500);
  check('실계좌 전환', (await page.getByTestId('account-pill').innerText()).includes('실계좌'), '');
  await page.getByTestId('account-pill').click();
  await wait(300);
  await page.getByTestId('account-virtual').click();
  await wait(600);
  check('가상 데모 복귀', (await page.getByTestId('account-pill').innerText()).includes('가상 데모'), '');

  // 2) 전략 리포트
  await page.getByRole('button', { name: /전략 리포트/ }).click();
  await wait(500);
  const reportText = await page.locator('.app').innerText();
  check('리포트 승률 표기', reportText.includes('승률'), '');
  check('리포트 1위 전략', reportText.includes('1위'), '');
  check('영문 파라미터 없음', !reportText.includes('Basket Target'), '');
  check('v1.0.2 엔진 검증 카드', await page.getByTestId('v102-check').isVisible());
  check('v1.0.3 실측 스프레드 카드', await page.getByTestId('v103-check').isVisible());
  const v103Text = await page.getByTestId('v103-check').innerText();
  check('v1.0.3 카드에 실측 심볼·스프레드', v103Text.includes('GOLD') && v103Text.includes('BITCOIN') && v103Text.includes('$15.00'), v103Text.slice(0, 120));
  check('진입 간격 민감도 표시', v103Text.includes('간격') || reportText.includes('간격 민감도'), '');
  check('즉시 진입 설명', reportText.includes('단기 모멘텀') && reportText.includes('0.2 ATR'), '');
  check('청산 방식 갱신', reportText.includes('되돌림 청산') && reportText.includes('고정 목표가'), '');
  check('리포트 포지션 상한 문구 없음', !/최대\s*\d+\s*단/.test(reportText), '');
  await page.screenshot({ path: path.join(SHOTS, '02-report.png') });

  // 3) 설정
  await page.getByRole('button', { name: /설정/ }).click();
  await wait(500);
  const settingsText = await page.locator('.app').innerText();
  check('설정 토큰 입력', await page.locator('#token').isVisible());
  check('계좌 목록 표시', settingsText.includes('실계좌'), '');
  check('연결 테스트 버튼', await page.getByTestId('connect-test').isVisible());
  check('설정 화면 미니멀(파라미터 스테퍼 없음)', !settingsText.includes('확인 주기'), '');
  check('데모 계좌 추가 버튼', await page.getByTestId('add-demo').isVisible());
  check('가상 데모 항목(설정)', settingsText.includes('가상 데모'), '');
  const setGold = await page.getByTestId('set-spread-XAUUSD').innerText();
  check('설정에 골드 스프레드·기본값 표기', setGold.includes('스프레드') && /\$0\.(34|45)/.test(setGold), setGold);
  const setBtc = await page.getByTestId('set-spread-BTCUSD').innerText();
  check('설정에 비트코인 스프레드 $15.00', setBtc.includes('$15.00'), setBtc);
  check('주말 자동 전환 토글', await page.getByTestId('toggle-weekend').isVisible());
  check('심볼 확인 버튼', await page.getByTestId('symbol-check').isVisible());
  await page.screenshot({ path: path.join(SHOTS, '03-settings.png') });

  // 연결 테스트 (토큰 없음 → 오류 메시지 방어 확인)
  await page.getByTestId('connect-test').click();
  await wait(500);
  const res = await page.getByTestId('connect-result').innerText();
  check('토큰 없음 안내', res.includes('토큰'), res);

  // 4) 새로고침 후 상태 유지
  await page.goto(`${BASE}/?demo=1`, { waitUntil: 'networkidle' });
  await wait(500);
  check('재진입 정상', await page.getByTestId('equity').isVisible());

  check('콘솔 에러 없음', consoleErrors.length === 0, consoleErrors.join(' | '));
  await context.close();

  // 5) 가상 데모 · 자동매매 ON — 즉시 첫 진입 + 가격 변동에 따른 연속 추가 진입
  const ctx2 = await browser.newContext({ ...devices['iPhone 14 Pro'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  const p2 = await ctx2.newPage();
  const errs2 = [];
  p2.on('console', (m) => { if (m.type() === 'error') errs2.push(m.text()); });
  p2.on('pageerror', (e) => errs2.push(`pageerror: ${e.message}`));
  await p2.goto(`${BASE}/?demo=1`, { waitUntil: 'networkidle' });
  await p2.waitForSelector('[data-testid="equity"]');

  // 시드 포지션이 없는 유로를 켜서 "포지션이 없으면 즉시 진입"을 확인한다.
  await p2.getByTestId('toggle-EURUSD').click();
  await wait(200);
  const legsOf = async () => {
    const el = p2.getByTestId('basket-XAUUSD');
    if (!(await el.count())) return 0;
    const m = (await el.innerText()).match(/(\d+)단/);
    return m ? Number(m[1]) : 0;
  };
  const beforeLegs = await legsOf();

  await p2.getByTestId('auto-power').click();
  let eurAppeared = false;
  for (let i = 0; i < 50; i++) {
    await wait(300);
    if (await p2.getByTestId('basket-EURUSD').count()) { eurAppeared = true; break; }
  }
  check('자동매매 ON → 빈 종목 즉시 첫 진입', eurAppeared, '');
  const eurText = eurAppeared ? await p2.getByTestId('basket-EURUSD').innerText() : '';
  check('첫 진입 1단', /1단/.test(eurText), eurText);

  let addedLegs = beforeLegs;
  for (let i = 0; i < 60; i++) {
    await wait(300);
    addedLegs = Math.max(addedLegs, await legsOf());
    if (addedLegs >= beforeLegs + 1) break;
  }
  check('가격 변동 → 추가 진입이 쌓인다', beforeLegs > 0 && addedLegs > beforeLegs, `${beforeLegs}단 → ${addedLegs}단`);
  await wait(400);
  await p2.screenshot({ path: path.join(SHOTS, '06-autotrade-demo.png') });
  await p2.getByTestId('auto-power').click();
  await wait(300);
  check('자동매매 정지', (await p2.getByTestId('auto-state').innerText()).includes('중지'), '');
  check('자동매매 화면 콘솔 에러 없음', errs2.length === 0, errs2.join(' | '));
  await ctx2.close();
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
console.log(`\n모든 검사 통과 · 스크린샷 ${SHOTS}`);
