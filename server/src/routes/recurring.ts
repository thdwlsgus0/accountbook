import { Request, Response, Router } from "express";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../config/db.js";
import { requireAuth } from "../middlewares/auth.js";
import { requireHouseholdMember } from "../middlewares/household.js";
import { currentYearMonth } from "../utils/date.js";
import { invalidateRecurringSync } from "../utils/recurring.js";
import { detectRecurring, DetectRow, suggestionKey } from "../utils/recurringDetect.js";
import { parseSplit, SplitType } from "../utils/split.js";

const router = Router({ mergeParams: true });
router.use(requireAuth, requireHouseholdMember);

interface RecurringRow extends RowDataPacket {
  id: number;
  type: "income" | "expense";
  amount: number;
  memo: string | null;
  dayOfMonth: number;
  isActive: boolean;
  categoryId: number | null;
  categoryName: string | null;
  splitType: SplitType;
  payerSharePercent: number;
}

interface RecurringBody {
  type?: "income" | "expense";
  amount?: number;
  categoryId?: number | null;
  memo?: string | null;
  dayOfMonth?: number;
  splitType?: string;
  payerSharePercent?: number;
  // 고정비 자동 감지에서 등록할 때: 이 달(YYYY-MM)은 이미 손으로 기록했으니 자동 기록을 건너뛴다.
  // "이번 달"은 서버(UTC)가 아니라 사용자 기기 기준이라 클라이언트가 보낸다.
  skipMonth?: string;
}

router.get("/", async (req: Request, res: Response) => {
  const [rows] = await pool.query<RecurringRow[]>(
    `SELECT r.id, r.type, r.amount, r.memo, r.day_of_month AS dayOfMonth,
            r.is_active AS isActive, r.category_id AS categoryId, c.name AS categoryName,
            r.split_type AS splitType, r.payer_share_percent AS payerSharePercent
     FROM recurring_transactions r
     LEFT JOIN categories c ON c.id = r.category_id
     WHERE r.household_id = ?
     ORDER BY r.day_of_month`,
    [req.householdId],
  );
  res.json({ recurring: rows });
});

router.post("/", async (req: Request<{}, {}, RecurringBody>, res: Response) => {
  const { type, amount, categoryId, memo, dayOfMonth } = req.body;
  if (
    !type ||
    !["income", "expense"].includes(type) ||
    !amount ||
    amount <= 0
  ) {
    return res
      .status(400)
      .json({ error: { message: "종류와 금액을 확인해주세요." } });
  }
  if (!dayOfMonth || dayOfMonth < 1 || dayOfMonth > 28) {
    return res
      .status(400)
      .json({
        error: {
          message:
            "매월 반복일은 1~28일 사이로 설정해주세요. (모든 달에 존재하는 날짜)",
        },
      });
  }
  const split = parseSplit(req.body);
  if (!split.ok) {
    return res.status(400).json({ error: { message: split.message } });
  }
  const { skipMonth } = req.body;
  if (skipMonth !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(skipMonth)) {
    return res.status(400).json({ error: { message: "건너뛸 달 형식을 확인해주세요." } });
  }

  // last_generated_month를 미리 그 달로 두면 자동 기록이 그 달을 이미 만든 것으로 보고 다음 달부터 기록한다.
  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO recurring_transactions
       (household_id, user_id, category_id, type, amount, memo, day_of_month, start_month, split_type, payer_share_percent,
        last_generated_month)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      req.householdId,
      req.userId,
      categoryId || null,
      type,
      amount,
      memo || null,
      dayOfMonth,
      currentYearMonth(),
      split.value.splitType,
      split.value.payerSharePercent,
      skipMonth ?? null,
    ],
  );
  invalidateRecurringSync(req.householdId);
  res.status(201).json({ id: result.insertId });
});

// 고정비 자동 감지: 최근 6개월 지출에서 매달 같은 날·비슷한 금액으로 나오는 것을 고정비 후보로 찾는다.
// 이미 고정비로 등록된 메모와 "아니에요"로 넘긴 메모는 뺀다. 판단 규칙은 utils/recurringDetect.ts.
router.get("/suggestions", async (req: Request, res: Response) => {
  const now = new Date();
  const since = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  const sinceDate = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, "0")}-01`;

  const [[rows], [rules], [dismissed]] = await Promise.all([
    pool.query<(RowDataPacket & DetectRow)[]>(
      `SELECT type, memo, amount, occurred_on AS occurredOn, category_id AS categoryId,
              split_type AS splitType, payer_share_percent AS payerSharePercent
       FROM transactions
       WHERE household_id = ? AND amount > 0 AND occurred_on >= ?
         AND refund_of IS NULL AND bundle_id IS NULL
         AND (type = 'income' OR (memo IS NOT NULL AND memo <> ''))`,
      [req.householdId, sinceDate],
    ),
    pool.query<RowDataPacket[]>(
      "SELECT type, memo, category_id AS categoryId FROM recurring_transactions WHERE household_id = ?",
      [req.householdId],
    ),
    pool.query<RowDataPacket[]>(
      "SELECT memo_key AS memoKey FROM recurring_suggestion_dismissals WHERE household_id = ?",
      [req.householdId],
    ),
  ]);

  const ignored = new Set<string>([
    ...rules.map((r) => suggestionKey(r.type, r.memo, r.categoryId)).filter((k): k is string => !!k),
    ...dismissed.map((d) => String(d.memoKey)),
  ]);
  res.json({ suggestions: detectRecurring(rows, ignored, now) });
});

// "아니에요": 이 메모는 고정비로 권하지 않는다 (가계부 구성원 모두에게).
router.post(
  "/suggestions/dismiss",
  async (req: Request<{}, {}, { key?: string }>, res: Response) => {
    const key = typeof req.body.key === "string" ? req.body.key.trim() : "";
    if (!key || key.length > 255) {
      return res.status(400).json({ error: { message: "잘못된 요청입니다." } });
    }
    await pool.query(
      "INSERT IGNORE INTO recurring_suggestion_dismissals (household_id, memo_key) VALUES (?, ?)",
      [req.householdId, key],
    );
    res.status(204).end();
  },
);

router.patch(
  "/:id",
  async (
    req: Request<{ id: string }, {}, { isActive?: boolean }>,
    res: Response,
  ) => {
    const { isActive } = req.body;
    await pool.query(
      "UPDATE recurring_transactions SET is_active = ? WHERE id = ? AND household_id = ?",
      [!!isActive, req.params.id, req.householdId],
    );
    invalidateRecurringSync(req.householdId);
    res.status(204).end();
  },
);

router.delete("/:id", async (req: Request<{ id: string }>, res: Response) => {
  await pool.query(
    "DELETE FROM recurring_transactions WHERE id = ? AND household_id = ?",
    [req.params.id, req.householdId],
  );
  res.status(204).end();
});

export default router;
