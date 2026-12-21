import { useState } from 'react';
import { api, getErrorMessage } from '../api/client';
import { Transaction } from '../types';
import { formatCurrency, localDateString } from '../utils/format';

interface RefundFormProps {
  householdId: number;
  transaction: Transaction;
  onDone: (amount: number) => void;
  onCancel: () => void;
}

// 지출의 환불·취소 기록. 기본은 남은 금액 전액이고, 부분 환불이면 금액을 고친다.
// 환불은 원래 지출과 연결된 "음수 지출"로 저장돼서 카테고리 합계·예산·정산에서 자동으로 빠진다.
export default function RefundForm({ householdId, transaction, onDone, onCancel }: RefundFormProps) {
  const left = transaction.amount - (transaction.refundedAmount ?? 0);
  const [amount, setAmount] = useState(String(left));
  const [occurredOn, setOccurredOn] = useState(localDateString());
  const [memo, setMemo] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const value = Number(amount);
  const valid = Number.isInteger(value) && value > 0 && value <= left && !!occurredOn;

  async function submit() {
    if (!valid) return;
    setSaving(true);
    setError('');
    try {
      await api.post(`/households/${householdId}/transactions/${transaction.id}/refund`, {
        amount: value,
        occurredOn,
        memo: memo.trim() || null,
      });
      onDone(value);
    } catch (err) {
      setError(getErrorMessage(err, '환불을 기록하지 못했어요.'));
      setSaving(false);
    }
  }

  return (
    <div className="refund-form" role="group" aria-label="환불 기록">
      <p className="refund-form-title">
        환불·취소 기록
        <span className="muted small">
          {' '}
          · {transaction.memo || transaction.categoryName || '지출'} {formatCurrency(transaction.amount)}
          {(transaction.refundedAmount ?? 0) > 0 && ` (이미 ${formatCurrency(transaction.refundedAmount!)} 환불)`}
        </span>
      </p>
      <div className="form-row">
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={left}
          aria-label="환불 금액"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <input type="date" aria-label="환불 날짜" value={occurredOn} onChange={(e) => setOccurredOn(e.target.value)} />
      </div>
      <input
        type="text"
        placeholder="메모 (선택) 예: 사이즈 교환 차액"
        aria-label="환불 메모"
        maxLength={200}
        value={memo}
        onChange={(e) => setMemo(e.target.value)}
      />
      {value > left && <p className="error">최대 {formatCurrency(left)}까지 환불할 수 있어요.</p>}
      <p className="muted small">카테고리·분담 방식은 원래 지출 그대로예요. 지출 합계와 정산에서 이만큼 빠져요.</p>
      {error && <p className="error">{error}</p>}
      <div className="edit-row-actions">
        <button type="submit" disabled={!valid || saving} onClick={submit}>
          {value === left ? '전액 환불 기록' : '부분 환불 기록'}
        </button>
        <button type="button" onClick={onCancel}>
          취소
        </button>
      </div>
    </div>
  );
}
