#!/usr/bin/env node
/**
 * Playwright E2E + 스크린샷 (v1.0.6)
 * - vite preview 서버를 띄우고 모바일 뷰포트(iPhone 14 Pro)로 3개 화면 검증
 * - 콘솔 에러/페이지 에러 0건, 가상 데모에서 1분봉·5분봉 독립 카드·기법 변경·리포트 확인
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import './lib/chromium-env.mjs';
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
/** 스크린샷은 문서용 — 캡처 실패가 기능 검증을 막지 않게 재시도 후 경고만 남긴다. */
const shot = async (p, file, opts = {}) => {
  for (let i = 0; i < 3; i++) {
    try {
      await p.screenshot({ path: file, animations: 'disabled', ...opts });
      return true;
    } catch {
      await wait(400);
    }
  }
  console.log(`(경고) 스크린샷 실패: ${file}`);
  return false;
};
/** 이 환경의 headless 클릭이 잦은 재렌더로 멈추는 경우가 있어, 같은 사용자 동작을 DOM 클릭 이벤트로 보낸다. */
const tap = (loc) => loc.evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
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
  page.on('response', (r) => {
    if (r.status() >= 400) console.log(`(404+) ${r.status()} ${r.url()}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

  await page.goto(`${BASE}/?demo=1&noupdate=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="equity"]');
  await page.waitForSelector('[data-testid="basket-XAUUSD:1m"]', { timeout: 20000 });
  await wait(1200);

  check('계좌 배지', (await page.getByTestId('account-pill').innerText()).includes('가상 데모'), '');

  const equity = await page.getByTestId('equity').innerText();
  check('총 자산 표시', equity.includes('$'), equity);
  const pnl = await page.getByTestId('pnl').innerText();
  check('합산 손익 표시', /[+-]\$/.test(pnl), pnl);
  check('자동매매 상태 문구', (await page.getByTestId('auto-state').innerText()).includes('중지'), '');
  check('포지션 3건', (await page.locator('.metric').nth(2).innerText()).includes('3건'), '');
  check('골드 1분봉 묶음 표시', await page.getByTestId('basket-XAUUSD:1m').isVisible());
  check('비트코인 5분봉 묶음 표시', await page.getByTestId('basket-BTCUSD:5m').isVisible());
  const basketText = await page.getByTestId('basket-XAUUSD:1m').innerText();
  check('가동선·청산 조건 표시', basketText.includes('가동선') || basketText.includes('최고'), basketText);
  check('1분봉 배지 표시', (await page.getByTestId('basket-tf-XAUUSD:1m').innerText()).includes('1분봉'), '');
  check('5분봉 배지 표시', (await page.getByTestId('basket-tf-BTCUSD:5m').innerText()).includes('5분봉'), '');
  const cockpitAll = await page.locator('.app').innerText();
  check('실계좌 심볼명 표시(GOLD·BITCOIN)', cockpitAll.includes('GOLD') && cockpitAll.includes('BITCOIN'), '');
  const goldSpread = await page.getByTestId('spread-XAUUSD').innerText();
  check('골드 스프레드 표시', goldSpread.includes('스프레드') && /\$0\.(34|45)/.test(goldSpread), goldSpread);
  const btcSpread = await page.getByTestId('spread-BTCUSD').innerText();
  check('비트코인 스프레드 $15.00 표시', btcSpread.includes('$15.00'), btcSpread);
  check('종목 1분봉 신호 칩', (await page.getByTestId('signal-XAUUSD').innerText()).startsWith('1m'), '');
  check('종목 5분봉 신호 칩', (await page.getByTestId('signal5-XAUUSD').innerText()).startsWith('5m'), '');

  // 매매기법 카드 — 1분봉 · 5분봉 독립 (v1.0.6)
  check('매매기법 카드', await page.getByTestId('strategy-card').isVisible());
  check('1분봉 기법 블록', await page.getByTestId('strategy-1m').isVisible());
  check('5분봉 기법 블록', await page.getByTestId('strategy-5m').isVisible());
  const s1 = await page.getByTestId('active-strategy-1m').innerText();
  const s5 = await page.getByTestId('active-strategy-5m').innerText();
  check('1분봉 활성 기법 이름', s1.length > 2, s1);
  check('5분봉 활성 기법 이름', s5.length > 2 && s5 !== s1, `${s1} / ${s5}`);
  check('1분봉 배지', (await page.getByTestId('tf-badge-1m').innerText()).includes('1분봉'), '');
  check('5분봉 배지', (await page.getByTestId('tf-badge-5m').innerText()).includes('5분봉'), '');
  check('1분봉 실시간 승률 자리', await page.getByTestId('strategy-winrate-1m').isVisible());
  check('5분봉 실시간 승률 자리', await page.getByTestId('strategy-winrate-5m').isVisible());
  check('1분봉 종목별 신호', await page.getByTestId('sig-1m-XAUUSD').isVisible());
  check('5분봉 종목별 신호', await page.getByTestId('sig-5m-XAUUSD').isVisible());
  const stratCard = await page.getByTestId('strategy-card').innerText();
  check('독립 실행 안내', stratCard.includes('서로의 방향을 보지 않습니다') || stratCard.includes('독립'), '');
  check('다수 진입 안내', stratCard.includes('다리를 쌓') || stratCard.includes('개수 제한 없음'), '');
  check('자동 교체 안내', stratCard.includes('자동 교체'), '');

  // 1분봉 기법 변경
  const prev1 = await page.getByTestId('active-strategy-1m').innerText();
  await page.getByTestId('strategy-picker-1m').click();
  await wait(400);
  const options1 = page.locator('[data-testid="strategy-list-1m"] .strat-option');
  check('1분봉 기법 목록 6종', (await options1.count()) === 6, String(await options1.count()));
  const first1 = await options1.nth(2).locator('b').innerText();
  await options1.nth(2).evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await wait(900);
  const afterName1 = await page.getByTestId('active-strategy-1m').innerText();
  check('1분봉 기법 수동 변경 반영', afterName1 !== prev1, `${prev1} → ${afterName1}`);
  await page.getByTestId('strategy-picker-1m').click();
  await wait(300);
  const activeOpt1 = await page.locator('[data-testid="strategy-list-1m"] .strat-option.active b').innerText();
  check('1분봉 선택 표시가 고른 기법', activeOpt1 === first1, `${first1} / ${activeOpt1}`);
  await page.getByTestId('strategy-picker-1m').click();
  await wait(200);
  const s5After = await page.getByTestId('active-strategy-5m').innerText();
  check('1분봉 변경이 5분봉을 바꾸지 않음', s5After === s5, `${s5} → ${s5After}`);

  // 5분봉 기법 변경
  const prev5 = await page.getByTestId('active-strategy-5m').innerText();
  await page.getByTestId('strategy-picker-5m').click();
  await wait(400);
  const options5 = page.locator('[data-testid="strategy-list-5m"] .strat-option');
  check('5분봉 기법 목록 6종', (await options5.count()) === 6, String(await options5.count()));
  const first5 = await options5.nth(2).locator('b').innerText();
  await options5.nth(2).evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
  await wait(900);
  const afterName5 = await page.getByTestId('active-strategy-5m').innerText();
  check('5분봉 기법 수동 변경 반영', afterName5 !== prev5, `${prev5} → ${afterName5}`);
  await page.getByTestId('strategy-picker-5m').click();
  await wait(300);
  const activeOpt5 = await page.locator('[data-testid="strategy-list-5m"] .strat-option.active b').innerText();
  check('5분봉 선택 표시가 고른 기법', activeOpt5 === first5, `${first5} / ${activeOpt5}`);
  await page.getByTestId('strategy-picker-5m').click();
  await wait(250);
  check('교체 이력 표시', await page.getByTestId('switch-log').isVisible());
  const switchText = await page.getByTestId('switch-log').innerText();
  check('교체 이력에 채널·사유', switchText.includes('사용자 선택') && (switchText.includes('1분봉') || switchText.includes('5분봉')), switchText.slice(0, 140));
  await shot(page, path.join(SHOTS, '01-cockpit.png'));
  await shot(page, path.join(SHOTS, '01-cockpit-full.png'), { fullPage: true });

  // 교체 이력 유지 (새로고침)
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="strategy-card"]');
  await wait(700);
  check('1분봉 이력 새로고침 후 유지', (await page.getByTestId('active-strategy-1m').innerText()) === afterName1, '');
  check('5분봉 이력 새로고침 후 유지', (await page.getByTestId('active-strategy-5m').innerText()) === afterName5, '');

  // 1분봉·5분봉 채널 ON/OFF (v1.0.7)
  check('1분봉 채널 토글 표시', await page.getByTestId('tf-toggle-1m').isVisible());
  check('5분봉 채널 토글 표시', await page.getByTestId('tf-toggle-5m').isVisible());
  check('1분봉 기본 켜짐', (await page.getByTestId('tf-state-1m').innerText()).includes('켜짐'), '');
  check('5분봉 기본 켜짐', (await page.getByTestId('tf-state-5m').innerText()).includes('켜짐'), '');
  await tap(page.getByTestId('tf-toggle-1m'));
  await wait(600);
  check('1분봉 끄면 상태 꺼짐', (await page.getByTestId('tf-state-1m').innerText()).includes('꺼짐'), '');
  check('1분봉 끄면 카드 비활성 표시', (await page.getByTestId('strategy-1m').getAttribute('data-on')) === 'false', '');
  check('1분봉 끄면 새 진입 없는 종목은 꺼짐 표시', (await page.getByTestId('note-1m-EURUSD').innerText()).includes('꺼짐'), await page.getByTestId('note-1m-EURUSD').innerText());
  check('1분봉 끄면 보유 종목은 청산만 감시', (await page.getByTestId('note-1m-XAUUSD').innerText()).includes('청산'), await page.getByTestId('note-1m-XAUUSD').innerText());
  check('1분봉 끄면 5분봉은 그대로', (await page.getByTestId('tf-state-5m').innerText()).includes('켜짐'), '');
  await tap(page.getByTestId('tf-toggle-1m'));
  await wait(600);
  check('1분봉 다시 켜면 켜짐', (await page.getByTestId('tf-state-1m').innerText()).includes('켜짐'), '');
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="strategy-card"]');
  await wait(500);
  check('채널 상태 새로고침 후 유지', (await page.getByTestId('tf-state-1m').innerText()).includes('켜짐'), '');

  // 자동매매 토글
  await page.getByTestId('auto-power').click();
  await wait(1500);
  check('자동매매 켜짐', (await page.getByTestId('auto-state').innerText()).includes('가동'), '');
  await shot(page, path.join(SHOTS, '06-autotrade-demo.png'));
  await page.getByTestId('auto-power').click();
  await wait(300);
  check('자동매매 정지', (await page.getByTestId('auto-state').innerText()).includes('중지'), '');

  // 종목 토글
  const toggle = page.getByTestId('toggle-EURUSD');
  const before = await toggle.getAttribute('aria-checked');
  await tap(toggle);
  await wait(250);
  const after = await toggle.getAttribute('aria-checked');
  check('종목 토글 동작', before !== after, `${before} -> ${after}`);
  await tap(toggle);

  // 전량 청산 (2단계 확인)
  await tap(page.getByTestId('emergency'));
  await wait(200);
  check('청산 2단계 확인', (await page.getByTestId('emergency').innerText()).includes('다시'), '');
  await tap(page.getByTestId('emergency'));
  await wait(900);
  check('청산 후 토스트', await page.locator('.toast').isVisible());

  // 계좌 전환 시트
  await tap(page.getByTestId('account-pill'));
  await wait(300);
  check('계좌 시트 열림', await page.getByTestId('account-sheet').isVisible());
  await shot(page, path.join(SHOTS, '04-accounts.png'));
  check('실계좌 항목', await page.getByTestId('account-real').isVisible());
  check('가상 데모 항목', await page.getByTestId('account-virtual').isVisible());
  await tap(page.getByTestId('account-real'));
  await wait(500);
  check('실계좌 전환', (await page.getByTestId('account-pill').innerText()).includes('실계좌'), '');
  await tap(page.getByTestId('account-pill'));
  await wait(300);
  await tap(page.getByTestId('account-virtual'));
  await wait(700);
  check('가상 데모 복귀', (await page.getByTestId('account-pill').innerText()).includes('가상 데모'), '');

  // 2) 전략 리포트
  await tap(page.getByRole('button', { name: /전략 리포트/ }));
  await wait(800);
  const reportText = await page.locator('.app').innerText();
  check('리포트 승률 표기', reportText.includes('승률'), '');
  check('1분봉 풀 카드', await page.getByTestId('v106-pool-1m').isVisible());
  check('5분봉 풀 카드', await page.getByTestId('v106-pool-5m').isVisible());
  const pool1 = await page.getByTestId('v106-pool-1m').innerText();
  const pool5 = await page.getByTestId('v106-pool-5m').innerText();
  check('1분봉 풀에 6기법', (pool1.match(/승률/g) ?? []).length >= 6, pool1.slice(0, 120));
  check('5분봉 풀에 6기법', (pool5.match(/승률/g) ?? []).length >= 6, pool5.slice(0, 120));
  check('1분봉 풀에 다수 진입 설명', pool1.includes('다리') || pool1.includes('추적'), '');
  check('5분봉 풀에 실측 스프레드 안내', pool5.includes('$15.00') || pool5.includes('스프레드'), '');
  check('1분봉 종목별 카드', await page.getByTestId('v106-symbol-1m').isVisible());
  check('5분봉 종목별 카드', await page.getByTestId('v106-symbol-5m').isVisible());
  check('1분봉 OOS 카드', await page.getByTestId('v106-oos-1m').isVisible());
  check('5분봉 OOS 카드', await page.getByTestId('v106-oos-5m').isVisible());
  const live1 = await page.getByTestId('v106-live-1m').innerText();
  check('1분봉 자동 교체 카드', live1.includes('교체 조건'), live1.slice(0, 120));
  check('1분봉 교체 이력 표시', live1.includes('사용자 선택') || live1.includes('→'), '');
  check('2개 분봉 설명', reportText.includes('1분봉') && reportText.includes('5분봉'), '');
  check('영문 파라미터 없음', !reportText.includes('Basket Target'), '');
  await shot(page, path.join(SHOTS, '02-report.png'));
  await shot(page, path.join(SHOTS, '10-report-v106.png'), { fullPage: true });

  await tap(page.locator('summary.summary'));
  await wait(400);
  check('이전 버전(v1.0.5) 기록 접힘 카드', reportText.includes('v1.0.5') || (await page.locator('.app').innerText()).includes('v1.0.5'), '');

  // 3) 설정
  await tap(page.getByRole('button', { name: /설정/ }));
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
  check('다수 연속 진입 토글(기본 켜짐)', (await page.getByTestId('toggle-stacking').getAttribute('aria-checked')) === 'true', '');
  check('설정에 1분봉 토글', (await page.getByTestId('settings-tf-toggle-1m').getAttribute('aria-checked')) === 'true', '');
  check('설정에 5분봉 토글', (await page.getByTestId('settings-tf-toggle-5m').getAttribute('aria-checked')) === 'true', '');
  check('설정에 분봉 ON/OFF 안내', settingsText.includes('1분봉 매매기법') && settingsText.includes('5분봉 매매기법'), '');
  check('심볼 확인 버튼', await page.getByTestId('symbol-check').isVisible());
  check('설정에 v1.0.8 표기', settingsText.includes('1.0.8'), '');
  check('설정에 앱 업데이트 카드', await page.getByTestId('update-card').isVisible());
  check('업데이트 확인 버튼', await page.getByTestId('update-check').isVisible());
  await shot(page, path.join(SHOTS, '03-settings.png'));

  await tap(page.getByTestId('connect-test'));
  await wait(500);
  const res = await page.getByTestId('connect-result').innerText();
  check('토큰 없음 안내', res.includes('토큰'), res);

  // 4) 새로고침 후 상태 유지
  await page.goto(`${BASE}/?demo=1&noupdate=1`, { waitUntil: 'networkidle' });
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
