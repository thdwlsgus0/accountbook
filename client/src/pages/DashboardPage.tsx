import { TouchEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { useHousehold } from '../context/HouseholdContext';
import QuickAddForm from '../components/QuickAddForm';
import TransactionList from '../components/TransactionList';
import BudgetBar from '../components/BudgetBar';
import SettlementCard from '../components/SettlementCard';
import UpcomingRecurringBanner from '../components/UpcomingRecurringBanner';
import GoalReminderBanner from '../components/GoalReminderBanner';
import YearReportBanner from '../components/YearReportBanner';
import PurchaseRequestsCard from '../components/PurchaseRequestsCard';
import BudgetPaceBanner from '../components/BudgetPaceBanner';
import RecurringSuggestions from '../components/RecurringSuggestions';
import { computeBudgetPace } from '../utils/budgetPace';
import { Category, MonthSettlement, MonthSummary, RecurringRule, SavingsGoal, Transaction } from '../types';
import { formatCurrency } from '../utils/format';
import DashboardSkeleton from '../components/DashboardSkeleton';
import AnimatedNumber from '../components/AnimatedNumber';
import { CardBoundary } from '../components/ErrorFallbacks';
import { prefetch } from '../utils/prefetch';

function currentYearMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export default function DashboardPage() {
  const { currentId } = useHousehold();
  const [month, setMonth] = useState(currentYearMonth());
  const [summary, setSummary] = useState<MonthSummary | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  // 고정비 목록: 결제일 D-1 알림과 예산 소진 속도 계산(고정비를 하루 평균에서 빼기)에 같이 쓴다.
  const [recurringRules, setRecurringRules] = useState<RecurringRule[]>([]);
  const [settlement, setSettlement] = useState<MonthSettlement | null>(null);
  const [loading, setLoading] = useState(true);
  // QuickAddForm에서 "사도 될까?" 요청을 보내면 올려서 요청 카드가 다시 불러오게 한다.
  const [requestsKey, setRequestsKey] = useState(0);
  // 방금 기록한 내역 id — 최근 내역에서 잠깐 반짝이게 한다.
  const [highlightId, setHighlightId] = useState<number | null>(null);
  // 달을 넘긴 방향. 요약 카드가 그 방향에서 미끄러져 들어온다.
  const [slideDir, setSlideDir] = useState<'left' | 'right' | null>(null);
  // 처음 한 번만 뼈대 화면을 보여주고, 그 뒤 달을 넘길 땐 화면을 유지한 채 숫자만 바꾼다.
  const loadedOnce = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  // 카테고리와 목표는 달과 상관없어서 가계부가 바뀔 때만 받는다 (달을 넘기거나 지출을 추가할 때 다시 받지 않게).
  // 고정비는 없어도 대시보드는 그대로 보여야 해서 따로 받고, 실패하면 빈 목록으로 둔다.
  // 고정비 자동 감지에서 새로 등록하면 다시 부른다.
  const loadRecurringRules = useCallback(() => {
    if (!currentId) return;
    api
      .get<{ recurring: RecurringRule[] }>(`/households/${currentId}/recurring`)
      .then((res) => setRecurringRules(res.data.recurring))
      .catch(() => setRecurringRules([]));
  }, [currentId]);

  useEffect(() => {
    if (!currentId) return;
    // 아래 카드들(빠른 입력, 템플릿, 사도 될까?, 고정비 알림)이 쓸 데이터도 지금 같이 요청해 둔다.
    // 안 그러면 대시보드 숫자가 다 뜬 뒤에야 두 번째 요청이 나가서 그만큼 늦게 채워진다.
    prefetch(`/households/${currentId}/templates`);
    prefetch(`/households/${currentId}/transactions/memo-categories`);
    prefetch(`/households/${currentId}/purchase-requests`);
    Promise.all([
      api.get<{ categories: Category[] }>(`/households/${currentId}/categories`),
      api.get<{ goals: SavingsGoal[] }>(`/households/${currentId}/goals`),
    ]).then(([categoriesRes, goalsRes]) => {
      setCategories(categoriesRes.data.categories);
      setGoals(goalsRes.data.goals);
    });
    loadRecurringRules();
  }, [currentId, loadRecurringRules]);

  // 달마다 바뀌는 숫자들. 지출을 추가하면 이것만 다시 받는다.
  // silent: 내역 추가 직후처럼 화면을 유지한 채 숫자만 갱신할 때. 전체 로딩 화면으로 바꾸면
  // 입력 폼이 언마운트되어 "되돌리기" 안내나 에러 메시지가 바로 사라진다.
  const load = useCallback(
    async (silent = false) => {
      if (!currentId) return;
      if (!silent) setLoading(true);
      else setRefreshing(true);
      const [summaryRes, transactionsRes, settlementRes] = await Promise.all([
        api.get<MonthSummary>(`/households/${currentId}/summary`, { params: { month } }),
        api.get<{ transactions: Transaction[] }>(`/households/${currentId}/transactions`, { params: { month } }),
        api.get<MonthSettlement>(`/households/${currentId}/summary/settlement`, { params: { month } }),
      ]);
      setSummary(summaryRes.data);
      setTransactions(transactionsRes.data.transactions);
      setSettlement(settlementRes.data);
      setLoading(false);
      setRefreshing(false);
      loadedOnce.current = true;
    },
    [currentId, month]
  );

  useEffect(() => {
    load(loadedOnce.current);
  }, [load]);

  function shiftMonth(delta: number) {
    setSlideDir(delta > 0 ? 'left' : 'right');
    const [y, m] = month.split('-').map(Number);
    const date = new Date(y, m - 1 + delta, 1);
    setMonth(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`);
  }

  // 휴대폰에서 요약 영역을 좌우로 밀면 달을 넘긴다 (세로 스크롤과 헷갈리지 않게 가로로 충분히 밀었을 때만).
  function handleTouchEnd(e: TouchEvent) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftMonth(dx < 0 ? 1 : -1);
  }

  if (loading || !summary || !settlement || !currentId) {
    return <DashboardSkeleton />;
  }

  const budgetCategories = summary.categories.filter((c) => c.budgetLimit != null);
  // 예산 소진 속도는 진행 중인 이번 달에만 의미가 있다 (지난달은 이미 끝났고, 다음 달은 아직 안 씀).
  // 버튼으로 고른 달(month)이 아니라 "지금 화면에 보이는 숫자의 달(summary.month)"로 판단한다.
  // month로 보면 새 달 숫자가 오기도 전에 위쪽 예산 알림이 먼저 생기거나 사라져서 요약 카드가 위아래로 튀었다.
  const today = new Date();
  const isThisMonth = summary.month === `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const paces = new Map(
    isThisMonth ? budgetCategories.map((c) => [c.categoryId, computeBudgetPace(c, recurringRules, today)] as const) : []
  );
  const paceWarnings = budgetCategories
    .map((c) => ({ name: c.categoryName, pace: paces.get(c.categoryId) }))
    .filter(
      (w): w is { name: string; pace: NonNullable<typeof w.pace> } =>
        !!w.pace && w.pace.status === 'warn' && w.pace.confident
    );

  return (
    <div className="page">
      <div className="month-nav">
        <button onClick={() => shiftMonth(-1)} aria-label="이전 달">
          ‹ 이전 달
        </button>
        <h2 key={month} className="month-title">
          {month}
        </h2>
        <button onClick={() => shiftMonth(1)} aria-label="다음 달">
          다음 달 ›
        </button>
      </div>

      {/* 카드마다 에러 경계를 둬서, 카드 하나가 깨져도 대시보드의 나머지는 그대로 보이게 한다 */}
      <CardBoundary title="알림">
        <YearReportBanner householdId={currentId} />
        <UpcomingRecurringBanner householdId={currentId} rules={recurringRules} />
      </CardBoundary>
      <CardBoundary title="고정비 추천">
        <RecurringSuggestions
          householdId={currentId}
          categories={categories}
          onAccepted={() => {
            // 새 고정비가 이번 달 자동 기록을 만들 수 있어서 숫자도 다시 받는다
            loadRecurringRules();
            load(true);
          }}
        />
      </CardBoundary>
      <CardBoundary title="예산 알림">
        {isThisMonth && <BudgetPaceBanner householdId={currentId} warnings={paceWarnings} />}
        <GoalReminderBanner householdId={currentId} goals={goals} />
      </CardBoundary>

      <div
        key={summary.month}
        className={`summary-cards${slideDir ? ` slide-${slideDir}` : ''}${refreshing ? ' is-refreshing' : ''}`}
        onTouchStart={(e) => (touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
        onTouchEnd={handleTouchEnd}
      >
        <div className="card summary-card income">
          <p className="muted">수입</p>
          <p className="summary-amount">
            <AnimatedNumber value={summary.income} format={formatCurrency} />
          </p>
        </div>
        <div className="card summary-card expense">
          <p className="muted">지출</p>
          <p className="summary-amount">
            <AnimatedNumber value={summary.expense} format={formatCurrency} />
          </p>
        </div>
        <div className="card summary-card balance">
          <p className="muted">남은 돈</p>
          <p className="summary-amount">
            <AnimatedNumber value={summary.balance} format={formatCurrency} />
          </p>
        </div>
      </div>
      <p className="swipe-hint muted small">← 밀어서 달 넘기기 →</p>

      <CardBoundary title="이번 달 정산">
        <SettlementCard householdId={currentId} data={settlement} onChanged={() => load(true)} />
      </CardBoundary>

      <CardBoundary title="사도 될까?">
        <PurchaseRequestsCard householdId={currentId} refreshKey={requestsKey} onPurchased={() => load(true)} />
      </CardBoundary>

      <CardBoundary title="빠른 입력">
        <QuickAddForm
          householdId={currentId}
          categories={categories}
          onAdded={(newId) => {
            setHighlightId(newId ?? null);
            load(true);
          }}
          onRequested={() => setRequestsKey((k) => k + 1)}
        />
      </CardBoundary>

      {budgetCategories.length > 0 && (
        <CardBoundary title="예산 현황">
          <section className="card">
            <h3>예산 현황</h3>
            {budgetCategories.map((c) => (
              <BudgetBar key={c.categoryId} category={c} pace={paces.get(c.categoryId)} />
            ))}
          </section>
        </CardBoundary>
      )}

      {goals.length > 0 && (
        <section>
          <h3>공동 목표</h3>
          <div className="goal-grid">
            {goals.slice(0, 2).map((g) => {
              const percent = Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 100));
              return (
                <div key={g.id} className="card">
                  <p>{g.name}</p>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${percent}%` }} />
                  </div>
                  <p className="muted small">
                    {formatCurrency(g.currentAmount)} / {formatCurrency(g.targetAmount)}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <CardBoundary title="최근 내역">
        <section className="card">
          <h3>최근 내역</h3>
          <TransactionList transactions={transactions.slice(0, 8)} highlightId={highlightId} />
        </section>
      </CardBoundary>
    </div>
  );
}
