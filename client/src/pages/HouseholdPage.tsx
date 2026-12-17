import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useHousehold } from '../context/HouseholdContext';
import { useToast } from '../context/ToastContext';
import { HouseholdDetail, HouseholdMember } from '../types';
import LoadingScreen from '../components/LoadingScreen';

// 가계부 설정: 초대 코드와 구성원 관리.
// - 누구나: 가계부 나가기 (관리자는 관리자를 넘긴 뒤에, 마지막 한 명은 나갈 수 없음)
// - 관리자만: 구성원 내보내기, 관리자 넘기기, 초대 코드 다시 만들기
// 나간 사람의 지난 기록은 그대로 남는다.
export default function HouseholdPage() {
  const { currentId, refresh, selectHousehold } = useHousehold();
  const { user } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<HouseholdDetail | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!currentId) return;
    const res = await api.get<HouseholdDetail>(`/households/${currentId}`);
    setDetail(res.data);
  }, [currentId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!detail || !user) return <LoadingScreen />;

  const me = detail.members.find((m) => m.id === user.id);
  const isOwner = me?.role === 'owner';
  const alone = detail.members.length <= 1;

  async function run(key: string, action: () => Promise<unknown>, done: string) {
    setBusy(key);
    try {
      await action();
      showToast(done);
      // 관리자 넘기기처럼 내 역할이 바뀌는 경우가 있어 가계부 목록(역할 포함)도 다시 받는다
      await Promise.all([load(), refresh()]);
    } catch (err) {
      showToast(getErrorMessage(err, '처리하지 못했어요.'), { tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  function removeMember(m: HouseholdMember) {
    if (!confirm(`${m.name}님을 가계부에서 내보낼까요? 지난 기록은 그대로 남아요.`)) return;
    run(`remove-${m.id}`, () => api.delete(`/households/${detail!.id}/members/${m.id}`), `${m.name}님을 내보냈어요`);
  }

  function transferOwner(m: HouseholdMember) {
    if (!confirm(`${m.name}님에게 관리자를 넘길까요? 나는 일반 구성원이 돼요.`)) return;
    run(
      `owner-${m.id}`,
      () => api.post(`/households/${detail!.id}/owner`, { userId: m.id }),
      `${m.name}님이 관리자가 됐어요`
    );
  }

  function regenerateCode() {
    if (!confirm('초대 코드를 새로 만들까요? 예전 코드로는 더 이상 들어올 수 없어요.')) return;
    run('code', () => api.post(`/households/${detail!.id}/invite-code`), '새 초대 코드를 만들었어요');
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(detail!.inviteCode);
      showToast('초대 코드를 복사했어요');
    } catch {
      showToast('복사하지 못했어요. 코드를 길게 눌러 복사해주세요.', { tone: 'error' });
    }
  }

  async function leave() {
    if (!confirm(`"${detail!.name}" 가계부에서 나갈까요? 다시 들어오려면 초대 코드가 필요해요.`)) return;
    setBusy('leave');
    try {
      await api.post(`/households/${detail!.id}/leave`);
      const remaining = await refresh();
      showToast('가계부에서 나갔어요');
      // 다른 가계부가 있으면 그쪽으로, 없으면 새로 만들거나 참여하는 화면으로
      if (remaining.length > 0) {
        selectHousehold(remaining[0].id);
        navigate('/');
      } else {
        navigate('/setup');
      }
    } catch (err) {
      showToast(getErrorMessage(err, '나가지 못했어요.'), { tone: 'error' });
      setBusy(null);
    }
  }

  const leaveBlockedReason = alone
    ? '마지막 구성원이라 나갈 수 없어요.'
    : isOwner
      ? '관리자는 다른 구성원에게 관리자를 넘긴 뒤에 나갈 수 있어요.'
      : null;

  return (
    <div className="page">
      <h2>{detail.name}</h2>

      <div className="card">
        <p className="muted small">초대 코드</p>
        <div className="invite-code-row">
          <p className="invite-code">{detail.inviteCode}</p>
          <button type="button" onClick={copyCode}>
            복사
          </button>
          {isOwner && (
            <button type="button" disabled={busy === 'code'} onClick={regenerateCode}>
              새 코드 만들기
            </button>
          )}
        </div>
        <p className="muted small">
          같이 쓸 사람에게 이 코드를 공유하세요. (최대 6명)
          {isOwner && ' 코드가 원하지 않는 사람에게 퍼졌다면 새 코드를 만드세요.'}
        </p>
      </div>

      <div className="card">
        <h3>구성원 {detail.members.length}명</h3>
        <ul className="member-list">
          {detail.members.map((m) => {
            const isMe = m.id === user.id;
            return (
              <li key={m.id} className="member-item">
                <span className="navbar-avatar">{m.name.slice(0, 1)}</span>
                <span className="member-name">
                  {m.name}
                  {isMe && <span className="muted small"> (나)</span>}
                </span>
                <span className={`member-role ${m.role}`}>{m.role === 'owner' ? '관리자' : '구성원'}</span>
                {isOwner && !isMe && (
                  <span className="member-actions">
                    <button type="button" disabled={busy !== null} onClick={() => transferOwner(m)}>
                      관리자 넘기기
                    </button>
                    <button type="button" className="danger" disabled={busy !== null} onClick={() => removeMember(m)}>
                      내보내기
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      <Link to="/categories" className="card household-link">
        <span>
          <strong>카테고리 관리</strong>
          <span className="muted small"> 추가 · 이름/색상 · 순서 · 삭제</span>
        </span>
        <span aria-hidden="true">›</span>
      </Link>

      <div className="card household-leave">
        <h3>가계부 나가기</h3>
        <p className="muted small">
          {leaveBlockedReason ?? '나가도 내가 남긴 지난 기록은 가계부에 그대로 남아요.'}
        </p>
        <button type="button" className="danger" disabled={!!leaveBlockedReason || busy !== null} onClick={leave}>
          가계부 나가기
        </button>
      </div>
    </div>
  );
}
