import { ReactNode, useEffect } from 'react';
import { isChunkLoadError, reloadOnceForNewVersion } from '../utils/chunkError';
import ErrorBoundary from './ErrorBoundary';

// 페이지(또는 앱 전체) 자리에 보여주는 에러 화면.
// 새 버전 배포로 페이지 파일을 못 받은 경우엔 한 번 자동 새로고침하고, 그래도 안 되면 새로고침 버튼을 보여준다.
export function PageErrorFallback({ error, reset }: { error: Error; reset: () => void }) {
  const newVersion = isChunkLoadError(error);

  useEffect(() => {
    if (newVersion) reloadOnceForNewVersion();
  }, [newVersion]);

  return (
    <div className="center-message error-fallback" role="alert">
      <p className="error-fallback-title">{newVersion ? '새 버전이 나왔어요' : '화면을 보여주다가 문제가 생겼어요'}</p>
      <p className="muted small">
        {newVersion
          ? '새로고침하면 최신 버전으로 열려요.'
          : '다시 시도해 보고, 계속 같은 문제가 생기면 새로고침해 주세요. 입력해 둔 기록은 저장돼 있어요.'}
      </p>
      <div className="error-fallback-actions">
        {!newVersion && (
          <button type="button" onClick={reset}>
            다시 시도
          </button>
        )}
        <button type="submit" onClick={() => window.location.reload()}>
          새로고침
        </button>
      </div>
    </div>
  );
}

// 대시보드 카드 하나 자리에 보여주는 작은 에러 표시. 나머지 카드는 그대로 보인다.
export function CardErrorFallback({ reset, title }: { reset: () => void; title: string }) {
  return (
    <section className="card error-fallback-card" role="alert">
      <span>{title}을(를) 보여주지 못했어요.</span>
      <button type="button" onClick={reset}>
        다시 시도
      </button>
    </section>
  );
}

// 대시보드 카드를 감싸는 경계. 카드 하나의 에러가 대시보드 전체를 깨지 않게 한다.
export function CardBoundary({ title, children }: { title: string; children: ReactNode }) {
  return (
    <ErrorBoundary fallback={({ reset }) => <CardErrorFallback title={title} reset={reset} />}>{children}</ErrorBoundary>
  );
}
