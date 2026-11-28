import type { AppSettings } from '../lib/types';

interface Props {
  open: boolean;
  settings: AppSettings;
  onClose: () => void;
  onSelectLive: (accountId: string) => void;
  onSelectVirtual: () => void;
  onManage: () => void;
}

export function AccountSheet({ open, settings, onClose, onSelectLive, onSelectVirtual, onManage }: Props) {
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose} role="presentation">
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="계좌 선택" data-testid="account-sheet">
        <div className="sheet-handle" />
        <h3 className="sheet-title">계좌 선택</h3>

        {settings.accounts.map((a) => {
          const active = settings.mode === 'live' && settings.activeAccountId === a.id;
          return (
            <button
              key={a.id}
              className={`account-row${active ? ' active' : ''}`}
              type="button"
              onClick={() => onSelectLive(a.id)}
              data-testid={`account-${a.kind}`}
            >
              <div className="account-main">
                <b>{a.alias}</b>
                <span className="num">{a.login ? `${a.login} · ` : ''}{a.id.slice(0, 8)}…</span>
              </div>
              <span className="chip neutral">{a.kind === 'demo' ? 'MT5 데모' : '실계좌'}</span>
              <span className={`check${active ? ' on' : ''}`} aria-hidden>{active ? '✓' : ''}</span>
            </button>
          );
        })}

        <button
          className={`account-row${settings.mode === 'virtual' ? ' active' : ''}`}
          type="button"
          onClick={onSelectVirtual}
          data-testid="account-virtual"
        >
          <div className="account-main">
            <b>가상 데모</b>
            <span>내장 모의 계좌 · $10,000</span>
          </div>
          <span className="chip neutral">서버 불필요</span>
          <span className={`check${settings.mode === 'virtual' ? ' on' : ''}`} aria-hidden>{settings.mode === 'virtual' ? '✓' : ''}</span>
        </button>

        <button className="ghost-btn" type="button" onClick={onManage}>계좌 추가 · 관리</button>
      </div>
    </div>
  );
}
