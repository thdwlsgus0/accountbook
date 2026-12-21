import { SplitType } from '../types';

// 거래 목록에 붙이는 작은 배지 문구. 1:1(기본값)은 굳이 안 보여줘서 목록을 깔끔하게 둔다.
// - 개인 지출: "개인"
// - 비율이 다른 공동 지출: "6:4" 같은 식
// - 1:1 공동 지출: null (배지 없음)
export function splitBadgeLabel(splitType: SplitType, payerSharePercent: number): string | null {
  if (splitType === 'personal') return '개인';
  if (payerSharePercent === 50) return null;
  return `${payerSharePercent / 10}:${(100 - payerSharePercent) / 10}`;
}

export function formatCurrency(amount: number): string {
  return `${new Intl.NumberFormat('ko-KR').format(amount)}원`;
}

// 내역 목록의 금액 표시. 수입은 +, 지출은 -, 환불(음수 금액 지출)은 돈이 돌아온 거라 +로 보여준다.
export function signedAmount(t: { type: 'income' | 'expense'; amount: number }): string {
  if (t.type === 'income') return `+${formatCurrency(t.amount)}`;
  return t.amount < 0 ? `+${formatCurrency(-t.amount)}` : `-${formatCurrency(t.amount)}`;
}

// 금액에 붙일 색 클래스. 환불은 지출 칸에 있지만 들어온 돈이라 따로 표시한다.
export function amountClass(t: { type: 'income' | 'expense'; amount: number }): string {
  return t.type === 'expense' && t.amount < 0 ? 'refund' : t.type;
}

// 캘린더 칸처럼 좁은 공간에 쓰는 축약 표시. 1만원 이상이면 "3.5만" 식으로 줄인다.
export function formatCompactCurrency(amount: number): string {
  if (amount >= 10000) {
    const value = Math.round(amount / 1000) / 10;
    return `${value}만`;
  }
  return new Intl.NumberFormat('ko-KR').format(amount);
}

// 사용자 기기 시간대 기준 날짜(YYYY-MM-DD). toISOString()은 UTC라서 한국 시간 오전 9시 전엔 하루 전 날짜가 나온다.
export function localDateString(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
