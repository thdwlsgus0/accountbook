import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../context/ToastContext';
import { RecurringSuggestion } from '../../types';

const get = vi.fn();
const post = vi.fn();
vi.mock('../../api/client', () => ({
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
  getErrorMessage: (_e: unknown, fallback: string) => fallback,
}));

const { default: RecurringSuggestions } = await import('../RecurringSuggestions');

const netflix: RecurringSuggestion = {
  key: '넷플릭스',
  memo: '넷플릭스',
  amount: 17000,
  dayOfMonth: 5,
  categoryId: 4,
  splitType: 'shared',
  payerSharePercent: 50,
  monthsSeen: 4,
  recordedThisMonth: true,
};
const phone: RecurringSuggestion = { ...netflix, key: '통신비', memo: '통신비', amount: 59000, dayOfMonth: 25, recordedThisMonth: false };

function setup(suggestions: RecurringSuggestion[]) {
  get.mockResolvedValue({ data: { suggestions } });
  const onAccepted = vi.fn();
  render(
    <ToastProvider>
      <RecurringSuggestions householdId={1} categories={[{ id: 4, name: '문화/여가', type: 'expense', color: '#000', isDate: false }]} onAccepted={onAccepted} />
    </ToastProvider>
  );
  return onAccepted;
}

describe('RecurringSuggestions', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset().mockResolvedValue({ data: { id: 1 } });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 12));
  });
  afterEach(() => vi.useRealTimers());

  it('후보가 없으면 아무것도 안 보인다', async () => {
    setup([]);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByText(/고정비로 등록할까요/)).not.toBeInTheDocument();
  });

  it('이번 달 것을 이미 기록했으면 이번 달 자동 기록을 건너뛰도록 등록한다 (중복 방지)', async () => {
    const onAccepted = setup([netflix]);
    expect(await screen.findByText(/매월 5일 · 17,000원 · 문화\/여가 · 최근 4개월/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '등록' }));
    expect(post).toHaveBeenCalledWith('/households/1/recurring', expect.objectContaining({ memo: '넷플릭스', dayOfMonth: 5, skipMonth: '2026-12' }));
    expect(await screen.findByText(/다음 달부터 매월 5일에 자동으로 기록돼요/)).toBeInTheDocument();
    expect(onAccepted).toHaveBeenCalled();
  });

  it('이번 달 것이 아직 없으면 건너뛰지 않는다', async () => {
    setup([phone]);
    await userEvent.click(await screen.findByRole('button', { name: '등록' }));
    expect(post.mock.calls[0][1].skipMonth).toBeUndefined();
    expect(await screen.findByText(/이번 달 25일부터 자동으로 기록돼요/)).toBeInTheDocument();
  });

  it('"아니에요"를 누르면 가계부 전체에 기억하고 목록에서 뺀다', async () => {
    setup([netflix, phone]);
    const [first] = await screen.findAllByRole('button', { name: '아니에요' });
    await userEvent.click(first);
    expect(post).toHaveBeenCalledWith('/households/1/recurring/suggestions/dismiss', { key: '넷플릭스' });
    await waitFor(() => expect(screen.queryByText('넷플릭스')).not.toBeInTheDocument());
    expect(screen.getByText('통신비')).toBeInTheDocument();
  });
});
