import { useState } from 'react';
import type { AccountRef, AppSettings, HistoryEntry, LogEntry, SymbolKey } from '../lib/types';
import { SYMBOLS } from '../lib/types';
import type { useEngine } from '../lib/useEngine';
import { checkSymbol, fetchAccount, MetaApiError } from '../lib/metaapi';
import { money, signedMoney, timeHM, holdMinutes } from '../lib/format';

interface Props {
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  engine: ReturnType<typeof useEngine>;
  history: HistoryEntry[];
  logs: LogEntry[];
  notify: (text: string, error?: boolean) => void;
  onToggleAuto: (on: boolean) => void;
}

const REGIONS = ['london', 'new-york', 'singapore'];
const reasonLabel: Record<HistoryEntry['reason'], string> = { TRAIL: '트레일링 청산', MOMENTUM: '모멘텀 청산', SL: '손절 한도', MANUAL: '수동 청산', TIME: '시간 청산' };

export function Settings({ settings, onChange, engine, history, logs, notify, onToggleAuto }: Props) {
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
      for (const key of Object.keys(SYMBOLS) as SymbolKey[]) {
        const name = (settings.symbolMap[key] || SYMBOLS[key].defaultSymbol).trim();
        try {
          const res = await checkSymbol({ token: settings.token.trim(), accountId: settings.activeAccountId.trim(), region: settings.region }, name);
          out.push(`${name} ${res.found ? '확인' : '없음'}`);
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
              <b>자동매매</b>
              <span>{settings.autoTrade ? `가동 중 · ${settings.pollSec}초마다 즉시 진입·연속 추가 확인` : '중지됨'}</span>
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
        </div>

        <details className="card tight">
          <summary className="summary">심볼 이름 바꾸기</summary>
          {(Object.keys(SYMBOLS) as SymbolKey[]).map((key) => (
            <div className="field" key={key} style={{ marginTop: 12 }}>
              <label htmlFor={`sym-${key}`}>{SYMBOLS[key].name}</label>
              <input
                id={`sym-${key}`}
                className="input num"
                value={settings.symbolMap[key]}
                onChange={(e) => onChange({ symbolMap: { ...settings.symbolMap, [key]: e.target.value.toUpperCase() } })}
                placeholder={SYMBOLS[key].defaultSymbol}
                spellCheck={false}
              />
            </div>
          ))}
          <button className="ghost-btn" type="button" onClick={() => void runSymbolCheck()} disabled={testing || !settings.token || settings.mode === 'virtual'}>
            심볼 확인
          </button>
          {symbolCheck && <div className={`status-box ${symbolCheck.ok ? 'ok' : 'err'}`}>{symbolCheck.text}</div>}
        </details>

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
          스캘프 FX 1.0.2 · MetaApi REST · FxPro-MT5
        </div>
      </div>
    </>
  );
}
