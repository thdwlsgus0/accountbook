import { Request, Response, Router } from 'express';
import { RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { requireAuth } from '../middlewares/auth.js';
import { requireHouseholdMember } from '../middlewares/household.js';
import { syncRecurringTransactions } from '../utils/recurring.js';
import { currentYearMonth, monthRange, previousYearMonth } from '../utils/date.js';
import { computeBalances, computeTransfers } from '../utils/settlement.js';

const router = Router({ mergeParams: true });
router.use(requireAuth, requireHouseholdMember);

interface TotalsRow extends RowDataPacket {
  income: number;
  expense: number;
}

interface CategorySummaryRow extends RowDataPacket {
  categoryId: number;
  categoryName: string;
  categoryColor: string;
  spent: number;
  budgetLimit: number | null;
}

interface CategoryCompareRow extends RowDataPacket {
  categoryId: number;
  categoryName: string;
  categoryColor: string;
  current: number;
  previous: number;
}

interface DailyRow extends RowDataPacket {
  date: string;
  income: number;
  expense: number;
}

interface TotalsCompareRow extends RowDataPacket {
  currentIncome: number;
  currentExpense: number;
  previousIncome: number;
  previousExpense: number;
}

interface MemberPaidRow extends RowDataPacket {
  userId: number;
  userName: string;
  paid: number;
}

interface DateMonthlyRow extends RowDataPacket {
  month: number;
  total: number;
  count: number;
}

interface DateCategoryRow extends RowDataPacket {
  categoryId: number;
  categoryName: string;
  categoryColor: string;
  total: number;
}

interface DateTopRow extends RowDataPacket {
  id: number;
  occurredOn: string;
  amount: number;
  memo: string | null;
  categoryName: string;
}

interface SharedExpenseRow extends RowDataPacket {
  userId: number;
  amount: number;
  payerSharePercent: number;
}

router.get('/', async (req: Request, res: Response) => {
  await syncRecurringTransactions(req.householdId);
  const month = (req.query.month as string) || currentYearMonth();
  const [start, end] = monthRange(month);

  // 두 쿼리는 서로 기다릴 필요가 없어서 동시에 보낸다.
  const [[[totals]], [byCategory]] = await Promise.all([
    pool.query<TotalsRow[]>(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
         COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense
       FROM transactions
       WHERE household_id = ? AND occurred_on >= ? AND occurred_on < ?`,
      [req.householdId, start, end]
    ),
    // 예산이 걸려있거나(budgetLimit) 이번 달 지출이 있는(spent > 0) 카테고리만 반환한다.
    // 이번 달 지출을 (household_id, occurred_on) 인덱스로 먼저 모아서 카테고리에 붙인다.
    // (예전엔 카테고리마다 그 카테고리의 "전체 기간" 거래를 다 읽고 나서 이번 달만 걸러서, 기록이 쌓일수록 느려졌다)
    pool.query<CategorySummaryRow[]>(
      `SELECT c.id AS categoryId, c.name AS categoryName, c.color AS categoryColor,
              COALESCE(s.spent, 0) AS spent,
              b.amount_limit AS budgetLimit
       FROM categories c
       LEFT JOIN (
         SELECT category_id, SUM(amount) AS spent
         FROM transactions
         WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ?
         GROUP BY category_id
       ) s ON s.category_id = c.id
       LEFT JOIN budgets b ON b.category_id = c.id AND b.month = ? AND b.household_id = c.household_id
       WHERE c.household_id = ? AND c.type = 'expense' AND (s.spent > 0 OR b.amount_limit IS NOT NULL)
       ORDER BY spent DESC`,
      [req.householdId, start, end, month, req.householdId]
    ),
  ]);

  res.json({
    month,
    income: totals.income,
    expense: totals.expense,
    balance: totals.income - totals.expense,
    categories: byCategory.map((c) => ({
      ...c,
      isOverBudget: c.budgetLimit != null && c.spent > c.budgetLimit,
    })),
  });
});

// 통계 탭에서 쓰는 데이터: 지난달 대비 카테고리별 증감 + 날짜별 지출(캘린더용).
// "이번 달 가장 많이 쓴 카테고리 Top 3"는 categories가 이미 spent 내림차순이라 프론트에서 앞 3개만 쓰면 된다.
router.get('/insights', async (req: Request, res: Response) => {
  await syncRecurringTransactions(req.householdId);
  const month = (req.query.month as string) || currentYearMonth();
  const previousMonth = previousYearMonth(month);
  const [currentStart, currentEnd] = monthRange(month);
  const [previousStart] = monthRange(previousMonth);
  // previousStart ~ currentEnd는 지난달 1일부터 이번 달 말일 다음날까지, 즉 두 달치를 이어붙인 구간이다.
  // 이 구간으로 한 번만 훑고, 그 안에서 currentStart를 기준으로 "이번 달/지난달"을 나눈다.

  // 아래 네 쿼리는 서로 기다릴 필요가 없어서 동시에 보낸다.
  // 카테고리별 비교도 두 달치 지출을 (household_id, occurred_on) 인덱스로 먼저 모아서 카테고리에 붙인다.
  const categoriesQuery = pool.query<CategoryCompareRow[]>(
    `SELECT c.id AS categoryId, c.name AS categoryName, c.color AS categoryColor,
            s.current, s.previous
     FROM categories c
     JOIN (
       SELECT category_id,
              SUM(CASE WHEN occurred_on >= ? THEN amount ELSE 0 END) AS current,
              SUM(CASE WHEN occurred_on < ? THEN amount ELSE 0 END) AS previous
       FROM transactions
       WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ?
       GROUP BY category_id
     ) s ON s.category_id = c.id
     WHERE c.household_id = ? AND c.type = 'expense' AND (s.current > 0 OR s.previous > 0)
     ORDER BY s.current DESC`,
    [currentStart, currentStart, req.householdId, previousStart, currentEnd, req.householdId]
  );

  const dailyQuery = pool.query<DailyRow[]>(
    `SELECT DATE_FORMAT(occurred_on, '%Y-%m-%d') AS date,
            COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
            COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense
     FROM transactions
     WHERE household_id = ? AND occurred_on >= ? AND occurred_on < ?
     GROUP BY date
     ORDER BY date`,
    [req.householdId, currentStart, currentEnd]
  );

  // 이번 달 수입/지출을 지난달과 통째로 비교한다 (카테고리별이 아니라 전체 합계).
  const totalsQuery = pool.query<TotalsCompareRow[]>(
    `SELECT
       COALESCE(SUM(CASE WHEN occurred_on >= ? AND type = 'income' THEN amount ELSE 0 END), 0) AS currentIncome,
       COALESCE(SUM(CASE WHEN occurred_on >= ? AND type = 'expense' THEN amount ELSE 0 END), 0) AS currentExpense,
       COALESCE(SUM(CASE WHEN occurred_on < ? AND type = 'income' THEN amount ELSE 0 END), 0) AS previousIncome,
       COALESCE(SUM(CASE WHEN occurred_on < ? AND type = 'expense' THEN amount ELSE 0 END), 0) AS previousExpense
     FROM transactions
     WHERE household_id = ? AND occurred_on >= ? AND occurred_on < ?`,
    [currentStart, currentStart, currentStart, currentStart, req.householdId, previousStart, currentEnd]
  );

  // 이번 달 지출을 결제수단별로 나눈 합계. 결제수단을 안 고른 지출은 method = null("미지정")로 묶인다.
  // 결제수단마다 조건부 합계를 한 줄로 구하고, 0원인 결제수단은 빼서 큰 순서로 정렬한다.
  // (처음엔 GROUP BY payment_method였는데 배포 직후 500이 나서 바꿨다. 나중에 보니 원인은 쿼리가 아니라
  //  운영 DB에 컬럼이 아직 없었던 것이었고, 그 뒤로 db/migrate.ts가 배포 때 스키마를 맞춘다. 결과는 같다.)
  const paymentQuery = pool.query<
    (RowDataPacket & { card: number; cash: number; naverpay: number; unspecified: number })[]
  >(
    `SELECT
       COALESCE(SUM(CASE WHEN payment_method = 'card' THEN amount ELSE 0 END), 0) AS card,
       COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN amount ELSE 0 END), 0) AS cash,
       COALESCE(SUM(CASE WHEN payment_method = 'naverpay' THEN amount ELSE 0 END), 0) AS naverpay,
       COALESCE(SUM(CASE WHEN payment_method IS NULL THEN amount ELSE 0 END), 0) AS unspecified
     FROM transactions
     WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ?`,
    [req.householdId, currentStart, currentEnd]
  );

  const [[categories], [daily], [[totals]], [[paymentSums]]] = await Promise.all([
    categoriesQuery,
    dailyQuery,
    totalsQuery,
    paymentQuery,
  ]);
  const paymentMethods = [
    { method: 'card', total: Number(paymentSums.card) },
    { method: 'cash', total: Number(paymentSums.cash) },
    { method: 'naverpay', total: Number(paymentSums.naverpay) },
    { method: null, total: Number(paymentSums.unspecified) },
  ]
    .filter((p) => p.total > 0)
    .sort((a, b) => b.total - a.total);

  res.json({ month, previousMonth, categories, daily, totals, paymentMethods });
});

// 연간 데이트 비용 통계. 데이트/기념일 카테고리(is_date)로 표시된 카테고리의 지출만 모은다.
// - monthly: 1~12월 각각의 합계와 건수 (데이트가 없던 달도 0으로 채워서 12개를 항상 내려준다)
// - categories: 데이트 카테고리별 합계 (데이트 vs 기념일 비중 보기용)
// - top: 그해 가장 큰 데이트 지출 5건 (기념일 선물 같은 "큰 한 방"을 돌아보는 용도)
// - previousYearTotal: 작년 같은 기준 합계 (작년 대비 증감)
router.get('/date-stats', async (req: Request, res: Response) => {
  await syncRecurringTransactions(req.householdId);
  const year = Number(req.query.year) || new Date().getFullYear();
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return res.status(400).json({ error: { message: '연도를 확인해주세요.' } });
  }
  const start = `${year}-01-01`;
  const end = `${year + 1}-01-01`;
  const previousStart = `${year - 1}-01-01`;

  // 아래 네 쿼리는 서로 기다릴 필요가 없어서 동시에 보낸다.
  const monthlyQuery = pool.query<DateMonthlyRow[]>(
    `SELECT MONTH(t.occurred_on) AS month, SUM(t.amount) AS total, COUNT(*) AS count
     FROM transactions t
     JOIN categories c ON c.id = t.category_id AND c.is_date = TRUE
     WHERE t.household_id = ? AND t.type = 'expense' AND t.occurred_on >= ? AND t.occurred_on < ?
     GROUP BY month`,
    [req.householdId, start, end]
  );

  const categoriesQuery = pool.query<DateCategoryRow[]>(
    `SELECT c.id AS categoryId, c.name AS categoryName, c.color AS categoryColor, SUM(t.amount) AS total
     FROM transactions t
     JOIN categories c ON c.id = t.category_id AND c.is_date = TRUE
     WHERE t.household_id = ? AND t.type = 'expense' AND t.occurred_on >= ? AND t.occurred_on < ?
     GROUP BY c.id, c.name, c.color
     ORDER BY total DESC`,
    [req.householdId, start, end]
  );

  const topQuery = pool.query<DateTopRow[]>(
    `SELECT t.id, t.occurred_on AS occurredOn, t.amount, t.memo, c.name AS categoryName
     FROM transactions t
     JOIN categories c ON c.id = t.category_id AND c.is_date = TRUE
     WHERE t.household_id = ? AND t.type = 'expense' AND t.occurred_on >= ? AND t.occurred_on < ?
     ORDER BY t.amount DESC, t.occurred_on DESC
     LIMIT 5`,
    [req.householdId, start, end]
  );

  const previousQuery = pool.query<(RowDataPacket & { total: number })[]>(
    `SELECT COALESCE(SUM(t.amount), 0) AS total
     FROM transactions t
     JOIN categories c ON c.id = t.category_id AND c.is_date = TRUE
     WHERE t.household_id = ? AND t.type = 'expense' AND t.occurred_on >= ? AND t.occurred_on < ?`,
    [req.householdId, previousStart, start]
  );

  const [[monthlyRows], [categories], [top], [[previous]]] = await Promise.all([
    monthlyQuery,
    categoriesQuery,
    topQuery,
    previousQuery,
  ]);
  const monthly = Array.from({ length: 12 }, (_, i) => {
    const row = monthlyRows.find((r) => Number(r.month) === i + 1);
    return { month: i + 1, total: Number(row?.total ?? 0), count: Number(row?.count ?? 0) };
  });

  res.json({
    year,
    total: monthly.reduce((sum, m) => sum + m.total, 0),
    count: monthly.reduce((sum, m) => sum + m.count, 0),
    previousYearTotal: Number(previous.total),
    monthly,
    // SUM() 결과가 DECIMAL이라 mysql2가 문자열로 줄 수 있어서 숫자로 확정한다.
    categories: categories.map((c) => ({ ...c, total: Number(c.total) })),
    top,
  });
});

// 연말 결산 리포트("우리의 2026"). 한 해를 넘겨보는 카드에 필요한 숫자를 한 번에 모아 준다.
// 올해처럼 아직 안 끝난 해는 "오늘까지" 기준이다. 카드마다 쓰는 쿼리가 서로 독립적이라 동시에 돌린다.
type Row = RowDataPacket & Record<string, unknown>;
const num = (v: unknown) => Number(v ?? 0);

router.get('/yearly', async (req: Request, res: Response) => {
  await syncRecurringTransactions(req.householdId);
  const year = Number(req.query.year) || new Date().getFullYear();
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return res.status(400).json({ error: { message: '연도를 확인해주세요.' } });
  }
  const start = `${year}-01-01`;
  const end = `${year + 1}-01-01`;
  const prevStart = `${year - 1}-01-01`;
  const h = req.householdId;
  const q = async (sql: string, params: unknown[]) => (await pool.query<Row[]>(sql, params))[0];

  const [
    totalsRows,
    previousRows,
    monthlyRows,
    categoryRows,
    merchantRows,
    biggestRows,
    dateRows,
    memberRows,
    busiestRows,
    savingsRows,
    paymentRows,
  ] = await Promise.all([
    q(
      `SELECT COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense,
              COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
              COUNT(*) AS recordCount, COUNT(DISTINCT occurred_on) AS activeDays
       FROM transactions WHERE household_id = ? AND occurred_on >= ? AND occurred_on < ?`,
      [h, start, end]
    ),
    q(
      `SELECT COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense,
              COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income
       FROM transactions WHERE household_id = ? AND occurred_on >= ? AND occurred_on < ?`,
      [h, prevStart, start]
    ),
    q(
      `SELECT MONTH(occurred_on) AS m,
              COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense,
              COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income
       FROM transactions WHERE household_id = ? AND occurred_on >= ? AND occurred_on < ?
       GROUP BY m`,
      [h, start, end]
    ),
    q(
      `SELECT c.name, c.color, SUM(t.amount) AS total
       FROM transactions t JOIN categories c ON c.id = t.category_id
       WHERE t.household_id = ? AND t.type = 'expense' AND t.occurred_on >= ? AND t.occurred_on < ?
       GROUP BY c.id, c.name, c.color ORDER BY total DESC LIMIT 5`,
      [h, start, end]
    ),
    // 고정비 자동 기록은 "자주 간 곳"이 아니니 뺀다.
    q(
      `SELECT memo, COUNT(*) AS count, SUM(amount) AS total
       FROM transactions
       WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ?
         AND memo IS NOT NULL AND memo <> '' AND memo <> '(고정비 자동 등록)'
       GROUP BY memo HAVING COUNT(*) >= 2 ORDER BY count DESC, total DESC LIMIT 5`,
      [h, start, end]
    ),
    q(
      `SELECT t.memo, t.amount, t.occurred_on AS occurredOn, c.name AS categoryName
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.household_id = ? AND t.type = 'expense' AND t.occurred_on >= ? AND t.occurred_on < ?
       ORDER BY t.amount DESC, t.occurred_on DESC LIMIT 3`,
      [h, start, end]
    ),
    // 데이트 "횟수"는 건수가 아니라 데이트 지출이 있었던 날 수로 센다 (밥+카페+영화도 하루 데이트).
    q(
      `SELECT COUNT(DISTINCT t.occurred_on) AS days, COALESCE(SUM(t.amount), 0) AS total
       FROM transactions t JOIN categories c ON c.id = t.category_id AND c.is_date = TRUE
       WHERE t.household_id = ? AND t.type = 'expense' AND t.occurred_on >= ? AND t.occurred_on < ?`,
      [h, start, end]
    ),
    q(
      `SELECT u.id AS userId, u.name, COALESCE(p.paid, 0) AS paid, COALESCE(p.count, 0) AS count
       FROM household_members hm
       JOIN users u ON u.id = hm.user_id
       LEFT JOIN (
         SELECT user_id, SUM(amount) AS paid, COUNT(*) AS count
         FROM transactions
         WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ?
         GROUP BY user_id
       ) p ON p.user_id = hm.user_id
       WHERE hm.household_id = ?
       ORDER BY paid DESC`,
      [h, start, end, h]
    ),
    q(
      `SELECT occurred_on AS date, SUM(amount) AS total, COUNT(*) AS count
       FROM transactions
       WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ?
       GROUP BY occurred_on ORDER BY total DESC LIMIT 1`,
      [h, start, end]
    ),
    q(
      `SELECT COALESCE(SUM(sc.amount), 0) AS total, COUNT(*) AS count
       FROM savings_goal_contributions sc JOIN savings_goals g ON g.id = sc.goal_id
       WHERE g.household_id = ? AND sc.contributed_on >= ? AND sc.contributed_on < ?`,
      [h, start, end]
    ),
    // 결제수단별 합계 (insights와 같은 방식).
    q(
      `SELECT COALESCE(SUM(CASE WHEN payment_method = 'card' THEN amount ELSE 0 END), 0) AS card,
              COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN amount ELSE 0 END), 0) AS cash,
              COALESCE(SUM(CASE WHEN payment_method = 'naverpay' THEN amount ELSE 0 END), 0) AS naverpay,
              COALESCE(SUM(CASE WHEN payment_method IS NULL THEN amount ELSE 0 END), 0) AS unspecified
       FROM transactions
       WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ?`,
      [h, start, end]
    ),
  ]);

  const totals = totalsRows[0];
  const previous = previousRows[0];
  const payments = paymentRows[0];
  const busiest = busiestRows[0];

  res.json({
    year,
    expense: num(totals.expense),
    income: num(totals.income),
    recordCount: num(totals.recordCount),
    activeDays: num(totals.activeDays),
    previousExpense: num(previous.expense),
    previousIncome: num(previous.income),
    monthly: Array.from({ length: 12 }, (_, i) => {
      const row = monthlyRows.find((r) => num(r.m) === i + 1);
      return { month: i + 1, expense: num(row?.expense), income: num(row?.income) };
    }),
    topCategories: categoryRows.map((r) => ({ name: r.name, color: r.color, total: num(r.total) })),
    topMerchants: merchantRows.map((r) => ({ memo: r.memo, count: num(r.count), total: num(r.total) })),
    biggest: biggestRows.map((r) => ({
      memo: r.memo,
      amount: num(r.amount),
      occurredOn: r.occurredOn,
      categoryName: r.categoryName,
    })),
    dates: { days: num(dateRows[0].days), total: num(dateRows[0].total) },
    members: memberRows.map((r) => ({ userId: r.userId, name: r.name, paid: num(r.paid), count: num(r.count) })),
    busiestDay: busiest ? { date: busiest.date, total: num(busiest.total), count: num(busiest.count) } : null,
    savings: { total: num(savingsRows[0].total), count: num(savingsRows[0].count) },
    paymentMethods: [
      { method: 'card', total: num(payments.card) },
      { method: 'cash', total: num(payments.cash) },
      { method: 'naverpay', total: num(payments.naverpay) },
      { method: null, total: num(payments.unspecified) },
    ].filter((p) => p.total > 0),
  });
});

// 이번 달 "누가 누구에게 얼마" 정산 (N명).
// - members[].paid: 그 사람이 이번 달에 낸 지출 전체(공동+개인 합친 금액) — "내가 얼마 썼나" 보여주는 용도.
// - members[].balance: 정산 기준 받을 돈(+) / 보낼 돈(-). 전원 합은 항상 0.
// - 실제 정산은 "공동 지출(split_type='shared')"만 갖고 계산한다. 개인 지출(personal)은
//   전부 낸 사람 혼자 부담하는 거라 정산 대상에서 빠진다.
// - 건별로 누가 얼마씩 부담하는지(2명이면 낸 사람 payer_share_percent% : 상대, 3명 이상이면
//   기본값 50%는 균등 분할 등)는 utils/settlement.ts의 규칙을 따른다.
// - settlements: 송금 목록. 가장 많이 받을 사람과 가장 많이 보낼 사람을 짝지어 최대 (인원-1)번으로 끝난다.
router.get('/settlement', async (req: Request, res: Response) => {
  await syncRecurringTransactions(req.householdId);
  const month = (req.query.month as string) || currentYearMonth();
  const [start, end] = monthRange(month);

  // household_members에서 시작해서 LEFT JOIN해야, 이번 달에 한 번도 지출을 안 적은
  // 구성원도(paid = 0으로) 목록에 빠지지 않고 나온다.
  // 이번 달 지출을 (household_id, occurred_on) 인덱스로 먼저 사람별로 모아서 구성원에 붙인다.
  // (예전엔 구성원마다 그 사람의 "전체 기간" 거래를 다 읽고 나서 이번 달만 걸렀다)
  // 아래 공동 지출 조회와는 서로 기다릴 필요가 없어서 동시에 보낸다.
  const membersQuery = pool.query<MemberPaidRow[]>(
    `SELECT u.id AS userId, u.name AS userName, COALESCE(p.paid, 0) AS paid
     FROM household_members hm
     JOIN users u ON u.id = hm.user_id
     LEFT JOIN (
       SELECT user_id, SUM(amount) AS paid
       FROM transactions
       WHERE household_id = ? AND type = 'expense' AND occurred_on >= ? AND occurred_on < ?
       GROUP BY user_id
     ) p ON p.user_id = hm.user_id
     WHERE hm.household_id = ?
     ORDER BY u.id`,
    [req.householdId, start, end, req.householdId]
  );

  // is_settled = FALSE: "더치페이"로 이미 그때그때 정산해버린 건은 여기서 또 계산하면
  // 중복으로 잡히니 빼야 한다.
  const sharedQuery = pool.query<SharedExpenseRow[]>(
    `SELECT user_id AS userId, amount, payer_share_percent AS payerSharePercent
     FROM transactions
     WHERE household_id = ? AND type = 'expense' AND split_type = 'shared' AND is_settled = FALSE
       AND occurred_on >= ? AND occurred_on < ?`,
    [req.householdId, start, end]
  );

  const [[members], [sharedExpenses]] = await Promise.all([membersQuery, sharedQuery]);

  // SUM()은 DECIMAL이라 mysql2가 문자열로 줄 수 있어서 숫자로 확정한다.
  const memberPaid = members.map((m) => ({ userId: m.userId, userName: m.userName, paid: Number(m.paid) }));
  const totalExpense = memberPaid.reduce((sum, m) => sum + m.paid, 0);
  const memberIds = memberPaid.map((m) => m.userId);

  const balances = computeBalances(sharedExpenses, memberIds);
  const nameOf = new Map(memberPaid.map((m) => [m.userId, m.userName]));
  const settlements = computeTransfers(balances).map((t) => ({
    fromUserId: t.fromUserId,
    fromUserName: nameOf.get(t.fromUserId)!,
    toUserId: t.toUserId,
    toUserName: nameOf.get(t.toUserId)!,
    amount: t.amount,
  }));

  res.json({
    month,
    members: memberPaid.map((m) => ({ ...m, balance: balances.get(m.userId) ?? 0 })),
    totalExpense,
    settlements,
  });
});

export default router;
