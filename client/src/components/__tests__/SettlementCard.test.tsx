import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../context/ToastContext';
import { MonthSettlement } from '../../types';

const post = vi.fn();
const del = vi.fn();
let me = { id: 3, name: '서연', email: null };
vi.mock('../../api/client', () => ({
  api: { post: (...a: unknown[]) => post(...a), delete: (...a: unknown[]) => del(...a), get: vi.fn() },
  getErrorMessage: (_e: unknown, fallback: string) => fallback,
}));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: me }) }));

const { default: SettlementCard } = await import('../SettlementCard');

const base: MonthSettlement = {
  month: '2026-11',
  members: [
    { userId: 1, userName: '지수', paid: 90000, balance: 20000 },
    { userId: 2, userName: '민호', paid: 30000, balance: -10000 },
    { userId: 3, userName: '서연', paid: 0, balance: -10000 },
  ],
  totalExpense: 120000,
  sharedExpense: 120000,
  settlements: [
    { fromUserId: 3, fromUserName: '서연', toUserId: 1, toUserName: '지수', amount: 10000 },
    { fromUserId: 2, fromUserName: '민호', toUserId: 1, toUserName: '지수', amount: 10000 },
  ],
  payments: [
    {
      id: 7,
      fromUserId: 3,
      fromUserName: '서연',
      toUserId: 1,
      toUserName: '지수',
      amount: 30000,
      status: 'sent',
      sentAt: '2026-12-01 10:00:00',
      confirmedAt: null,
    },
  ],
  settled: false,
};

const renderCard = (data: MonthSettlement = base) => {
  const onChanged = vi.fn();
  render(
    <ToastProvider>
      <SettlementCard householdId={1} data={data} onChanged={onChanged} />
    </ToastProvider>
  );
  return onChanged;
};

describe('SettlementCard 송금 체크', () => {
  beforeEach(() => {
    post.mockReset().mockResolvedValue({ data: { id: 8 } });
    del.mockReset().mockResolvedValue({});
  });

  it('보낼 사람은 내 송금 줄에만 "보냈어요"가 있고, 누르면 그 금액을 기록한다', async () => {
    me = { id: 3, name: '서연', email: null };
    const onChanged = renderCard();
    const buttons = screen.getAllByRole('button', { name: '보냈어요' });
    expect(buttons).toHaveLength(1); // 민호의 송금 줄에는 없음
    await userEvent.click(buttons[0]);
    expect(post).toHaveBeenCalledWith('/households/1/settlement-payments', { month: '2026-11', toUserId: 1, amount: 10000 });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('보낸 사람은 확인 전 송금을 취소할 수 있다 (받았어요 버튼은 없음)', async () => {
    me = { id: 3, name: '서연', email: null };
    renderCard();
    expect(screen.queryByRole('button', { name: '받았어요' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(del).toHaveBeenCalledWith('/households/1/settlement-payments/7');
  });

  it('받을 사람은 "받았어요"/"못 받았어요"로 답한다', async () => {
    me = { id: 1, name: '지수', email: null };
    renderCard();
    expect(screen.queryByRole('button', { name: '보냈어요' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '받았어요' }));
    expect(post).toHaveBeenCalledWith('/households/1/settlement-payments/7/confirm');
    expect(await screen.findByText('받았다고 확인했어요')).toBeInTheDocument();
  });

  it('남은 송금이 없어도 확인 대기 중이면 정산 끝이 아니다', () => {
    me = { id: 1, name: '지수', email: null };
    renderCard({ ...base, settlements: [] });
    expect(screen.getByText(/받는 사람이 확인하면 정산이 끝나요/)).toBeInTheDocument();
  });

  it('남은 송금이 없고 모두 확인되면 "정산 끝"', () => {
    renderCard({ ...base, settlements: [], payments: [{ ...base.payments[0], status: 'confirmed' }], settled: true });
    expect(screen.getByText('이번 달 정산 끝! 🎉')).toBeInTheDocument();
    expect(screen.getByText('받음 ✓')).toBeInTheDocument();
  });
});
