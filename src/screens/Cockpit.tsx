import { useEffect, useRef, useState } from 'react';
import type { AppSettings, Basket, SymbolKey } from '../lib/types';
import { APP_VERSION, SYMBOLS, spreadFor, tfOn } from '../lib/types';
import type { useEngine } from '../lib/useEngine';
import { spreadText } from '../lib/symbols';
import { leverageText, money, num, signedMoney, timeAgo, timeHM } from '../lib/format';
import { POOLS, STRATEGY_BY_ID, TIMEFRAMES, type StrategyId, type Timeframe } from '../lib/strategies';
import type { UpdateCheckState } from '../lib/update';

interface Props {
  settings: AppSettings;
  engine: ReturnType<typeof useEngine>;
  onToggleSymbol: (key: SymbolKey) => void;
  onToggleTf: (tf: Timeframe) => void;
  onToggleAuto: (on: boolean) => void;
  onEmergency: () => void;
  onCloseBasket: (basket: Basket) => void;
  onGoSettings: () => void;
  onOpenAccounts: () => void;
  update?: UpdateCheckState;
  onOpenUpdate?: () => void;
  notify: (text: string, error?: boolean) => void;
}

const tfLabel = (tf: Timeframe) => (tf === '1m' ? '1분봉' : '5분봉');

