import { useState } from 'react';
import type { AccountRef, AppSettings, HistoryEntry, LogEntry } from '../lib/types';
import { SYMBOLS, spreadFor, tfOn } from '../lib/types';
import type { useEngine } from '../lib/useEngine';
import { checkSymbol, fetchAccount, MetaApiError } from '../lib/metaapi';
import { legacySymbolWarnings, resolveBrokerSymbols, spreadText, SYMBOL_KEYS } from '../lib/symbols';
import { money, signedMoney, timeHM, holdMinutes } from '../lib/format';
import type { useUpdateCheck, useApkUpdate } from '../lib/useUpdate';
import { APP_VERSION } from '../lib/types';

interface Props {
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  onToggleTf: (tf: '1m' | '5m') => void;
  engine: ReturnType<typeof useEngine>;
  history: HistoryEntry[];
  logs: LogEntry[];
  notify: (text: string, error?: boolean) => void;
  onToggleAuto: (on: boolean) => void;
  update?: ReturnType<typeof useUpdateCheck>;
  apk?: ReturnType<typeof useApkUpdate>;
}

const REGIONS = ['london', 'new-york', 'singapore'];
const reasonLabel: Record<HistoryEntry['reason'], string> = { TP: '익절', TRAIL: '트레일링 청산', MOMENTUM: '모멘텀 청산', SL: '손절 한도', MANUAL: '수동 청산', TIME: '시간 청산' };

