import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';

// 목표 자동 적립: "매달 25일에 10만원씩 제주도 여행 목표에".
// 고정비 자동 기록과 같은 방식이다. 배치/크론 없이, 목표 목록을 볼 때(대시보드·목표 화면) 이번 달 적립일이
// 지났는데 아직 안 한 목표를 찾아 그 자리에서 적립한다. 이번 달만 보고 놓친 달을 소급하지는 않는다.
// 여러 요청이 동시에 와도 auto_last_month 조건부 UPDATE로 "이번 달 치는 내가 한다"를 먼저 선점해서 한 번만 적립된다.
// 목표 금액을 다 채우면 더 적립하지 않고, 마지막 달은 남은 금액만 적립해 딱 맞게 끝낸다.

interface AutoGoalRow extends RowDataPacket {
  id: number;
  target_amount: number;
  current_amount: number;
  auto_amount: number;
  auto_day: number;
  auto_user_id: number;
}

export const AUTO_MEMO = '자동 적립';

export function yearMonth(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export async function syncGoalAutoSaves(householdId: number, today: Date = new Date()): Promise<number> {
  const thisMonth = yearMonth(today);
  const [goals] = await pool.query<AutoGoalRow[]>(
    `SELECT id, target_amount, current_amount, auto_amount, auto_day, auto_user_id
     FROM savings_goals
     WHERE household_id = ? AND auto_amount IS NOT NULL AND auto_day <= ?
       AND (auto_last_month IS NULL OR auto_last_month < ?)
       AND current_amount < target_amount`,
    [householdId, today.getDate(), thisMonth]
  );

  let saved = 0;
  for (const goal of goals) {
    const [claim] = await pool.query<ResultSetHeader>(
      `UPDATE savings_goals SET auto_last_month = ?
       WHERE id = ? AND (auto_last_month IS NULL OR auto_last_month < ?)`,
      [thisMonth, goal.id, thisMonth]
    );
    if (claim.affectedRows === 0) continue; // 다른 요청이 먼저 함

    const amount = Math.min(goal.auto_amount, goal.target_amount - goal.current_amount);
    const contributedOn = `${thisMonth}-${String(goal.auto_day).padStart(2, '0')}`;
    await pool.query(
      `INSERT INTO savings_goal_contributions (goal_id, user_id, amount, memo, contributed_on)
       VALUES (?, ?, ?, ?, ?)`,
      [goal.id, goal.auto_user_id, amount, AUTO_MEMO, contributedOn]
    );
    await pool.query('UPDATE savings_goals SET current_amount = current_amount + ? WHERE id = ?', [amount, goal.id]);
    saved++;
  }
  return saved;
}
