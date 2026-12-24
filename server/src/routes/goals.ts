import { Request, Response, Router } from 'express';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { requireAuth } from '../middlewares/auth.js';
import { requireHouseholdMember } from '../middlewares/household.js';
import { syncGoalAutoSaves, yearMonth } from '../utils/goalAuto.js';

const router = Router({ mergeParams: true });
router.use(requireAuth, requireHouseholdMember);

interface GoalRow extends RowDataPacket {
  id: number;
  name: string;
  targetAmount: number;
  currentAmount: number;
  targetDate: string | null;
  createdAt: string;
  lastContributedOn: string | null;
  autoAmount: number | null;
  autoDay: number | null;
  autoUserName: string | null;
}

interface GoalBody {
  name?: string;
  targetAmount?: number;
  targetDate?: string | null;
}

interface ContributeBody {
  amount?: number;
  memo?: string | null;
  // 사용자 기준 오늘(YYYY-MM-DD). DB의 CURDATE()는 UTC라 한국 시간 1일 오전엔 지난달로 찍혀서,
  // "이번 달 저축했는지" 판단이 틀어지지 않게 클라이언트 날짜를 우선한다.
  contributedOn?: string;
}

router.get('/', async (req: Request, res: Response) => {
  // 이번 달 자동 적립일이 지난 목표가 있으면 먼저 적립하고 보여준다.
  await syncGoalAutoSaves(req.householdId!);
  const [rows] = await pool.query<GoalRow[]>(
    `SELECT g.id, g.name, g.target_amount AS targetAmount, g.current_amount AS currentAmount,
            g.target_date AS targetDate, g.created_at AS createdAt,
            (SELECT MAX(c.contributed_on) FROM savings_goal_contributions c WHERE c.goal_id = g.id)
              AS lastContributedOn,
            g.auto_amount AS autoAmount, g.auto_day AS autoDay, au.name AS autoUserName
     FROM savings_goals g
     LEFT JOIN users au ON au.id = g.auto_user_id
     WHERE g.household_id = ? ORDER BY g.created_at DESC`,
    [req.householdId]
  );
  res.json({ goals: rows });
});

router.post('/', async (req: Request<{}, {}, GoalBody>, res: Response) => {
  const { name, targetAmount, targetDate } = req.body;
  if (!name || !targetAmount || targetAmount <= 0) {
    return res.status(400).json({ error: { message: '목표 이름과 목표 금액을 확인해주세요.' } });
  }
  const [result] = await pool.query(
    'INSERT INTO savings_goals (household_id, name, target_amount, target_date) VALUES (?, ?, ?, ?)',
    [req.householdId, name, targetAmount, targetDate || null]
  );
  res.status(201).json({ id: (result as { insertId: number }).insertId });
});

router.post('/:id/contribute', async (req: Request<{ id: string }, {}, ContributeBody>, res: Response) => {
  const { amount, memo, contributedOn } = req.body;
  if (!amount || amount <= 0) {
    return res.status(400).json({ error: { message: '적립 금액은 0보다 커야 합니다.' } });
  }
  if (contributedOn !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(contributedOn)) {
    return res.status(400).json({ error: { message: '날짜를 확인해주세요.' } });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [[goal]] = await conn.query<GoalRow[]>(
      'SELECT * FROM savings_goals WHERE id = ? AND household_id = ? FOR UPDATE',
      [req.params.id, req.householdId]
    );
    if (!goal) {
      await conn.rollback();
      return res.status(404).json({ error: { message: '목표를 찾을 수 없습니다.' } });
    }

    await conn.query(
      `INSERT INTO savings_goal_contributions (goal_id, user_id, amount, memo, contributed_on)
       VALUES (?, ?, ?, ?, COALESCE(?, CURDATE()))`,
      [goal.id, req.userId, amount, memo || null, contributedOn ?? null]
    );
    await conn.query('UPDATE savings_goals SET current_amount = current_amount + ? WHERE id = ?', [
      amount,
      goal.id,
    ]);

    await conn.commit();
    res.status(201).json({ currentAmount: goal.currentAmount + amount });
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
});

// 자동 적립 켜기/바꾸기. 설정한 사람 이름으로 적립된다.
// 적립일이 이번 달에 이미 지났으면 기본은 다음 달부터(이번 달은 이미 손으로 넣었을 수 있어서),
// includeThisMonth: true면 이번 달 것도 바로 적립한다.
router.put(
  '/:id/auto',
  async (
    req: Request<{ id: string }, {}, { amount?: unknown; dayOfMonth?: unknown; includeThisMonth?: unknown }>,
    res: Response
  ) => {
    const { amount, dayOfMonth } = req.body;
    if (!Number.isInteger(amount) || (amount as number) <= 0) {
      return res.status(400).json({ error: { message: '매달 적립할 금액을 확인해주세요.' } });
    }
    if (!Number.isInteger(dayOfMonth) || (dayOfMonth as number) < 1 || (dayOfMonth as number) > 28) {
      return res.status(400).json({ error: { message: '적립일은 1~28일 중에서 골라주세요.' } });
    }
    const today = new Date();
    const alreadyPassed = (dayOfMonth as number) <= today.getDate();
    // auto_last_month를 이번 달로 두면 이번 달은 건너뛴다. NULL이면 적립일이 됐을 때(또는 지금) 적립한다.
    const lastMonth = alreadyPassed && req.body.includeThisMonth !== true ? yearMonth(today) : null;

    const [result] = await pool.query<ResultSetHeader>(
      `UPDATE savings_goals
       SET auto_amount = ?, auto_day = ?, auto_user_id = ?, auto_last_month = ?
       WHERE id = ? AND household_id = ?`,
      [amount, dayOfMonth, req.userId, lastMonth, req.params.id, req.householdId]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: { message: '목표를 찾을 수 없습니다.' } });
    }
    res.status(204).end();
  }
);

// 자동 적립 끄기. 지금까지 적립된 금액은 그대로 둔다.
router.delete('/:id/auto', async (req: Request<{ id: string }>, res: Response) => {
  await pool.query(
    `UPDATE savings_goals SET auto_amount = NULL, auto_day = NULL, auto_user_id = NULL, auto_last_month = NULL
     WHERE id = ? AND household_id = ?`,
    [req.params.id, req.householdId]
  );
  res.status(204).end();
});

router.delete('/:id', async (req: Request<{ id: string }>, res: Response) => {
  await pool.query('DELETE FROM savings_goals WHERE id = ? AND household_id = ?', [
    req.params.id,
    req.householdId,
  ]);
  res.status(204).end();
});

export default router;
