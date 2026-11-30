import { describe, expect, it } from 'vitest';
import { RecurringRule } from '../types';
import { computeBudgetPace } from './budgetPace';

const rule = (patch: Partial<RecurringRule>): RecurringRule => ({
  id: 1,
  type: 'expense',
  amount: 500000,
  memo: '월세',
  dayOfMonth: 1,
  isActive: true,
  categoryId: 7,
  categoryName: '주거',
  splitType: 'shared',
  payerSharePercent: 50,
  ...patch,
});

// 2026년 11월은 30일까지
const NOV = (day: number) => new Date(2026, 10, day, 12, 0);
const food = (spent: number, budgetLimit: number | null = 400000) => ({ categoryId: 1, spent, budgetLimit });

describe('computeBudgetPace', () => {
  it('하루 평균으로 말일 예상액을 낸다 (15일에 20만원 → 30일에 40만원)', () => {
    expect(computeBudgetPace(food(200000), [], NOV(15))).toMatchObject({ projected: 400000, status: 'ok' });
  });

  it('예상이 예산을 넘으면 warn, 남은 날 하루에 쓸 수 있는 금액을 알려준다', () => {
    const pace = computeBudgetPace(food(300000), [], NOV(15))!;
    expect(pace.status).toBe('warn');
    expect(pace.projected).toBe(600000);
    // 남은 10만원을 오늘 포함 16일로 나눔
    expect(pace.dailyAllowance).toBe(6250);
  });

  it('이미 넘었으면 over, 하루 허용액은 없음', () => {
    expect(computeBudgetPace(food(410000), [], NOV(15))).toMatchObject({ status: 'over', dailyAllowance: null });
  });

  it('1일에 나간 월세는 하루 평균에 섞지 않는다 (말일 예상이 튀지 않게)', () => {
    const housing = { categoryId: 7, spent: 500000 + 30000, budgetLimit: 700000 };
    const pace = computeBudgetPace(housing, [rule({ dayOfMonth: 1 })], NOV(10))!;
    // 변동 지출 3만원 / 10일 × 남은 20일 = 6만원 → 53만 + 6만
    expect(pace.projected).toBe(590000);
    expect(pace.status).toBe('ok');
  });

  it('아직 안 온 결제일의 고정비는 말일 예상과 하루 허용액에 반영한다', () => {
    const pace = computeBudgetPace(
      { categoryId: 7, spent: 0, budgetLimit: 600000 },
      [rule({ dayOfMonth: 25, amount: 500000 })],
      NOV(10)
    )!;
    expect(pace.projected).toBe(500000);
    expect(pace.fixedUpcoming).toBe(500000);
    expect(pace.dailyAllowance).toBe(Math.floor(100000 / 21));
  });

  it('꺼진 고정비, 수입, 다른 카테고리 고정비는 무시한다', () => {
    const rules = [rule({ isActive: false }), rule({ type: 'income' }), rule({ categoryId: 99 })];
    const pace = computeBudgetPace({ categoryId: 7, spent: 100000, budgetLimit: 900000 }, rules, NOV(10))!;
    expect(pace.projected).toBe(300000);
    expect(pace.fixedUpcoming).toBe(0);
  });

  it('5일 전에는 예상이 흔들려서 confident가 아니다', () => {
    expect(computeBudgetPace(food(50000), [], NOV(4))!.confident).toBe(false);
    expect(computeBudgetPace(food(50000), [], NOV(5))!.confident).toBe(true);
  });

  it('말일에는 남은 날이 없어 예상 = 쓴 돈', () => {
    expect(computeBudgetPace(food(350000), [], NOV(30))).toMatchObject({ projected: 350000, dailyAllowance: 50000 });
  });

  it('예산이 없는 카테고리는 계산하지 않는다', () => {
    expect(computeBudgetPace(food(10000, null), [], NOV(15))).toBeNull();
  });
});
