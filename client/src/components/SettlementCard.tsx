import { useState } from 'react';
import { api, getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { MonthSettlement, Settlement, SettlementHistoryMonth, SettlementPayment } from '../types';
import { formatCurrency } from '../utils/format';

interface SettlementCardProps {
  householdId: number;
  data: MonthSettlement;
  // 송금을 기록·확인·취소하면 정산 숫자를 다시 받도록 대시보드에 알린다
  onChanged: () => void;
}

function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${y}년 ${m}월`;
}

// 이번 달 정산 카드. "누가 누구에게 얼마"를 보여주고, 실제로 보냈는지·받았는지를 기록한다.
// - 보낼 사람에게: 송금 줄마다 "보냈어요" → 송금 기록(확인 대기)
// - 받을 사람에게: 확인 대기 송금마다 "받았어요" / "못 받았어요"
// 이미 보낸 송금은 서버가 빼고 남은 금액만 다시 계산해 주고, 남은 게 없고 모두 확인되면 "정산 끝".
export default function SettlementCard({ householdId, data, onChanged }: SettlementCardProps) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<SettlementHistoryMonth[] | null>(null);
  const { members, totalExpense, settlements, payments, settled } = data;

  async function loadHistory() {
    const res = await api.get<{ months: SettlementHistoryMonth[] }>(`/households/${householdId}/settlement-payments/history`);
    setHistory(res.data.months);
  }

  async function run(key: string, action: () => Promise<unknown>, done: string) {
    setBusy(key);
    try {
      await action();
      showToast(done);
      onChanged();
      if (historyOpen) loadHistory().catch(() => {});
    } catch (err) {
      showToast(getErrorMessage(err, '처리하지 못했어요.'), { tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  const markSent = (month: string, t: Settlement) =>
    run(
      `send-${month}-${t.fromUserId}-${t.toUserId}`,
      () => api.post(`/households/${householdId}/settlement-payments`, { month, toUserId: t.toUserId, amount: t.amount }),
      `${t.toUserName}님에게 ${formatCurrency(t.amount)} 보냈다고 기록했어요`
    );
  const confirm = (p: SettlementPayment) =>
    run(`pay-${p.id}`, () => api.post(`/households/${householdId}/settlement-payments/${p.id}/confirm`), '받았다고 확인했어요');
  const remove = (p: SettlementPayment, mine: boolean) =>
    run(
      `pay-${p.id}`,
      () => api.delete(`/households/${householdId}/settlement-payments/${p.id}`),
      mine ? '송금 기록을 취소했어요' : '못 받았다고 알렸어요. 다시 보내야 할 금액에 돌아갔어요'
    );

  const transferRow = (month: string, t: Settlement) => {
    const key = `send-${month}-${t.fromUserId}-${t.toUserId}`;
    return (
      <li key={key} className="settle-row">
        <span>
          <strong>{t.fromUserName}</strong>님 → <strong>{t.toUserName}</strong>님 <strong>{formatCurrency(t.amount)}</strong>
        </span>
        {user?.id === t.fromUserId ? (
          <button type="button" disabled={busy === key} onClick={() => markSent(month, t)}>
            보냈어요
          </button>
        ) : user?.id === t.toUserId ? (
          <span className="muted small">받으면 확인할 수 있어요</span>
        ) : null}
      </li>
    );
  };

  const paymentRow = (p: SettlementPayment) => {
    const toMe = user?.id === p.toUserId;
    const fromMe = user?.id === p.fromUserId;
    const key = `pay-${p.id}`;
    return (
      <li key={p.id} className="settle-row">
        <span>
          {p.fromUserName}님 → {p.toUserName}님 {formatCurrency(p.amount)}{' '}
          <span className={`status-badge ${p.status === 'confirmed' ? 'approved' : 'pending'}`}>
            {p.status === 'confirmed' ? '받음 ✓' : '확인 대기'}
          </span>
        </span>
        {p.status === 'sent' && (toMe || fromMe) && (
          <span className="settle-actions">
            {toMe && (
              <>
                <button type="button" disabled={busy === key} onClick={() => remove(p, false)}>
                  못 받았어요
                </button>
                <button type="submit" disabled={busy === key} onClick={() => confirm(p)}>
                  받았어요
                </button>
              </>
            )}
            {fromMe && (
              <button type="button" disabled={busy === key} onClick={() => remove(p, true)}>
                취소
              </button>
            )}
          </span>
        )}
      </li>
    );
  };

  return (
    <section className="card settlement-card">
      <h3>이번 달 정산</h3>

      {members.length < 2 ? (
        <p className="muted">같이 쓰는 사람이 가계부에 참여하면 누가 얼마 더 냈는지 자동으로 계산해드려요.</p>
      ) : (
        <>
          <ul className="settlement-members">
            {members.map((m) => (
              <li key={m.userId} className="settlement-member">
                <span className="navbar-avatar">{m.userName.slice(0, 1)}</span>
                <span className="settlement-member-name">{m.userName}</span>
                <span className="amount expense">{formatCurrency(m.paid)}</span>
                {m.balance !== 0 && (
                  <span className={`settlement-balance ${m.balance > 0 ? 'receive' : 'send'}`}>
                    {m.balance > 0 ? '받을 돈' : '보낼 돈'} {formatCurrency(Math.abs(m.balance))}
                  </span>
                )}
              </li>
            ))}
          </ul>

          {totalExpense === 0 && payments.length === 0 ? (
            <p className="muted small">이번 달 지출 내역이 아직 없어요.</p>
          ) : settlements.length > 0 ? (
            <div className="settlement-result">
              <ul className="settlement-transfers">{settlements.map((t) => transferRow(data.month, t))}</ul>
            </div>
          ) : settled ? (
            <p className="settlement-result settled">{payments.length > 0 ? '이번 달 정산 끝! 🎉' : '이미 딱 맞게 냈어요! 🎉'}</p>
          ) : (
            <p className="settlement-result">다 보냈어요. 받는 사람이 확인하면 정산이 끝나요.</p>
          )}

          {payments.length > 0 && (
            <div className="settle-payments">
              <p className="muted small">보낸 송금</p>
              <ul className="settlement-transfers">{payments.map(paymentRow)}</ul>
            </div>
          )}

          <button
            type="button"
            className="settle-history-toggle"
            aria-expanded={historyOpen}
            onClick={() => {
              const next = !historyOpen;
              setHistoryOpen(next);
              if (next) loadHistory().catch(() => setHistory([]));
            }}
          >
            {historyOpen ? '지난 정산 닫기' : '지난 정산 기록'}
          </button>
          {historyOpen && (
            <ul className="settle-history">
              {history === null ? (
                <li className="muted small">불러오는 중…</li>
              ) : history.filter((h) => h.month !== data.month).length === 0 ? (
                <li className="muted small">지난 6개월 동안 정산할 공동 지출이 없었어요.</li>
              ) : (
                history
                  .filter((h) => h.month !== data.month)
                  .map((h) => (
                    <li key={h.month} className="settle-history-month">
                      <div className="settle-history-head">
                        <strong>{monthLabel(h.month)}</strong>
                        {h.settled ? (
                          <span className="status-badge approved">정산 끝 ✓</span>
                        ) : h.remaining > 0 ? (
                          <span className="status-badge rejected">{formatCurrency(h.remaining)} 남음</span>
                        ) : (
                          <span className="status-badge pending">확인 대기</span>
                        )}
                      </div>
                      {h.settlements.length > 0 && (
                        <ul className="settlement-transfers">{h.settlements.map((t) => transferRow(h.month, t))}</ul>
                      )}
                      {h.payments.some((p) => p.status === 'sent') && (
                        <ul className="settlement-transfers">
                          {h.payments.filter((p) => p.status === 'sent').map(paymentRow)}
                        </ul>
                      )}
                    </li>
                  ))
              )}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
