import v105 from '../data/backtest-v105.json';
import v108 from '../data/backtest-v108.json';
import { POOLS, STRATEGY_BY_ID, TIMEFRAMES, type PoolScore, type StrategyId, type SwitchRecord, type Timeframe } from '../lib/strategies';
import { timeHM } from '../lib/format';
import { APP_VERSION } from '../lib/types';
import type { ChannelState } from '../lib/useEngine';

const v105Data = v105 as unknown as {
  generatedAt: string;
  pool: { id: string; rank: number; winRate: number; profitFactor: number; trades: number; netPct: number; score: number }[];
};

interface PoolRow extends PoolScore {
  rank: number;
}
interface SymbolRowV106 {
  id: string;
  symbol: string;
  brokerSymbol: string;
  trades: number;
  winRate: number;
  pf: number;
  netPct: number;
  mddPct: number;
  avgHoldMin: number;
  score: number;
  avgLegs?: number;
  maxLegs?: number;
  reasons: Record<string, number>;
}
const v106Data = v108 as unknown as {
  generatedAt: string;
  window: { from: string; to: string };
  datasets: { symbol: string; brokerSymbol: string; spread: number; m1: number; m5: number }[];
  pools: Record<Timeframe, PoolRow[]>;
  liveOnly: Record<Timeframe, { id: string; trades: number; winRate: number; pf: number; netPct: number; mdd: number }[]>;
  perSymbol: Record<Timeframe, SymbolRowV106[]>;
  oos: Record<Timeframe, { id: string; trainTrades: number; trainWinRate: number; trainPf: number; testTrades: number; testWinRate: number; testPf: number; testNetPct: number }[]>;
};

const tfName = (tf: Timeframe) => (tf === '1m' ? '1분봉' : '5분봉');

interface Props {
  channels: Record<Timeframe, ChannelState>;
}

