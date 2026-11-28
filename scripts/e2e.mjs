#!/usr/bin/env node
/**
 * Playwright E2E + 스크린샷 (v1.0.5)
 * - vite preview 서버를 띄우고 모바일 뷰포트(iPhone 14 Pro)로 3개 화면 검증
 * - 콘솔 에러/페이지 에러 0건, 가상 데모에서 매매기법 카드·1분/5분봉 신호·자동 교체 UI 확인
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

  await page.goto(`${BASE}/?demo=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="equity"]');
  await page.waitForSelector('[data-testid="basket-XAUUSD"]', { timeout: 20000 });
  await wait(1200);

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
  check('가동선·청산 조건 표시', basketText.includes('가동선') || basketText.includes('최고'), basketText);
  const cockpitAll = await page.locator('.app').innerText();
  check('실계좌 심볼명 표시(GOLD·BITCOIN)', cockpitAll.includes('GOLD') && cockpitAll.includes('BITCOIN'), '');
  const goldSpread = await page.getByTestId('spread-XAUUSD').innerText();
  check('골드 스프레드 표시', goldSpread.includes('스프레드') && /\$0\.(34|45)/.test(goldSpread), goldSpread);
  const btcSpread = await page.getByTestId('spread-BTCUSD').innerText();
  check('비트코인 스프레드 $15.00 표시', btcSpread.includes('$15.00'), btcSpread);

  // 매매기법 카드 (v1.0.5)
  check('매매기법 카드', await page.getByTestId('strategy-card').isVisible());
  const stratCard = await page.getByTestId('strategy-card').innerText();
  const activeName = await page.getByTestId('active-strategy').innerText();
  check('활성 기법 이름 표시', activeName.length > 2, activeName);
  check('1분봉 신호 상태 표시', stratCard.includes('1분봉'), stratCard.slice(0, 80));
  check('5분봉 방향 표시', stratCard.includes('5분봉'), '');
  check('실시간 승률 자리', await page.getByTestId('strategy-winrate').isVisible());
  check('손익비 자리', await page.getByTestId('strategy-pf').isVisible());
  check('자동 교체 안내', stratCard.includes('자동 교체') || stratCard.includes('교체'), '');
  check('1분봉·5분봉 안내', cockpitAll.includes('5분봉으로 방향') || cockpitAll.includes('1분봉 진입'), '');

  // 기법 변경 (수동 교체)
  await page.getByTestId('strategy-picker').click();
  await wait(300);
  const options = page.locator('.strat-option');
  check('기법 목록 5종', (await options.count()) === 5, String(await options.count()));
  const firstName = await options.nth(0).locator('b').innerText();
  await options.nth(0).click();
  await wait(700);
  const activeAfter = await page.getByTestId('active-strategy').innerText();
  check('기법 수동 변경 반영', activeAfter.includes(firstName), `${firstName} / ${activeAfter}`);
  check('교체 이력 표시', await page.getByTestId('switch-log').isVisible());
  const switchText = await page.getByTestId('switch-log').innerText();
  check('교체 이력에 사유', switchText.includes('사용자 선택'), switchText.slice(0, 120));
  await page.screenshot({ path: path.join(SHOTS, '01-cockpit.png') });
  await page.screenshot({ path: path.join(SHOTS, '01-cockpit-full.png'), fullPage: true });

  // 교체 이력 유지 (새로고침)
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="strategy-card"]');
  await wait(600);
  check('교체 이력 새로고침 후 유지', (await page.getByTestId('active-strategy').innerText()).includes(firstName), '');

  // 자동매매 토글
  await page.getByTestId('auto-power').click();
  await wait(1200);
  check('자동매매 켜짐', (await page.getByTestId('auto-state').innerText()).includes('가동'), '');
  await page.screenshot({ path: path.join(SHOTS, '06-autotrade-demo.png') });
  await page.getByTestId('auto-power').click();
  await wait(300);
  check('자동매매 정지', (await page.getByTestId('auto-state').innerText()).includes('중지'), '');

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
  await wait(900);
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
  await wait(700);
  const reportText = await page.locator('.app').innerText();
  check('리포트 승률 표기', reportText.includes('승률'), '');
  check('v1.0.5 기법 풀 카드', await page.getByTestId('v105-pool').isVisible());
  const poolText = await page.getByTestId('v105-pool').innerText();
  check('풀에 5기법 순위', (poolText.match(/승률/g) ?? []).length >= 5, poolText.slice(0, 120));
  check('풀에 실측 스프레드 안내', poolText.includes('$15.00') || poolText.includes('스프레드'), '');
  check('구간외 검증 카드', await page.getByTestId('v105-oos').isVisible());
  check('실시간 자동 교체 카드', await page.getByTestId('v105-live').isVisible());
  const liveText = await page.getByTestId('v105-live').innerText();
  check('교체 조건 표기', liveText.includes('3연패') || liveText.includes('승률'), liveText.slice(0, 120));
  check('교체 이력이 리포트에 표시', liveText.includes('사용자 선택') || liveText.includes('→'), '');
  check('1분봉·5분봉 설명', reportText.includes('1분봉') && reportText.includes('5분봉'), '');
  check('영문 파라미터 없음', !reportText.includes('Basket Target'), '');
  await page.screenshot({ path: path.join(SHOTS, '02-report.png') });

  // 이전 검증 기록 접기/펼치기
  await page.locator('summary.summary').click();
  await wait(400);
  check('v1.0.2 엔진 검증 카드', await page.getByTestId('v102-check').isVisible());
  check('v1.0.3 실측 스프레드 카드', await page.getByTestId('v103-check').isVisible());
  const v103Text = await page.getByTestId('v103-check').innerText();
  check('v1.0.3 카드에 실측 심볼·스프레드', v103Text.includes('GOLD') && v103Text.includes('BITCOIN') && v103Text.includes('$15.00'), v103Text.slice(0, 120));
  await page.screenshot({ path: path.join(SHOTS, '07-report-v105.png') });

  // 3) 설정
  await page.getByRole('button', { name: /설정/ }).click();
  await wait(600);
  const settingsText = await page.locator('.app').innerText();
  check('설정 토큰 입력', await page.locator('#token').isVisible());
  check('계좌 목록 표시', settingsText.includes('실계좌'), '');
  check('연결 테스트 버튼', await page.getByTestId('connect-test').isVisible());
  check('데모 계좌 추가 버튼', await page.getByTestId('add-demo').isVisible());
  check('가상 데모 항목(설정)', settingsText.includes('가상 데모'), '');
  const setGold = await page.getByTestId('set-spread-XAUUSD').innerText();
  check('설정에 골드 스프레드·기본값 표기', setGold.includes('스프레드') && /\$0\.(34|45)/.test(setGold), setGold);
  const setBtc = await page.getByTestId('set-spread-BTCUSD').innerText();
  check('설정에 비트코인 스프레드 $15.00', setBtc.includes('$15.00'), setBtc);
  check('주말 자동 전환 토글', await page.getByTestId('toggle-weekend').isVisible());
  check('연속 추가 진입 토글(기본 꺼짐)', (await page.getByTestId('toggle-stacking').getAttribute('aria-checked')) === 'false', '');
  check('심볼 확인 버튼', await page.getByTestId('symbol-check').isVisible());
  await page.screenshot({ path: path.join(SHOTS, '03-settings.png') });

  // 연결 테스트 (토큰 없음 → 오류 메시지 방어 확인)
  await page.getByTestId('connect-test').click();
  await wait(500);
  const res = await page.getByTestId('connect-result').innerText();
  check('토큰 없음 안내', res.includes('토큰'), res);

  // 4) 새로고침 후 상태 유지
  await page.goto(`${BASE}/?demo=1`, { waitUntil: 'networkidle' });
  await wait(600);
  check('재진입 정상', await page.getByTestId('equity').isVisible());

  check('콘솔 에러 없음', consoleErrors.length === 0, consoleErrors.join(' | '));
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
console.log(`\n모든 검사 통과 · 스크린샷 ${SHOTS}`);
