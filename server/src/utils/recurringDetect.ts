import { extractTags } from './tags.js';

// 고정비 자동 감지: 손으로(또는 카드 문자·파일로) 매달 기록하고 있는 지출 중 고정비로 등록할 만한 것을 찾는다.
// 같은 메모가 최근 6개월 중 3개월 이상, 한 달에 한 번씩, 비슷한 금액(±15%)·비슷한 날짜(6일 안쪽)에 나왔고,
// 최근까지 계속되고 있으면 후보로 본다. 스타벅스처럼 한 달에 여러 번 나오는 곳은 고정비가 아니라 뺀다.
// 수입(월급·용돈·임대료 수입 등)도 같은 방식으로 "고정 수입" 후보를 찾는다. 다른 점은:
// - 월급은 수당·공제로 매달 조금씩 달라서 금액 허용 폭을 ±20%로 넓게 본다
// - 월급은 메모 없이 "급여" 카테고리만 골라 기록하는 경우가 많아서, 메모가 없으면 카테고리로 묶는다

export interface DetectRow {
  type?: 'income' | 'expense'; // 없으면 지출
  memo: string | null;
  amount: number;
  occurredOn: string; // YYYY-MM-DD
  categoryId: number | null;
  splitType: 'shared' | 'personal';
  payerSharePercent: number;
}

export interface RecurringSuggestion {
  type: 'income' | 'expense';
  // "아니에요"로 넘길 때 이 값으로 기억한다. 지출은 비교용 메모(태그·공백·대소문자 무시) 그대로(예전 기록과 호환),
  // 수입은 "income:메모", 메모 없는 수입은 "income:cat:카테고리id".
  key: string;
  memo: string; // 가장 최근 기록의 메모(태그 뺀 것). 카테고리로 묶은 수입이면 빈 문자열
  amount: number; // 가장 최근 금액 (요금이 바뀌었으면 바뀐 금액으로 등록되게)
  dayOfMonth: number; // 1~28 (고정비 규칙이 허용하는 범위)
  categoryId: number | null;
  splitType: 'shared' | 'personal';
  payerSharePercent: number;
  monthsSeen: number;
  // 이번 달 것이 이미 기록돼 있는지 — 그렇다면 등록할 때 이번 달 자동 기록을 건너뛴다
  recordedThisMonth: boolean;
}

export const MIN_MONTHS = 3;
const AMOUNT_TOLERANCE = { expense: 0.15, income: 0.2 };
// 종류마다 최대 몇 개까지 권할지
const MAX_PER_TYPE = 5;
const MAX_DAY_SPREAD = 6;

function stripTags(memo: string): string {
  let text = memo;
  for (const tag of extractTags(memo)) text = text.replace(`#${tag}`, '');
  return text.replace(/\s+/g, ' ').trim();
}

export function memoKey(memo: string | null): string {
  return stripTags(memo ?? '').toLowerCase().replace(/\s+/g, '');
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

function mostCommon<T>(values: T[]): T {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

function monthOf(date: string): string {
  return date.slice(0, 7);
}

function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

// 후보를 묶고 기억하는 키. 지출은 예전 "아니에요" 기록과 맞게 메모 키 그대로 쓴다.
export function suggestionKey(type: 'income' | 'expense', memo: string | null, categoryId: number | null): string | null {
  const key = memoKey(memo);
  if (type === 'expense') return key || null;
  if (key) return `income:${key}`;
  return categoryId !== null ? `income:cat:${categoryId}` : null;
}

// rows: 최근 6개월 지출·수입 / ignoredKeys: 이미 등록된 고정비·고정 수입의 키 + "아니에요"로 넘긴 키
export function detectRecurring(rows: DetectRow[], ignoredKeys: Set<string>, today: Date): RecurringSuggestion[] {
  const thisMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const lastMonth = previousMonth(thisMonth);

  const groups = new Map<string, DetectRow[]>();
  for (const row of rows) {
    const key = suggestionKey(row.type ?? 'expense', row.memo, row.categoryId);
    if (!key || key.endsWith('(고정비자동등록)') || ignoredKeys.has(key)) continue;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const suggestions: RecurringSuggestion[] = [];
  for (const [key, list] of groups) {
    const type = list[0].type ?? 'expense';
    const byMonth = new Map<string, DetectRow[]>();
    for (const row of list) byMonth.set(monthOf(row.occurredOn), [...(byMonth.get(monthOf(row.occurredOn)) ?? []), row]);

    // 한 달에 두 번 이상 나온 달이 있으면 자주 가는 곳이지 고정비가 아니다
    if ([...byMonth.values()].some((r) => r.length > 1)) continue;
    if (byMonth.size < MIN_MONTHS) continue;

    // 최근까지 이어지는지: 이번 달이나 지난달에 있어야 한다 (해지한 구독을 권하지 않게)
    if (!byMonth.has(thisMonth) && !byMonth.has(lastMonth)) continue;

    const amounts = list.map((r) => r.amount);
    const mid = median(amounts);
    if (amounts.some((a) => Math.abs(a - mid) > mid * AMOUNT_TOLERANCE[type])) continue;

    const days = list.map((r) => Number(r.occurredOn.slice(8, 10)));
    if (Math.max(...days) - Math.min(...days) > MAX_DAY_SPREAD) continue;

    const latest = [...list].sort((a, b) => b.occurredOn.localeCompare(a.occurredOn))[0];
    suggestions.push({
      type,
      key,
      memo: stripTags(latest.memo ?? ''),
      amount: latest.amount,
      dayOfMonth: Math.min(28, Math.max(1, Math.round(median(days)))),
      categoryId: mostCommon(list.map((r) => r.categoryId)),
      splitType: mostCommon(list.map((r) => r.splitType)),
      payerSharePercent: mostCommon(list.map((r) => r.payerSharePercent)),
      monthsSeen: byMonth.size,
      recordedThisMonth: byMonth.has(thisMonth),
    });
  }
  // 금액이 큰 것부터 (월세·보험처럼 놓치면 아픈 것), 지출·수입 각각 최대 5개
  const sorted = suggestions.sort((a, b) => b.amount - a.amount);
  return [
    ...sorted.filter((s) => s.type === 'expense').slice(0, MAX_PER_TYPE),
    ...sorted.filter((s) => s.type === 'income').slice(0, MAX_PER_TYPE),
  ];
}