export function Cockpit({ settings, engine, onToggleSymbol, onToggleTf, onToggleAuto, onEmergency, onCloseBasket, onGoSettings, onOpenAccounts, update, onOpenUpdate, notify }: Props) {
  const { state, pnl } = engine;
  const [confirming, setConfirming] = useState(false);
  const [pickerOpen, setPickerOpen] = useState<Timeframe | null>(null);
  const pickerRefs = useRef<Partial<Record<Timeframe, HTMLDivElement | null>>>({});
  const confirmTimer = useRef<number | null>(null);

  /** 기법 목록을 열면 화면 가운데로 올려 하단 탭에 가리지 않게 한다. */
  const openPicker = (tf: Timeframe) => {
    const next = pickerOpen === tf ? null : tf;
    setPickerOpen(next);
    if (next) {
      window.setTimeout(() => pickerRefs.current[next]?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
    }
  };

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
  const s1 = STRATEGY_BY_ID[state.channels['1m'].strategy];
  const s5 = STRATEGY_BY_ID[state.channels['5m'].strategy];

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <b>스캘프 FX</b>
          <span>auto</span>
        </div>
        <div className="topbar-actions">
          {update?.status === 'available' && (
            <button className="update-badge" type="button" data-testid="update-badge" onClick={onOpenUpdate}>
              <i />
              <span>{`v${update.remote.version} 업데이트`}</span>
            </button>
          )}
          <button className="pill pill-btn" type="button" title={`계좌 전환 · v${APP_VERSION}`} onClick={onOpenAccounts} data-testid="account-pill">
            <i className={`dot ${dotClass || (settings.mode === 'virtual' ? 'live' : '')}`} />
            <span className="num">{pillText}</span>
          </button>
        </div>
      </header>

      <div className="fade-in">
        <div className="card">
          <div className="card-title">
            <h2>총 자산</h2>
            <span className="aside num">{state.lastSync ? `${timeAgo(state.lastSync)} 동기화` : '동기화 대기'}</span>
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
            <div className="metric">
              <div className="k">레버리지</div>
              <div className="v num" data-testid="leverage">{account ? leverageText(account.leverage) : '—'}</div>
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
                  ? `${settings.pollSec}초마다 1분봉과 5분봉을 따로 읽습니다. 기본은 ${s1.short}/${s5.short} — 단기 모멘텀이 잡히면 바로 들어가고, 짧은 수익권에서 빠르게 익절한 뒤 같은 틱에서 다시 다음 모멘텀으로 회전합니다.`
                  : `활성 종목 ${enabledCount}개 · 1분봉 ${s1.short} / 5분봉 ${s5.short} 대기 중`}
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
          <button className="ghost-btn danger" type="button" onClick={handleEmergency} disabled={state.busy || !account} data-testid="emergency">
            {confirming ? '다시 눌러 전량 청산' : '전량 일괄 청산'}
          </button>
        </div>

        <div className="card" data-testid="strategy-card">
          <div className="card-title">
            <h2>매매기법</h2>
            <span className="aside">1분봉 · 5분봉 독립</span>
          </div>
          <div className="zero-gap" data-testid="zero-gap">
            <b>무공백 연속 회전</b>
            <span className="num">
              {state.reentries > 0
                ? `청산 → 즉시 재진입 ${state.reentries}회${state.lastGapSec !== null ? ` · 마지막 공백 ${state.lastGapSec.toFixed(1)}초` : ''}`
                : '포지션이 닫히면 같은 틱에서 바로 다음 신호로 다시 들어갑니다(진입 잠금·청산 후 대기 없음)'}
            </span>
          </div>
          {TIMEFRAMES.map((tf) => {
            const ch = state.channels[tf];
            const def = STRATEGY_BY_ID[ch.strategy];
            const perf = ch.perf;
            const live = state.baskets.filter((b) => b.tf === tf);
            const on = tfOn(settings, tf);
            return (
              <div className={`tf-block${on ? '' : ' tf-off'}`} key={tf} data-testid={`strategy-${tf}`} data-on={on}>
                <div className="strat-head">
                  <div className="strat-name">
                    <span className={`chip ${tf === '1m' ? 'long' : 'short'}`} data-testid={`tf-badge-${tf}`}>{tfLabel(tf)}</span>
                    <span className="badge">자동 교체</span>
                    <b data-testid={`active-strategy-${tf}`}>{def.name}</b>
                  </div>
                  <div className="tf-actions">
                    <span className={`chip ${on ? 'long' : 'neutral'}`} data-testid={`tf-state-${tf}`}>{on ? '켜짐' : '꺼짐'}</span>
                    <button
                      className="ghost-btn small"
                      type="button"
                      data-testid={`strategy-picker-${tf}`}
                      onClick={() => openPicker(tf)}
                    >
                      {pickerOpen === tf ? '닫기' : '기법 변경'}
                    </button>
                    <button
                      className="switch mini"
                      role="switch"
                      aria-checked={on}
                      aria-label={`${tfLabel(tf)} 매매기법 ${on ? '끄기' : '켜기'}`}
                      data-testid={`tf-toggle-${tf}`}
                      onClick={() => onToggleTf(tf)}
                      type="button"
                    >
                      <i />
                    </button>
                  </div>
                </div>
                <div className="strat-tag">{def.tagline}</div>
                {def.id.includes('momentum-scalp') && (
                  <div className="status-box err" data-testid={`momentum-warn-${tf}`} style={{ marginTop: 8 }}>
                    실측 경고 — 이 계좌의 스프레드로는 백테스트 순손익이 마이너스입니다(1분봉 −179% · 5분봉 −34%).
                    무공백 회전은 회전마다 왕복 스프레드를 치르기 때문입니다. 데모에서 먼저 확인하고, 최근 8건 승률 50% 미만·3연패·
                    손익비 0.85 미만이면 자동으로 다른 기법으로 바꿉니다.
                  </div>
                )}
                <div className="metrics" style={{ marginTop: 6 }}>
                  <div className="metric">
                    <div className="k">최근 승률</div>
                    <div className={`v num ${perf.winRate >= 0.5 ? 'pos' : perf.trades > 0 ? 'neg' : ''}`} data-testid={`strategy-winrate-${tf}`}>
                      {perf.trades > 0 ? `${(perf.winRate * 100).toFixed(0)}%` : '—'}
                    </div>
                  </div>
                  <div className="metric">
                    <div className="k">손익비</div>
                    <div className="v num" data-testid={`strategy-pf-${tf}`}>{perf.trades > 0 ? perf.profitFactor.toFixed(2) : '—'}</div>
                  </div>
                  <div className="metric">
                    <div className="k">최근 거래</div>
                    <div className="v num">{perf.trades}건</div>
                  </div>
                </div>
                <div className="rows" style={{ marginTop: 6 }}>
                  {(Object.keys(SYMBOLS) as SymbolKey[]).map((key) => {
                    const sig = ch.signals[key];
                    const note = ch.waitNotes[key];
                    const holding = live.some((b) => b.symbol === key);
                    const rowNote = holding
                      ? on
                        ? '보유 중'
                        : '보유 중 · 청산만 감시'
                      : !on
                        ? '꺼짐 — 신규 진입 없음'
                        : note ?? '대기';
                    return (
                      <div className="row compact" key={key}>
                        <div className="glyph" style={{ color: SYMBOLS[key].accent }}>{SYMBOLS[key].glyph}</div>
                        <div className="row-main">
                          <b>{SYMBOLS[key].name}</b>
                          <span className="num" data-testid={`note-${tf}-${key}`}>{rowNote}</span>
                        </div>
                        <span className={`chip ${sig === 'long' ? 'long' : sig === 'short' ? 'short' : 'neutral'}`} data-testid={`sig-${tf}-${key}`}>
                          {holding ? `${live.filter((b) => b.symbol === key)[0]?.legs.length ?? 1}단` : sig ? (sig === 'long' ? '매수 자리' : '매도 자리') : '대기'}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {pickerOpen === tf && (
                  <div className="strat-picker" data-testid={`strategy-list-${tf}`} ref={(el) => { pickerRefs.current[tf] = el; }}>
                    {POOLS[tf].map((opt) => {
                      const sc = ch.scores.find((s) => s.id === opt.id);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`strat-option${opt.id === ch.strategy ? ' active' : ''}`}
                          onClick={() => {
                            engine.switchStrategy(tf, opt.id as StrategyId);
                            setPickerOpen(null);
                          }}
                        >
                          <b>{opt.short}</b>
                          <span className="num">
                            {sc ? `승률 ${(sc.winRate * 100).toFixed(0)}% · PF ${sc.profitFactor.toFixed(2)} · ${sc.trades}회` : '점수 계산 중'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {state.channels['1m'].switches.length + state.channels['5m'].switches.length > 0 && (
            <div className="switch-log" data-testid="switch-log">
              <div className="switch-title">최근 자동 교체</div>
              {[...state.channels['1m'].switches, ...state.channels['5m'].switches]
                .sort((a, b) => b.at - a.at)
                .slice(0, 3)
                .map((sw) => (
                  <div className="switch-row" key={`${sw.at}-${sw.tf}-${sw.to}`}>
                    <span className={`chip ${sw.tf === '1m' ? 'long' : 'short'}`}>{tfLabel(sw.tf)}</span>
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
              1분봉 채널과 5분봉 채널은 서로의 방향을 보지 않습니다. 각 분봉의 기법이 진입 자리를 만들면 바로 진입하고,
              가격이 간격만큼 움직일 때마다 다리를 쌓습니다(개수 제한 없음 · 가용 마진 한도). v1.0.8 기본 기법은 실시간 단기 모멘텀
              스캘핑이며, 합산 순수익이 왕복 스프레드를 넘는 짧은 수익권(가동 0.3 ATR · 추적 0.14 ATR)에 닿거나 모멘텀이 반대로 돌아서면
              그 자리에서 전량 청산하고, 청산된 같은 틱에서 다시 현재 모멘텀 방향으로 진입합니다(쿨다운 0초). 최근 8건 승률 50% 미만·3연패·
              손익비 0.85 미만이면 같은 분봉 풀에서 점수가 가장 높은 기법으로 즉시 바꿉니다(교체 후 10분 쿨다운).
            </span>
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <h2>종목</h2>
            <span className="aside">1분봉 · 5분봉 · 실측 스프레드</span>
          </div>
          <div className="rows">
            {(Object.keys(SYMBOLS) as SymbolKey[]).map((key) => {
              const meta = SYMBOLS[key];
              const active = settings.enabled[key];
              const basket = state.baskets.filter((b) => b.symbol === key);
              const lot = engine.baseLots[key];
              const symbol = engine.resolved?.[key]?.symbol ?? settings.symbolMap[key] ?? meta.defaultSymbol;
              const weekend = Boolean(engine.resolved?.[key]?.weekend);
              const quote = state.quotes[key];
              const spread = quote?.spread ?? spreadFor(key, symbol);
              const sig = state.tfSignals[key];
              return (
                <div className="row sym" key={key}>
                  <div className="glyph" style={{ color: meta.accent }}>{meta.glyph}</div>
                  <div className="row-main">
                    <b>{meta.name}</b>
                    <span className="num">
                      {symbol}
                      <span data-testid={`spread-${key}`}> · 스프레드 {spreadText(key, spread)}</span>
                    </span>
                    <span className="num">
                      {lot ? `자동 ${num(lot, 2)}랏` : '랏 계산 대기'}
                      {basket.length > 0 ? ` · ${basket.map((b) => `${b.tf} ${b.legs.length}단`).join(' / ')} · ${signedMoney(basket.reduce((a, b) => a + b.pnl, 0))}` : ' · 포지션 없음'}
                    </span>
                    <div className="sym-chips">
                      <span className={`chip ${sig?.['1m'] === 'long' ? 'long' : sig?.['1m'] === 'short' ? 'short' : 'neutral'}`} data-testid={`signal-${key}`}>
                        1m {sig?.['1m'] ? (sig['1m'] === 'long' ? '매수' : '매도') : '대기'}
                      </span>
                      <span className={`chip ${sig?.['5m'] === 'long' ? 'long' : sig?.['5m'] === 'short' ? 'short' : 'neutral'}`} data-testid={`signal5-${key}`}>
                        5m {sig?.['5m'] ? (sig['5m'] === 'long' ? '매수' : '매도') : '대기'}
                      </span>
                      {weekend && <span className="chip neutral">주말</span>}
                    </div>
                  </div>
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
                {issueKeys.map((k) => SYMBOLS[k].name).join('·')} 시세 조회가 막혀 진입 신호를 계산하지 못했습니다. 잠시 후 자동으로
                다시 시도합니다. ({issueKeys.map((k) => state.feedIssues[k]).filter(Boolean)[0] ?? '—'}) 가격·스프레드 표시는 정상입니다.
              </div>
            );
          })()}
          <div className="inline-note" style={{ marginTop: 4 }}>
            <span>
              실계좌(515860831)에는 XAUUSD·BTCUSD가 없어 골드는 GOLD, 비트코인은 BITCOIN으로 주문합니다. 골드는 주말에 GOLD가
              휴장이라 GOLD365(스프레드 $0.45)로 자동 전환합니다. 스프레드는 실계좌 current-price의 ask−bid를 그대로 읽고, 가상
              데모 체결에도 같은 값을 씁니다.
            </span>
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <h2>진행 중 포지션</h2>
            <span className="aside num">{state.baskets.length}묶음</span>
          </div>

          {state.baskets.length === 0 ? (
            <div className="empty">
              <b>진행 중인 포지션이 없습니다</b>
              <span>
                {autoOn
                  ? '1분봉·5분봉 각각의 기법이 진입 자리를 기다립니다. 어느 한쪽에서 자리가 나오면 그 분봉만 보고 바로 들어갑니다.'
                  : '자동매매를 켜면 1분봉·5분봉이 각자 자기 기법으로 진입하고, 수익이 나면 여러 단을 빠르게 쌓아 합산 수익이 목표에 닿는 즉시 청산합니다.'}
              </span>
            </div>
          ) : (
            state.baskets.map((basket) => {
              const meta = SYMBOLS[basket.symbol];
              const progress = Math.min(100, Math.max(0, basket.progress));
              const remain = Math.max(0, basket.armUsd - basket.pnl);
              return (
                <div className="basket" key={basket.id} data-testid={`basket-${basket.id}`}>
                  <div className="basket-head">
                    <b>{meta.name}</b>
                    <span className={`chip ${basket.tf === '1m' ? 'long' : 'short'}`} data-testid={`basket-tf-${basket.id}`}>{tfLabel(basket.tf)}</span>
                    <span className={`chip ${basket.side}`}>{basket.side === 'long' ? '매수' : '매도'}</span>
                    <span className="chip neutral num">{basket.legs.length}단</span>
                    {basket.armed && <span className="chip neutral" data-testid={`armed-${basket.id}`}>추적 중</span>}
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
                      <div className="k">손절 한도</div>
                      <div className="v num">{basket.slUsd > 0 ? money(basket.slUsd, 0) : '—'}</div>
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
                      이 묶음만 청산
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
            한 종목에 1분봉 묶음과 5분봉 묶음이 동시에 열릴 수 있습니다. 청산은 묶음 단위로 하며, 각 묶음은 그 분봉의 ATR로
            익절·손절·추적 폭을 계산합니다. 다수 포지션 연속 진입은 기본 켜짐이고 개수 상한은 없습니다(가용 마진 한도).
          </span>
        </div>
      </div>
    </>
  );
}
