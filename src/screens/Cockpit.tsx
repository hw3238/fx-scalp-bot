import { useEffect, useRef, useState } from 'react';
import type { AppSettings, Basket, SymbolKey } from '../lib/types';
import { SYMBOLS, spreadFor } from '../lib/types';
import type { useEngine } from '../lib/useEngine';
import { spreadText } from '../lib/symbols';
import { money, num, signedMoney, timeAgo, timeHM } from '../lib/format';
import { STRATEGIES, STRATEGY_BY_ID, type StrategyId } from '../lib/strategies';

interface Props {
  settings: AppSettings;
  engine: ReturnType<typeof useEngine>;
  onToggleSymbol: (key: SymbolKey) => void;
  onToggleAuto: (on: boolean) => void;
  onEmergency: () => void;
  onCloseBasket: (basket: Basket) => void;
  onGoSettings: () => void;
  onOpenAccounts: () => void;
  notify: (text: string, error?: boolean) => void;
}

export function Cockpit({ settings, engine, onToggleSymbol, onToggleAuto, onEmergency, onCloseBasket, onGoSettings, onOpenAccounts, notify }: Props) {
  const { state, pnl } = engine;
  const [confirming, setConfirming] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const strat = STRATEGY_BY_ID[state.strategy];
  const perf = state.strategyPerf;
  const scoreOf = (id: StrategyId) => state.strategyScores.find((s) => s.id === id);
  const confirmTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
  }, []);

  const account = state.account;
  const online = state.connection === 'online';
  const dotClass = state.connection === 'online' ? 'online' : state.connection === 'error' ? 'error' : state.connection === 'connecting' ? 'connecting' : '';
  const activeAccount = settings.accounts.find((a) => a.id === settings.activeAccountId);
  const pillText =
    settings.mode === 'virtual'
      ? '가상 데모 · $10,000'
      : online
        ? `${activeAccount?.alias ?? '실계좌'} · ${account?.login || activeAccount?.login || '—'}`
        : state.connection === 'error'
          ? '연결 오류'
          : state.connection === 'connecting'
            ? '연결 중'
            : `${activeAccount?.alias ?? '실계좌'} · 대기`;

  const equity = account?.equity ?? 0;
  const balance = account?.balance ?? 0;

  const handleEmergency = () => {
    if (!confirming) {
      setConfirming(true);
      notify('한 번 더 누르면 모든 포지션을 즉시 청산합니다.');
      confirmTimer.current = window.setTimeout(() => setConfirming(false), 4000);
      return;
    }
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    setConfirming(false);
    onEmergency();
  };

  const autoOn = settings.autoTrade;
  const enabledCount = Object.values(settings.enabled).filter(Boolean).length;

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <b>스캘프 FX</b>
          <span>auto</span>
        </div>
        <button className="pill pill-btn" type="button" title="계좌 전환" onClick={onOpenAccounts} data-testid="account-pill">
          <i className={`dot ${dotClass || (settings.mode === 'virtual' ? 'live' : '')}`} />
          <span className="num">{pillText}</span>
        </button>
      </header>

      <div className="fade-in">
        <div className="card">
          <div className="card-title">
            <h2>총 자산</h2>
            <span className="aside num">
              {state.lastSync ? `${timeAgo(state.lastSync)} 동기화` : '동기화 대기'}
            </span>
          </div>
          <div className="balance-value num" data-testid="equity">
            {account ? money(equity) : '—'}
            <small>{account?.currency ?? 'USD'}</small>
          </div>
          <div className="metrics">
            <div className="metric">
              <div className="k">잔고</div>
              <div className="v num">{account ? money(balance, 0) : '—'}</div>
            </div>
            <div className="metric">
              <div className="k">합산 손익</div>
              <div className={`v num ${pnl > 0 ? 'pos' : pnl < 0 ? 'neg' : ''}`} data-testid="pnl">
                {account ? signedMoney(pnl) : '—'}
              </div>
            </div>
            <div className="metric">
              <div className="k">포지션</div>
              <div className="v num">{account ? `${account.positions.length}건` : '—'}</div>
            </div>
          </div>
          {state.connection === 'error' && state.error && (
            <div className="status-box err" style={{ marginTop: 16 }}>
              {state.error}
              <div style={{ marginTop: 10 }}>
                <button className="ghost-btn" style={{ marginTop: 0, padding: 10 }} type="button" onClick={onGoSettings}>
                  연결 설정 열기
                </button>
              </div>
            </div>
          )}
          {state.connection === 'unconfigured' && (
            <div className="inline-note">
              <span>토큰을 입력하면 잔고와 포지션이 실시간으로 표시됩니다.</span>
            </div>
          )}
        </div>

        <div className="card">
          <div className="hero">
            <div className="hero-main">
              <div className="state" data-testid="auto-state">{autoOn ? '자동매매 가동 중' : '자동매매 중지됨'}</div>
              <div className="desc">
                {autoOn
                  ? `${settings.pollSec}초마다 1분봉·5분봉을 확인하고, 5분봉 방향과 1분봉 트리거가 맞으면 ${strat.short} 기법으로 진입합니다. 익절선·손절선·추적 손절로 청산하고, 승률이 떨어지면 기법을 자동 교체합니다.`
                  : `활성 종목 ${enabledCount}개 · ${strat.short} 기법 대기 중`}
              </div>
            </div>
            <button
              className="power"
              data-on={autoOn}
              aria-label={autoOn ? '자동매매 끄기' : '자동매매 켜기'}
              aria-pressed={autoOn}
              data-testid="auto-power"
              onClick={() => onToggleAuto(!autoOn)}
              type="button"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke={autoOn ? '#fff' : 'currentColor'} strokeWidth="2" strokeLinecap="round">
                <path d="M12 3v9" />
                <path d="M6.3 6.8a8 8 0 1 0 11.4 0" />
              </svg>
            </button>
          </div>
          <button
            className="ghost-btn danger"
            type="button"
            onClick={handleEmergency}
            disabled={state.busy || !account}
            data-testid="emergency"
          >
            {confirming ? '다시 눌러 전량 청산' : '전량 일괄 청산'}
          </button>
        </div>

        <div className="card" data-testid="strategy-card">
          <div className="card-title">
            <h2>매매기법</h2>
            <span className="aside">1분봉 진입 · 5분봉 방향</span>
          </div>
          <div className="strat-head">
            <div className="strat-name">
              <span className="badge">자동 교체</span>
              <b data-testid="active-strategy">{strat.name}</b>
              <span className="strat-tag">{strat.tagline}</span>
            </div>
            <button className="ghost-btn small" type="button" data-testid="strategy-picker" onClick={() => setPickerOpen((v) => !v)}>
              {pickerOpen ? '닫기' : '기법 변경'}
            </button>
          </div>
          <div className="metrics" style={{ marginTop: 4 }}>
            <div className="metric">
              <div className="k">최근 승률</div>
              <div className={`v num ${perf.winRate >= 0.5 ? 'pos' : perf.trades > 0 ? 'neg' : ''}`} data-testid="strategy-winrate">
                {perf.trades > 0 ? `${(perf.winRate * 100).toFixed(0)}%` : '—'}
              </div>
            </div>
            <div className="metric">
              <div className="k">손익비</div>
              <div className="v num" data-testid="strategy-pf">{perf.trades > 0 ? perf.profitFactor.toFixed(2) : '—'}</div>
            </div>
            <div className="metric">
              <div className="k">최근 거래</div>
              <div className="v num">{perf.trades}건</div>
            </div>
          </div>
          {pickerOpen && (
            <div className="strat-picker" data-testid="strategy-list">
              {STRATEGIES.map((s) => {
                const sc = scoreOf(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={`strat-option${s.id === state.strategy ? ' active' : ''}`}
                    onClick={() => {
                      engine.switchStrategy(s.id);
                      setPickerOpen(false);
                    }}
                  >
                    <b>{s.short}</b>
                    <span className="num">
                      {sc ? `승률 ${(sc.winRate * 100).toFixed(0)}% · PF ${sc.profitFactor.toFixed(2)} · ${sc.trades}회` : '점수 계산 중'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="rows" style={{ marginTop: 8 }}>
            {(Object.keys(SYMBOLS) as SymbolKey[]).map((key) => {
              const tf = state.tfSignals[key];
              const note = state.waitNotes[key];
              const live = state.baskets.some((b) => b.symbol === key);
              return (
                <div className="row" key={key}>
                  <div className="glyph" style={{ color: SYMBOLS[key].accent }}>{SYMBOLS[key].glyph}</div>
                  <div className="row-main">
                    <b>{SYMBOLS[key].name}</b>
                    <span className="num">
                      1분봉 {tf?.m1 === 'long' ? '매수 신호' : tf?.m1 === 'short' ? '매도 신호' : '대기'} · 5분봉{' '}
                      {tf?.m5 === 'up' ? '상승' : tf?.m5 === 'down' ? '하락' : '중립'}
                    </span>
                  </div>
                  <span className={`chip ${tf?.m1 === 'long' ? 'long' : tf?.m1 === 'short' ? 'short' : 'neutral'}`} data-testid={`tf-${key}`}>
                    {live ? '보유' : tf?.m1 ? (tf.m1 === 'long' ? '매수' : '매도') : note ?? '대기'}
                  </span>
                </div>
              );
            })}
          </div>
          {state.switches.length > 0 && (
            <div className="switch-log" data-testid="switch-log">
              <div className="switch-title">최근 자동 교체</div>
              {state.switches.slice(0, 2).map((sw) => (
                <div className="switch-row" key={`${sw.at}-${sw.to}`}>
                  <span className="num">{timeHM(sw.at)}</span>
                  <span>
                    {STRATEGY_BY_ID[sw.from].short} → <b>{STRATEGY_BY_ID[sw.to].short}</b>
                  </span>
                  <span className="switch-why">{sw.reason}</span>
                </div>
              ))}
            </div>
          )}
          <div className="inline-note" style={{ marginTop: 8 }}>
            <span>
              5분봉으로 방향을 정하고 1분봉 트리거가 맞을 때만 들어갑니다. 최근 8건 승률이 50% 아래로 떨어지거나
              3연패·손익비 급락이면, 지금 캔들로 다시 돌린 점수가 가장 높은 기법으로 즉시 바꿉니다(교체 후 10분 쿨다운).
            </span>
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <h2>종목</h2>
            <span className="aside">1분봉 진입 · 기법별 익절/손절 · 실측 스프레드</span>
          </div>
          <div className="rows">
            {(Object.keys(SYMBOLS) as SymbolKey[]).map((key) => {
              const meta = SYMBOLS[key];
              const active = settings.enabled[key];
              const basket = state.baskets.find((b) => b.symbol === key);
              const lot = engine.baseLots[key];
              const symbol = engine.resolved?.[key]?.symbol ?? settings.symbolMap[key] ?? meta.defaultSymbol;
              const weekend = Boolean(engine.resolved?.[key]?.weekend);
              const quote = state.quotes[key];
              const spread = quote?.spread ?? spreadFor(key, symbol);
              return (
                <div className="row" key={key}>
                  <div className="glyph" style={{ color: meta.accent }}>{meta.glyph}</div>
                  <div className="row-main">
                    <b>{meta.name}</b>
                    <span className="num">
                      {symbol}
                      <span data-testid={`spread-${key}`}> · 스프레드 {spreadText(key, spread)}</span>
                      {lot ? ` · 자동 ${num(lot, 2)}랏` : ''}
                      {basket ? ` · ${basket.legs.length}단 · ${signedMoney(basket.pnl)}` : ' · 대기'}
                    </span>
                  </div>
                  {state.signals[key] && (
                    <span className={`chip ${state.signals[key]}`} data-testid={`signal-${key}`}>
                      {state.signals[key] === 'long' ? '매수 신호' : '매도 신호'}
                    </span>
                  )}
                  {weekend && <span className="chip neutral">주말</span>}
                  <button
                    className="switch"
                    role="switch"
                    aria-checked={active}
                    aria-label={`${meta.name} 자동매매`}
                    data-testid={`toggle-${key}`}
                    onClick={() => onToggleSymbol(key)}
                    type="button"
                  >
                    <i />
                  </button>
                </div>
              );
            })}
          </div>
          {(() => {
            const issueKeys = (Object.keys(SYMBOLS) as SymbolKey[]).filter((k) => state.feedIssues[k]);
            if (issueKeys.length === 0) return null;
            return (
              <div className="status-box err" style={{ marginTop: 12 }} data-testid="feed-issue">
                {issueKeys.map((k) => SYMBOLS[k].name).join('·')} 5분봉 조회가 막혀 진입 신호를 계산하지 못했습니다.
                잠시 후 자동으로 다시 시도합니다. ({issueKeys.map((k) => state.feedIssues[k]).filter(Boolean)[0] ?? '—'})
                가격·스프레드 표시는 정상입니다.
              </div>
            );
          })()}
          <div className="inline-note" style={{ marginTop: 4 }}>
            <span>
              실계좌(515860831)에는 XAUUSD·BTCUSD가 없어 골드는 GOLD, 비트코인은 BITCOIN으로 주문합니다.
              골드는 주말에 GOLD가 휴장이라 GOLD365(스프레드 $0.45)로 자동 전환합니다.
              스프레드는 실계좌 current-price의 ask−bid를 그대로 읽고, 가상 데모 체결에도 같은 값을 씁니다.
            </span>
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <h2>진행 중 포지션</h2>
            <span className="aside num">{state.baskets.length}개</span>
          </div>

          {state.baskets.length === 0 ? (
            <div className="empty">
              <b>진행 중인 포지션이 없습니다</b>
              <span>
                {autoOn
                  ? '포지션이 비어 있으니 활성 기법의 1분봉 트리거를 기다립니다. 5분봉 방향과 맞는 신호가 나오면 진입합니다.'
                  : '자동매매를 켜면 활성 기법의 5분봉 방향 + 1분봉 트리거가 맞을 때만 진입합니다. 변동성이 스프레드의 5배보다 작으면 건너뜁니다.'}
              </span>
            </div>
          ) : (
            state.baskets.map((basket) => {
              const meta = SYMBOLS[basket.symbol];
              const progress = Math.min(100, Math.max(0, basket.progress));
              const remain = Math.max(0, basket.armUsd - basket.pnl);
              return (
                <div className="basket" key={basket.symbol} data-testid={`basket-${basket.symbol}`}>
                  <div className="basket-head">
                    <b>{meta.name}</b>
                    <span className={`chip ${basket.side}`}>{basket.side === 'long' ? '매수' : '매도'}</span>
                    <span className="chip neutral num">{basket.legs.length}단</span>
                    {basket.armed && <span className="chip neutral" data-testid={`armed-${basket.symbol}`}>추적 중</span>}
                    <span className={`basket-pnl num ${basket.pnl >= 0 ? 'pos' : 'neg'}`}>{signedMoney(basket.pnl)}</span>
                  </div>
                  <div className="basket-grid">
                    <div>
                      <div className="k">평균 진입</div>
                      <div className="v num">{num(basket.avgEntry, meta.digits)}</div>
                    </div>
                    <div>
                      <div className="k">총 랏</div>
                      <div className="v num">{num(basket.totalVolume, 2)}</div>
                    </div>
                    <div>
                      <div className="k">트레일링가</div>
                      <div className="v num">{basket.armed ? num(basket.trailPrice, meta.digits) : '—'}</div>
                    </div>
                  </div>
                  <div className="bar">
                    <i className={basket.pnl < 0 ? 'neg' : ''} style={{ width: `${progress}%` }} />
                  </div>
                  <div className="target-line">
                    <span className="num">
                      {basket.armed
                        ? `최고 ${money(basket.peakPnl, 0)} · ${money(basket.giveBackUsd, 0)} 되돌리면 청산`
                        : `가동선 ${money(basket.armUsd, 0)}까지 ${money(remain, 2)}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => onCloseBasket(basket)}
                      style={{ background: 'none', border: 'none', color: 'var(--muted)', fontSize: 10.5, padding: 0 }}
                    >
                      이 종목만 청산
                    </button>
                    <span className="num">{timeHM(Date.parse(basket.legs[0]?.time ?? '') || Date.now())} 진입</span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="inline-note">
          <span>
            기법이 5분봉으로 방향을 정하고 1분봉 신호로 진입합니다. 익절선(3.2 ATR)·손절선(1.8 ATR)·본전 손절·
            추적 손절로 청산하며, 한 종목에 포지션은 하나입니다. 연속 추가 진입(물타기)은 설정에서 켤 수 있습니다.
          </span>
        </div>
      </div>
    </>
  );
}
