import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BudgetPace } from '../utils/budgetPace';
import { formatCurrency, localDateString } from '../utils/format';
import { readDismissed, writeDismissed } from '../utils/storage';

interface BudgetPaceBannerProps {
  householdId: number;
  // 예산을 넘을 것 같은(warn, 월초가 아닌) 카테고리들
  warnings: { name: string; pace: BudgetPace }[];
}

// "이 속도면 예산을 넘어요" 알림. 이미 넘은 뒤가 아니라 넘기 전에 알려서 줄일 수 있게 한다.
// 닫으면 그날은 다시 안 띄운다 (쓰는 속도는 매일 바뀌니까 다음 날 다시 확인).
export default function BudgetPaceBanner({ householdId, warnings }: BudgetPaceBannerProps) {
  const today = localDateString();
  const storageKey = `budgetPaceDismissed:${householdId}`;
  const [dismissed, setDismissed] = useState(() => readDismissed(storageKey) === today);

  if (dismissed || warnings.length === 0) return null;

  return (
    <section className="card upcoming-banner budget-pace-banner" role="status">
      <div className="upcoming-banner-header">
        <p className="upcoming-banner-title">⚠️ 이 속도면 예산을 넘는 카테고리가 {warnings.length}개 있어요</p>
        <button
          type="button"
          className="upcoming-banner-close"
          aria-label="오늘 그만 보기"
          onClick={() => {
            writeDismissed(storageKey, today);
            setDismissed(true);
          }}
        >
          ×
        </button>
      </div>
      <ul className="upcoming-banner-list">
        {warnings.map(({ name, pace }) => (
          <li key={pace.categoryId}>
            <span>{name}</span>
            <span className="muted">
              말일 예상 {formatCurrency(pace.projected)} / 예산 {formatCurrency(pace.limit)}
            </span>
          </li>
        ))}
      </ul>
      <Link to="/budgets" className="small">
        예산 보기
      </Link>
    </section>
  );
}
