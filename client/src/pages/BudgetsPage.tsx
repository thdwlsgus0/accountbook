import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../api/client';
import { useHousehold } from '../context/HouseholdContext';
import { useToast } from '../context/ToastContext';
import { Budget, BudgetSuggestions, Category } from '../types';
import { formatCompactCurrency } from '../utils/format';

function currentYearMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const monthLabel = (month: string) => `${Number(month.slice(5))}월`;
const won = (n: number) => `${formatCompactCurrency(n)}원`;

// 예산 정하기. 매달 카테고리마다 새로 입력하지 않도록
// - 지난달 예산 그대로 가져오기 (이번 달에 이미 정한 건 그대로 둠)
// - 지난 3개월 지출 평균으로 추천 금액 채우기 (채우기만 하고, 확인 후 저장)
// 를 할 수 있다.
export default function BudgetsPage() {
  const { currentId } = useHousehold();
  const { showToast } = useToast();
  const [month, setMonth] = useState(currentYearMonth());
  const [categories, setCategories] = useState<Category[]>([]);
  // 서버에 저장된 값과 입력 중인 값. 둘이 다르면 "바뀐 것"으로 보고 저장 버튼을 켠다.
  const [saved, setSaved] = useState<Record<number, string>>({});
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [suggestions, setSuggestions] = useState<BudgetSuggestions | null>(null);
  const [busy, setBusy] = useState(false);

  const base = `/households/${currentId}/budgets`;

  const load = useCallback(async () => {
    if (!currentId) return;
    const [cRes, bRes, sRes] = await Promise.all([
      api.get<{ categories: Category[] }>(`/households/${currentId}/categories`),
      api.get<{ budgets: Budget[] }>(`/households/${currentId}/budgets`, { params: { month } }),
      api.get<BudgetSuggestions>(`/households/${currentId}/budgets/suggestions`, { params: { month } }),
    ]);
    setCategories(cRes.data.categories.filter((c) => c.type === 'expense'));
    const map: Record<number, string> = {};
    bRes.data.budgets.forEach((b) => {
      // 0은 "예산 없음"으로 저장된 것이라 빈 칸으로 보여준다.
      if (b.amountLimit > 0) map[b.categoryId] = String(b.amountLimit);
    });
    setSaved(map);
    setAmounts(map);
    setSuggestions(sRes.data);
  }, [currentId, month]);

  useEffect(() => {
    load().catch((err) => showToast(getErrorMessage(err, '예산을 불러오지 못했어요.'), { tone: 'error' }));
  }, [load, showToast]);

  const suggestionOf = (id: number) => suggestions?.suggestions.find((s) => s.categoryId === id);
  const isDirty = (id: number) => (amounts[id] ?? '') !== (saved[id] ?? '');
  const dirtyIds = categories.map((c) => c.id).filter(isDirty);
  const hasPrevious = !!suggestions?.suggestions.some((s) => s.previousLimit);
  const fillable = categories.filter((c) => !amounts[c.id] && (suggestionOf(c.id)?.suggested ?? 0) > 0);

  const toLimit = (id: number) => Number(amounts[id] || 0);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await action();
      showToast(done);
      await load();
    } catch (err) {
      showToast(getErrorMessage(err, '저장하지 못했어요.'), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  function saveOne(c: Category) {
    run(() => api.put(base, { categoryId: c.id, month, amountLimit: toLimit(c.id) }), `${c.name} 예산을 저장했어요`);
  }

  function saveAll() {
    const items = dirtyIds.map((categoryId) => ({ categoryId, amountLimit: toLimit(categoryId) }));
    run(() => api.put(`${base}/bulk`, { month, items }), `예산 ${items.length}개를 저장했어요`);
  }

  async function copyPrevious() {
    setBusy(true);
    try {
      const res = await api.post<{ copied: number }>(`${base}/copy`, { month });
      showToast(
        res.data.copied > 0
          ? `${monthLabel(suggestions!.previousMonth)} 예산 ${res.data.copied}개를 가져왔어요`
          : '이번 달에 이미 모두 정해져 있어요'
      );
      await load();
    } catch (err) {
      showToast(getErrorMessage(err, '가져오지 못했어요.'), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  function fillSuggestions() {
    const next = { ...amounts };
    fillable.forEach((c) => {
      next[c.id] = String(suggestionOf(c.id)!.suggested);
    });
    setAmounts(next);
    showToast(`${fillable.length}개를 추천 금액으로 채웠어요. 확인하고 저장해주세요`);
  }

  return (
    <div className="page">
      <div className="month-nav">
        <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      </div>
      <p className="muted">카테고리별로 이번 달 예산을 정해두면, 대시보드에서 초과 여부를 바로 확인할 수 있어요.</p>

      {(hasPrevious || fillable.length > 0) && (
        <div className="card budget-quick">
          <h3>빠르게 채우기</h3>
          <div className="budget-quick-actions">
            {hasPrevious && (
              <button type="button" disabled={busy} onClick={copyPrevious}>
                {monthLabel(suggestions!.previousMonth)} 예산 그대로 가져오기
              </button>
            )}
            {fillable.length > 0 && (
              <button type="button" disabled={busy} onClick={fillSuggestions}>
                빈 칸 {fillable.length}개 추천 금액으로 채우기
              </button>
            )}
          </div>
          <p className="muted small">
            이미 정한 예산은 바뀌지 않아요.
            {suggestions && suggestions.basedOnMonths > 0 &&
              ` 추천 금액은 지난 ${suggestions.basedOnMonths}개월 지출 평균을 올림한 금액이에요.`}
          </p>
        </div>
      )}

      <div className="card">
        {categories.map((c) => {
          const s = suggestionOf(c.id);
          const hints = [
            s?.previousLimit ? `지난달 ${won(s.previousLimit)}` : null,
            s && s.average > 0 ? `평균 ${won(s.average)}` : null,
          ].filter(Boolean);
          const canSuggest = s && s.suggested > 0 && amounts[c.id] !== String(s.suggested);
          return (
            <div key={c.id} className="budget-edit-row">
              <span className="budget-edit-name">
                <span style={{ color: c.color }}>{c.name}</span>
                {hints.length > 0 && <span className="muted small">{hints.join(' · ')}</span>}
              </span>
              {canSuggest && (
                <button
                  type="button"
                  className="budget-suggest"
                  aria-label={`${c.name} 추천 ${won(s.suggested)} 쓰기`}
                  onClick={() => setAmounts({ ...amounts, [c.id]: String(s.suggested) })}
                >
                  추천 {won(s.suggested)}
                </button>
              )}
              <input
                type="number"
                inputMode="numeric"
                min={0}
                step={1000}
                placeholder="예산 없음"
                aria-label={`${c.name} 예산`}
                value={amounts[c.id] ?? ''}
                onChange={(e) => setAmounts({ ...amounts, [c.id]: e.target.value })}
              />
              <button type="submit" disabled={busy || !isDirty(c.id)} onClick={() => saveOne(c)}>
                저장
              </button>
            </div>
          );
        })}
      </div>

      {dirtyIds.length > 1 && (
        <div className="budget-save-all">
          <button type="submit" disabled={busy} onClick={saveAll}>
            바꾼 예산 {dirtyIds.length}개 모두 저장
          </button>
        </div>
      )}
    </div>
  );
}
