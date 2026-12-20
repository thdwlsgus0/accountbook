// 평균을 그대로 쓰면 "231,467원"처럼 애매하니, 넉넉하게 올려서 딱 떨어지게 만든다.
// 10만원 이상은 만원 단위, 그 아래는 천원 단위로 올림.
export function roundUpBudget(amount: number): number {
  if (amount <= 0) return 0;
  const unit = amount >= 100_000 ? 10_000 : 1_000;
  return Math.ceil(amount / unit) * unit;
}
