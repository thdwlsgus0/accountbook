import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../context/ToastContext';
import { Category } from '../../types';

// 서버 대신: 11월에는 "11/15 아웃백 64,000원"이 이미 기록돼 있다.
const get = vi.fn();
const post = vi.fn();
vi.mock('../../api/client', () => ({
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
  getErrorMessage: (_e: unknown, fallback: string) => fallback,
}));

const { default: StatementImport } = await import('../StatementImport');

const categories: Category[] = [
  { id: 1, name: '식비', type: 'expense', color: '#f00', isDate: false },
  { id: 2, name: '카페/간식', type: 'expense', color: '#0f0', isDate: false },
];

const CSV = [
  '삼성카드 이용내역',
  '승인일자,가맹점명,승인금액(원)',
  '2026-11-15,아웃백 잠실점,"64,000"',
  '2026-11-14,스타벅스 강남점,"12,500"',
  '2026-11-10,쿠팡,-38900',
].join('\n');

function setup() {
  const onImported = vi.fn();
  render(
    <ToastProvider>
      <StatementImport householdId={1} categories={categories} onImported={onImported} />
    </ToastProvider>
  );
  return onImported;
}

async function upload() {
  await userEvent.click(screen.getByRole('button', { name: /카드·은행 내역 가져오기/ }));
  const input = document.getElementById('statement-file') as HTMLInputElement;
  await userEvent.upload(input, new File([CSV], 'samsung.csv', { type: 'text/csv' }));
  await screen.findByRole('table');
}

describe('StatementImport', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    get.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith('/memo-categories')
          ? { memoCategories: [{ memo: '스타벅스', type: 'expense', categoryId: 2, count: 3 }] }
          : { transactions: [{ occurredOn: '2026-11-15', amount: 64000, type: 'expense' }] },
      })
    );
    post.mockResolvedValue({ data: { inserted: 1 } });
  });

  it('파일을 올리면 새 내역만 골라 두고, 이미 있는 것·취소는 빼 둔다', async () => {
    setup();
    await upload();
    const [, ...bodyRows] = screen.getAllByRole('row');
    const status = bodyRows.map((r) => {
      const cells = within(r).getAllByRole('cell');
      return cells[cells.length - 1].textContent;
    });
    expect(status).toEqual(['이미 있음', '새 내역', '취소·환불']);
    const checked = bodyRows.map((r) => (within(r).getByRole('checkbox') as HTMLInputElement).checked);
    expect(checked).toEqual([false, true, false]);
    // 예전에 "스타벅스"를 카페/간식으로 기록한 적이 있어서 카테고리가 미리 골라져 있다
    expect(screen.getByLabelText('스타벅스 강남점 카테고리')).toHaveValue('2');
    expect(screen.getByRole('button', { name: '1건 · 12,500원 기록하기' })).toBeEnabled();
  });

  it('기록하면 고른 줄만 한 번에 보내고 알려준다', async () => {
    const onImported = setup();
    await upload();
    await userEvent.click(screen.getByRole('button', { name: /기록하기/ }));
    await waitFor(() => expect(onImported).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith('/households/1/transactions/bulk', {
      items: [
        {
          type: 'expense',
          amount: 12500,
          occurredOn: '2026-11-14',
          memo: '스타벅스 강남점',
          categoryId: 2,
          paymentMethod: 'card',
          splitType: 'shared',
          payerSharePercent: 50,
        },
      ],
    });
    expect(await screen.findByText('1건 기록했어요')).toBeInTheDocument();
  });

  it('체크를 다시 켜면 "이미 있음"도 함께 기록할 수 있다', async () => {
    setup();
    await upload();
    await userEvent.click(screen.getByRole('checkbox', { name: '아웃백 잠실점 선택' }));
    expect(screen.getByRole('button', { name: '2건 · 76,500원 기록하기' })).toBeInTheDocument();
  });

  it('예전 바이너리 .xls는 다른 형식으로 저장해 달라고 안내한다', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: /카드·은행 내역 가져오기/ }));
    const input = document.getElementById('statement-file') as HTMLInputElement;
    const oldXls = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], 'old.xls');
    await userEvent.upload(input, oldXls);
    expect(await screen.findByText(/예전 엑셀\(.xls\) 형식/)).toBeInTheDocument();
  });
});
