import report from '../data/backtest.json';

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
          <div className="winner-head">
            <div>
              <span className="badge">1위 · 채택 전략</span>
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
            밴드 이탈과 RSI 과매수·과매도가 겹칠 때 역방향으로 진입하고, 불리하게 움직이면 자동으로 분할 진입해 평균 단가를 낮춘 뒤 합산 목표 수익에서 한 번에 정리합니다.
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

        <div className="section-title">자동 청산 방식</div>
        <div className="card">
          <div className="param-row">
            <div className="param-label">
              <b>합산 목표 수익</b>
              <span>잔고·분할 수·변동성(ATR)으로 엔진이 자동 계산</span>
            </div>
            <span className="chip neutral">자동</span>
          </div>
          <div className="param-row">
            <div className="param-label">
              <b>분할 개수</b>
              <span>여유 증거금으로 감당 가능한 만큼 자동 조절</span>
            </div>
            <span className="chip neutral">자동</span>
          </div>
          <div className="param-row">
            <div className="param-label">
              <b>손절 한도</b>
              <span>목표의 2.4배, 자본의 2%를 넘지 않게 자동 설정</span>
            </div>
            <span className="chip neutral">자동</span>
          </div>
          <p className="note">
            수익이 쌓여 목표에 닿으면 종목의 모든 포지션을 한 번에 정리합니다. 사용자가 직접 조정할 값은 없습니다.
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
