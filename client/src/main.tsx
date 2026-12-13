import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import ErrorBoundary from './components/ErrorBoundary';
import { PageErrorFallback } from './components/ErrorFallbacks';
import { reloadOnceForNewVersion } from './utils/chunkError';
import './index.scss';

// Vite가 페이지 파일을 미리 받다가 실패하면(배포 직후 옛 탭) 이 이벤트를 보낸다.
// 한 번 자동 새로고침하고, 이미 방금 새로고침했다면 막지 않고 에러 화면(ErrorBoundary)이 안내하게 둔다.
window.addEventListener('vite:preloadError', (event) => {
  if (reloadOnceForNewVersion()) event.preventDefault();
});

// 가장 바깥 경계: 로그인 처리, 내비게이션 바처럼 페이지 경계 밖에서 난 에러까지 잡는다.
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary fallback={(props) => <PageErrorFallback {...props} />}>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