export function Settings({ settings, onChange, onToggleTf, engine, history, logs, notify, onToggleAuto, update, apk }: Props) {
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [symbolCheck, setSymbolCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ alias: '', id: '', login: '' });

  const active = settings.accounts.find((a) => a.id === settings.activeAccountId);

  const runTest = async () => {
    if (!settings.token.trim()) {
      setTestResult({ ok: false, text: '토큰을 먼저 입력해 주세요.' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const acc = await fetchAccount({ token: settings.token.trim(), accountId: settings.activeAccountId.trim(), region: settings.region });
      setTestResult({
        ok: true,
        text: `연결 성공 · 계좌 ${acc.login || settings.activeAccountId.slice(0, 8)} · ${acc.broker} ${acc.server} · 잔고 ${money(acc.balance)} ${acc.currency}`,
      });
      notify('계좌 연결에 성공했습니다.');
    } catch (e) {
      const msg = e instanceof MetaApiError ? (e.hint ? `${e.message} — ${e.hint}` : e.message) : e instanceof Error ? e.message : '연결 실패';
      setTestResult({ ok: false, text: msg });
    } finally {
      setTesting(false);
    }
  };

  const runSymbolCheck = async () => {
    setTesting(true);
    setSymbolCheck(null);
    try {
      const out: string[] = [];
      let allOk = true;
      const resolved = resolveBrokerSymbols(settings);
      for (const key of SYMBOL_KEYS) {
        const name = resolved[key].symbol;
        try {
          const res = await checkSymbol({ token: settings.token.trim(), accountId: settings.activeAccountId.trim(), region: settings.region }, name);
          const size = res.contractSize ? ` (계약 ${res.contractSize.toLocaleString('en-US')})` : '';
          out.push(`${name}${res.found ? ` 확인${size}` : ' 없음'}`);
          if (!res.found) allOk = false;
        } catch {
          out.push(`${name} 조회 실패`);
          allOk = false;
        }
      }
      setSymbolCheck({ ok: allOk, text: out.join(' · ') });
    } finally {
      setTesting(false);
    }
  };

  const legacyNames = legacySymbolWarnings(settings);
  const updateState = update?.state;
  const remote = updateState?.status === 'available' ? updateState.remote : null;
  const fixLegacy = () => {
    const next = { ...settings.symbolMap };
    for (const row of legacyNames) next[row.key] = row.fix;
    onChange({ symbolMap: next });
    notify('실계좌에 있는 심볼(GOLD·BITCOIN)로 바꿨습니다.');
  };

  const addAccount = () => {
    const id = form.id.trim();
    if (!id) {
      notify('Account ID를 입력해 주세요.', true);
      return;
    }
    if (settings.accounts.some((a) => a.id === id)) {
      notify('이미 등록된 계좌입니다.', true);
      return;
    }
    const ref: AccountRef = {
      id,
      alias: form.alias.trim() || 'MT5 데모',
      kind: 'demo',
      login: form.login.trim() || undefined,
    };
    onChange({ accounts: [...settings.accounts, ref], activeAccountId: ref.id, mode: 'live' });
    setForm({ alias: '', id: '', login: '' });
    setAdding(false);
    notify('MT5 데모 계좌를 추가했습니다.');
  };

  const removeAccount = (id: string) => {
    if (settings.accounts.length <= 1) {
      notify('계좌는 최소 한 개가 필요합니다.', true);
      return;
    }
    const next = settings.accounts.filter((a) => a.id !== id);
    onChange({
      accounts: next,
      activeAccountId: settings.activeAccountId === id ? next[0].id : settings.activeAccountId,
    });
    notify('계좌를 삭제했습니다.');
  };

  return (
    <>
      <header className="topbar">
        <div className="brand"><b>설정</b></div>
        <div className="pill">
          <i className={`dot ${settings.mode === 'virtual' ? 'live' : engine.state.connection === 'online' ? 'online' : ''}`} />
          <span>{settings.mode === 'virtual' ? '가상 데모' : active?.alias ?? '실계좌'}</span>
        </div>
      </header>

      <div className="fade-in">
        <div className="section-title">계좌</div>
        <div className="card">
          {settings.accounts.map((a) => {
            const on = settings.mode === 'live' && settings.activeAccountId === a.id;
            return (
              <div className={`account-row${on ? ' active' : ''}`} key={a.id} style={{ borderTop: 'none' }}>
                <button
                  type="button"
                  style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, background: 'none', border: 'none', padding: 0, textAlign: 'left' }}
                  onClick={() => onChange({ activeAccountId: a.id, mode: 'live' })}
                >
                  <div className="account-main">
                    <b>{a.alias}</b>
                    <span className="num">{a.login ? `${a.login} · ` : ''}{a.id.slice(0, 8)}…</span>
                  </div>
                  <span className="chip neutral">{a.kind === 'demo' ? 'MT5 데모' : '실계좌'}</span>
                  <span className={`check${on ? ' on' : ''}`} aria-hidden>{on ? '✓' : ''}</span>
                </button>
                <button
                  type="button"
                  aria-label={`${a.alias} 삭제`}
                  onClick={() => removeAccount(a.id)}
                  style={{ background: 'none', border: 'none', color: 'var(--muted-2)', fontSize: 16, padding: '0 2px' }}
                >
                  ×
                </button>
              </div>
            );
          })}

          <div className={`account-row${settings.mode === 'virtual' ? ' active' : ''}`}>
            <button
              type="button"
              style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, background: 'none', border: 'none', padding: 0, textAlign: 'left' }}
              onClick={() => onChange({ mode: 'virtual' })}
            >
              <div className="account-main">
                <b>가상 데모</b>
                <span>내장 모의 계좌 · $10,000 · 서버 불필요</span>
              </div>
              <span className={`check${settings.mode === 'virtual' ? ' on' : ''}`} aria-hidden>{settings.mode === 'virtual' ? '✓' : ''}</span>
            </button>
          </div>

          {adding ? (
            <div style={{ marginTop: 6 }}>
              <div className="field">
                <label htmlFor="new-alias">별칭</label>
                <input id="new-alias" className="input" value={form.alias} onChange={(e) => setForm((f) => ({ ...f, alias: e.target.value }))} placeholder="예: FxPro 데모" />
              </div>
              <div className="field">
                <label htmlFor="new-id">MetaApi Account ID</label>
                <input id="new-id" className="input num" value={form.id} onChange={(e) => setForm((f) => ({ ...f, id: e.target.value.trim() }))} placeholder="데모 계좌 ID" spellCheck={false} />
              </div>
              <div className="field">
                <label htmlFor="new-login">MT5 로그인 번호 (선택)</label>
                <input id="new-login" className="input num" value={form.login} onChange={(e) => setForm((f) => ({ ...f, login: e.target.value.trim() }))} placeholder="예: 515860831" />
              </div>
              <div className="btn-row">
                <button className="primary-btn" type="button" onClick={addAccount}>추가</button>
                <button className="ghost-btn" style={{ marginTop: 0 }} type="button" onClick={() => setAdding(false)}>취소</button>
              </div>
            </div>
          ) : (
            <button className="ghost-btn" type="button" onClick={() => setAdding(true)} data-testid="add-demo">MT5 데모 계좌 추가</button>
          )}
        </div>

        <div className="section-title">앱 업데이트</div>
        <div className="card" data-testid="update-card">
          <div className="row" style={{ paddingTop: 0 }}>
            <div className="row-main">
              <b>설치 버전 v{update?.installed.version ?? APP_VERSION}</b>
              <span className="num">
                코드 {update?.installed.versionCode ?? 9} · 웹 번들 v{APP_VERSION}
                {update?.checkedAt ? ` · ${timeHM(update.checkedAt)} 확인` : ''}
              </span>
            </div>
            <button
              className="ghost-btn small"
              type="button"
              data-testid="update-check"
              disabled={update?.state.status === 'checking'}
              onClick={() => void update?.check()}
            >
              {update?.state.status === 'checking' ? '확인 중…' : '업데이트 확인'}
            </button>
          </div>
          <div className={`status-box ${remote ? 'ok' : updateState?.status === 'error' ? 'err' : 'ok'}`} data-testid="update-result">
            {remote
              ? `새 버전 v${remote.version} (코드 ${remote.versionCode})이 나왔습니다. ${remote.notes ?? ''}`
              : updateState?.status === 'latest'
                ? `최신 버전입니다 (v${updateState.current}).`
                : updateState?.status === 'error'
                  ? updateState.note
                  : updateState?.status === 'checking'
                    ? '배포된 version.json 을 확인하는 중…'
                    : '버튼을 누르면 배포된 최신 버전과 비교합니다.'}
          </div>
          {remote && (
            <>
              <button
                className="primary-btn"
                type="button"
                data-testid="update-install"
                disabled={apk?.state.phase === 'downloading'}
                onClick={() => void apk?.start(remote.apkUrl)}
              >
                {apk?.state.phase === 'downloading'
                  ? `APK 내려받는 중 ${apk.state.pct}%`
                  : `앱 내 바로 업데이트 (v${remote.version})`}
              </button>
              {apk?.state.phase === 'downloading' && (
                <div className="bar" style={{ marginTop: 10 }} data-testid="update-progress">
                  <i style={{ width: `${apk.state.pct}%` }} />
                </div>
              )}
            </>
          )}
          {apk && apk.state.phase !== 'idle' && apk.state.phase !== 'downloading' && (
            <div className={`status-box ${apk.state.phase === 'error' ? 'err' : 'ok'}`} data-testid="update-note" style={{ marginTop: 10 }}>
              {apk.state.note}
            </div>
          )}
          <div className="hint">
            업데이트해도 이 기기의 토큰·계좌·기법 설정은 그대로 남습니다. 공개 APK에는 토큰이 들어 있지 않습니다.
            Android 8.0 이상은 첫 설치 때 "앱 설치 허용"을 한 번 켜야 합니다.
          </div>
        </div>

        <div className="section-title">연결</div>
        <div className="card">
          <div className="field">
            <label htmlFor="token">MetaApi 토큰</label>
            <div className="input-wrap">
              <input
                id="token"
                className="input"
                type={showToken ? 'text' : 'password'}
                value={settings.token}
                onChange={(e) => onChange({ token: e.target.value })}
                placeholder="토큰을 붙여넣으세요"
                autoComplete="off"
                spellCheck={false}
                style={{ paddingRight: 58 }}
              />
              <button type="button" className="suffix" onClick={() => setShowToken((v) => !v)}>
                {showToken ? '숨기기' : '보기'}
              </button>
            </div>
            <div className="hint">토큰은 이 기기에만 저장되며 서버로 전송되지 않습니다. 계좌를 바꿔도 같은 토큰을 씁니다.</div>
          </div>
          <div className="field">
            <label htmlFor="region">서버 지역</label>
            <select id="region" className="input" value={settings.region} onChange={(e) => onChange({ region: e.target.value })}>
              {REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <button className="primary-btn" type="button" onClick={() => void runTest()} disabled={testing} data-testid="connect-test">
            {testing ? '확인 중…' : '연결 테스트'}
          </button>
          {testResult && <div className={`status-box ${testResult.ok ? 'ok' : 'err'}`} data-testid="connect-result">{testResult.text}</div>}
        </div>

        <div className="section-title">실행</div>
        <div className="card">
          <div className="row" style={{ paddingTop: 0 }}>
            <div className="row-main">
              <b>1분봉 매매기법</b>
              <span>
                {tfOn(settings, '1m')
                  ? `켜짐 · ${engine.state.channels['1m'].strategy ? String(engine.channelStrategy('1m').name) : ''}`
                  : '꺼짐 — 이 분봉은 신규·추가 진입을 하지 않고 열린 포지션 청산만 감시합니다'}
              </span>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={tfOn(settings, '1m')}
              aria-label="1분봉 매매기법"
              data-testid="settings-tf-toggle-1m"
              onClick={() => onToggleTf('1m')}
              type="button"
            >
              <i />
            </button>
          </div>
          <div className="row">
            <div className="row-main">
              <b>5분봉 매매기법</b>
              <span>
                {tfOn(settings, '5m')
                  ? `켜짐 · ${engine.channelStrategy('5m').name}`
                  : '꺼짐 — 이 분봉은 신규·추가 진입을 하지 않고 열린 포지션 청산만 감시합니다'}
              </span>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={tfOn(settings, '5m')}
              aria-label="5분봉 매매기법"
              data-testid="settings-tf-toggle-5m"
              onClick={() => onToggleTf('5m')}
              type="button"
            >
              <i />
            </button>
          </div>
          <div className="row">
            <div className="row-main">
              <b>자동매매</b>
              <span>{settings.autoTrade ? `가동 중 · ${settings.pollSec}초마다 1분봉·5분봉 신호 확인` : '중지됨'}</span>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={settings.autoTrade}
              aria-label="자동매매"
              onClick={() => onToggleAuto(!settings.autoTrade)}
              type="button"
            >
              <i />
            </button>
          </div>
          <div className="row">
            <div className="row-main">
              <b>다수 포지션 연속 진입</b>
              <span>기본 켜짐 — 가격이 간격(기법 ATR 배수, 최소 스프레드 2배)만큼 움직일 때마다 한 단씩 더 들어갑니다(개수 제한 없음)</span>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={settings.stacking}
              aria-label="연속 추가 진입"
              data-testid="toggle-stacking"
              onClick={() => onChange({ stacking: !settings.stacking })}
              type="button"
            >
              <i />
            </button>
          </div>
          <div className="hint">
            v1.0.8은 다수 포지션 연속 진입이 기본입니다. 다리를 쌓을수록 평균 단가가 움직이므로 수익은 고정 목표로 자르지 않고,
            짧은 수익권(가동 0.3 ATR · 추적 0.14 ATR)에 닿거나 단기 모멘텀이 반대로 돌아서면 그 자리에서 일괄 청산하고
            같은 틱에서 다시 다음 모멘텀으로 들어갑니다(쿨다운 0초). 무제한 레버리지 계좌에서도 랏은 잔고에 비례해 늘어나며
            (1단 명목 ≈ 잔고의 2.7배), 가용 증거금이 허용하는 만큼만 쌓습니다.
          </div>
        </div>

        <div className="section-title">심볼 · 스프레드</div>
        <div className="card">
          {legacyNames.length > 0 && (
            <div className="status-box err" data-testid="legacy-symbol-warn" style={{ marginBottom: 12 }}>
              {legacyNames.map((l) => `${SYMBOLS[l.key].name} ${l.value}`).join(' · ')} 은(는) FxPro-MT5(515860831)
              실계좌에 없는 심볼입니다(404). 실계좌 연결 시 주문이 거절됩니다.
              <div style={{ marginTop: 10 }}>
                <button className="ghost-btn" style={{ marginTop: 0, padding: 10 }} type="button" onClick={fixLegacy} data-testid="fix-legacy">
                  GOLD · BITCOIN으로 바꾸기
                </button>
              </div>
            </div>
          )}

          {SYMBOL_KEYS.map((key) => {
            const meta = SYMBOLS[key];
            const symbol = (settings.symbolMap[key] || meta.defaultSymbol).trim().toUpperCase();
            const quote = engine.state.quotes[key];
            // 입력한 심볼과 오늘 실제로 쓰는 심볼이 다를 수 있다(주말 GOLD365). 같은 심볼일 때만 실시간 값을 쓴다.
            const liveQuote = quote && quote.symbol === symbol && quote.source === 'live' ? quote : undefined;
            const spread = liveQuote?.spread ?? spreadFor(key, symbol);
            return (
              <div key={key} style={{ paddingTop: 14 }}>
                <div className="row" style={{ paddingTop: 0 }}>
                  <div className="glyph" style={{ color: meta.accent }}>{meta.glyph}</div>
                  <div className="row-main">
                    <b>{meta.name}</b>
                    <span className="num" data-testid={`set-spread-${key}`}>
                      {liveQuote ? '실계좌 실시간' : 'FxPro 실측 기본값'} · 스프레드 {spreadText(key, spread)}
                      {liveQuote && liveQuote.ask > 0 ? ` (${liveQuote.bid} / ${liveQuote.ask})` : ''}
                    </span>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor={`sym-${key}`}>브로커 심볼</label>
                  <input
                    id={`sym-${key}`}
                    className="input num"
                    value={settings.symbolMap[key]}
                    onChange={(e) => onChange({ symbolMap: { ...settings.symbolMap, [key]: e.target.value.toUpperCase() } })}
                    placeholder={meta.defaultSymbol}
                    spellCheck={false}
                  />
                </div>
                {meta.weekendSymbol && (
                  <div className="field">
                    <label htmlFor={`wsym-${key}`}>휴장(주말) 대체 심볼</label>
                    <input
                      id={`wsym-${key}`}
                      className="input num"
                      value={settings.weekendSymbolMap[key] ?? ''}
                      onChange={(e) => onChange({ weekendSymbolMap: { ...settings.weekendSymbolMap, [key]: e.target.value.toUpperCase() } })}
                      placeholder={meta.weekendSymbol}
                      spellCheck={false}
                    />
                  </div>
                )}
              </div>
            );
          })}

          <div className="row" style={{ borderTop: '1px solid var(--line)', marginTop: 10 }}>
            <div className="row-main">
              <b>주말 자동 전환</b>
              <span>토·일에는 골드를 GOLD365로 주문 (스프레드 $0.45)</span>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={settings.useWeekendSymbol}
              aria-label="주말 자동 전환"
              data-testid="toggle-weekend"
              onClick={() => onChange({ useWeekendSymbol: !settings.useWeekendSymbol })}
              type="button"
            >
              <i />
            </button>
          </div>

          <button className="ghost-btn" type="button" onClick={() => void runSymbolCheck()} disabled={testing || !settings.token || settings.mode === 'virtual'} data-testid="symbol-check">
            {testing ? '확인 중…' : '심볼 확인'}
          </button>
          {symbolCheck && <div className={`status-box ${symbolCheck.ok ? 'ok' : 'err'}`} data-testid="symbol-result">{symbolCheck.text}</div>}
          <div className="hint">
            스프레드는 FxPro-MT5(515860831) 실계좌 current-price의 ask−bid를 그대로 읽습니다. 실계좌를 연결하지 않아도
            가상 데모·백테스트에 같은 실측값(골드 GOLD $0.34 · 비트코인 BITCOIN $15.00 · 유로 EURUSD 0.00007)을 씁니다.
          </div>
        </div>

        <div className="section-title">청산 기록</div>
        <div className="card">
          {history.length === 0 ? (
            <div className="empty" style={{ padding: '18px 0' }}>
              <b>아직 청산 기록이 없습니다</b>
              <span>트레일링·모멘텀 청산이나 손절로 정리된 매매가 여기에 쌓입니다.</span>
            </div>
          ) : (
            history.slice(0, 10).map((h) => (
              <div className="history" key={h.id}>
                <div className="history-top">
                  <b>{SYMBOLS[h.symbol]?.name ?? h.symbol}</b>
                  <span className={`chip ${h.side}`}>{h.side === 'long' ? '매수' : '매도'}</span>
                  <span className="chip neutral num">{h.legs}단</span>
                  <span className={`num ${h.pnl >= 0 ? 'pos' : 'neg'}`} style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 650 }}>
                    {signedMoney(h.pnl)}
                  </span>
                </div>
                <div className="history-bottom">
                  <span className="num">
                    {timeHM(h.openedAt)} → {timeHM(h.closedAt)} · {holdMinutes(h.openedAt, h.closedAt)} · {reasonLabel[h.reason]}
                  </span>
                  <span className="num">평균 {h.avgEntry.toFixed(2)}</span>
                </div>
              </div>
            ))
          )}
        </div>

        <details className="card tight">
          <summary className="summary">최근 기록</summary>
          {logs.length === 0 ? (
            <div className="empty" style={{ padding: '14px 0' }}>
              <b>로그가 없습니다</b>
            </div>
          ) : (
            logs.slice(0, 12).map((l) => (
              <div className={`log ${l.level}`} key={l.id}>
                <span className="t num">{timeHM(l.at)}</span>
                {l.message}
              </div>
            ))
          )}
        </details>

        <div className="inline-note" style={{ marginTop: 20, justifyContent: 'center' }}>
          스캘프 FX {APP_VERSION} · MetaApi REST · FxPro-MT5(515860831) · GOLD·BITCOIN 실측 스프레드 · 1분봉·5분봉 독립 진입 · 무공백 연속 모멘텀 스캘핑 · 인앱 APK 업데이트
        </div>
      </div>
    </>
  );
}
