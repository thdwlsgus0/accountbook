import { useState } from 'react';
import { Link } from 'react-router-dom';
import { readDismissed, writeDismissed } from '../utils/storage';

// 매년 12월에만 그해 결산을 대시보드에 한 번 권한다. 닫으면 그해 결산은 다시 안 띄운다.
// (예전엔 1월에도 지난해 결산을 띄웠는데, 새해가 시작됐는데 계속 보이는 게 거슬려서 12월만 남겼다.
//  지난해 결산은 연말 결산 화면(/report)에서 언제든 볼 수 있다)
export default function YearReportBanner({ householdId }: { householdId: number }) {
  const now = new Date();
  const year = now.getFullYear();
  const storageKey = `yearReportDismissed:${householdId}`;
  const [dismissed, setDismissed] = useState(() => readDismissed(storageKey) === String(year));

  if (now.getMonth() !== 11 || dismissed) return null;

  return (
    <section className="card upcoming-banner year-report-banner" role="status">
      <div className="upcoming-banner-header">
        <p className="upcoming-banner-title">🎁 우리의 {year} 결산이 준비됐어요</p>
        <button
          type="button"
          className="upcoming-banner-close"
          aria-label="결산 알림 닫기"
          onClick={() => {
            writeDismissed(storageKey, String(year));
            setDismissed(true);
          }}
        >
          ×
        </button>
      </div>
      <Link to={`/report?year=${year}`} className="small">
        한 해 돌아보기
      </Link>
    </section>
  );
}
