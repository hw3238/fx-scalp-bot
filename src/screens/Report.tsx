import report from '../data/backtest.json';
import v102 from '../data/backtest-v102.json';
import v103 from '../data/backtest-v103.json';
import v105 from '../data/backtest-v105.json';
import { STRATEGIES, STRATEGY_BY_ID, type PoolScore, type StrategyId, type SwitchRecord } from '../lib/strategies';
import { timeHM } from '../lib/format';

interface SymbolEngine {
  symbol: string;
  bars: number;
  cycles: number;
  winRate: number;
  returnPct: number;
  mddPct: number;
  profitFactor: number;
  avgHoldMin: number;
  avgLegs: number;
  maxLegs?: number;
  maxMarginPct: number;
  reasons: Record<string, number>;
}

const v102Data = v102 as unknown as {
  generatedAt: string;
  total: { netUsd: number; returnPct: number; cycles: number };
  symbols: SymbolEngine[];
};

interface SpreadEngine extends SymbolEngine {
  brokerSymbol: string;
  spread: { roundTrip: number; perSide: number; source: string };
  netUsd: number;
  prevCost: { returnPct: number; cycles: number; profitFactor: number };
  zero: { returnPct: number; cycles: number; profitFactor: number };
}

const v103Data = v103 as unknown as {
  generatedAt: string;
  total: { real: { netUsd: number; returnPct: number }; prevCost: { netUsd: number; returnPct: number }; zero: { netUsd: number; returnPct: number } };
  symbols: SpreadEngine[];
  sensitivity: { symbol: string; addAtr: number; returnPct: number; cycles: number; profitFactor: number; mddPct: number }[];
};

const v105Data = v105 as unknown as {
  generatedAt: string;
  window: { from: string; to: string };
  datasets: { symbol: string; brokerSymbol: string; spread: number; m1: number; m5: number }[];
  pool: (PoolScore & { rank: number })[];
  perSymbol: {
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
    reasons: Record<string, number>;
  }[];
  oos: { id: string; trainTrades: number; trainWinRate: number; trainPf: number; testTrades: number; testWinRate: number; testPf: number; testNetPct: number }[];
};

const symbolName = (s: string) => (s === 'XAUUSD' ? '골드' : s === 'BTCUSD' ? '비트코인' : s === 'EURUSD' ? '유로' : s);

interface Dataset { symbol: string; tf: string; bars: number; from: string; to: string }
interface RankRow {
  rank: number; id: string; name: string; winRate: number; pf: number; mdd: number;
  cycles: number; hold: number; oosWinRate: number; oosPf: number;
  tf15WinRate: number; tf15Pf: number; score: number;
}
interface SymbolRow { id: string; strategy: string; symbol: string; cycles: number; winRate: number; holdMin: number; ret: number; mdd: number; pf: number }

const data = report as unknown as {
  generatedAt: string;
  source: string;
  datasets: Dataset[];
  winner: { strategyId: string; name: string; reason: string };
  ranking: RankRow[];
  perSymbol: SymbolRow[];
};

const shortName = (name: string) =>
  name
    .replace('볼린저밴드 + RSI 역추세 다중 분할 (DCA + 바스켓 익절)', '볼린저 + RSI 역추세 분할')
    .replace('EMA 9/21 + VWAP/RSI 모멘텀 스캘핑', 'EMA 9/21 + VWAP 모멘텀')
    .replace('슈퍼트렌드 + 스토캐스틱 RSI 분할 스캘핑', '슈퍼트렌드 + 스토캐스틱 RSI')
    .replace('ATR 채널 이탈 + 2~4단 분할 물타기 (Basket TP)', 'ATR 채널 이탈 분할')
    .replace('VWAP 이격 회귀 + RSI 필터 스캘핑', 'VWAP 이격 회귀')
    .replace('볼린저+RSI 연타 그리드 (촘촘한 분할 · 전량 일괄 청산)', '볼린저+RSI 연타 그리드')
    .replace('고속 연타 그리드 (모멘텀 피라미딩 + 동적 일괄 청산)', '고속 연타 그리드');

interface Props {
  strategy: StrategyId;
  strategyPerf: { trades: number; wins: number; winRate: number; profitFactor: number; streak: number; netPnl: number };
  switches: SwitchRecord[];
  scores: PoolScore[];
}

