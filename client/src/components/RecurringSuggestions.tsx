import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import { Category, RecurringSuggestion } from '../types';
import { formatCurrency, localDateString } from '../utils/format';

interface RecurringSuggestionsProps {
  householdId: number;
  categories: Category[];
  // 등록하면 고정비 목록(과 이번 달 자동 기록)이 바뀌니 화면에 다시 불러오라고 알린다
  onAccepted: () => void;
}

// 고정비 자동 감지: 매달 같은 날·비슷한 금액으로 기록되는 지출을 "고정비로 등록할까요?"로 권한다.
// 등록하면 다음부터 자동 기록과 결제일 D-1 알림이 따라오고, "아니에요"는 가계부 전체에 기억해 다시 묻지 않는다.
// 월급처럼 매달 들어오는 수입도 "고정 수입"으로 같이 권한다 (자동 기록만, 하루 전 알림은 지출에만).
export default function RecurringSuggestions({ householdId, categories, onAccepted }: RecurringSuggestionsProps) {
  const { showToast } = useToast();
  const [suggestions, setSuggestions] = useState<RecurringSuggestion[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api.get<{ suggestions: RecurringSuggestion[] }>(`/households/${householdId}/recurring/suggestions`);
    setSuggestions(res.data.suggestions);
  }, [householdId]);

  useEffect(() => {
    // 있으면 좋은 기능이라, 불러오지 못해도 화면은 그대로 둔다.
    load().catch(() => setSuggestions([]));
  }, [load]);

  // 카테고리로 묶인 수입은 메모가 없어서 카테고리 이름으로 부른다.
  const nameOf = (s: RecurringSuggestion) =>
    s.memo || categories.find((c) => c.id === s.categoryId)?.name || (s.type === 'income' ? '수입' : '지출');

  async function accept(s: RecurringSuggestion) {
    setBusyKey(s.key);
    const today = new Date();
    const name = nameOf(s);
    const kind = s.type === 'income' ? '고정 수입' : '고정비';
    try {
      await api.post(`/households/${householdId}/recurring`, {
        type: s.type,
        amount: s.amount,
        categoryId: s.categoryId,
        memo: s.memo || null,
        dayOfMonth: s.dayOfMonth,
        splitType: s.splitType,
        payerSharePercent: s.payerSharePercent,
        // 이번 달 것을 이미 기록했으면 이번 달 자동 기록은 건너뛴다 (중복 방지)
        skipMonth: s.recordedThisMonth ? localDateString(today).slice(0, 7) : undefined,
      });
      setSuggestions((prev) => prev.filter((x) => x.key !== s.key));
      showToast(
        s.recordedThisMonth
          ? `${name}을(를) ${kind}(으)로 등록했어요. 다음 달부터 매월 ${s.dayOfMonth}일에 자동으로 기록돼요`
          : s.dayOfMonth <= today.getDate()
            ? `${name}을(를) ${kind}(으)로 등록하고, 이번 달 것도 기록했어요`
            : `${name}을(를) ${kind}(으)로 등록했어요. 이번 달 ${s.dayOfMonth}일부터 자동으로 기록돼요`
      );
      onAccepted();
    } catch (err) {
      showToast(getErrorMessage(err, '등록하지 못했어요.'), { tone: 'error' });
    } finally {
      setBusyKey(null);
    }
  }

  async function dismiss(s: RecurringSuggestion) {
    setBusyKey(s.key);
    try {
      await api.post(`/households/${householdId}/recurring/suggestions/dismiss`, { key: s.key });
      setSuggestions((prev) => prev.filter((x) => x.key !== s.key));
    } catch (err) {
      showToast(getErrorMessage(err, '처리하지 못했어요.'), { tone: 'error' });
    } finally {
      setBusyKey(null);
    }
  }

  if (suggestions.length === 0) return null;

  const hasExpense = suggestions.some((s) => s.type === 'expense');
  const hasIncome = suggestions.some((s) => s.type === 'income');
  const title = hasExpense && hasIncome ? '고정비·고정 수입으로' : hasIncome ? '고정 수입으로' : '고정비로';

  return (
    <section className="card recurring-suggestions">
      <h3>💡 {title} 등록할까요?</h3>
      <p className="muted small">
        매달 같은 날 비슷한 금액으로 기록된 {hasExpense && hasIncome ? '지출·수입' : hasIncome ? '수입' : '지출'}이에요.
        등록하면 매달 자동으로 기록돼요{hasExpense ? ' (지출은 결제일 하루 전에 알려드려요)' : ''}.
      </p>
      <ul className="recurring-suggestion-list">
        {suggestions.map((s) => {
          const category = categories.find((c) => c.id === s.categoryId);
          return (
            <li key={s.key} className="recurring-suggestion">
              <div className="recurring-suggestion-main">
                <strong>
                  {nameOf(s)}
                  {s.type === 'income' && <span className="split-badge refund">수입</span>}
                </strong>
                <span className="muted small">
                  매월 {s.dayOfMonth}일 · {s.type === 'income' ? '+' : ''}
                  {formatCurrency(s.amount)}
                  {category && s.memo ? ` · ${category.name}` : ''} · 최근 {s.monthsSeen}개월
                </span>
              </div>
              <div className="recurring-suggestion-actions">
                <button type="button" disabled={busyKey === s.key} onClick={() => dismiss(s)}>
                  아니에요
                </button>
                <button type="submit" disabled={busyKey === s.key} onClick={() => accept(s)}>
                  등록
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
