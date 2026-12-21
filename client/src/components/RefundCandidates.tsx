import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../api/client';
import { Transaction } from '../types';
import { formatCurrency, localDateString } from '../utils/format';

interface RefundCandidatesProps {
  householdId: number;
  amount: number;
  // 취소 문자에 적힌 날짜 (못 읽었으면 오늘)
  occurredOn: string | null;
  onRefunded: () => void;
}

// 카드 "승인 취소" 문자를 붙여넣었을 때: 같은 금액의 최근 지출(90일 안, 아직 환불 안 된 것)을 찾아
// 한 번에 "환불로 기록"할 수 있게 한다. 예전엔 "직접 찾아서 지우세요"라고만 안내했다.
export default function RefundCandidates({ householdId, amount, occurredOn, onRefunded }: RefundCandidatesProps) {
  const date = occurredOn ?? localDateString();
  const [candidates, setCandidates] = useState<Transaction[] | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    let stale = false;
    setCandidates(null);
    setError('');
    api
      .get<{ transactions: Transaction[] }>(`/households/${householdId}/transactions/refund-candidates`, {
        params: { amount, date },
      })
      .then((res) => !stale && setCandidates(res.data.transactions))
      .catch((err) => !stale && setError(getErrorMessage(err, '원래 지출을 찾지 못했어요.')));
    return () => {
      stale = true;
    };
  }, [householdId, amount, date]);

  async function refund(t: Transaction) {
    setBusyId(t.id);
    setError('');
    try {
      await api.post(`/households/${householdId}/transactions/${t.id}/refund`, { amount, occurredOn: date });
      setDone(true);
      onRefunded();
    } catch (err) {
      setError(getErrorMessage(err, '환불을 기록하지 못했어요.'));
    } finally {
      setBusyId(null);
    }
  }

  if (done) return <p className="small">환불로 기록했어요. 지출 합계와 정산에서 {formatCurrency(amount)}이 빠져요.</p>;
  if (error) return <p className="error">{error}</p>;
  if (!candidates) return <p className="muted small">원래 지출을 찾는 중…</p>;
  if (candidates.length === 0) {
    return (
      <p className="muted small">
        최근 90일 안에 {formatCurrency(amount)} 지출이 없어요. 아직 기록 안 한 결제의 취소라면 따로 할 일은 없어요.
      </p>
    );
  }

  return (
    <div className="refund-candidates">
      <p className="small">어떤 결제의 취소인가요?</p>
      <ul>
        {candidates.map((t) => (
          <li key={t.id}>
            <span>
              {t.memo || t.categoryName || '메모 없음'}
              <span className="muted small">
                {' '}
                · {t.occurredOn.slice(5).replace('-', '/')} · {t.userName}
              </span>
            </span>
            <button type="button" disabled={busyId !== null} onClick={() => refund(t)}>
              이 결제 환불로 기록
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
