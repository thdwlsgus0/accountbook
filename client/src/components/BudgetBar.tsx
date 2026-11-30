import { CategorySummary } from '../types';
import { BudgetPace } from '../utils/budgetPace';
import { formatCurrency } from '../utils/format';

interface BudgetBarProps {
  category: CategorySummary;
  // 이번 달이면 "이 속도면 말일에 얼마" 예상. 지난달·다음 달을 볼 때는 없음
  pace?: BudgetPace | null;
}

export default function BudgetBar({ category, pace }: BudgetBarProps) {
  const { categoryName, spent, budgetLimit, isOverBudget, categoryColor } = category;
  const percent = budgetLimit ? Math.min(100, Math.round((spent / budgetLimit) * 100)) : 0;
  // 말일 예상 위치. 예산을 넘는 예상은 막대 끝에 붙인다.
  const projectedPercent = pace && budgetLimit ? Math.min(100, (pace.projected / budgetLimit) * 100) : null;
  const warn = pace?.status === 'warn' && pace.confident;

  return (
    <div className="budget-bar">
      <div className="budget-bar-header">
        <span style={{ color: categoryColor }}>{categoryName}</span>
        <span className={isOverBudget ? 'over' : ''}>
          {formatCurrency(spent)}
          {budgetLimit ? ` / ${formatCurrency(budgetLimit)}` : ''}
        </span>
      </div>
      {budgetLimit != null && (
        <div className="budget-track-wrap">
          <div className="progress-track">
            <div
              className={`progress-fill ${isOverBudget ? 'over' : ''}`}
              style={{ width: `${percent}%`, backgroundColor: isOverBudget ? '#e03131' : categoryColor }}
            />
          </div>
          {projectedPercent !== null && !isOverBudget && (
            <span
              className={`budget-projection${warn ? ' warn' : ''}`}
              style={{ left: `${projectedPercent}%` }}
              title={`말일 예상 ${formatCurrency(pace!.projected)}`}
              aria-hidden="true"
            />
          )}
        </div>
      )}
      {isOverBudget && budgetLimit != null && (
        <p className="warning">예산을 {formatCurrency(spent - budgetLimit)} 초과했어요!</p>
      )}
      {pace && !isOverBudget && (
        <p className={warn ? 'warning' : 'muted small budget-pace-note'}>
          {warn ? (
            <>
              이 속도면 말일에 {formatCurrency(pace.projected)} · 예산보다 {formatCurrency(pace.projected - pace.limit)}{' '}
              넘어요.
              {pace.dailyAllowance !== null &&
                (pace.dailyAllowance > 0
                  ? ` 남은 기간 하루 ${formatCurrency(pace.dailyAllowance)} 이하로 쓰면 돼요.`
                  : ' 남은 예산이 예정된 고정비로 다 채워져요.')}
            </>
          ) : (
            <>
              말일 예상 {formatCurrency(pace.projected)}
              {pace.fixedUpcoming > 0 && ` (남은 고정비 ${formatCurrency(pace.fixedUpcoming)} 포함)`}
              {!pace.confident && ' · 아직 월초라 대략적이에요'}
            </>
          )}
        </p>
      )}
    </div>
  );
}
