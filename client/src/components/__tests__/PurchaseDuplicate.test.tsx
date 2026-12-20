import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PurchaseRequest } from '../../types';

// 실제 getDuplicates(axios 에러 판별)는 그대로 쓰고, 서버 요청만 가짜로 바꾼다.
const get = vi.fn();
const post = vi.fn();
vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } };
});
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, name: '지수', email: null } }) }));

const { default: PurchaseRequestsCard } = await import('../PurchaseRequestsCard');

const APPROVED: PurchaseRequest = {
  id: 4,
  title: '에어팟',
  amount: 300000,
  categoryId: 6,
  categoryName: '쇼핑',
  splitType: 'shared',
  payerSharePercent: 50,
  status: 'approved',
  requesterId: 1,
  requesterName: '지수',
  responderName: '민호',
  responseNote: null,
  respondedAt: '2026-12-01 10:00:00',
  createdAt: '2026-12-01 09:00:00',
};

const duplicateError = {
  isAxiosError: true,
  response: {
    status: 409,
    data: {
      error: { message: '같은 날 같은 금액의 지출이 이미 있어요.', code: 'duplicate' },
      duplicates: [{ id: 9, memo: '쿠팡 에어팟', userName: '지수', categoryName: '쇼핑' }],
    },
  },
};

const PURCHASE_URL = '/households/1/purchase-requests/4/purchase';

function setup() {
  const onPurchased = vi.fn();
  render(<PurchaseRequestsCard householdId={1} refreshKey={0} onPurchased={onPurchased} />);
  return onPurchased;
}

describe('"샀어요" 중복 확인', () => {
  beforeEach(() => {
    get.mockReset().mockResolvedValue({ data: { requests: [APPROVED] } });
    post.mockReset();
  });

  it('같은 날 같은 금액이 있으면 기존 내역을 보여주고, "그래도 기록"을 누르면 다시 보낸다', async () => {
    post.mockRejectedValueOnce(duplicateError).mockResolvedValueOnce({ data: { transactionId: 88 } });
    const onPurchased = setup();
    await userEvent.click(await screen.findByRole('button', { name: '샀어요! 지출로 기록' }));

    expect(await screen.findByText('같은 날 300,000원 지출이 이미 있어요')).toBeInTheDocument();
    expect(screen.getByText('쿠팡 에어팟')).toBeInTheDocument();
    // 확인 중에는 "샀어요" 버튼을 숨겨 두 번 누르지 않게 한다
    expect(screen.queryByRole('button', { name: '샀어요! 지출로 기록' })).not.toBeInTheDocument();
    expect(onPurchased).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: '그래도 기록' }));
    expect(post).toHaveBeenLastCalledWith(PURCHASE_URL, expect.objectContaining({ allowDuplicate: true }));
    await waitFor(() => expect(onPurchased).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('취소하면 기록하지 않고 "샀어요" 버튼이 다시 보인다', async () => {
    post.mockRejectedValueOnce(duplicateError);
    const onPurchased = setup();
    await userEvent.click(await screen.findByRole('button', { name: '샀어요! 지출로 기록' }));
    await userEvent.click(await screen.findByRole('button', { name: '취소' }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(onPurchased).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '샀어요! 지출로 기록' })).toBeInTheDocument();
  });

  it('중복이 없으면 바로 기록한다 (처음엔 allowDuplicate: false)', async () => {
    post.mockResolvedValueOnce({ data: { transactionId: 88 } });
    const onPurchased = setup();
    await userEvent.click(await screen.findByRole('button', { name: '샀어요! 지출로 기록' }));
    expect(post).toHaveBeenCalledWith(PURCHASE_URL, expect.objectContaining({ allowDuplicate: false }));
    await waitFor(() => expect(onPurchased).toHaveBeenCalled());
  });
});
