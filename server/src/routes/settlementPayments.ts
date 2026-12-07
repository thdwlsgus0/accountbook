import { Request, Response, Router } from 'express';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { requireAuth } from '../middlewares/auth.js';
import { requireHouseholdMember } from '../middlewares/household.js';
import { currentYearMonth, previousYearMonth } from '../utils/date.js';
import { getMonthSettlement } from '../utils/monthSettlement.js';
import { syncRecurringTransactions } from '../utils/recurring.js';

const router = Router({ mergeParams: true });
router.use(requireAuth, requireHouseholdMember);

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_AMOUNT = 100_000_000;

// "보냈어요": 내가 다른 구성원에게 그 달 정산으로 송금했다고 기록한다 (받는 사람이 확인하기 전까지 sent).
// 보낸 사람은 항상 로그인한 사람이라 남이 보낸 걸로 기록할 수는 없다.
router.post('/', async (req: Request<{}, {}, { month?: string; toUserId?: number; amount?: number }>, res: Response) => {
  const { month, toUserId, amount } = req.body;
  if (!month || !MONTH.test(month)) {
    return res.status(400).json({ error: { message: '어느 달 정산인지 확인해주세요.' } });
  }
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    return res.status(400).json({ error: { message: '보낸 금액을 확인해주세요.' } });
  }
  if (typeof toUserId !== 'number' || toUserId === req.userId) {
    return res.status(400).json({ error: { message: '받는 사람을 확인해주세요.' } });
  }
  const [member] = await pool.query<RowDataPacket[]>(
    'SELECT 1 FROM household_members WHERE household_id = ? AND user_id = ?',
    [req.householdId, toUserId]
  );
  if (member.length === 0) {
    return res.status(400).json({ error: { message: '이 가계부 구성원에게만 보낼 수 있어요.' } });
  }

  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO settlement_payments (household_id, month, from_user_id, to_user_id, amount)
     VALUES (?, ?, ?, ?, ?)`,
    [req.householdId, month, req.userId, toUserId, amount]
  );
  res.status(201).json({ id: result.insertId });
});

// "받았어요": 받는 사람만, 아직 확인 안 된 송금만 확인할 수 있다 (조건을 UPDATE에 걸어 동시에 눌러도 한 번만).
router.post('/:id/confirm', async (req: Request<{ id: string }>, res: Response) => {
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE settlement_payments SET status = 'confirmed', confirmed_at = NOW()
     WHERE id = ? AND household_id = ? AND to_user_id = ? AND status = 'sent'`,
    [req.params.id, req.householdId, req.userId]
  );
  if (result.affectedRows === 0) {
    return res.status(409).json({ error: { message: '받는 사람만, 아직 확인 안 한 송금만 확인할 수 있어요.' } });
  }
  res.status(204).end();
});

// 확인 전 송금 지우기: 보낸 사람은 "취소", 받는 사람은 "못 받았어요". 받았다고 확인된 송금은 지우지 않는다.
router.delete('/:id', async (req: Request<{ id: string }>, res: Response) => {
  const [result] = await pool.query<ResultSetHeader>(
    `DELETE FROM settlement_payments
     WHERE id = ? AND household_id = ? AND status = 'sent' AND (from_user_id = ? OR to_user_id = ?)`,
    [req.params.id, req.householdId, req.userId, req.userId]
  );
  if (result.affectedRows === 0) {
    return res.status(409).json({ error: { message: '확인 전인 내 송금만 지울 수 있어요.' } });
  }
  res.status(204).end();
});

// 지난 정산 기록: 이번 달 포함 최근 N개월(기본 6, 최대 12) 달마다 남은 금액·송금·정산 끝 여부.
// 공동 지출도 송금도 없던 달은 뺀다.
router.get('/history', async (req: Request, res: Response) => {
  await syncRecurringTransactions(req.householdId);
  const count = Math.min(12, Math.max(1, Number(req.query.months) || 6));
  const months: string[] = [currentYearMonth()];
  while (months.length < count) months.push(previousYearMonth(months[months.length - 1]));

  const results = await Promise.all(months.map((m) => getMonthSettlement(req.householdId, m)));
  res.json({
    months: results
      .filter((r) => r.sharedExpense > 0 || r.payments.length > 0)
      .map((r) => ({
        month: r.month,
        sharedExpense: r.sharedExpense,
        remaining: r.settlements.reduce((sum, t) => sum + t.amount, 0),
        settlements: r.settlements,
        payments: r.payments,
        settled: r.settled,
      })),
  });
});

export default router;
