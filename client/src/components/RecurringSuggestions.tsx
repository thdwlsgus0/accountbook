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

  async function accept(s: RecurringSuggestion) {
    setBusyKey(s.key);
    const today = new Date();
    try {
      await api.post(`/households/${householdId}/recurring`, {
        type: 'expense',
        amount: s.amount,
        categoryId: s.categoryId,
        memo: s.memo,
        dayOfMonth: s.dayOfMonth,
        splitType: s.splitType,
        payerSharePercent: s.payerSharePercent,
        // 이번 달 것을 이미 기록했으면 이번 달 자동 기록은 건너뛴다 (중복 방지)
        skipMonth: s.recordedThisMonth ? localDateString(today).slice(0, 7) : undefined,
      });
      setSuggestions((prev) => prev.filter((x) => x.key !== s.key));
      showToast(
        s.recordedThisMonth
          ? `${s.memo}을(를) 고정비로 등록했어요. 다음 달부터 매월 ${s.dayOfMonth}일에 자동으로 기록돼요`
          : s.dayOfMonth <= today.getDate()
            ? `${s.memo}을(를) 고정비로 등록하고, 이번 달 것도 기록했어요`
            : `${s.memo}을(를) 고정비로 등록했어요. 이번 달 ${s.dayOfMonth}일부터 자동으로 기록돼요`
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

  return (
    <section className="card recurring-suggestions">
      <h3>💡 고정비로 등록할까요?</h3>
      <p className="muted small">
        매달 같은 날 비슷한 금액으로 기록된 지출이에요. 등록하면 자동으로 기록되고 결제일 하루 전에 알려드려요.
      </p>
      <ul className="recurring-suggestion-list">
        {suggestions.map((s) => {
          const category = categories.find((c) => c.id === s.categoryId);
          return (
            <li key={s.key} className="recurring-suggestion">
              <div className="recurring-suggestion-main">
                <strong>{s.memo}</strong>
                <span className="muted small">
                  매월 {s.dayOfMonth}일 · {formatCurrency(s.amount)}
                  {category ? ` · ${category.name}` : ''} · 최근 {s.monthsSeen}개월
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
