import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../context/ToastContext';
import { SavingsGoal } from '../../types';

const put = vi.fn();
const del = vi.fn();
vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, api: { put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a) } };
});

const { default: GoalAutoSave, suggestMonthlyAmount } = await import('../GoalAutoSave');

const GOAL: SavingsGoal = {
  id: 3,
  name: '제주도 여행',
  targetAmount: 1000000,
  currentAmount: 400000,
  targetDate: '2027-06-30',
  createdAt: '2026-10-01',
  lastContributedOn: null,
  autoAmount: null,
  autoDay: null,
  autoUserName: null,
};

function setup(goal: SavingsGoal = GOAL) {
  const onChange = vi.fn();
  render(
    <ToastProvider>
      <GoalAutoSave goal={goal} householdId={1} onChange={onChange} />
    </ToastProvider>
  );
  return onChange;
}

describe('목표 자동 적립', () => {
  beforeEach(() => {
    put.mockReset().mockResolvedValue({});
    del.mockReset().mockResolvedValue({});
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 24)); // 12월 24일
  });
  afterEach(() => vi.useRealTimers());

  it('목표일까지 남은 달 수로 매달 필요한 금액을 천원 단위로 올려 계산한다', () => {
    // 남은 60만원 / 6개월(12월→6월) = 10만원
    expect(suggestMonthlyAmount(GOAL, new Date(2026, 11, 24))).toBe(100000);
    expect(suggestMonthlyAmount({ ...GOAL, targetAmount: 1000001 }, new Date(2026, 11, 24))).toBe(101000);
    expect(suggestMonthlyAmount({ ...GOAL, targetDate: null })).toBeNull();
    expect(suggestMonthlyAmount({ ...GOAL, targetDate: '2026-12-31' }, new Date(2026, 11, 24))).toBeNull();
  });

  it('설정을 열면 추천 금액이 채워져 있고, 아직 안 지난 날이면 이번 달부터 적립한다', async () => {
    const onChange = setup();
    await userEvent.click(screen.getByRole('button', { name: '🔁 매달 자동 적립 설정' }));
    expect(screen.getByLabelText('매달 적립할 금액')).toHaveValue(100000);
    expect(screen.getByText(/매달 약 100,000원이 필요해요/)).toBeInTheDocument();
    // 기본 25일 > 오늘 24일 → "이번 달 것도" 체크박스는 없다
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(put).toHaveBeenCalledWith('/households/1/goals/3/auto', {
      amount: 100000,
      dayOfMonth: 25,
      includeThisMonth: false,
    });
    expect(await screen.findByText('이번 달 25일부터 매달 100,000원씩 적립해요')).toBeInTheDocument();
    expect(onChange).toHaveBeenCalled();
  });

  it('이미 지난 날을 고르면 "이번 달 것도 지금 적립"을 고를 수 있다', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: '🔁 매달 자동 적립 설정' }));
    await userEvent.selectOptions(screen.getByLabelText('적립일'), '10');
    await userEvent.click(screen.getByRole('checkbox', { name: /이번 달 10일 것도 지금 적립하기/ }));
    await userEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(put).toHaveBeenCalledWith('/households/1/goals/3/auto', expect.objectContaining({ dayOfMonth: 10, includeThisMonth: true }));
  });

  it('켜져 있으면 설정을 보여주고 끌 수 있다', async () => {
    setup({ ...GOAL, autoAmount: 100000, autoDay: 25, autoUserName: '지수' });
    expect(screen.getByText(/매달 25일 100,000원 자동 적립/)).toBeInTheDocument();
    expect(screen.getByText(/지수/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '끄기' }));
    expect(del).toHaveBeenCalledWith('/households/1/goals/3/auto');
  });

  it('목표를 다 채웠으면 새로 설정하는 버튼은 숨기고, 켜져 있던 건 멈췄다고 알려준다', () => {
    setup({ ...GOAL, currentAmount: 1000000 });
    expect(screen.queryByRole('button', { name: /자동 적립 설정/ })).not.toBeInTheDocument();
  });
});
