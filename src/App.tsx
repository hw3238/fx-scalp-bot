import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cockpit } from './screens/Cockpit';
import { AccountSheet } from './components/AccountSheet';
import { Report } from './screens/Report';
import { Settings } from './screens/Settings';
import { useEngine } from './lib/useEngine';
import { usePersistentState, useDemoHistory } from './lib/demo';
import { DEFAULT_ACCOUNT, DEFAULT_SETTINGS, type AppSettings, type HistoryEntry, type LogEntry, type SymbolKey } from './lib/types';
import { migrateSettings, resolveBrokerSymbols, SYMBOL_KEYS } from './lib/symbols';
import { startNativeService, stopNativeService } from './lib/native';

declare const __FX_PRESET_TOKEN__: string;

type Tab = 'cockpit' | 'report' | 'settings';

const initialSettings: AppSettings = {
  ...DEFAULT_SETTINGS,
  token: typeof __FX_PRESET_TOKEN__ === 'string' ? __FX_PRESET_TOKEN__ : '',
};

export default function App() {
  const [tab, setTab] = useState<Tab>('cockpit');
  const [settings, setSettings] = usePersistentState<AppSettings>('fxs.settings.v1', initialSettings);
  const [history, setHistory] = usePersistentState<HistoryEntry[]>('fxs.history.v1', []);
  const [logs, setLogs] = usePersistentState<LogEntry[]>('fxs.logs.v1', []);
  const [toast, setToast] = useState<{ text: string; error?: boolean; id: number } | null>(null);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((text: string, error = false) => {
    setToast({ text, error, id: Date.now() });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3600);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  const onLog = useCallback((entry: LogEntry) => {
    setLogs((prev) => [entry, ...prev].slice(0, 80));
  }, [setLogs]);

  const onBasketClosed = useCallback((entry: HistoryEntry) => {
    setHistory((prev) => [entry, ...prev].slice(0, 120));
  }, [setHistory]);

  const engine = useEngine(settings, onLog, onBasketClosed);

  // 데모 프리셋 (스크린샷·검증용)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === '1') setSettings((s) => ({ ...s, mode: 'virtual' }));
    if (params.get('tab') === 'report') setTab('report');
    if (params.get('tab') === 'settings') setTab('settings');
  }, [setSettings]);

  // v1.0.6 — 다수 포지션 연속 진입이 기본값이 된다. v1.0.5까지 저장된 '꺼짐'은 한 번만 켠다.
  useEffect(() => {
    const key = 'fxs.stacking.v106';
    try {
      if (window.localStorage.getItem(key)) return;
      window.localStorage.setItem(key, '1');
    } catch {
      return;
    }
    setSettings((s) => (s.stacking ? s : { ...s, stacking: true }));
  }, [setSettings]);

  // 구버전 설정(단일 계좌·XAUUSD/BTCUSD 심볼) 마이그레이션
  useEffect(() => {
    setSettings((s) => {
      const migrated = migrateSettings(s);
      if (!Array.isArray(migrated.accounts) || migrated.accounts.length === 0 || !migrated.mode) {
        return { ...migrated, accounts: [DEFAULT_ACCOUNT], activeAccountId: DEFAULT_ACCOUNT.id, mode: 'live' };
      }
      return migrated;
    });
  }, [setSettings]);

  const demoHistory = useDemoHistory();
  const shownHistory = useMemo(
    () => (settings.mode === 'virtual' && history.length === 0 ? demoHistory : history),
    [settings.mode, history, demoHistory],
  );

  const toggleSymbol = useCallback((key: SymbolKey) => {
    setSettings((s) => ({ ...s, enabled: { ...s.enabled, [key]: !s.enabled[key] } }));
  }, [setSettings]);

  const setAutoTrade = useCallback(async (on: boolean) => {
    if (on && settings.mode === 'live' && !settings.token.trim()) {
      notify('먼저 설정에서 MetaApi 토큰을 입력해 주세요.', true);
      setTab('settings');
      return;
    }
    setSettings((s) => ({ ...s, autoTrade: on }));
    onLog({ id: `${Date.now()}`, at: Date.now(), level: 'info', message: on ? '자동매매를 시작했습니다.' : '자동매매를 중지했습니다.' });
    if (on) {
      // 백그라운드 서비스는 Java 쪽이라 주말 전환을 모른다 — 오늘 실제로 쓸 심볼명으로 바꿔 넘긴다.
      const resolved = resolveBrokerSymbols(settings);
      const symbolMap = Object.fromEntries(SYMBOL_KEYS.map((k) => [k, resolved[k].symbol])) as Record<SymbolKey, string>;
      const ok = await startNativeService({
        ...settings,
        symbolMap,
        autoTrade: true,
        stacking: settings.stacking,
        strategy1m: engine.state.channels['1m'].strategy,
        strategy5m: engine.state.channels['5m'].strategy,
      });
      if (ok) onLog({ id: `${Date.now()}-n`, at: Date.now(), level: 'info', message: '백그라운드 감시 서비스를 켰습니다. 화면이 꺼져도 바스켓 청산이 계속됩니다.' });
    } else {
      await stopNativeService();
    }
    notify(on ? '자동매매를 시작했습니다.' : '자동매매를 중지했습니다.');
  }, [notify, onLog, setSettings, settings, engine.state.channels]);

  const emergencyClose = useCallback(async () => {
    await engine.emergencyClose();
    notify('긴급 청산을 실행했습니다.');
  }, [engine, notify]);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((s) => ({ ...s, ...patch }));
  }, [setSettings]);

  return (
    <div className="app">
      {tab === 'cockpit' && (
        <Cockpit
          settings={settings}
          engine={engine}
          onToggleSymbol={toggleSymbol}
          onToggleAuto={setAutoTrade}
          onEmergency={emergencyClose}
          onCloseBasket={engine.closeOne}
          onGoSettings={() => setTab('settings')}
          onOpenAccounts={() => setAccountsOpen(true)}
          notify={notify}
        />
      )}
      {tab === 'report' && (
        <Report channels={engine.state.channels} />
      )}
      {tab === 'settings' && (
        <Settings
          settings={settings}
          onChange={updateSettings}
          engine={engine}
          history={shownHistory}
          logs={logs}
          notify={notify}
          onToggleAuto={setAutoTrade}
        />
      )}

      <nav className="tabbar" aria-label="주요 화면">
        <div className="tabbar-inner">
          <button className="tab" aria-selected={tab === 'cockpit'} onClick={() => setTab('cockpit')} type="button">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <path d="M12 3v3M12 18v3M4.2 7.5l2.6 1.5M17.2 15l2.6 1.5M4.2 16.5l2.6-1.5M17.2 9l2.6-1.5" />
              <circle cx="12" cy="12" r="4" />
            </svg>
            조종석
          </button>
          <button className="tab" aria-selected={tab === 'report'} onClick={() => setTab('report')} type="button">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <path d="M4 20V10M10 20V5M16 20v-7M22 20H2" />
            </svg>
            전략 리포트
          </button>
          <button className="tab" aria-selected={tab === 'settings'} onClick={() => setTab('settings')} type="button">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
            </svg>
            설정
          </button>
        </div>
      </nav>

      <AccountSheet
        open={accountsOpen}
        settings={settings}
        onClose={() => setAccountsOpen(false)}
        onSelectLive={(id) => {
          setSettings((s) => ({ ...s, mode: 'live', activeAccountId: id }));
          setAccountsOpen(false);
          notify('계좌를 전환했습니다.');
        }}
        onSelectVirtual={() => {
          setSettings((s) => ({ ...s, mode: 'virtual' }));
          setAccountsOpen(false);
          notify('가상 데모로 전환했습니다. 실제 주문은 나가지 않습니다.');
        }}
        onManage={() => {
          setAccountsOpen(false);
          setTab('settings');
        }}
      />

      {toast && <div className={`toast${toast.error ? ' error' : ''}`} role="status">{toast.text}</div>}
    </div>
  );
}
