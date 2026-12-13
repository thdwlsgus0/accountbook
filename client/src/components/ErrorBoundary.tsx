import { Component, ErrorInfo, ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  // 에러가 났을 때 대신 그릴 화면. reset을 부르면 children을 다시 그려 본다.
  fallback: (props: { error: Error; reset: () => void }) => ReactNode;
  // 이 값들 중 하나가 바뀌면 에러 상태를 풀고 다시 그린다 (예: 다른 페이지로 이동했을 때)
  resetKeys?: unknown[];
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

// 렌더링 중에 난 에러를 잡아 그 영역만 대체 화면으로 바꾼다. 없으면 컴포넌트 하나의 에러로 앱 전체가 흰 화면이 된다.
// 함수 컴포넌트로는 만들 수 없어서(React가 hook을 제공하지 않음) 클래스로 만든다.
// 못 잡는 에러: 이벤트 핸들러 안(onClick 등), 비동기 코드(fetch 후 then 등) — 그런 곳은 try/catch와 토스트로 처리한다.
export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 아직 에러 수집 서비스가 없어서 콘솔에 남긴다. 나중에 Sentry 등을 붙이면 여기서 보낸다.
    console.error('[ErrorBoundary]', error, info.componentStack);
    this.props.onError?.(error, info);
  }

  componentDidUpdate(prev: ErrorBoundaryProps) {
    if (!this.state.error) return;
    const prevKeys = prev.resetKeys ?? [];
    const keys = this.props.resetKeys ?? [];
    if (keys.length !== prevKeys.length || keys.some((k, i) => !Object.is(k, prevKeys[i]))) this.reset();
  }

  reset = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (error) return this.props.fallback({ error, reset: this.reset });
    return this.props.children;
  }
}
