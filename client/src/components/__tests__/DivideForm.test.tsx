import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Category, Transaction } from '../../types';

const post = vi.fn();
vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, api: { post: (...a: unknown[]) => post(...a) } };
});

const { default: DivideForm } = await import('../DivideForm');

const CATS: Category[] = [
  { id: 1, name: '식비', type: 'expense', color: '#f00', isDate: false },
  { id: 2, name: '생활용품', type: 'expense', color: '#0f0', isDate: false },
  { id: 3, name: '반려동물', type: 'expense', color: '#00f', isDate: false },
];
const TX: Transaction = {
  id: 50,
  type: 'expense',
  amount: 50000,
  memo: '이마트',
  occurredOn: '2026-12-20',
  categoryId: 1,
  categoryName: '식비',
  categoryColor: '#f00',
  userId: 11,
  userName: '지수',
  splitType: 'shared',
  payerSharePercent: 50,
  isSettled: false,
  hasReceipt: false,
  paymentMethod: 'card',
  bundleId: null,
};

function setup() {
  const onDone = vi.fn();
  const onCancel = vi.fn();
  render(<DivideForm householdId={1} transaction={TX} categories={CATS} onDone={onDone} onCancel={onCancel} />);
  return { onDone, onCancel };
}

const remainder = () => screen.getByLabelText('조각 1 금액').textContent;

describe('한 결제를 여러 카테고리로 나누기', () => {
  beforeEach(() => {
    post.mockReset().mockResolvedValue({ data: { bundleId: 'b' } });
  });

  it('둘째 조각 금액을 적으면 첫 조각에 남은 금액이 들어가고, 합계 그대로 보낸다', async () => {
    const { onDone } = setup();
    expect(screen.getByLabelText('조각 1 카테고리')).toHaveValue('1'); // 원래 카테고리로 시작
    expect(screen.getByRole('button', { name: '2개로 나누기' })).toBeDisabled();

    await userEvent.selectOptions(screen.getByLabelText('조각 2 카테고리'), '2');
    await userEvent.type(screen.getByLabelText('조각 2 금액'), '20000');
    expect(remainder()).toBe('30,000원');

    await userEvent.click(screen.getByRole('button', { name: '+ 조각 추가' }));
    await userEvent.type(screen.getByLabelText('조각 3 금액'), '5000');
    expect(remainder()).toBe('25,000원');

    await userEvent.click(screen.getByRole('button', { name: '3개로 나누기' }));
    expect(post).toHaveBeenCalledWith('/households/1/transactions/50/divide', {
      parts: [
        { categoryId: '1', amount: 25000 },
        { categoryId: '2', amount: 20000 },
        { categoryId: null, amount: 5000 },
      ],
    });
    expect(onDone).toHaveBeenCalledWith(3);
  });

  it('나눈 금액이 원래 금액 이상이면 막는다', async () => {
    setup();
    await userEvent.type(screen.getByLabelText('조각 2 금액'), '50000');
    expect(remainder()).toBe('0원');
    expect(screen.getByText('나눈 금액이 원래 금액보다 많아요.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '2개로 나누기' })).toBeDisabled();
  });

  it('추가한 조각을 뺄 수 있고, 서버 오류는 그대로 보여준다', async () => {
    post.mockRejectedValue({
      isAxiosError: true,
      response: { status: 400, data: { error: { message: '이 가계부의 지출 카테고리만 고를 수 있어요.' } } },
    });
    const { onDone } = setup();
    await userEvent.click(screen.getByRole('button', { name: '+ 조각 추가' }));
    await userEvent.click(screen.getByRole('button', { name: '조각 3 빼기' }));
    expect(screen.queryByLabelText('조각 3 금액')).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('조각 2 금액'), '10000');
    await userEvent.click(screen.getByRole('button', { name: '2개로 나누기' }));
    expect(await screen.findByText('이 가계부의 지출 카테고리만 고를 수 있어요.')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});
