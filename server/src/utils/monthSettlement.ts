import { RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { monthRange } from './date.js';
import { applyPayments, computeBalances, computeTransfers } from './settlement.js';

// 한 달 정산을 계산한다. 이번 달 정산 카드(/summary/settlement)와 지난 정산 기록(/settlement-payments/history)이
// 같은 규칙으로 계산하도록 여기 한 곳에 둔다.
// - 공동 지출만, 건별 분담 비율대로 잔액을 구하고 (utils/settlement.ts)
// - 그 달 정산으로 이미 보낸 송금(보냄/받음 확인 둘 다)을 빼서
// - 남은 송금 목록을 만든다.

interface MemberPaidRow extends RowDataPacket {
  userId: number;
  userName: string;
  paid: number;
}

interface SharedExpenseRow extends RowDataPacket {
  userId: number;
  amount: number;
  payerSharePercent: number;
}

interface PaymentRow extends RowDataPacket {
  id: number;
  fromUserId: number;
  toUserId: number;
  amount: number;
  status: 'sent' | 'confirmed';
  sentAt: string;
  confirmedAt: string | null;
}

export async function getMonthSettlement(householdId: number, month: string) {
  const [start, end] = monthRange(month);

  const [[members], [sharedExpenses], [payments]] = await Promise.all([
    // household_members에서 시작해서 LEFT JOIN해야, 이번 달에 한 번도 지출을 안 적은
    // 구성원도(paid = 0으로) 목록에 빠지지 않고 나온다.
    pool.query<MemberPaidRow[]>(
      `SELECT u.id AS userId, u.name AS userName, COALESCE(SUM(t.amount), 0) AS paid
       FROM household_members hm
       JOIN users u ON u.id = hm.user_id
       LEFT JOIN transactions t ON t.user_id = hm.user_id AND t.household_id = hm.household_id
         AND t.type = 'expense' AND t.occurred_on >= ? AND t.occurred_on < ?
       WHERE hm.household_id = ?
       GROUP BY u.id, u.name
       ORDER BY u.id`,
      [start, end, householdId]
    ),
    // is_settled = FALSE: "더치페이"로 이미 그때그때 정산해버린 건은 여기서 또 계산하면 중복으로 잡히니 뺀다.
    pool.query<SharedExpenseRow[]>(
      `SELECT user_id AS userId, amount, payer_share_percent AS payerSharePercent
       FROM transactions
       WHERE household_id = ? AND type = 'expense' AND split_type = 'shared' AND is_settled = FALSE
         AND occurred_on >= ? AND occurred_on < ?`,
      [householdId, start, end]
    ),
    pool.query<PaymentRow[]>(
      `SELECT id, from_user_id AS fromUserId, to_user_id AS toUserId, amount, status,
              sent_at AS sentAt, confirmed_at AS confirmedAt
       FROM settlement_payments
       WHERE household_id = ? AND month = ?
       ORDER BY id`,
      [householdId, month]
    ),
  ]);

  // SUM()은 DECIMAL이라 mysql2가 문자열로 줄 수 있어서 숫자로 확정한다.
  const memberPaid = members.map((m) => ({ userId: m.userId, userName: m.userName, paid: Number(m.paid) }));
  const totalExpense = memberPaid.reduce((sum, m) => sum + m.paid, 0);
  const memberIds = memberPaid.map((m) => m.userId);
  const nameOf = new Map(memberPaid.map((m) => [m.userId, m.userName]));

  const balances = applyPayments(computeBalances(sharedExpenses, memberIds), payments);
  const settlements = computeTransfers(balances).map((t) => ({
    fromUserId: t.fromUserId,
    fromUserName: nameOf.get(t.fromUserId)!,
    toUserId: t.toUserId,
    toUserName: nameOf.get(t.toUserId)!,
    amount: t.amount,
  }));

  return {
    month,
    members: memberPaid.map((m) => ({ ...m, balance: balances.get(m.userId) ?? 0 })),
    totalExpense,
    sharedExpense: sharedExpenses.reduce((sum, t) => sum + t.amount, 0),
    // 남은 송금 목록 (이미 보낸 송금을 뺀 뒤)
    settlements,
    payments: payments.map((p) => ({
      ...p,
      fromUserName: nameOf.get(p.fromUserId) ?? '(나간 구성원)',
      toUserName: nameOf.get(p.toUserId) ?? '(나간 구성원)',
    })),
    // 남은 송금이 없고, 보낸 송금도 모두 받았다고 확인됐으면 그 달 정산 끝
    settled: settlements.length === 0 && payments.every((p) => p.status === 'confirmed'),
  };
}
