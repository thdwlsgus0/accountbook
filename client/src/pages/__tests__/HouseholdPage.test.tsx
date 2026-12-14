import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../context/ToastContext';
import { HouseholdDetail } from '../../types';

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
const refresh = vi.fn();
const selectHousehold = vi.fn();
let me = { id: 1, name: '지수', email: null };

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return {
    ...actual,
    api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), delete: (...a: unknown[]) => del(...a) },
  };
});
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: me }) }));
vi.mock('../../context/HouseholdContext', () => ({
  useHousehold: () => ({ currentId: 10, refresh, selectHousehold }),
}));

const { default: HouseholdPage } = await import('../HouseholdPage');

const detail = (members: HouseholdDetail['members']): HouseholdDetail => ({
  id: 10,
  name: '우리집',
  inviteCode: 'ABC234',
  members,
});
const THREE = [
  { id: 1, name: '지수', email: null, role: 'owner' as const },
  { id: 2, name: '민호', email: null, role: 'member' as const },
  { id: 3, name: '서연', email: null, role: 'member' as const },
];

function setup(data: HouseholdDetail) {
  get.mockResolvedValue({ data });
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/household']}>
        <Routes>
          <Route path="/household" element={<HouseholdPage />} />
          <Route path="/" element={<p>대시보드</p>} />
          <Route path="/setup" element={<p>가계부 만들기</p>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>
  );
}

describe('가계부 설정 — 구성원 관리', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset().mockResolvedValue({ data: {} });
    del.mockReset().mockResolvedValue({});
    refresh.mockReset().mockResolvedValue([]);
    selectHousehold.mockReset();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  it('관리자는 다른 사람에게만 "관리자 넘기기·내보내기"가 보이고, 관리자라 나가기는 막혀 있다', async () => {
    me = { id: 1, name: '지수', email: null };
    setup(detail(THREE));
    expect(await screen.findByText('구성원 3명')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '내보내기' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: '새 코드 만들기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '가계부 나가기' })).toBeDisabled();
    expect(screen.getByText(/관리자를 넘긴 뒤에 나갈 수 있어요/)).toBeInTheDocument();
  });

  it('관리자가 내보내기를 누르면 확인 후 그 사람을 내보낸다', async () => {
    me = { id: 1, name: '지수', email: null };
    setup(detail(THREE));
    const [first] = await screen.findAllByRole('button', { name: '내보내기' });
    await userEvent.click(first);
    expect(del).toHaveBeenCalledWith('/households/10/members/2');
    expect(await screen.findByText('민호님을 내보냈어요')).toBeInTheDocument();
  });

  it('일반 구성원에게는 관리 버튼이 없고, 나가면 남은 가계부로 이동한다', async () => {
    me = { id: 2, name: '민호', email: null };
    refresh.mockResolvedValue([{ id: 20, name: '본가', inviteCode: 'X', role: 'member' }]);
    setup(detail(THREE));
    await screen.findByText('구성원 3명');
    expect(screen.queryByRole('button', { name: '내보내기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 코드 만들기' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '가계부 나가기' }));
    expect(post).toHaveBeenCalledWith('/households/10/leave');
    await waitFor(() => expect(selectHousehold).toHaveBeenCalledWith(20));
    expect(await screen.findByText('대시보드')).toBeInTheDocument();
  });

  it('나간 뒤 남은 가계부가 없으면 가계부 만들기 화면으로 간다', async () => {
    me = { id: 2, name: '민호', email: null };
    setup(detail(THREE));
    await userEvent.click(await screen.findByRole('button', { name: '가계부 나가기' }));
    expect(await screen.findByText('가계부 만들기')).toBeInTheDocument();
  });

  it('마지막 한 명은 나갈 수 없다', async () => {
    me = { id: 1, name: '지수', email: null };
    setup(detail([THREE[0]]));
    expect(await screen.findByText('마지막 구성원이라 나갈 수 없어요.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '가계부 나가기' })).toBeDisabled();
  });

  it('확인 창에서 취소하면 아무것도 하지 않는다', async () => {
    me = { id: 1, name: '지수', email: null };
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    setup(detail(THREE));
    const [first] = await screen.findAllByRole('button', { name: '관리자 넘기기' });
    await userEvent.click(first);
    expect(post).not.toHaveBeenCalled();
  });
});
