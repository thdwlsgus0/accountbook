import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Transaction } from '../../types';
import { amountClass, signedAmount } from '../../utils/format';

const get = vi.fn();
const post = vi.fn();
vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } };
});

const { default: RefundForm } = await import('../RefundForm');
const { default: SmsPasteBox } = await import('../SmsPasteBox');

const TX: Transaction = {
  id: 70,
  type: 'expense',
  amount: 89000,
  memo: '무신사 셔츠',
  occurredOn: '2026-12-10',
  categoryId: 4,
  categoryName: '쇼핑',
  categoryColor: '#f0f',
  userId: 11,
  userName: '지수',
  splitType: 'shared',
  payerSharePercent: 50,
  isSettled: false,
  hasReceipt: false,
  paymentMethod: 'card',
  refundOf: null,
  refundedAmount: 0,
};

describe('금액 표시', () => {
  it('환불(음수 지출)은 +로, 돌아온 돈 색으로 보여준다', () => {
    expect(signedAmount({ type: 'expense', amount: 12000 })).toBe('-12,000원');
    expect(signedAmount({ type: 'expense', amount: -12000 })).toBe('+12,000원');
    expect(signedAmount({ type: 'income', amount: 3000 })).toBe('+3,000원');
    expect(amountClass({ type: 'expense', amount: -1 })).toBe('refund');
    expect(amountClass({ type: 'expense', amount: 1 })).toBe('expense');
  });
});

describe('환불 기록', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset().mockResolvedValue({ data: { id: 71 } });
  });

  it('기본은 남은 금액 전액이고, 그대로 보내면 전액 환불', async () => {
    const onDone = vi.fn();
    render(<RefundForm householdId={1} transaction={TX} onDone={onDone} onCancel={vi.fn()} />);
    expect(screen.getByLabelText('환불 금액')).toHaveValue(89000);
    await userEvent.click(screen.getByRole('button', { name: '전액 환불 기록' }));
    expect(post).toHaveBeenCalledWith('/households/1/transactions/70/refund', {
      amount: 89000,
      occurredOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      memo: null,
    });
    expect(onDone).toHaveBeenCalledWith(89000);
  });

  it('이미 일부 환불됐으면 남은 금액까지만, 넘기면 막는다', async () => {
    render(
      <RefundForm householdId={1} transaction={{ ...TX, refundedAmount: 50000 }} onDone={vi.fn()} onCancel={vi.fn()} />
    );
    const input = screen.getByLabelText('환불 금액');
    expect(input).toHaveValue(39000);
    expect(screen.getByText(/이미 50,000원 환불/)).toBeInTheDocument();
    await userEvent.clear(input);
    await userEvent.type(input, '40000');
    expect(screen.getByText('최대 39,000원까지 환불할 수 있어요.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '부분 환불 기록' })).toBeDisabled();
  });
});

describe('승인 취소 문자 → 환불', () => {
  const CANCEL_SMS = '[Web발신]\n신한카드 승인취소\n89,000원\n12/10 15:10 무신사';

  beforeEach(() => {
    get.mockReset().mockResolvedValue({ data: { transactions: [TX] } });
    post.mockReset().mockResolvedValue({ data: { id: 71 } });
  });

  async function paste(onParsed = vi.fn(), onRefunded = vi.fn()) {
    render(<SmsPasteBox onParsed={onParsed} householdId={1} onRefunded={onRefunded} />);
    await userEvent.click(screen.getByRole('button', { name: /카드 문자 붙여넣기/ }));
    const box = screen.getByRole('textbox');
    await userEvent.click(box);
    await userEvent.paste(CANCEL_SMS);
    return { onParsed, onRefunded };
  }

  it('같은 금액의 원래 지출을 찾아 보여주고, 고르면 환불로 기록한다', async () => {
    const { onRefunded } = await paste();
    expect(screen.getByText(/승인 취소 문자예요/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: '이 결제 환불로 기록' }));
    expect(get).toHaveBeenCalledWith('/households/1/transactions/refund-candidates', {
      params: { amount: 89000, date: expect.stringMatching(/-12-10$/) },
    });
    expect(post).toHaveBeenCalledWith('/households/1/transactions/70/refund', {
      amount: 89000,
      occurredOn: expect.stringMatching(/-12-10$/),
    });
    await waitFor(() => expect(onRefunded).toHaveBeenCalled());
    expect(screen.getByText(/환불로 기록했어요/)).toBeInTheDocument();
  });

  it('찾는 지출이 없으면 그렇다고 알려준다', async () => {
    get.mockResolvedValue({ data: { transactions: [] } });
    await paste();
    expect(await screen.findByText(/최근 90일 안에 89,000원 지출이 없어요/)).toBeInTheDocument();
  });
});
