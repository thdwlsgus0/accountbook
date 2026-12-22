import { describe, expect, it } from 'vitest';
import { detectRecurring, DetectRow, memoKey } from '../src/utils/recurringDetect.js';

const TODAY = new Date(2026, 11, 12); // 2026-12-12
const row = (memo: string, occurredOn: string, amount: number, patch: Partial<DetectRow> = {}): DetectRow => ({
  memo,
  amount,
  occurredOn,
  categoryId: 5,
  splitType: 'shared',
  payerSharePercent: 50,
  ...patch,
});
const monthly = (memo: string, amount: number, day: number, months: string[]) =>
  months.map((m) => row(memo, `${m}-${String(day).padStart(2, '0')}`, amount));

describe('detectRecurring (고정비 자동 감지)', () => {
  it('3개월 이상 같은 날·같은 금액이면 후보, 이번 달 기록 여부도 알려준다', () => {
    const rows = monthly('넷플릭스', 17000, 5, ['2026-09', '2026-10', '2026-11', '2026-12']);
    expect(detectRecurring(rows, new Set(), TODAY)).toEqual([
      {
        type: 'expense',
        key: '넷플릭스',
        memo: '넷플릭스',
        amount: 17000,
        dayOfMonth: 5,
        categoryId: 5,
        splitType: 'shared',
        payerSharePercent: 50,
        monthsSeen: 4,
        recordedThisMonth: true,
      },
    ]);
  });

  it('2개월만 나오면 아직 후보가 아니다', () => {
    expect(detectRecurring(monthly('헬스장', 50000, 10, ['2026-10', '2026-11']), new Set(), TODAY)).toEqual([]);
  });

  it('한 달에 여러 번 가는 곳(스타벅스)은 고정비가 아니다', () => {
    const rows = [
      ...monthly('스타벅스', 4500, 3, ['2026-09', '2026-10', '2026-11']),
      row('스타벅스', '2026-11-20', 4500),
    ];
    expect(detectRecurring(rows, new Set(), TODAY)).toEqual([]);
  });

  it('금액이 15% 넘게 들쭉날쭉하면 뺀다, 조금 바뀐 요금은 최근 금액으로 제안한다', () => {
    const jumpy = [row('마트', '2026-09-07', 30000), row('마트', '2026-10-07', 80000), row('마트', '2026-11-07', 45000)];
    expect(detectRecurring(jumpy, new Set(), TODAY)).toEqual([]);
    const raised = [row('통신비', '2026-09-25', 55000), row('통신비', '2026-10-25', 55000), row('통신비', '2026-11-25', 59000)];
    expect(detectRecurring(raised, new Set(), TODAY)[0]).toMatchObject({ amount: 59000, dayOfMonth: 25, recordedThisMonth: false });
  });

  it('날짜가 6일 넘게 흩어지면 뺀다', () => {
    const rows = [row('미용실', '2026-09-02', 20000), row('미용실', '2026-10-15', 20000), row('미용실', '2026-11-28', 20000)];
    expect(detectRecurring(rows, new Set(), TODAY)).toEqual([]);
  });

  it('지난달·이번 달에 없으면(해지한 구독) 권하지 않는다', () => {
    expect(detectRecurring(monthly('왓챠', 7900, 1, ['2026-07', '2026-08', '2026-09']), new Set(), TODAY)).toEqual([]);
  });

  it('이미 고정비로 등록했거나 "아니에요"로 넘긴 메모는 뺀다 (태그·공백·대소문자 무시)', () => {
    const rows = monthly('YouTube Premium #구독', 14900, 18, ['2026-09', '2026-10', '2026-11']);
    expect(detectRecurring(rows, new Set([memoKey('youtube premium')]), TODAY)).toEqual([]);
    expect(detectRecurring(rows, new Set(), TODAY)[0].memo).toBe('YouTube Premium');
  });

  it('29~31일 결제는 고정비 규칙 범위(1~28일)에 맞춰 28일로 제안한다', () => {
    const rows = monthly('관리비', 120000, 30, ['2026-09', '2026-10', '2026-11']);
    expect(detectRecurring(rows, new Set(), TODAY)[0].dayOfMonth).toBe(28);
  });

  it('고정비 자동 기록으로 생긴 내역은 다시 제안하지 않는다', () => {
    expect(detectRecurring(monthly('(고정비 자동 등록)', 500000, 1, ['2026-10', '2026-11', '2026-12']), new Set(), TODAY)).toEqual([]);
  });

  it('금액이 큰 것부터 최대 5개', () => {
    const rows = ['A', 'B', 'C', 'D', 'E', 'F'].flatMap((m, i) => monthly(m, 1000 * (i + 1), 3, ['2026-10', '2026-11', '2026-12']));
    expect(detectRecurring(rows, new Set(), TODAY).map((s) => s.memo)).toEqual(['F', 'E', 'D', 'C', 'B']);
  });

  describe('고정 수입', () => {
    const income = (memo: string | null, occurredOn: string, amount: number, categoryId: number | null = 1) =>
      row(memo as string, occurredOn, amount, { type: 'income', categoryId });

    it('월급은 수당 때문에 금액이 조금씩 달라도(±20%) 후보이고, 키는 income:으로 지출과 구분된다', () => {
      const rows = [
        income('월급', '2026-09-25', 3000000),
        income('월급', '2026-10-24', 3450000), // +15%: 지출이면 빠질 폭
        income('월급', '2026-11-25', 2900000),
      ];
      const [s] = detectRecurring(rows, new Set(), TODAY);
      expect(s).toMatchObject({ type: 'income', key: 'income:월급', memo: '월급', amount: 2900000, dayOfMonth: 25 });
    });

    it('20%를 넘게 들쭉날쭉한 수입(보너스 달 등)은 뺀다', () => {
      const rows = [income('월급', '2026-09-25', 3000000), income('월급', '2026-10-25', 4500000), income('월급', '2026-11-25', 3000000)];
      expect(detectRecurring(rows, new Set(), TODAY)).toEqual([]);
    });

    it('메모 없이 카테고리만 고른 수입은 카테고리로 묶는다', () => {
      const rows = ['2026-09', '2026-10', '2026-11'].map((m) => income(null, `${m}-10`, 200000, 7));
      expect(detectRecurring(rows, new Set(), TODAY)).toMatchObject([{ type: 'income', key: 'income:cat:7', memo: '' }]);
      expect(detectRecurring(rows, new Set(['income:cat:7']), TODAY)).toEqual([]);
    });

    it('같은 메모라도 지출 쪽 "아니에요"는 수입 후보를 막지 않는다', () => {
      const rows = ['2026-09', '2026-10', '2026-11'].map((m) => income('용돈', `${m}-01`, 300000));
      expect(detectRecurring(rows, new Set(['용돈']), TODAY)).toHaveLength(1);
    });

    it('지출 후보와 함께 오면 지출 먼저, 종류별로 최대 5개', () => {
      const rows = [
        ...['A', 'B', 'C', 'D', 'E', 'F'].flatMap((name, i) => monthly(name, 10000 + i, 5, ['2026-09', '2026-10', '2026-11'])),
        ...['2026-09', '2026-10', '2026-11'].map((m) => income('월급', `${m}-25`, 3000000)),
      ];
      const result = detectRecurring(rows, new Set(), TODAY);
      expect(result.map((s) => s.type)).toEqual(['expense', 'expense', 'expense', 'expense', 'expense', 'income']);
    });
  });
});
