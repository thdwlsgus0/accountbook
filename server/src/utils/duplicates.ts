import { RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { memoKey } from './recurringDetect.js';

// 같은 지출이 여러 경로(직접 입력, 카드 문자 붙여넣기, 템플릿 원탭, 고정비 자동 기록, 파일 가져오기)로
// 두 번 들어가는 것을 막기 위한 확인. 정산·예산 숫자가 틀어지는 가장 흔한 원인이다.

export interface DuplicateRow extends RowDataPacket {
  id: number;
  memo: string | null;
  userName: string;
  categoryName: string | null;
}

// 직접 기록할 때: 같은 날 같은 금액의 지출이 이미 있는지. 같은 날 커피를 두 번 사는 것처럼 진짜 두 건일 수도
// 있어서 막지는 않고, 서버가 409로 알려주면 화면에서 "그래도 기록할지" 묻는다.
// 여러 카테고리로 나눈 결제는 조각 합계로도 비교한다 (마트 5만원을 3만+2만으로 나눈 뒤 카드 문자 5만원을 또 넣는 경우).
export async function findSameDayExpenses(householdId: number, occurredOn: string, amount: number) {
  const [rows] = await pool.query<DuplicateRow[]>(
    `SELECT t.id, t.memo, u.name AS userName, c.name AS categoryName
     FROM transactions t
     JOIN users u ON u.id = t.user_id
     LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.household_id = ? AND t.type = 'expense'
       AND ((t.occurred_on = ? AND t.amount = ?) OR t.bundle_id IN (
         SELECT b.bundle_id FROM transactions b
         WHERE b.household_id = ? AND b.occurred_on = ? AND b.bundle_id IS NOT NULL
         GROUP BY b.bundle_id HAVING SUM(b.amount) = ?
       ))
     ORDER BY t.id DESC
     LIMIT 5`,
    [householdId, occurredOn, amount, householdId, occurredOn, amount]
  );
  return rows;
}

const pad = (n: number) => String(n).padStart(2, '0');
const toDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const RECURRING_MATCH_DAYS = 3;
// 월급은 수당·공제에 따라 매달 조금씩 달라서, 수입 규칙은 금액이 ±20% 안이면 같은 건으로 본다.
export const INCOME_AMOUNT_TOLERANCE = 0.2;

interface RuleLike {
  type: 'income' | 'expense';
  amount: number;
  memo: string | null;
  category_id: number | null;
}

// 고정비 자동 기록 전에: 결제일 ±3일 안에 그 고정비를 이미 손으로(카드 문자·파일 가져오기 포함) 넣었는지.
// 같은 종류(지출/수입)이고, 금액이 같고(수입은 ±20%), 메모가 같거나(태그·공백·대소문자 무시) — 규칙에 메모가 없으면 카테고리가 같으면 같은 건으로 본다.
// 메모가 있는 규칙은 메모로만 비교한다: 같은 카테고리·같은 금액의 다른 고정비(구독 두 개 등)를 헷갈리지 않게.
export async function hasManualEntryForRule(householdId: number, rule: RuleLike, dueDate: string): Promise<boolean> {
  const [y, m, d] = dueDate.split('-').map(Number);
  const from = toDate(new Date(y, m - 1, d - RECURRING_MATCH_DAYS));
  const to = toDate(new Date(y, m - 1, d + RECURRING_MATCH_DAYS));
  const tolerance = rule.type === 'income' ? INCOME_AMOUNT_TOLERANCE : 0;
  const [rows] = await pool.query<(RowDataPacket & { memo: string | null; categoryId: number | null })[]>(
    `SELECT memo, category_id AS categoryId
     FROM transactions
     WHERE household_id = ? AND type = ? AND amount BETWEEN ? AND ? AND occurred_on BETWEEN ? AND ?`,
    [
      householdId,
      rule.type,
      Math.floor(rule.amount * (1 - tolerance)),
      Math.ceil(rule.amount * (1 + tolerance)),
      from,
      to,
    ]
  );
  const ruleKey = memoKey(rule.memo);
  return rows.some((r) =>
    ruleKey ? memoKey(r.memo) === ruleKey : rule.category_id !== null && r.categoryId === rule.category_id
  );
}
