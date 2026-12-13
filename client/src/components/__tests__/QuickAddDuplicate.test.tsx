import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../context/ToastContext';

// 실제 getDuplicates(axios 에러 판별)는 그대로 쓰고, 서버 요청만 가짜로 바꾼다.
const get = vi.fn();
const post = vi.fn();
vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), delete: vi.fn() } };
});

const { default: QuickAddForm } = await import('../QuickAddForm');

// 서버가 "같은 날 같은 금액이 이미 있어요"로 거절할 때 axios가 던지는 에러 모양
const duplicateError = {
  isAxiosError: true,
  response: {
    status: 409,
    data: {
      error: { message: '같은 날 같은 금액의 지출이 이미 있어요.', code: 'duplicate' },
      duplicates: [{ id: 9, memo: '스타벅스', userName: '지수', categoryName: '카페/간식' }],
    },
  },
};

function setup() {
  const onAdded = vi.fn();
  render(
    <ToastProvider>
      <QuickAddForm householdId={1} categories={[]} onAdded={onAdded} />
    </ToastProvider>
  );
  return onAdded;
}

describe('빠른 입력 중복 확인', () => {
  beforeEach(() => {
    get.mockReset().mockImplementation((url: string) =>
      Promise.resolve({ data: url.endsWith('/templates') ? { templates: [] } : { memoCategories: [] } })
    );
    post.mockReset();
  });

  it('같은 날 같은 금액이 있으면 기존 내역을 보여주고, "그래도 기록"을 누르면 allowDuplicate로 다시 보낸다', async () => {
    post.mockRejectedValueOnce(duplicateError).mockResolvedValueOnce({ data: { id: 5 } });
    const onAdded = setup();
    await userEvent.type(screen.getByPlaceholderText('금액'), '12500');
    await userEvent.click(screen.getByRole('button', { name: '기록하기' }));

    expect(await screen.findByText('같은 날 12,500원 지출이 이미 있어요')).toBeInTheDocument();
    expect(screen.getByText('스타벅스')).toBeInTheDocument();
    expect(post.mock.calls[0][1]).toMatchObject({ amount: 12500, allowDuplicate: false });
    expect(onAdded).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: '그래도 기록' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(5));
    expect(post.mock.calls[1][1]).toMatchObject({ amount: 12500, allowDuplicate: true });
  });

  it('"취소"를 누르면 기록하지 않고 입력한 금액은 그대로 둔다', async () => {
    post.mockRejectedValueOnce(duplicateError);
    const onAdded = setup();
    await userEvent.type(screen.getByPlaceholderText('금액'), '12500');
    await userEvent.click(screen.getByRole('button', { name: '기록하기' }));
    await userEvent.click(await screen.findByRole('button', { name: '취소' }));
    expect(screen.queryByText(/이미 있어요/)).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('금액')).toHaveValue(12500);
    expect(post).toHaveBeenCalledTimes(1);
    expect(onAdded).not.toHaveBeenCalled();
  });
});
