import { Request, Response, Router } from 'express';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { requireAuth } from '../middlewares/auth.js';
import { requireHouseholdMember } from '../middlewares/household.js';
import { roundUpBudget } from '../utils/budget.js';
import { currentYearMonth, monthRange, previousYearMonth } from '../utils/date.js';

const router = Router({ mergeParams: true });
router.use(requireAuth, requireHouseholdMember);

interface BudgetRow extends RowDataPacket {
  categoryId: number;
  categoryName: string;
  amountLimit: number;
}

interface BudgetItem {
  categoryId?: unknown;
  amountLimit?: unknown;
}

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
// 추천 예산은 지난 몇 달의 평균으로 잡는다.
const SUGGESTION_MONTHS = 3;
const MAX_LIMIT = 1_000_000_000;

const isValidLimit = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_LIMIT;

// 이 가계부의 지출 카테고리 id 목록. 다른 가계부나 수입 카테고리에 예산이 붙지 않게 확인할 때 쓴다.
async function expenseCategoryIds(householdId: number): Promise<Set<number>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM categories WHERE household_id = ? AND type = 'expense'",
    [householdId]
  );
  return new Set(rows.map((r) => Number(r.id)));
}

const UPSERT_SQL = `INSERT INTO budgets (household_id, category_id, month, amount_limit)
     VALUES ?
     ON DUPLICATE KEY UPDATE amount_limit = VALUES(amount_limit)`;

router.get('/', async (req: Request, res: Response) => {
  const month = (req.query.month as string) || currentYearMonth();
  const [rows] = await pool.query<BudgetRow[]>(
    `SELECT b.category_id AS categoryId, c.name AS categoryName, b.amount_limit AS amountLimit
     FROM budgets b
     JOIN categories c ON c.id = b.category_id
     WHERE b.household_id = ? AND b.month = ?`,
    [req.householdId, month]
  );
  res.json({ month, budgets: rows });
});

// 한 카테고리의 예산 정하기.
router.put('/', async (req: Request<{}, {}, BudgetItem & { month?: unknown }>, res: Response) => {
  const { categoryId, month, amountLimit } = req.body;
  if (typeof month !== 'string' || !MONTH_PATTERN.test(month) || !isValidLimit(amountLimit)) {
    return res.status(400).json({ error: { message: '카테고리, 월, 예산 금액을 확인해주세요.' } });
  }
  if (!(await expenseCategoryIds(req.householdId!)).has(Number(categoryId))) {
    return res.status(400).json({ error: { message: '이 가계부의 지출 카테고리에만 예산을 정할 수 있어요.' } });
  }
  await pool.query(UPSERT_SQL, [[[req.householdId, categoryId, month, amountLimit]]]);
  res.status(204).end();
});

// 여러 카테고리의 예산을 한 번에 저장 (추천 금액 채운 뒤 "모두 저장").
router.put('/bulk', async (req: Request<{}, {}, { month?: unknown; items?: unknown }>, res: Response) => {
  const { month, items } = req.body;
  if (typeof month !== 'string' || !MONTH_PATTERN.test(month) || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: { message: '월과 저장할 예산을 확인해주세요.' } });
  }
  const allowed = await expenseCategoryIds(req.householdId!);
  const seen = new Set<number>();
  for (const item of items as BudgetItem[]) {
    const id = Number(item?.categoryId);
    if (!allowed.has(id) || seen.has(id) || !isValidLimit(item.amountLimit)) {
      return res.status(400).json({ error: { message: '저장할 예산을 확인해주세요.' } });
    }
    seen.add(id);
  }
  await pool.query(UPSERT_SQL, [
    (items as BudgetItem[]).map((i) => [req.householdId, Number(i.categoryId), month, i.amountLimit]),
  ]);
  res.status(204).end();
});

// 지난달 예산을 이번 달로 가져온다. 이번 달에 이미 정한 카테고리는 건드리지 않는다.
router.post('/copy', async (req: Request<{}, {}, { month?: unknown }>, res: Response) => {
  const { month } = req.body;
  if (typeof month !== 'string' || !MONTH_PATTERN.test(month)) {
    return res.status(400).json({ error: { message: '월을 확인해주세요.' } });
  }
  const from = previousYearMonth(month);
  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO budgets (household_id, category_id, month, amount_limit)
     SELECT prev.household_id, prev.category_id, ?, prev.amount_limit
     FROM budgets prev
     WHERE prev.household_id = ? AND prev.month = ?
       AND NOT EXISTS (
         SELECT 1 FROM budgets cur
         WHERE cur.household_id = prev.household_id AND cur.category_id = prev.category_id AND cur.month = ?
       )`,
    [month, req.householdId, from, month]
  );
  res.json({ from, copied: result.affectedRows });
});

// 추천 예산: 카테고리마다 지난달 예산과, 지난 3개월(이번 달 제외) 지출 평균, 그걸 올림한 추천 금액.
// 평균은 "가계부에 지출 기록이 있었던 달 수"로 나눈다. 쓰기 시작한 지 한 달 된 가계부가 3으로 나눠져
// 추천이 1/3로 작아지지 않게 하려는 것.
router.get('/suggestions', async (req: Request, res: Response) => {
  const month = (req.query.month as string) || currentYearMonth();
  if (!MONTH_PATTERN.test(month)) {
    return res.status(400).json({ error: { message: '월을 확인해주세요.' } });
  }
  let first = month;
  for (let i = 0; i < SUGGESTION_MONTHS; i++) first = previousYearMonth(first);
  const [start] = monthRange(first);
  const [end] = monthRange(month);
  const previousMonth = previousYearMonth(month);

  const [[spentRows], [monthRows], [prevRows]] = await Promise.all([
    pool.query<RowDataPacket[]>(
      `SELECT category_id AS categoryId, SUM(amount) AS total
       FROM transactions
       WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ? AND category_id IS NOT NULL
       GROUP BY category_id`,
      [req.householdId, start, end]
    ),
    pool.query<RowDataPacket[]>(
      `SELECT COUNT(DISTINCT DATE_FORMAT(occurred_on, '%Y-%m')) AS months
       FROM transactions
       WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ?`,
      [req.householdId, start, end]
    ),
    pool.query<RowDataPacket[]>(
      'SELECT category_id AS categoryId, amount_limit AS amountLimit FROM budgets WHERE household_id = ? AND month = ?',
      [req.householdId, previousMonth]
    ),
  ]);

  const months = Math.max(1, Number(monthRows[0]?.months ?? 0));
  const averages = new Map(spentRows.map((r) => [Number(r.categoryId), Math.round(Number(r.total) / months)]));
  const previous = new Map(prevRows.map((r) => [Number(r.categoryId), Number(r.amountLimit)]));
  const ids = new Set([...averages.keys(), ...previous.keys()]);

  res.json({
    month,
    previousMonth,
    basedOnMonths: Number(monthRows[0]?.months ?? 0),
    suggestions: [...ids].map((categoryId) => {
      const average = averages.get(categoryId) ?? 0;
      return {
        categoryId,
        previousLimit: previous.get(categoryId) ?? null,
        average,
        suggested: roundUpBudget(average),
      };
    }),
  });
});

export default router;
