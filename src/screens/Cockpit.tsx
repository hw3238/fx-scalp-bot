import { useEffect, useRef, useState } from 'react';
import type { AppSettings, Basket, SymbolKey } from '../lib/types';
import { SYMBOLS, spreadFor } from '../lib/types';
import type { useEngine } from '../lib/useEngine';
import { spreadText } from '../lib/symbols';
import { money, num, signedMoney, timeAgo, timeHM } from '../lib/format';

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
                  ? `${settings.pollSec}초마다 시세를 확인하고, 포지션이 없으면 단기 모멘텀 방향으로 바로 진입한 뒤 0.2 ATR마다 양방향으로 촘촘히 연속 진입합니다. 수익이 붙으면 최고점을 따라 끌고 가다 꺾이면 일괄 청산합니다.`
                  : `활성 종목 ${enabledCount}개 · 켜는 즉시 단기 모멘텀 방향으로 첫 진입`}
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

        <div className="card">
          <div className="card-title">
            <h2>종목</h2>
            <span className="aside">마진 풀활용 · 단수 무제한 · 실측 스프레드</span>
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
                  ? '포지션이 비어 있으니 단기 모멘텀 방향으로 첫 진입을 준비합니다. 가격이 0.2 ATR 움직이면 그 방향으로 계속 쌓입니다.'
                  : '자동매매를 켜면 조건을 기다리지 않고 단기 모멘텀 방향으로 바로 첫 진입하고, 0.2 ATR마다 양방향으로 촘촘히 이어 붙입니다.'}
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
            포지션이 없으면 단기 모멘텀을 읽어 곧바로 첫 진입합니다. 이후 마지막 진입가에서 0.2 ATR 움직일 때마다
            유리한 방향(피라미딩)·불리한 방향(물타기) 가리지 않고 한 단씩 이어 붙이며, 포지션 개수 제한은 없습니다.
            가용 증거금으로 0.01랏을 살 수 있는 한 계속 쌓고, 고정 목표가 없이 수익이 가동선을 넘으면 최고 수익을 따라
            끌고 가다 되돌리거나 모멘텀이 꺾이면 전량 일괄 청산합니다.
          </span>
        </div>
      </div>
    </>
  );
}
