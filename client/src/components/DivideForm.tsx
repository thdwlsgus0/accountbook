import { useState } from 'react';
import { api, getErrorMessage } from '../api/client';
import { Category, Transaction } from '../types';
import { formatCurrency } from '../utils/format';

interface DivideFormProps {
  householdId: number;
  transaction: Transaction;
  // 지출 카테고리만
  categories: Category[];
  onDone: (parts: number) => void;
  onCancel: () => void;
}

interface Part {
  categoryId: string;
  amount: string;
}

const MAX_PARTS = 10;

// 한 결제를 여러 카테고리로 나누기. 둘째 조각부터 금액을 적으면 첫 조각은 "남은 금액"이 자동으로 들어가서
// 합계가 항상 원래 금액과 맞는다. 예: 마트 50,000원 → 생활용품 20,000원을 적으면 식비 30,000원.
export default function DivideForm({ householdId, transaction, categories, onDone, onCancel }: DivideFormProps) {
  const [first, setFirst] = useState(transaction.categoryId ? String(transaction.categoryId) : '');
  const [rest, setRest] = useState<Part[]>([{ categoryId: '', amount: '' }]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const restTotal = rest.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const remainder = transaction.amount - restTotal;
  const allFilled = rest.every((p) => Number.isInteger(Number(p.amount)) && Number(p.amount) > 0);
  const valid = allFilled && remainder > 0;

  function update(i: number, patch: Partial<Part>) {
    setRest(rest.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  }

  async function submit() {
    if (!valid) return;
    setSaving(true);
    setError('');
    const parts = [
      { categoryId: first || null, amount: remainder },
      ...rest.map((p) => ({ categoryId: p.categoryId || null, amount: Number(p.amount) })),
    ];
    try {
      await api.post(`/households/${householdId}/transactions/${transaction.id}/divide`, { parts });
      onDone(parts.length);
    } catch (err) {
      setError(getErrorMessage(err, '나누지 못했어요.'));
      setSaving(false);
    }
  }

  const categorySelect = (value: string, onChange: (v: string) => void, label: string) => (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">미분류</option>
      {categories.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  );

  return (
    <div className="divide-form" role="group" aria-label="카테고리 나누기">
      <p className="divide-form-title">
        {formatCurrency(transaction.amount)}을 여러 카테고리로 나누기
        <span className="muted small"> · 날짜·낸 사람·분담 방식은 그대로예요</span>
      </p>

      <div className="divide-row">
        {categorySelect(first, setFirst, '조각 1 카테고리')}
        <span className={`divide-remainder ${remainder > 0 ? '' : 'over'}`} aria-label="조각 1 금액">
          {formatCurrency(remainder)}
        </span>
        <span className="muted small">남은 금액</span>
      </div>

      {rest.map((p, i) => (
        <div key={i} className="divide-row">
          {categorySelect(p.categoryId, (v) => update(i, { categoryId: v }), `조각 ${i + 2} 카테고리`)}
          <input
            type="number"
            inputMode="numeric"
            min={1}
            placeholder="금액"
            aria-label={`조각 ${i + 2} 금액`}
            value={p.amount}
            onChange={(e) => update(i, { amount: e.target.value })}
          />
          {rest.length > 1 && (
            <button
              type="button"
              aria-label={`조각 ${i + 2} 빼기`}
              onClick={() => setRest(rest.filter((_, j) => j !== i))}
            >
              ✕
            </button>
          )}
        </div>
      ))}

      {rest.length + 1 < MAX_PARTS && (
        <button type="button" className="divide-add" onClick={() => setRest([...rest, { categoryId: '', amount: '' }])}>
          + 조각 추가
        </button>
      )}

      {remainder <= 0 && allFilled && <p className="error">나눈 금액이 원래 금액보다 많아요.</p>}
      {error && <p className="error">{error}</p>}

      <div className="edit-row-actions">
        <button type="submit" disabled={!valid || saving} onClick={submit}>
          {rest.length + 1}개로 나누기
        </button>
        <button type="button" onClick={onCancel}>
          취소
        </button>
      </div>
    </div>
  );
}
