import { useState } from 'react';
import { api, getErrorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import { SavingsGoal } from '../types';
import { formatCurrency } from '../utils/format';

interface GoalAutoSaveProps {
  goal: SavingsGoal;
  householdId: number;
  onChange: () => void;
}

// 목표일까지 남은 달 수로 "매달 이만큼 모으면 돼요" 금액을 천원 단위로 올려 계산한다. 목표일이 없으면 null.
export function suggestMonthlyAmount(goal: SavingsGoal, today: Date = new Date()): number | null {
  const left = goal.targetAmount - goal.currentAmount;
  if (!goal.targetDate || left <= 0) return null;
  const [y, m] = goal.targetDate.split('-').map(Number);
  const months = (y - today.getFullYear()) * 12 + (m - (today.getMonth() + 1));
  if (months < 1) return null;
  return Math.ceil(left / months / 1000) * 1000;
}

// 목표 자동 적립: 매달 정한 날에 정한 금액을 이 목표에 적립한다 (설정한 사람 이름으로).
export default function GoalAutoSave({ goal, householdId, onChange }: GoalAutoSaveProps) {
  const { showToast } = useToast();
  const suggested = suggestMonthlyAmount(goal);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(goal.autoAmount ?? suggested ?? ''));
  const [day, setDay] = useState(goal.autoDay ?? 25);
  const [includeThisMonth, setIncludeThisMonth] = useState(false);
  const [busy, setBusy] = useState(false);

  const base = `/households/${householdId}/goals/${goal.id}/auto`;
  const done = goal.currentAmount >= goal.targetAmount;
  const passed = day <= new Date().getDate();
  const value = Number(amount);
  const valid = Number.isInteger(value) && value > 0;

  async function save() {
    if (!valid) return;
    setBusy(true);
    try {
      await api.put(base, { amount: value, dayOfMonth: day, includeThisMonth: passed && includeThisMonth });
      setOpen(false);
      showToast(
        passed && !includeThisMonth
          ? `다음 달부터 매달 ${day}일에 ${formatCurrency(value)}씩 적립해요`
          : passed
            ? `이번 달 것을 적립하고, 매달 ${day}일에 ${formatCurrency(value)}씩 적립해요`
            : `이번 달 ${day}일부터 매달 ${formatCurrency(value)}씩 적립해요`
      );
      onChange();
    } catch (err) {
      showToast(getErrorMessage(err, '저장하지 못했어요.'), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    if (!confirm('자동 적립을 끌까요? 지금까지 모은 금액은 그대로예요.')) return;
    setBusy(true);
    try {
      await api.delete(base);
      showToast('자동 적립을 껐어요');
      onChange();
    } catch (err) {
      showToast(getErrorMessage(err, '끄지 못했어요.'), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  if (open) {
    return (
      <div className="goal-auto-form" role="group" aria-label="자동 적립 설정">
        <div className="inline-field">
          매달
          <select value={day} onChange={(e) => setDay(Number(e.target.value))} aria-label="적립일">
            {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
              <option key={d} value={d}>
                {d}일
              </option>
            ))}
          </select>
          에
          <input
            type="number"
            inputMode="numeric"
            min={1}
            step={1000}
            aria-label="매달 적립할 금액"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          원씩
        </div>
        {suggested && (
          <p className="muted small">
            목표일({goal.targetDate})까지 채우려면 매달 약 {formatCurrency(suggested)}이 필요해요.
          </p>
        )}
        {passed && (
          <label className="small">
            <input
              type="checkbox"
              checked={includeThisMonth}
              onChange={(e) => setIncludeThisMonth(e.target.checked)}
            />{' '}
            이번 달 {day}일 것도 지금 적립하기
          </label>
        )}
        <div className="edit-row-actions">
          <button type="submit" disabled={!valid || busy} onClick={save}>
            저장
          </button>
          <button type="button" onClick={() => setOpen(false)}>
            취소
          </button>
        </div>
      </div>
    );
  }

  if (goal.autoAmount && goal.autoDay) {
    return (
      <div className="goal-auto-status">
        <span className="small">
          🔁 매달 {goal.autoDay}일 {formatCurrency(goal.autoAmount)} 자동 적립
          {goal.autoUserName && <span className="muted"> · {goal.autoUserName}</span>}
          {done && <span className="muted"> (목표 달성으로 멈춤)</span>}
        </span>
        <span className="goal-auto-actions">
          <button type="button" disabled={busy} onClick={() => setOpen(true)}>
            바꾸기
          </button>
          <button type="button" disabled={busy} onClick={turnOff}>
            끄기
          </button>
        </span>
      </div>
    );
  }

  if (done) return null;
  return (
    <button type="button" className="goal-auto-toggle" onClick={() => setOpen(true)}>
      🔁 매달 자동 적립 설정
    </button>
  );
}
