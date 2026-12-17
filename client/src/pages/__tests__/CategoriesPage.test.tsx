import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../context/ToastContext';
import { Category } from '../../types';

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
const put = vi.fn();
const del = vi.fn();

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return {
    ...actual,
    api: {
      get: (...a: unknown[]) => get(...a),
      post: (...a: unknown[]) => post(...a),
      patch: (...a: unknown[]) => patch(...a),
      put: (...a: unknown[]) => put(...a),
      delete: (...a: unknown[]) => del(...a),
    },
  };
});
vi.mock('../../context/HouseholdContext', () => ({ useHousehold: () => ({ currentId: 10 }) }));

const { default: CategoriesPage } = await import('../CategoriesPage');

const BASE = '/households/10/categories';
const CATS: Category[] = [
  { id: 1, name: '식비', type: 'expense', color: '#ff0000', isDate: false, transactionCount: 12 },
  { id: 2, name: '카페', type: 'expense', color: '#00ff00', isDate: false, transactionCount: 3 },
  { id: 3, name: '데이트', type: 'expense', color: '#0000ff', isDate: true, transactionCount: 0 },
  { id: 4, name: '월급', type: 'income', color: '#999999', isDate: false, transactionCount: 2 },
];

function setup(categories = CATS) {
  get.mockResolvedValue({ data: { categories } });
  render(
    <ToastProvider>
      <MemoryRouter>
        <CategoriesPage />
      </MemoryRouter>
    </ToastProvider>
  );
}

const rowOf = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

function axiosError(status: number, message: string) {
  const headers = new AxiosHeaders();
  return new AxiosError('fail', String(status), undefined, undefined, {
    status,
    statusText: '',
    headers,
    config: { headers },
    data: { error: { message } },
  });
}

describe('카테고리 관리', () => {
  beforeEach(() => {
    get.mockReset();
    for (const fn of [post, patch, put, del]) fn.mockReset().mockResolvedValue({ data: {} });
  });

  it('지출 카테고리를 순서대로 내역 건수와 함께 보여주고, 수입 탭으로 바꿀 수 있다', async () => {
    setup();
    expect(await screen.findByText('식비')).toBeInTheDocument();
    expect(screen.getByText(/내역 12건/)).toBeInTheDocument();
    expect(screen.queryByText('월급')).not.toBeInTheDocument();
    // 지출에만 데이트 표시가 있다
    expect(within(rowOf('데이트')).getByRole('checkbox')).toBeChecked();

    await userEvent.click(screen.getByRole('button', { name: '수입' }));
    expect(screen.getByText('월급')).toBeInTheDocument();
    expect(screen.queryByText('식비')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('지금 보고 있는 종류로 새 카테고리를 추가한다', async () => {
    setup();
    await screen.findByText('식비');
    await userEvent.click(screen.getByRole('button', { name: '수입' }));
    await userEvent.type(screen.getByLabelText('새 카테고리 이름'), ' 부업 ');
    await userEvent.click(screen.getByRole('button', { name: '추가' }));
    expect(post).toHaveBeenCalledWith(BASE, { name: '부업', type: 'income', color: '#888888' });
    expect(await screen.findByText('"부업" 카테고리를 추가했어요')).toBeInTheDocument();
    expect(screen.getByLabelText('새 카테고리 이름')).toHaveValue('');
  });

  it('이름이 겹치면 서버 안내를 보여주고 입력은 그대로 둔다', async () => {
    post.mockRejectedValue(axiosError(409, '같은 이름의 카테고리가 이미 있어요.'));
    setup();
    await screen.findByText('식비');
    await userEvent.type(screen.getByLabelText('새 카테고리 이름'), '식비');
    await userEvent.click(screen.getByRole('button', { name: '추가' }));
    expect(await screen.findByText('같은 이름의 카테고리가 이미 있어요.')).toBeInTheDocument();
    expect(screen.getByLabelText('새 카테고리 이름')).toHaveValue('식비');
  });

  it('이름을 바꾼다', async () => {
    setup();
    await screen.findByText('카페');
    await userEvent.click(within(rowOf('카페')).getByRole('button', { name: '이름 바꾸기' }));
    const input = screen.getByLabelText('새 이름');
    await userEvent.clear(input);
    await userEvent.type(input, '카페/간식{Enter}');
    expect(patch).toHaveBeenCalledWith(`${BASE}/2`, { name: '카페/간식' });
  });

  it('아래로 옮기면 그 종류 전체 순서를 보내고, 맨 끝은 더 내릴 수 없다', async () => {
    setup();
    await screen.findByText('식비');
    expect(screen.getByRole('button', { name: '식비 위로' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '데이트 아래로' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: '식비 아래로' }));
    expect(put).toHaveBeenCalledWith(`${BASE}/order`, { type: 'expense', ids: [2, 1, 3] });
  });

  it('데이트 통계 포함을 끄고 켠다', async () => {
    setup();
    await screen.findByText('식비');
    await userEvent.click(within(rowOf('식비')).getByRole('checkbox'));
    expect(patch).toHaveBeenCalledWith(`${BASE}/1`, { isDate: true });
  });

  it('삭제할 때 고른 카테고리로 내역을 옮긴다 (같은 종류만 고를 수 있음)', async () => {
    setup();
    await screen.findByText('식비');
    await userEvent.click(within(rowOf('식비')).getByRole('button', { name: '삭제' }));
    const select = screen.getByLabelText('옮길 카테고리');
    const options = within(select)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual(['미분류로 두기', '카페(으)로 옮기기', '데이트(으)로 옮기기']);

    await userEvent.selectOptions(select, '2');
    await userEvent.click(screen.getByRole('button', { name: '삭제하기' }));
    expect(del).toHaveBeenCalledWith(`${BASE}/1?moveTo=2`);
    expect(await screen.findByText('"식비" 카테고리를 지우고 내역을 "카페"(으)로 옮겼어요')).toBeInTheDocument();
  });

  it('옮길 곳을 고르지 않으면 미분류로 두고 지운다', async () => {
    setup();
    await screen.findByText('카페');
    await userEvent.click(within(rowOf('카페')).getByRole('button', { name: '삭제' }));
    await userEvent.click(screen.getByRole('button', { name: '삭제하기' }));
    expect(del).toHaveBeenCalledWith(`${BASE}/2`);
  });

  it('순서 저장이 실패하면 서버 순서로 되돌린다', async () => {
    put.mockRejectedValue(axiosError(409, '카테고리 목록이 바뀌었어요. 새로고침 후 다시 시도해주세요.'));
    setup();
    await screen.findByText('식비');
    await userEvent.click(screen.getByRole('button', { name: '식비 아래로' }));
    expect(await screen.findByText(/카테고리 목록이 바뀌었어요/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getAllByRole('listitem').map((li) => li.querySelector('.category-manage-name')?.firstChild?.textContent)).toEqual([
        '식비',
        '카페',
        '데이트',
      ])
    );
  });
});
