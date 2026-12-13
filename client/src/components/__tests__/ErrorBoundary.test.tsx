import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ErrorBoundary from '../ErrorBoundary';
import { CardBoundary, PageErrorFallback } from '../ErrorFallbacks';
import { isChunkLoadError, reloadOnceForNewVersion } from '../../utils/chunkError';

// shouldThrow가 true인 동안 렌더링할 때마다 에러를 던지는 컴포넌트
let shouldThrow = true;
function Bomb({ message = '렌더링 실패' }: { message?: string }) {
  if (shouldThrow) throw new Error(message);
  return <p>정상 화면</p>;
}

const reload = vi.fn();

beforeEach(() => {
  shouldThrow = true;
  reload.mockReset();
  // React가 잡은 에러를 콘솔에도 찍어서 테스트 출력이 지저분해지는 것을 막는다
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.defineProperty(window, 'location', { value: { ...window.location, reload }, writable: true });
});
afterEach(() => vi.restoreAllMocks());

describe('ErrorBoundary', () => {
  it('렌더링 에러를 잡아 대체 화면을 보여주고, reset하면 다시 그린다', async () => {
    render(
      <ErrorBoundary fallback={({ error, reset }) => <button onClick={reset}>{error.message} · 다시</button>}>
        <Bomb />
      </ErrorBoundary>
    );
    expect(screen.getByRole('button', { name: '렌더링 실패 · 다시' })).toBeInTheDocument();
    shouldThrow = false;
    await userEvent.click(screen.getByRole('button'));
    expect(screen.getByText('정상 화면')).toBeInTheDocument();
  });

  it('resetKeys가 바뀌면(다른 페이지로 이동) 에러 상태를 풀고 다시 그린다', () => {
    const fallback = () => <p>에러 화면</p>;
    const { rerender } = render(
      <ErrorBoundary resetKeys={['/a']} fallback={fallback}>
        <Bomb />
      </ErrorBoundary>
    );
    expect(screen.getByText('에러 화면')).toBeInTheDocument();
    shouldThrow = false;
    rerender(
      <ErrorBoundary resetKeys={['/b']} fallback={fallback}>
        <Bomb />
      </ErrorBoundary>
    );
    expect(screen.getByText('정상 화면')).toBeInTheDocument();
  });

  it('onError로 에러를 알린다 (나중에 에러 수집 서비스로 보낼 자리)', () => {
    const onError = vi.fn();
    render(
      <ErrorBoundary onError={onError} fallback={() => null}>
        <Bomb />
      </ErrorBoundary>
    );
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: '렌더링 실패' }), expect.anything());
  });
});

describe('CardBoundary', () => {
  it('카드 하나가 깨져도 옆 카드는 그대로 보인다', async () => {
    render(
      <>
        <CardBoundary title="이번 달 정산">
          <Bomb />
        </CardBoundary>
        <CardBoundary title="빠른 입력">
          <p>빠른 입력 카드</p>
        </CardBoundary>
      </>
    );
    expect(screen.getByRole('alert')).toHaveTextContent('이번 달 정산을(를) 보여주지 못했어요.');
    expect(screen.getByText('빠른 입력 카드')).toBeInTheDocument();

    shouldThrow = false;
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(screen.getByText('정상 화면')).toBeInTheDocument();
  });
});

describe('PageErrorFallback', () => {
  it('일반 에러면 다시 시도·새로고침을 보여주고 자동 새로고침은 하지 않는다', () => {
    render(<PageErrorFallback error={new Error('x is undefined')} reset={vi.fn()} />);
    expect(screen.getByText('화면을 보여주다가 문제가 생겼어요')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it('배포 후 페이지 파일을 못 받은 경우면 "새 버전" 안내와 함께 한 번 자동 새로고침한다', () => {
    sessionStorage.clear();
    const err = new TypeError('Failed to fetch dynamically imported module: https://x/assets/TransactionsPage-abc.js');
    render(<PageErrorFallback error={err} reset={vi.fn()} />);
    expect(screen.getByText('새 버전이 나왔어요')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('chunkError', () => {
  it.each([
    ['Failed to fetch dynamically imported module: /assets/a.js', true],
    ['Importing a module script failed.', true],
    ['error loading dynamically imported module', true],
    ["Cannot read properties of undefined (reading 'length')", false],
  ])('%s → %s', (message, expected) => {
    expect(isChunkLoadError(new Error(message))).toBe(expected);
  });

  it('30초 안에 두 번 새로고침하지 않는다 (무한 새로고침 방지)', () => {
    sessionStorage.clear();
    expect(reloadOnceForNewVersion()).toBe(true);
    expect(reloadOnceForNewVersion()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
