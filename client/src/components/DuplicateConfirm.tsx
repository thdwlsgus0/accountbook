import { DuplicateEntry } from '../api/client';
import { formatCurrency } from '../utils/format';

interface DuplicateConfirmProps {
  amount: number;
  duplicates: DuplicateEntry[];
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
}

// "같은 날 같은 금액이 이미 있어요" 확인. 같은 날 커피를 두 번 산 것처럼 진짜 두 건일 수도 있어서
// 막지 않고 기존 내역을 보여준 뒤 고르게 한다.
export default function DuplicateConfirm({ amount, duplicates, onConfirm, onCancel, busy }: DuplicateConfirmProps) {
  return (
    <div className="duplicate-confirm" role="alertdialog" aria-label="중복 기록 확인">
      <p className="duplicate-confirm-title">같은 날 {formatCurrency(amount)} 지출이 이미 있어요</p>
      <ul>
        {duplicates.map((d) => (
          <li key={d.id}>
            {d.memo || d.categoryName || '메모 없음'} <span className="muted small">· {d.userName}</span>
          </li>
        ))}
      </ul>
      <div className="duplicate-confirm-actions">
        <button type="button" onClick={onCancel} disabled={busy}>
          취소
        </button>
        <button type="submit" onClick={onConfirm} disabled={busy}>
          그래도 기록
        </button>
      </div>
    </div>
  );
}