export function Report({ strategy, strategyPerf, switches, scores }: Props) {
  const winner = data.ranking[0];
  const gold = data.perSymbol.filter((r) => r.symbol === 'XAUUSD');
  const btc = data.perSymbol.filter((r) => r.symbol === 'BTCUSD');
  const period = `${new Date(data.datasets[0].from).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })} ~ ${new Date(data.datasets[0].to).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}`;
  const active = STRATEGY_BY_ID[strategy];
  const v105Period = `${new Date(v105Data.window.from).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })} ~ ${new Date(v105Data.window.to).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}`;

  return (
    <>
      <header className="topbar">
        <div className="brand"><b>전략 리포트</b></div>
        <div className="pill"><i className="dot live" /><span>실데이터 검증</span></div>
      </header>

      <div className="fade-in">
        <div className="card">
          <span className="badge">현재 엔진 · v1.0.5</span>
          <h3 style={{ marginTop: 10 }}>1분봉 + 5분봉 멀티타임프레임 · 고승률 기법 자동 교체</h3>
          <p className="note" style={{ marginBottom: 0 }}>
            5분봉으로 큰 방향과 변동성을 읽고, 1분봉 트리거로 진입·청산 타점을 잡습니다. 기법마다 익절(3.2 ATR)·
            손절(1.8 ATR)·본전·추적 손절이 따로 있고, 한 종목에 포지션은 하나입니다. 실행 중인 기법의 최근 8건 승률이
            50% 아래로 떨어지거나 3연패·손익비 급락이면, 지금 캔들로 다시 돌린 점수가 가장 높은 기법으로 즉시 바꿉니다.
          </p>
        </div>

        <div className="section-title">매매기법 풀 · 실측 백테스트</div>
        <div className="card" data-testid="v105-pool">
          <div className="note" style={{ marginTop: 0 }}>
            {v105Period} · 1분봉 {v105Data.datasets[0].m1.toLocaleString()}봉 · 4종목 합산 · 왕복 스프레드 차감
          </div>
          {v105Data.pool.map((r) => {
            const def = STRATEGY_BY_ID[r.id as StrategyId];
            return (
              <div className={`rank${def.id === strategy ? ' top' : ''}`} key={r.id}>
                <div className="rank-no num">{r.rank}</div>
                <div className="rank-main">
                  <b>
                    {def.short}
                    {def.id === strategy ? ' · 실행 중' : ''}
                  </b>
                  <span className="num">
                    승률 {(r.winRate * 100).toFixed(1)}% · 손익비 {r.profitFactor.toFixed(2)} · {r.trades}회 · 수익률{' '}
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
            거래당 자본 1% 위험 고정 · 체결은 신호 다음 1분봉 시가 · 비용은 FxPro 실계좌 실측 왕복 스프레드
            (골드 $0.34 · 주말 GOLD365 $0.45 · 비트코인 $15.00 · 유로 0.00007) 전액입니다.
            변동성(ATR)이 스프레드의 4~5배보다 작으면 진입하지 않습니다 — 그런 구간은 비용이 먼저 이깁니다.
          </p>
        </div>

        <div className="section-title">종목별 · 기법별</div>
        <div className="card">
          {v105Data.perSymbol.map((r) => (
            <div className="rank" key={`${r.id}-${r.brokerSymbol}`}>
              <div className="rank-main">
                <b>
                  {r.brokerSymbol} <span style={{ color: 'var(--muted)', fontWeight: 500 }}>{STRATEGY_BY_ID[r.id as StrategyId].short}</span>
                </b>
                <span className="num">
                  {r.trades}회 · 승률 {r.winRate.toFixed(1)}% · 손익비 {r.pf.toFixed(2)} · 평균 {r.avgHoldMin.toFixed(0)}분 ·
                  익절 {r.reasons.TP ?? 0} / 추적 {r.reasons.TRAIL ?? 0} / 손절 {r.reasons.SL ?? 0}
                </span>
              </div>
              <div className="rank-val">
                <b className={r.netPct >= 0 ? 'pos' : 'neg'}>{r.netPct >= 0 ? '+' : ''}{r.netPct.toFixed(1)}%</b>
                <span>수익률</span>
              </div>
            </div>
          ))}
          <p className="note">
            주말 골드(GOLD365)·유로는 1분봉 변동성이 스프레드 대비 1~2배뿐이라 진입이 대부분 걸러졌습니다.
            표본이 적은 줄의 승률은 참고하지 마세요. 골드(GOLD)·비트코인(BITCOIN)이 이 기법들의 주 무대입니다.
          </p>
        </div>

        <div className="section-title">구간외(OOS) 검증</div>
        <div className="card" data-testid="v105-oos">
          {v105Data.oos.map((r) => (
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
          <p className="note">앞 70% 구간으로 파라미터를 고르고 뒤 30% 구간으로 검증했습니다. 검증 승률이 학습과 크게 벌어지지 않는 조합만 남겼습니다.</p>
        </div>

        <div className="section-title">실시간 자동 교체</div>
        <div className="card" data-testid="v105-live">
          <div className="param-row">
            <div className="param-label">
              <b>실행 중 · {active.name}</b>
              <span>{active.tagline}</span>
            </div>
            <span className="chip neutral">{strategyPerf.trades}건</span>
          </div>
          <div className="param-row">
            <div className="param-label">
              <b>최근 실시간 성적</b>
              <span>
                승률 {strategyPerf.trades > 0 ? `${(strategyPerf.winRate * 100).toFixed(0)}%` : '—'} · 손익비{' '}
                {strategyPerf.trades > 0 ? strategyPerf.profitFactor.toFixed(2) : '—'} · 순손익{' '}
                {strategyPerf.netPnl >= 0 ? '+' : ''}{strategyPerf.netPnl.toFixed(2)} USD · 연속 손실 {strategyPerf.streak}
              </span>
            </div>
          </div>
          <div className="param-row">
            <div className="param-label">
              <b>교체 조건</b>
              <span>최근 8건 승률 50% 미만 · 3연패 · 손익비 0.85 미만 중 하나 → 즉시 교체 (10분 쿨다운, 점수 차 3점 이상)</span>
            </div>
            <span className="chip neutral">자동</span>
          </div>
          {scores.length > 0 && (
            <div className="param-row">
              <div className="param-label">
                <b>지금 캔들 기준 점수</b>
                <span>{scores.map((s) => `${STRATEGY_BY_ID[s.id].short} ${s.score.toFixed(1)}`).join(' · ')}</span>
              </div>
            </div>
          )}
          {switches.length === 0 ? (
            <p className="note">아직 자동 교체가 없었습니다. 승률이 기준 아래로 떨어지면 이 자리에 이전 기법 → 새 기법, 사유, 새 기법 승률이 기록됩니다.</p>
          ) : (
            switches.slice(0, 6).map((sw) => (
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

        <details className="card">
          <summary className="summary">이전 버전 검증 기록 (v1.0.1 ~ v1.0.4)</summary>
          <div className="section-title" style={{ marginTop: 14 }}>v1.0.3 실계좌 실측 스프레드 검증</div>
          <div data-testid="v103-check">
            {v103Data.symbols.map((r) => (
              <div className="rank" key={r.symbol}>
                <div className="rank-main">
                  <b>{symbolName(r.symbol)} <span style={{ color: 'var(--muted)', fontWeight: 500 }}>{r.brokerSymbol}</span></b>
                  <span className="num">
                    스프레드 {r.symbol === 'EURUSD' ? r.spread.roundTrip.toFixed(5) : `$${r.spread.roundTrip.toFixed(2)}`} · {r.cycles}회 · 승률 {r.winRate.toFixed(1)}% · 손익비 {r.profitFactor.toFixed(2)} · 평균 {r.avgLegs}단
                  </span>
                </div>
                <div className="rank-val">
                  <b className={r.returnPct >= 0 ? 'pos' : 'neg'}>{r.returnPct >= 0 ? '+' : ''}{r.returnPct.toFixed(1)}%</b>
                  <span>최대 낙폭 {r.mddPct.toFixed(1)}%</span>
                </div>
              </div>
            ))}
            <div className="param-row">
              <div className="param-label">
                <b>비용 시나리오</b>
                <span>
                  {v103Data.symbols.map((r) => `${symbolName(r.symbol)} 실측 ${r.returnPct}% · 이전 가정 ${r.prevCost.returnPct}% · 비용 0 ${r.zero.returnPct}%`).join(' ／ ')}
                </span>
              </div>
            </div>
            <p className="note">
              0.2 ATR 무제한 연속 진입(v1.0.2~v1.0.4)이 실측 스프레드에서 왜 손실이었는지 보여 주는 기록입니다.
              0.2 ATR 간격이 골드 약 $0.30으로 왕복 스프레드 $0.34보다 좁아 매 왕복마다 비용을 먼저 물었습니다.
              v1.0.5는 연속 진입을 기본으로 끄고 기법별 1회 진입·고정 손절로 바꿨습니다.
            </p>
          </div>

          <div className="section-title">v1.0.2 검증 (이전 비용 가정)</div>
          <div data-testid="v102-check">
            {v102Data.symbols.map((r) => (
              <div className="rank" key={r.symbol}>
                <div className="rank-main">
                  <b>{r.symbol === 'XAUUSD' ? '골드' : r.symbol === 'BTCUSD' ? '비트코인' : r.symbol}</b>
                  <span className="num">
                    {r.cycles}회 · 승률 {r.winRate.toFixed(1)}% · 손익비 {r.profitFactor.toFixed(2)} · 평균 {r.avgHoldMin}분 · 평균 {r.avgLegs}단
                    {r.maxLegs ? ` · 최다 ${r.maxLegs}단` : ''}
                  </span>
                </div>
                <div className="rank-val">
                  <b className={r.returnPct >= 0 ? 'pos' : 'neg'}>{r.returnPct >= 0 ? '+' : ''}{r.returnPct.toFixed(1)}%</b>
                  <span>최대 낙폭 {r.mddPct.toFixed(1)}%</span>
                </div>
              </div>
            ))}
          </div>

          <div className="section-title">초기 진입 기법 비교 (참고)</div>
          <div className="winner-head">
            <div>
              <span className="badge">1위</span>
              <h3 style={{ marginTop: 10 }}>{shortName(winner.name)}</h3>
            </div>
          </div>
          <div className="winner-stats">
            <div>
              <div className="v num pos">{winner.winRate.toFixed(1)}%</div>
              <div className="k">승률</div>
            </div>
            <div>
              <div className="v num">{winner.pf.toFixed(2)}</div>
              <div className="k">손익비</div>
            </div>
            <div>
              <div className="v num">{winner.mdd.toFixed(1)}%</div>
              <div className="k">최대 낙폭</div>
            </div>
          </div>
          <p className="note">{period} · 골드·비트코인 5분봉 {data.datasets[0].bars.toLocaleString()}봉 · 총 {winner.cycles}회 매매.</p>
          <div className="section-title">종목별 성과 (v1.0.2 이전)</div>
          {gold.map((g) => {
            const b = btc.find((x) => x.id === g.id);
            return (
              <div className="rank" key={g.id}>
                <div className="rank-main">
                  <b>{shortName(g.strategy)}</b>
                  <span className="num">
                    골드 {g.winRate.toFixed(1)}% · {g.pf.toFixed(2)} ／ 비트코인 {b ? `${b.winRate.toFixed(1)}% · ${b.pf.toFixed(2)}` : '—'}
                  </span>
                </div>
                <div className="rank-val">
                  <b className="num">{g.ret >= 0 ? '+' : ''}{g.ret.toFixed(1)}%</b>
                  <span>골드 수익률</span>
                </div>
              </div>
            );
          })}
          <p className="note">{data.source}</p>
        </details>

        <div className="section-title">이번 백테스트 데이터</div>
        <div className="card tight">
          <div className="note" style={{ marginTop: 0 }}>
            FxPro-MT5(515860831) 실계좌 1분봉·5분봉 (MetaApi 시세 전용 호스트)
            <br />
            {v105Data.datasets.map((d) => `${d.brokerSymbol} 1m ${d.m1.toLocaleString()}봉`).join(' · ')}
            <br />
            기법 {STRATEGIES.length}종 · 생성 {new Date(v105Data.generatedAt).toLocaleString('ko-KR')}
          </div>
        </div>
      </div>
    </>
  );
}
