// 서버 API가 내려주는 JSON 응답 모양과 맞춰 둔 프론트엔드 공용 타입들.
// server/src/routes/*.ts 의 SELECT 컬럼 별칭(AS ...)과 이름을 맞춰야 한다.

export interface User {
  id: number;
  // 네이버에서 이메일 제공에 동의하지 않으면 null
  email: string | null;
  name: string;
}

export type TransactionType = 'income' | 'expense';

// 지출 결제수단. 수입이나 예전 내역처럼 고르지 않은 건 null("미지정").
export type PaymentMethod = 'card' | 'cash' | 'naverpay';

// 'shared'(공동 지출, 둘이 나눠 부담) / 'personal'(내 개인 지출, 정산 대상 제외)
export type SplitType = 'shared' | 'personal';

export interface Household {
  id: number;
  name: string;
  inviteCode: string;
  role: 'owner' | 'member';
}

export interface HouseholdMember {
  id: number;
  name: string;
  email: string | null;
  role: 'owner' | 'member';
}

export interface HouseholdDetail {
  id: number;
  name: string;
  inviteCode: string;
  members: HouseholdMember[];
}

export interface Category {
  id: number;
  name: string;
  type: TransactionType;
  color: string;
  // 데이트/기념일 카테고리인지. 이 카테고리 지출이 "연간 데이트 비용" 통계에 잡힌다.
  isDate: boolean;
  // 이 카테고리로 기록된 내역 수 (카테고리 목록 API가 함께 준다)
  transactionCount?: number;
}

export interface Transaction {
  id: number;
  type: TransactionType;
  amount: number;
  memo: string | null;
  occurredOn: string;
  categoryId: number | null;
  categoryName: string | null;
  categoryColor: string | null;
  userId: number;
  userName: string;
  splitType: SplitType;
  // split_type이 'shared'일 때, 낸 사람(userId)이 부담하는 비율(%). 50이면 1:1.
  payerSharePercent: number;
  // "더치페이"로 이미 그때그때 정산해버린 건이면 true. 월간 정산에서는 빠진다.
  isSettled: boolean;
  // 영수증 사진이 첨부돼 있는지. 사진 자체는 목록에 안 실리고, 볼 때 따로 받아온다.
  hasReceipt: boolean;
  paymentMethod: PaymentMethod | null;
  // 한 결제를 여러 카테고리로 나눈 조각이면 같은 묶음끼리 같은 값. 안 나눈 내역은 null.
  bundleId?: string | null;
  // 환불 기록이면 원래 지출의 id (금액은 음수). 아니면 null.
  refundOf?: number | null;
  // 이 지출에서 지금까지 환불된 금액 합계 (양수). 환불 없으면 0.
  refundedAmount?: number;
}

export interface RecurringRule {
  id: number;
  type: TransactionType;
  amount: number;
  memo: string | null;
  dayOfMonth: number;
  isActive: boolean;
  categoryId: number | null;
  categoryName: string | null;
  splitType: SplitType;
  payerSharePercent: number;
}

// 자주 쓰는 지출 템플릿. 누르면 name을 메모로 해서 오늘 지출로 바로 기록된다.
export interface ExpenseTemplate {
  id: number;
  name: string;
  amount: number;
  categoryId: number | null;
  categoryName: string | null;
  categoryColor: string | null;
  splitType: SplitType;
  payerSharePercent: number;
  paymentMethod: PaymentMethod | null;
}

export interface Budget {
  categoryId: number;
  categoryName: string;
  amountLimit: number;
}

// 예산 추천: 카테고리별 지난달 예산과 지난 몇 달 지출 평균, 그걸 올림한 추천 금액.
export interface BudgetSuggestion {
  categoryId: number;
  previousLimit: number | null;
  average: number;
  suggested: number;
}

export interface BudgetSuggestions {
  month: string;
  previousMonth: string;
  // 평균을 낸 달 수 (지출 기록이 있었던 달만 센다, 최대 3)
  basedOnMonths: number;
  suggestions: BudgetSuggestion[];
}

export interface CategorySummary {
  categoryId: number;
  categoryName: string;
  categoryColor: string;
  spent: number;
  budgetLimit: number | null;
  isOverBudget: boolean;
}

export interface MonthSummary {
  month: string;
  income: number;
  expense: number;
  balance: number;
  categories: CategorySummary[];
}

export interface SavingsGoal {
  id: number;
  name: string;
  targetAmount: number;
  currentAmount: number;
  targetDate: string | null;
  createdAt: string;
  // 마지막으로 적립한 날짜(YYYY-MM-DD). 한 번도 안 했으면 null. 저축 정체 리마인드에 쓴다.
  lastContributedOn: string | null;
  // 자동 적립 설정 (매달 autoDay일에 autoAmount원, autoUserName 이름으로). 안 켰으면 null.
  autoAmount?: number | null;
  autoDay?: number | null;
  autoUserName?: string | null;
}

export interface ApiError {
  error: {
    message: string;
  };
}

