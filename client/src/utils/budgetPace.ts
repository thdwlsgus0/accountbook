import { RecurringRule } from '../types';

// 예산 소진 속도: "이번 달 이 속도로 쓰면 말일에 얼마가 되는지"를 카테고리별로 계산한다.
// 고정비는 따로 다룬다 — 1일에 자동 기록된 월세 50만원을 "하루 평균"에 섞으면 말일 예상이 1500만원처럼 튄다.
// - 이미 지난 결제일의 고정비: 쓴 돈에 들어 있으니 그대로 두고, 하루 평균 계산에서만 뺀다
// - 아직 안 온 결제일의 고정비: 말일 예상에 더한다
// - 나머지(변동 지출)만 "지금까지 하루 평균 × 남은 날"로 늘린다

export const PACE_CONFIDENT_FROM_DAY = 5; // 그 전엔 며칠치라 예상이 크게 흔들려서 경고하지 않는다

export interface BudgetPace {
  categoryId: number;
  spent: number;
  limit: number;
  projected: number;
  fixedUpcoming: number;
  // 예산을 지키려면 오늘 포함 남은 날 동안 하루에 쓸 수 있는 금액. 이미 넘었거나 남은 날이 없으면 null
  dailyAllowance: number | null;
  status: 'ok' | 'warn' | 'over';
  confident: boolean;
}

export function computeBudgetPace(
  category: { categoryId: number; spent: number; budgetLimit: number | null },
  rules: RecurringRule[],
  today: Date
): BudgetPace | null {
  if (category.budgetLimit == null || category.budgetLimit <= 0) return null;
  const limit = category.budgetLimit;
  const spent = category.spent;
  const day = today.getDate();
  const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const daysAfterToday = daysInMonth - day;

  const fixed = rules.filter((r) => r.isActive && r.type === 'expense' && r.categoryId === category.categoryId);
  const fixedDone = fixed.filter((r) => r.dayOfMonth <= day).reduce((sum, r) => sum + r.amount, 0);
  const fixedUpcoming = fixed.filter((r) => r.dayOfMonth > day).reduce((sum, r) => sum + r.amount, 0);

  const variable = Math.max(0, spent - fixedDone);
  const projected = Math.round(spent + (variable / day) * daysAfterToday + fixedUpcoming);

  const left = limit - spent - fixedUpcoming;
  const daysLeftIncludingToday = daysAfterToday + 1;
  const dailyAllowance = spent > limit ? null : Math.max(0, Math.floor(left / daysLeftIncludingToday));

  return {
    categoryId: category.categoryId,
    spent,
    limit,
    projected,
    fixedUpcoming,
    dailyAllowance,
    status: spent > limit ? 'over' : projected > limit ? 'warn' : 'ok',
    confident: day >= PACE_CONFIDENT_FROM_DAY,
  };
}