export function Report({ channels }: Props) {
  const period = `${new Date(v106Data.window.from).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })} ~ ${new Date(v106Data.window.to).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}`;

  return (
    <>
      <header className="topbar">
        <div className="brand"><b>전략 리포트</b></div>
        <div className="pill"><i className="dot live" /><span>실데이터 검증</span></div>
      </header>

      <div className="fade-in">
        <div className="card">
          <span className="badge">현재 엔진 · v{APP_VERSION}</span>
          <h3 style={{ marginTop: 10 }}>무공백 연속 회전 · 1분봉·5분봉 독립 진입 · 짧은 수익권 빠른 익절</h3>
          <p className="note" style={{ marginBottom: 0 }}>
            1분봉 채널과 5분봉 채널이 서로의 방향을 보지 않고 각자의 고승률 기법으로 진입합니다. 진입 뒤 가격이 간격만큼
            움직일 때마다 다리를 계속 쌓고(개수 상한 없음 · 가용 마진 한도), 수익은 고정 목표로 자르지 않고 최고 수익 대비 되돌림(추적)이나
            모멘텀 꺾임에서 그 자리에서 전량 청산해 다음 사이클로 넘어갑니다. 채널마다 켜고 끌 수 있고, 끈 분봉은 열린 포지션 청산만
            감시합니다. 최근 8건 승률 50% 아래·3연패·손익비 급락이면 같은 분봉 풀에서 점수가 가장 높은 기법으로 즉시 교체합니다.
          </p>
        </div>

        {TIMEFRAMES.map((tf) => (
          <div key={tf}>
            <div className="section-title">{tfName(tf)} 전용 풀 · 실측 백테스트</div>
            <div className="card" data-testid={`v106-pool-${tf}`}>
              <div className="note" style={{ marginTop: 0 }}>
                {period} · {tf === '1m' ? `1분봉 ${v106Data.datasets[0].m1.toLocaleString()}봉` : `5분봉 ${v106Data.datasets[0].m5.toLocaleString()}봉`} · 4종목 합산 · 왕복 스프레드 차감 · 다수 진입 + 추적 청산
              </div>
              {v106Data.pools[tf].map((r) => {
                const def = STRATEGY_BY_ID[r.id as StrategyId];
                return (
                  <div className={`rank${def.id === channels[tf].strategy ? ' top' : ''}`} key={r.id}>
                    <div className="rank-no num">{r.rank}</div>
                    <div className="rank-main">
                      <b>
                        {def.short}
                        {def.id === channels[tf].strategy ? ' · 실행 중' : ''}
                      </b>
                      <span className="num">
                        승률 {(r.winRate * 100).toFixed(1)}% · 손익비 {r.profitFactor.toFixed(2)} · {r.trades}사이클 · 수익률{' '}
                        {r.netPct >= 0 ? '+' : ''}{r.netPct.toFixed(1)}% · 낙폭 {r.mddPct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="rank-val">
                      <b className="num">{r.score.toFixed(1)}</b>
                      <span>점수</span>
                    </div>
                  </div>
                );
              })}
              <p className="note">
                다리 1개 위험 자본 0.25% · 사이클 손실 상한 1.0% · 체결은 신호 다음 봉 시가 · 비용은 FxPro 실계좌 실측 왕복
                스프레드(골드 $0.34 · 주말 GOLD365 $0.45 · 비트코인 $15.00 · 유로 0.00007) 전액입니다. 변동성(ATR)이 스프레드의
                기준 배수(1분봉 1.2 · 5분봉 2.0)보다 작으면 진입하지 않으며, 고정 익절·빠른 확정선 없이 추적·모멘텀으로만 청산합니다.
              </p>
              <div className="param-row">
                <div className="param-label">
                  <b>골드·비트코인만 (앱 기본 활성)</b>
                  <span>
                    {v106Data.liveOnly[tf]
                      .map((r) => `${STRATEGY_BY_ID[r.id as StrategyId].short} ${r.trades}회 ${(r.winRate * 100).toFixed(0)}% ${r.netPct >= 0 ? '+' : ''}${r.netPct.toFixed(1)}%`)
                      .join(' · ')}
                  </span>
                </div>
              </div>
            </div>

            <div className="card" data-testid={`v106-symbol-${tf}`}>
              <div className="card-title">
                <h2>{tfName(tf)} 종목별</h2>
                <span className="aside">평균 다리 수 · 청산 사유</span>
              </div>
              {v106Data.perSymbol[tf].map((r) => (
                <div className="rank" key={`${r.id}-${r.brokerSymbol}`}>
                  <div className="rank-main">
                    <b>
                      {r.brokerSymbol} <span style={{ color: 'var(--muted)', fontWeight: 500 }}>{STRATEGY_BY_ID[r.id as StrategyId].short}</span>
                    </b>
                    <span className="num">
                      {r.trades}사이클 · 승률 {r.winRate.toFixed(1)}% · 손익비 {r.pf.toFixed(2)} · 평균 {r.avgHoldMin.toFixed(0)}분 · 다리{' '}
                      {r.avgLegs?.toFixed(2) ?? '—'}/{r.maxLegs ?? 0} · 추적 {r.reasons.TRAIL ?? 0} / 손절 {r.reasons.SL ?? 0} / 시간{' '}
                      {r.reasons.TIME ?? 0}
                    </span>
                  </div>
                  <div className="rank-val">
                    <b className={r.netPct >= 0 ? 'pos' : 'neg'}>{r.netPct >= 0 ? '+' : ''}{r.netPct.toFixed(1)}%</b>
                    <span>수익률</span>
                  </div>
                </div>
              ))}
              <p className="note">
                주말 골드(GOLD365)·유로는 변동성이 스프레드에 비해 작습니다. 1분봉은 스프레드가 1분봉 ATR 의 큰 부분을 차지해
                (GOLD365 스프레드 0.45 vs ATR 0.66) 왕복 비용을 넘는 순수익을 만들기 어렵습니다 — 실계좌에서는 1분봉 채널을 꺼 두는 편이
                안전합니다. 표본이 적은 줄의 승률은 참고하지 마세요.
              </p>
            </div>

            <div className="card" data-testid={`v106-oos-${tf}`}>
              <div className="card-title">
                <h2>{tfName(tf)} 구간외(OOS) 검증</h2>
                <span className="aside">앞 70% 학습 / 뒤 30% 검증</span>
              </div>
              {v106Data.oos[tf].map((r) => (
                <div className="rank" key={r.id}>
                  <div className="rank-main">
                    <b>{STRATEGY_BY_ID[r.id as StrategyId].short}</b>
                    <span className="num">
                      학습 {r.trainTrades}회 {r.trainWinRate}% · PF {r.trainPf} → 검증 {r.testTrades}회 {r.testWinRate}% · PF {r.testPf}
                    </span>
                  </div>
                  <div className="rank-val">
                    <b className={r.testNetPct >= 0 ? 'pos' : 'neg'}>{r.testNetPct >= 0 ? '+' : ''}{r.testNetPct}%</b>
                    <span>검증 수익률</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="card" data-testid={`v106-live-${tf}`}>
              <div className="card-title">
                <h2>{tfName(tf)} 실시간 자동 교체</h2>
                <span className="aside">채널 독립</span>
              </div>
              <div className="param-row">
                <div className="param-label">
                  <b>실행 중 · {STRATEGY_BY_ID[channels[tf].strategy].name}</b>
                  <span>{STRATEGY_BY_ID[channels[tf].strategy].tagline}</span>
                </div>
                <span className="chip neutral">{channels[tf].perf.trades}건</span>
              </div>
              <div className="param-row">
                <div className="param-label">
                  <b>최근 실시간 성적</b>
                  <span>
                    승률 {channels[tf].perf.trades > 0 ? `${(channels[tf].perf.winRate * 100).toFixed(0)}%` : '—'} · 손익비{' '}
                    {channels[tf].perf.trades > 0 ? channels[tf].perf.profitFactor.toFixed(2) : '—'} · 순손익{' '}
                    {channels[tf].perf.netPnl >= 0 ? '+' : ''}{channels[tf].perf.netPnl.toFixed(2)} USD · 연속 손실 {channels[tf].perf.streak}
                  </span>
                </div>
              </div>
              <div className="param-row">
                <div className="param-label">
                  <b>교체 조건</b>
                  <span>최근 8건 승률 50% 미만 · 3연패 · 손익비 0.85 미만 → 같은 {tfName(tf)} 풀에서 즉시 교체 (10분 쿨다운, 점수 차 3점)</span>
                </div>
                <span className="chip neutral">자동</span>
              </div>
              {channels[tf].scores.length > 0 && (
                <div className="param-row">
                  <div className="param-label">
                    <b>지금 캔들 기준 점수</b>
                    <span>{channels[tf].scores.map((s) => `${STRATEGY_BY_ID[s.id].short} ${s.score.toFixed(1)}`).join(' · ')}</span>
                  </div>
                </div>
              )}
              {channels[tf].switches.length === 0 ? (
                <p className="note">아직 자동 교체가 없었습니다. 승률이 기준 아래로 떨어지면 이 자리에 이전 기법 → 새 기법, 사유가 기록됩니다.</p>
              ) : (
                channels[tf].switches.slice(0, 5).map((sw: SwitchRecord) => (
                  <div className="rank" key={`${sw.at}-${sw.to}`}>
                    <div className="rank-main">
                      <b>
                        {STRATEGY_BY_ID[sw.from].short} → {STRATEGY_BY_ID[sw.to].short}
                        {sw.mode === 'manual' ? ' (수동)' : ''}
                      </b>
                      <span className="num">
                        {sw.reason} · 교체 전 승률 {sw.fromWinRate}%({sw.fromTrades}건) → 새 기법 백테스트 승률 {sw.challengerWinRate}% · 점수 {sw.challengerScore}
                      </span>
                    </div>
                    <div className="rank-val">
                      <b className="num">{timeHM(sw.at)}</b>
                      <span>교체 시각</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ))}

        <details className="card">
          <summary className="summary">이전 버전 검증 기록 (v1.0.5 멀티타임프레임)</summary>
          <div className="section-title" style={{ marginTop: 14 }}>v1.0.5 — 5분봉 방향 + 1분봉 트리거 결합</div>
          {v105Data.pool.map((r) => (
            <div className="rank" key={r.id}>
              <div className="rank-main">
                <b>{STRATEGY_BY_ID[r.id as StrategyId]?.short ?? r.id}</b>
                <span className="num">
                  승률 {(r.winRate * 100).toFixed(1)}% · 손익비 {r.profitFactor.toFixed(2)} · {r.trades}회 · {r.netPct >= 0 ? '+' : ''}{r.netPct.toFixed(1)}%
                </span>
              </div>
              <div className="rank-val">
                <b className="num">{r.score.toFixed(1)}</b>
                <span>점수</span>
              </div>
            </div>
          ))}
          <p className="note">
            v1.0.8은 청산 직후 `return`·3.5초 진입 잠금·쿨다운을 없애 포지션이 닫히면 같은 틱에서 바로 다음 신호로 다시 들어갑니다.
            실시간 단기 모멘텀 스캘프를 기법 목록 1번에 탑재했지만, 실측에서 스프레드 비용을 넘지 못해(1분봉 −179% · 5분봉 −34%)
            기본값은 실측 플러스인 VWAP 회귀(5분봉 +8.3% · 손익비 1.53)로 두었습니다.
          </p>
        </details>

        <div className="section-title">이번 백테스트 데이터</div>
        <div className="card tight">
          <div className="note" style={{ marginTop: 0 }}>
            FxPro-MT5(515860831) 실계좌 1분봉·5분봉 (MetaApi 시세 전용 호스트)
            <br />
            {v106Data.datasets.map((d) => `${d.brokerSymbol} 1m ${d.m1.toLocaleString()}봉 · 5m ${d.m5.toLocaleString()}봉`).join(' · ')}
            <br />
            1분봉 {POOLS['1m'].length}종 · 5분봉 {POOLS['5m'].length}종 · 생성 {new Date(v106Data.generatedAt).toLocaleString('ko-KR')}
          </div>
        </div>
      </div>
    </>
  );
}
