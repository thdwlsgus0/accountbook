import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, ok } from './helpers/fakeDb.js';

vi.mock('../src/config/db.js', async () => ({ pool: (await import('./helpers/fakeDb.js')).fakeDb.pool }));

const { syncGoalAutoSaves } = await import('../src/utils/goalAuto.js');

const TODAY = new Date(2026, 11, 24); // 2026-12-24
const GOAL = { id: 3, target_amount: 1000000, current_amount: 400000, auto_amount: 100000, auto_day: 20, auto_user_id: 11 };

describe('목표 자동 적립', () => {
  beforeEach(() => fakeDb.reset());

  const setup = (goals: object[], claimed = 1) => {
    fakeDb.on(/FROM savings_goals\s+WHERE household_id = \? AND auto_amount IS NOT NULL/, goals);
    fakeDb.on(/UPDATE savings_goals SET auto_last_month = \?/, ok({ affectedRows: claimed }));
    fakeDb.on(/INSERT INTO savings_goal_contributions/, ok());
    fakeDb.on(/SET current_amount = current_amount \+ \?/, ok());
  };

  it('이번 달 적립일이 지났고 아직 안 했으면, 설정한 사람 이름으로 적립일 날짜에 적립한다', async () => {
    setup([GOAL]);
    expect(await syncGoalAutoSaves(1, TODAY)).toBe(1);
    // 오늘(24일)까지 적립일이 된 것, 이번 달에 아직 안 한 것, 다 안 채운 것만 찾는다
    const [find] = fakeDb.callsMatching(/auto_amount IS NOT NULL/);
    expect(find.params).toEqual([1, 24, '2026-12']);
    expect(find.sql).toContain('current_amount < target_amount');
    expect(fakeDb.callsMatching(/UPDATE savings_goals SET auto_last_month/)[0].params).toEqual(['2026-12', 3, '2026-12']);
    expect(fakeDb.callsMatching(/INSERT INTO savings_goal_contributions/)[0].params).toEqual([
      3,
      11,
      100000,
      '자동 적립',
      '2026-12-20',
    ]);
    expect(fakeDb.callsMatching(/current_amount \+ \?/)[0].params).toEqual([100000, 3]);
  });

  it('마지막 달은 남은 금액만 적립해 목표 금액에 딱 맞춘다', async () => {
    setup([{ ...GOAL, current_amount: 970000 }]);
    await syncGoalAutoSaves(1, TODAY);
    expect(fakeDb.callsMatching(/INSERT INTO savings_goal_contributions/)[0].params[2]).toBe(30000);
  });

  it('다른 요청이 먼저 이번 달 치를 가져갔으면 적립하지 않는다 (두 번 적립 방지)', async () => {
    setup([GOAL], 0);
    expect(await syncGoalAutoSaves(1, TODAY)).toBe(0);
    expect(fakeDb.callsMatching(/INSERT INTO savings_goal_contributions/)).toHaveLength(0);
  });
});
