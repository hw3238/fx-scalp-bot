import report from '../data/backtest.json';
import v102 from '../data/backtest-v102.json';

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
    .replace('London/NY 세션 오프닝 돌파 + 분할 추가', '런던·뉴욕 오프닝 돌파')
    .replace('VWAP 이격 회귀 + RSI 필터 스캘핑', 'VWAP 이격 회귀')
    .replace('볼린저+RSI 연타 그리드 (촘촘한 분할 · 전량 일괄 청산)', '볼린저+RSI 연타 그리드')
    .replace('고속 연타 그리드 (모멘텀 피라미딩 + 동적 일괄 청산)', '고속 연타 그리드');

export function Report() {
  const winner = data.ranking[0];
  const gold = data.perSymbol.filter((r) => r.symbol === 'XAUUSD');
  const btc = data.perSymbol.filter((r) => r.symbol === 'BTCUSD');
  const period = `${new Date(data.datasets[0].from).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })} ~ ${new Date(data.datasets[0].to).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}`;

  return (
    <>
      <header className="topbar">
        <div className="brand"><b>전략 리포트</b></div>
        <div className="pill"><i className="dot live" /><span>실데이터 검증</span></div>
      </header>

      <div className="fade-in">
        <div className="card">
          <span className="badge">현재 엔진 · v1.0.2</span>
          <h3 style={{ marginTop: 10 }}>단기 모멘텀 즉시 진입 · 양방향 0.2 ATR 연속 스캘핑</h3>
          <p className="note" style={{ marginBottom: 0 }}>
            포지션이 없으면 볼린저·RSI 극단값을 기다리지 않고 단기 모멘텀(EMA 9/21 · 최신 마감봉 · 직전 봉 대비 · RSI)으로
            방향을 정해 바로 진입합니다. 이후 마지막 진입가에서 0.2 ATR 움직일 때마다 순행 피라미딩·역행 물타기를 가리지 않고
            한 단씩 이어 붙이며, 포지션 개수 상한 없이 가용 증거금이 0.01랏을 살 수 있는 한 계속 쌓습니다.
            고정 목표가 없이 합산 수익이 가동선을 넘으면 최고 수익을 따라 끌고 가다 꺾이는 순간 전량 일괄 청산합니다.
          </p>
        </div>

        <div className="card">
          <div className="winner-head">
            <div>
              <span className="badge">초기 진입 기법 비교 1위 (참고)</span>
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
          <p className="note">
            {period} · 골드·비트코인 5분봉 {data.datasets[0].bars.toLocaleString()}봉 · 총 {winner.cycles}회 매매.
            구간외 검증 승률 {winner.oosWinRate.toFixed(1)}% (손익비 {winner.oosPf.toFixed(2)}), 15분봉 교차검증 승률 {winner.tf15WinRate.toFixed(1)}%.
            이 표는 초기 진입 기법을 공통 고정 익절로 비교한 값입니다. v1.0.2 엔진은 조건을 기다리지 않고 단기 모멘텀 방향으로 즉시 진입하고,
            마지막 진입가에서 0.2 ATR 움직일 때마다 양방향으로 촘촘히 이어 붙인 뒤, 수익이 가동선을 넘으면 최고 수익을 따라 끌고 가다 꺾이는 순간 전량 청산합니다.
            엔진 성과는 아래 ‘v1.0.2 엔진 검증’에 따로 적었습니다.
          </p>
        </div>

        <div className="section-title">기법 비교</div>
        <div className="card">
          {data.ranking.map((r) => (
            <div className={`rank${r.rank === 1 ? ' top' : ''}`} key={r.id}>
              <div className="rank-no num">{r.rank}</div>
              <div className="rank-main">
                <b>{shortName(r.name)}</b>
                <span className="num">
                  승률 {r.winRate.toFixed(1)}% · 손익비 {r.pf.toFixed(2)} · 낙폭 {r.mdd.toFixed(1)}% · {r.cycles}회
                </span>
              </div>
              <div className="rank-val">
                <b className={r.rank === 1 ? 'pos' : ''}>{r.pf.toFixed(2)}</b>
                <span>손익비</span>
              </div>
            </div>
          ))}
        </div>

        <div className="section-title">종목별 성과</div>
        <div className="card">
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
          <p className="note">
            수익률은 $10,000 기준 자본 대비 순손익이며 스프레드·슬리피지를 반영했습니다. 표본이 짧아 수치 자체보다 기법 간 상대 비교로 보는 것이 좋습니다.
          </p>
        </div>

        <div className="section-title">청산 방식 (v1.0.2)</div>
        <div className="card">
          <div className="param-row">
            <div className="param-label">
              <b>수익 추적 가동선</b>
              <span>자본의 0.15% 또는 1ATR 손익의 50% — 이만큼 벌면 끌고 가기 시작</span>
            </div>
            <span className="chip neutral">자동</span>
          </div>
          <div className="param-row">
            <div className="param-label">
              <b>되돌림 청산</b>
              <span>최고 합산 수익 대비 0.3 ATR 만큼 되돌리면 그 자리에서 전량 청산</span>
            </div>
            <span className="chip neutral">자동</span>
          </div>
          <div className="param-row">
            <div className="param-label">
              <b>모멘텀 꺾임</b>
              <span>마지막 두 봉이 반대로 마감하면 수익 구간에서 바로 확정</span>
            </div>
            <span className="chip neutral">자동</span>
          </div>
          <div className="param-row">
            <div className="param-label">
              <b>고정 목표가</b>
              <span>두지 않음 — 잘 터질 때는 최고 수익을 계속 갱신하며 끌고 간다</span>
            </div>
            <span className="chip neutral">없음</span>
          </div>
          <div className="param-row">
            <div className="param-label">
              <b>랏 · 분할 개수</b>
              <span>가용 증거금의 90%까지, 0.2 ATR마다 양방향으로 단수 제한 없이 계속</span>
            </div>
            <span className="chip neutral">자동</span>
          </div>
          <div className="param-row">
            <div className="param-label">
              <b>손절 한도</b>
              <span>1ATR 손익(최소 자본의 1.2%), 자본의 25%를 넘지 않게</span>
            </div>
            <span className="chip neutral">자동</span>
          </div>
          <p className="note">
            수익이 붙으면 목표 금액에서 자르지 않고 최고점을 따라 올라가며 끌고 갑니다. 되돌림이나 모멘텀 꺾임이 나오면
            종목의 모든 포지션을 한 번에 정리합니다. 사용자가 직접 조정할 값은 없습니다.
          </p>
        </div>

        <div className="section-title">v1.0.2 엔진 검증</div>
        <div className="card" data-testid="v102-check">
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
          <p className="note">
            같은 5분봉에서 즉시 진입(단기 모멘텀)·양방향 0.2 ATR 연속 진입·마진 풀활용(자본 대비 최대 증거금 사용률 골드{' '}
            {v102Data.symbols.find((s) => s.symbol === 'XAUUSD')?.maxMarginPct.toFixed(0) ?? '—'}%)·트레일링 청산으로 돌린 결과입니다.
            청산 사유는 트레일링·모멘텀 꺾임·손절이며 고정 목표가는 쓰지 않습니다.
            마진을 끝까지 쓰는 만큼 작은 변동에도 계좌가 크게 흔들립니다(최대 낙폭 참고).
          </p>
        </div>

        <div className="section-title">검증 데이터</div>
        <div className="card tight">
          <div className="note" style={{ marginTop: 0 }}>
            {data.source}
            <br />
            {data.datasets.map((d) => `${d.symbol} ${d.tf} ${d.bars.toLocaleString()}봉`).join(' · ')}
            <br />
            생성 {new Date(data.generatedAt).toLocaleString('ko-KR')}
          </div>
        </div>
      </div>
    </>
  );
}
