import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../context/ToastContext';
import { Budget, BudgetSuggestions, Category } from '../../types';

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return {
    ...actual,
    api: {
      get: (...a: unknown[]) => get(...a),
      post: (...a: unknown[]) => post(...a),
      put: (...a: unknown[]) => put(...a),
    },
  };
});
vi.mock('../../context/HouseholdContext', () => ({ useHousehold: () => ({ currentId: 10 }) }));

const { default: BudgetsPage } = await import('../BudgetsPage');

const CATS: Category[] = [
  { id: 1, name: '식비', type: 'expense', color: '#f00', isDate: false },
  { id: 2, name: '카페', type: 'expense', color: '#0f0', isDate: false },
  { id: 3, name: '교통', type: 'expense', color: '#00f', isDate: false },
  { id: 9, name: '월급', type: 'income', color: '#999', isDate: false },
];

function setup(budgets: Budget[], suggestions: BudgetSuggestions['suggestions'], basedOnMonths = 3) {
  get.mockImplementation((url: string, opts?: { params?: { month?: string } }) => {
    const month = opts?.params?.month ?? '';
    if (url.endsWith('/categories')) return Promise.resolve({ data: { categories: CATS } });
    if (url.endsWith('/suggestions'))
      return Promise.resolve({ data: { month, previousMonth: '2026-11', basedOnMonths, suggestions } });
    return Promise.resolve({ data: { budgets } });
  });
  render(
    <ToastProvider>
      <BudgetsPage />
    </ToastProvider>
  );
}

const input = (name: string) => screen.getByLabelText(`${name} 예산`) as HTMLInputElement;

describe('예산 쉽게 잡기', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset().mockResolvedValue({ data: { copied: 2 } });
    put.mockReset().mockResolvedValue({});
  });

  it('지출 카테고리마다 지난달 예산·평균 힌트를 보여주고, 저장된 값이 그대로면 저장 버튼이 꺼져 있다', async () => {
    setup(
      [{ categoryId: 1, categoryName: '식비', amountLimit: 400000 }],
      [{ categoryId: 1, previousLimit: 400000, average: 352000, suggested: 360000 }]
    );
    await waitFor(() => expect(input('식비')).toHaveValue(400000));
    expect(screen.queryByLabelText('월급 예산')).not.toBeInTheDocument();
    expect(screen.getByText('지난달 40만원 · 평균 35.2만원')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '저장' }).every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  });

  it('지난달 예산 가져오기를 누르면 이번 달로 복사하고 다시 불러온다', async () => {
    setup([], [{ categoryId: 1, previousLimit: 400000, average: 0, suggested: 0 }]);
    await userEvent.click(await screen.findByRole('button', { name: '11월 예산 그대로 가져오기' }));
    expect(post).toHaveBeenCalledWith('/households/10/budgets/copy', { month: expect.stringMatching(/^\d{4}-\d{2}$/) });
    expect(await screen.findByText('11월 예산 2개를 가져왔어요')).toBeInTheDocument();
  });

  it('빈 칸만 추천 금액으로 채우고(저장은 아직), 모두 저장하면 한 번에 보낸다', async () => {
    setup(
      [{ categoryId: 1, categoryName: '식비', amountLimit: 400000 }],
      [
        { categoryId: 1, previousLimit: null, average: 352000, suggested: 360000 },
        { categoryId: 2, previousLimit: null, average: 30501, suggested: 31000 },
        { categoryId: 3, previousLimit: null, average: 80000, suggested: 80000 },
      ]
    );
    await userEvent.click(await screen.findByRole('button', { name: '빈 칸 2개 추천 금액으로 채우기' }));
    expect(input('식비')).toHaveValue(400000); // 이미 정한 건 그대로
    expect(input('카페')).toHaveValue(31000);
    expect(input('교통')).toHaveValue(80000);
    expect(put).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: '바꾼 예산 2개 모두 저장' }));
    expect(put).toHaveBeenCalledWith('/households/10/budgets/bulk', {
      month: expect.any(String),
      items: [
        { categoryId: 2, amountLimit: 31000 },
        { categoryId: 3, amountLimit: 80000 },
      ],
    });
  });

  it('한 줄의 추천 버튼은 그 칸만 채우고, 그 줄만 저장할 수 있다', async () => {
    setup([], [{ categoryId: 2, previousLimit: null, average: 30501, suggested: 31000 }]);
    await userEvent.click(await screen.findByRole('button', { name: '카페 추천 3.1만원 쓰기' }));
    expect(input('카페')).toHaveValue(31000);
    expect(screen.queryByRole('button', { name: /모두 저장/ })).not.toBeInTheDocument();
    const saveButtons = screen.getAllByRole('button', { name: '저장' });
    await userEvent.click(saveButtons[1]);
    expect(put).toHaveBeenCalledWith('/households/10/budgets', {
      categoryId: 2,
      month: expect.any(String),
      amountLimit: 31000,
    });
  });

  it('지난달 예산도 지출 기록도 없으면 빠르게 채우기를 보여주지 않는다', async () => {
    setup([], [], 0);
    await screen.findByLabelText('식비 예산');
    expect(screen.queryByText('빠르게 채우기')).not.toBeInTheDocument();
  });
});