export interface CategoryComparison {
  categoryId: number;
  categoryName: string;
  categoryColor: string;
  current: number;
  previous: number;
}

export interface DailyTotal {
  date: string;
  income: number;
  expense: number;
}

export interface TotalsComparison {
  currentIncome: number;
  currentExpense: number;
  previousIncome: number;
  previousExpense: number;
}

export interface MemberPaid {
  userId: number;
  userName: string;
  paid: number;
  // 정산 기준 받을 돈(+) / 보낼 돈(-). 구성원 전체 합은 항상 0.
  balance: number;
}

export interface Settlement {
  fromUserId: number;
  fromUserName: string;
  toUserId: number;
  toUserName: string;
  amount: number;
}

// 정산 송금 기록. "보냈어요"를 누르면 sent, 받는 사람이 "받았어요"를 누르면 confirmed.
export interface SettlementPayment {
  id: number;
  fromUserId: number;
  fromUserName: string;
  toUserId: number;
  toUserName: string;
  amount: number;
  status: 'sent' | 'confirmed';
  sentAt: string;
  confirmedAt: string | null;
}

export interface MonthSettlement {
  month: string;
  // balance는 이미 보낸 송금을 뺀 뒤의 받을 돈(+) / 보낼 돈(-)
  members: MemberPaid[];
  totalExpense: number;
  sharedExpense: number;
  // 남은 "누가 누구에게 얼마" 송금 목록 (이미 보낸 송금을 뺀 뒤). 최대 (인원 - 1)건.
  settlements: Settlement[];
  payments: SettlementPayment[];
  // 남은 송금이 없고 보낸 송금도 모두 받았다고 확인됐으면 true
  settled: boolean;
}

// 지난 정산 기록 (/settlement-payments/history) 한 달치
export interface SettlementHistoryMonth {
  month: string;
  sharedExpense: number;
  remaining: number;
  settlements: Settlement[];
  payments: SettlementPayment[];
  settled: boolean;
}

export interface MonthInsights {
  month: string;
  previousMonth: string;
  categories: CategoryComparison[];
  daily: DailyTotal[];
  totals: TotalsComparison;
  // 이번 달 지출의 결제수단별 합계 (method가 null이면 미지정)
  paymentMethods: { method: PaymentMethod | null; total: number }[];
}

// 연간 데이트 비용 통계 (/summary/date-stats)
export interface DateStats {
  year: number;
  total: number;
  count: number;
  previousYearTotal: number;
  monthly: { month: number; total: number; count: number }[];
  categories: { categoryId: number; categoryName: string; categoryColor: string; total: number }[];
  top: { id: number; occurredOn: string; amount: number; memo: string | null; categoryName: string }[];
}

// "이거 사도 될까?" 요청. pending(대기) → approved/rejected, 요청자가 cancelled,
// 승인 후 실제로 사서 지출로 기록하면 purchased.
export type PurchaseRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'purchased';

export interface PurchaseRequest {
  id: number;
  title: string;
  amount: number;
  categoryId: number | null;
  categoryName: string | null;
  splitType: SplitType;
  payerSharePercent: number;
  status: PurchaseRequestStatus;
  requesterId: number;
  requesterName: string;
  responderName: string | null;
  responseNote: string | null;
  respondedAt: string | null;
  createdAt: string;
}

// 연말 결산 리포트 (/summary/yearly). 아직 안 끝난 해는 오늘까지 기준.
export interface YearlyReport {
  year: number;
  expense: number;
  income: number;
  recordCount: number;
  // 하나라도 기록이 있었던 날 수
  activeDays: number;
  previousExpense: number;
  previousIncome: number;
  monthly: { month: number; expense: number; income: number }[];
  topCategories: { name: string; color: string; total: number }[];
  // 메모(가게)별 지출 횟수 상위 5개 (2번 이상 간 곳만)
  topMerchants: { memo: string; count: number; total: number }[];
  biggest: { memo: string | null; amount: number; occurredOn: string; categoryName: string | null }[];
  // 데이트 카테고리 지출이 있었던 날 수와 합계
  dates: { days: number; total: number };
  members: { userId: number; name: string; paid: number; count: number }[];
  busiestDay: { date: string; total: number; count: number } | null;
  savings: { total: number; count: number };
  paymentMethods: { method: PaymentMethod | null; total: number }[];
}

// 고정비 자동 감지 후보 (/recurring/suggestions)
export interface RecurringSuggestion {
  // 고정비(지출)인지 고정 수입인지
  type: TransactionType;
  key: string;
  // 메모 없이 카테고리로 묶인 수입이면 빈 문자열 (화면에서는 카테고리 이름을 보여준다)
  memo: string;
  amount: number;
  dayOfMonth: number;
  categoryId: number | null;
  splitType: SplitType;
  payerSharePercent: number;
  monthsSeen: number;
  // 이번 달 것을 이미 기록했는지 — 그렇다면 등록할 때 이번 달 자동 기록을 건너뛴다
  recordedThisMonth: boolean;
}
