import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../api/client';
import { useHousehold } from '../context/HouseholdContext';
import { useToast } from '../context/ToastContext';
import { Category, TransactionType } from '../types';
import LoadingScreen from '../components/LoadingScreen';

// 카테고리 관리: 추가 · 이름/색상 바꾸기 · 순서 바꾸기 · 데이트 카테고리 표시 · 삭제(내역을 다른 카테고리로 옮기거나 미분류로).
// 종류(지출/수입)는 바꿀 수 없다. 이미 쌓인 내역의 수입/지출과 어긋나기 때문.
const DEFAULT_COLOR = '#888888';

export default function CategoriesPage() {
  const { currentId } = useHousehold();
  const { showToast } = useToast();
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [type, setType] = useState<TransactionType>('expense');
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [moveTo, setMoveTo] = useState('');
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState(DEFAULT_COLOR);

  // 색상 선택기를 끌어 움직이는 동안 요청이 계속 나가지 않게, 멈추고 잠시 뒤 한 번만 저장한다.
  const colorTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const base = `/households/${currentId}/categories`;

  const load = useCallback(async () => {
    if (!currentId) return;
    const res = await api.get<{ categories: Category[] }>(`/households/${currentId}/categories`);
    setCategories(res.data.categories);
  }, [currentId]);

  useEffect(() => {
    load().catch((err) => showToast(getErrorMessage(err, '카테고리를 불러오지 못했어요.'), { tone: 'error' }));
  }, [load, showToast]);

  if (!categories) return <LoadingScreen />;

  const list = categories.filter((c) => c.type === type);

  async function run(action: () => Promise<unknown>, done: string | null) {
    setBusy(true);
    try {
      await action();
      if (done) showToast(done);
      await load();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, '처리하지 못했어요.'), { tone: 'error' });
      // 순서 바꾸기처럼 화면을 먼저 바꿔둔 경우 서버 상태로 되돌린다.
      await load().catch(() => {});
      return false;
    } finally {
      setBusy(false);
    }
  }

  function switchType(next: TransactionType) {
    setType(next);
    setEditingId(null);
    setDeletingId(null);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const added = await run(() => api.post(base, { name, type, color: newColor }), `"${name}" 카테고리를 추가했어요`);
    if (added) {
      setNewName('');
      setNewColor(DEFAULT_COLOR);
    }
  }

  function startEdit(c: Category) {
    setDeletingId(null);
    setEditingId(c.id);
    setEditName(c.name);
  }

  async function saveName(c: Category) {
    const name = editName.trim();
    if (!name || name === c.name) {
      setEditingId(null);
      return;
    }
    if (await run(() => api.patch(`${base}/${c.id}`, { name }), '이름을 바꿨어요')) setEditingId(null);
  }

  function changeColor(c: Category, color: string) {
    clearTimeout(colorTimers.current.get(c.id));
    colorTimers.current.set(
      c.id,
      setTimeout(() => {
        colorTimers.current.delete(c.id);
        if (color.toLowerCase() !== c.color.toLowerCase()) run(() => api.patch(`${base}/${c.id}`, { color }), null);
      }, 500)
    );
  }

  function toggleDate(c: Category) {
    run(() => api.patch(`${base}/${c.id}`, { isDate: !c.isDate }), null);
  }

  function move(index: number, delta: -1 | 1) {
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    // 서버 응답을 기다리지 않고 먼저 보여준다 (실패하면 run이 다시 불러와 되돌린다).
    setCategories([...categories!.filter((c) => c.type !== type), ...next]);
    run(() => api.put(`${base}/order`, { type, ids: next.map((c) => c.id) }), null);
  }

  function startDelete(c: Category) {
    setEditingId(null);
    setDeletingId(c.id);
    setMoveTo('');
  }

  async function confirmDelete(c: Category) {
    const dest = list.find((o) => String(o.id) === moveTo);
    const url = dest ? `${base}/${c.id}?moveTo=${dest.id}` : `${base}/${c.id}`;
    const done = dest
      ? `"${c.name}" 카테고리를 지우고 내역을 "${dest.name}"(으)로 옮겼어요`
      : `"${c.name}" 카테고리를 지웠어요`;
    if (await run(() => api.delete(url), done)) setDeletingId(null);
  }

  return (
    <div className="page">
      <p className="muted small">
        <Link to="/household">← 가계부 설정</Link>
      </p>
      <h2>카테고리 관리</h2>

      <div className="card">
        <div className="type-toggle" role="group" aria-label="카테고리 종류">
          <button type="button" className={type === 'expense' ? 'active expense' : ''} onClick={() => switchType('expense')}>
            지출
          </button>
          <button type="button" className={type === 'income' ? 'active income' : ''} onClick={() => switchType('income')}>
            수입
          </button>
        </div>

        {list.length === 0 ? (
          <p className="muted">아직 {type === 'expense' ? '지출' : '수입'} 카테고리가 없어요.</p>
        ) : (
          <ul className="category-manage-list">
            {list.map((c, i) => (
              <li key={c.id} className="category-manage-item">
                <div className="category-manage-row">
                  <input
                    type="color"
                    className="category-color-input"
                    aria-label={`${c.name} 색상`}
                    defaultValue={c.color}
                    onChange={(e) => changeColor(c, e.target.value)}
                  />
                  {editingId === c.id ? (
                    <form
                      className="category-name-edit"
                      onSubmit={(e) => {
                        e.preventDefault();
                        saveName(c);
                      }}
                    >
                      <input
                        aria-label="새 이름"
                        value={editName}
                        maxLength={50}
                        autoFocus
                        onChange={(e) => setEditName(e.target.value)}
                        onKeyDown={(e) => e.key === 'Escape' && setEditingId(null)}
                      />
                      <button type="submit" disabled={busy}>
                        저장
                      </button>
                      <button type="button" onClick={() => setEditingId(null)}>
                        취소
                      </button>
                    </form>
                  ) : (
                    <span className="category-manage-name">
                      {c.name}
                      <span className="muted small"> · 내역 {c.transactionCount ?? 0}건</span>
                    </span>
                  )}

                  <span className="category-manage-actions">
                    <button
                      type="button"
                      aria-label={`${c.name} 위로`}
                      disabled={busy || i === 0}
                      onClick={() => move(i, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`${c.name} 아래로`}
                      disabled={busy || i === list.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      ↓
                    </button>
                    {editingId !== c.id && (
                      <button type="button" disabled={busy} onClick={() => startEdit(c)}>
                        이름 바꾸기
                      </button>
                    )}
                    <button type="button" className="danger" disabled={busy} onClick={() => startDelete(c)}>
                      삭제
                    </button>
                  </span>
                </div>

                {type === 'expense' && (
                  <label className="category-date-toggle small">
                    <input type="checkbox" checked={c.isDate} disabled={busy} onChange={() => toggleDate(c)} />
                    데이트 비용 통계에 포함
                  </label>
                )}

                {deletingId === c.id && (
                  <div className="category-delete-panel" role="group" aria-label={`${c.name} 삭제`}>
                    {(c.transactionCount ?? 0) > 0 ? (
                      <label className="small">
                        이 카테고리의 내역 {c.transactionCount}건은
                        <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} aria-label="옮길 카테고리">
                          <option value="">미분류로 두기</option>
                          {list
                            .filter((o) => o.id !== c.id)
                            .map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.name}(으)로 옮기기
                              </option>
                            ))}
                        </select>
                      </label>
                    ) : (
                      <p className="small">이 카테고리를 쓰는 내역은 없어요.</p>
                    )}
                    <p className="muted small">고정비·템플릿도 함께 옮겨지고, 이 카테고리에 정한 예산은 지워져요.</p>
                    <div className="category-delete-actions">
                      <button type="button" className="danger" disabled={busy} onClick={() => confirmDelete(c)}>
                        삭제하기
                      </button>
                      <button type="button" onClick={() => setDeletingId(null)}>
                        취소
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <form className="card category-add" onSubmit={add}>
        <h3>{type === 'expense' ? '지출' : '수입'} 카테고리 추가</h3>
        <div className="category-manage-row">
          <input
            type="color"
            className="category-color-input"
            aria-label="새 카테고리 색상"
            value={newColor}
            onChange={(e) => setNewColor(e.target.value)}
          />
          <input
            placeholder="예: 반려동물"
            aria-label="새 카테고리 이름"
            value={newName}
            maxLength={50}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button type="submit" disabled={busy || !newName.trim()}>
            추가
          </button>
        </div>
      </form>
    </div>
  );
}
