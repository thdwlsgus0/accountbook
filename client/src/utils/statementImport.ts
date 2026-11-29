// 카드사·은행에서 내려받은 이용내역 표(행 배열)를 가계부 지출 후보로 바꾼다.
// 카드사마다 열 이름과 순서, 위쪽 안내 문구 줄 수, 날짜·금액 표기가 달라서 특정 형식에 맞추지 않고
// "열 이름에 어떤 말이 들어 있는지"로 날짜/가게/금액 열을 찾는다. 못 찾으면 화면에서 사용자가 직접 고른다.
// 파일을 표로 읽는 부분은 statementFile.ts, 여기는 표 → 지출 후보 변환만 한다 (순수 함수, 테스트 대상).

export type Cell = string | number | boolean | Date | null | undefined;

export interface ColumnMapping {
  date: number | null;
  merchant: number | null;
  amount: number | null;
  // 취소/승인 구분이 따로 있는 카드사가 있다 (없으면 null)
  status: number | null;
}

export interface DetectedTable {
  headerRow: number; // 헤더가 있는 행 번호 (0부터)
  headers: string[];
  mapping: ColumnMapping;
}

export interface ImportCandidate {
  rowIndex: number;
  occurredOn: string | null; // YYYY-MM-DD
  merchant: string;
  amount: number | null; // 항상 양수. 취소/환불은 isCancel로 표시
  isCancel: boolean;
  // 날짜·금액을 못 읽은 행 — 화면에서 회색으로 보여주고 기본으로 선택하지 않는다
  problem: string | null;
}

// 열 이름 후보. 앞에 있을수록 우선 (예: "이용일자"와 "결제일"이 둘 다 있으면 이용일자가 실제 쓴 날짜).
const HEADER_WORDS: Record<keyof ColumnMapping, string[]> = {
  date: ['이용일자', '이용일시', '이용일', '승인일자', '승인일시', '승인일', '거래일자', '거래일시', '거래일', '사용일자', '사용일', '날짜', '일자'],
  merchant: ['이용가맹점', '가맹점명', '가맹점', '이용처', '사용처', '상호', '거래내용', '내용', '적요'],
  amount: ['이용금액', '승인금액', '사용금액', '거래금액', '출금액', '결제금액', '금액'],
  status: ['취소여부', '취소구분', '승인구분', '거래구분', '상태', '구분'],
};

function normalizeHeader(value: Cell): string {
  return String(value ?? '').replace(/\s+/g, '').replace(/\(.*?\)/g, '');
}

// 열 이름 목록에서 각 역할에 맞는 열을 찾는다. 같은 열을 두 역할에 쓰지 않는다.
export function mapColumns(headers: string[]): ColumnMapping {
  const normalized = headers.map(normalizeHeader);
  const used = new Set<number>();
  const find = (words: string[]): number | null => {
    for (const word of words) {
      // 정확히 같은 이름을 먼저, 그다음 이름에 포함된 것
      const exact = normalized.findIndex((h, i) => !used.has(i) && h === word);
      const index = exact >= 0 ? exact : normalized.findIndex((h, i) => !used.has(i) && h.includes(word));
      if (index >= 0) {
        used.add(index);
        return index;
      }
    }
    return null;
  };
  const date = find(HEADER_WORDS.date);
  const amount = find(HEADER_WORDS.amount);
  const merchant = find(HEADER_WORDS.merchant);
  const status = find(HEADER_WORDS.status);
  return { date, merchant, amount, status };
}

// 위쪽 안내 문구("조회기간: …", "카드번호 …") 다음에 오는 진짜 헤더 줄을 찾는다.
// 날짜 열과 금액 열을 둘 다 찾을 수 있는 첫 줄을 헤더로 본다.
export function detectTable(rows: Cell[][]): DetectedTable | null {
  const limit = Math.min(rows.length, 40);
  for (let i = 0; i < limit; i++) {
    const headers = (rows[i] ?? []).map((c) => String(c ?? '').trim());
    if (headers.filter(Boolean).length < 2) continue;
    const mapping = mapColumns(headers);
    if (mapping.date !== null && mapping.amount !== null) return { headerRow: i, headers, mapping };
  }
  return null;
}

const pad = (n: number) => String(n).padStart(2, '0');

function isValidDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

// 엑셀은 날짜를 1900-01-00부터 센 날 수로 저장하기도 한다 (예: 46343 = 2026-11-17).
function fromExcelSerial(serial: number): string | null {
  if (serial < 20000 || serial > 80000) return null;
  const ms = Math.round((serial - 25569) * 86400 * 1000); // 25569 = 1970-01-01
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// "2026.11.17", "2026-11-17 14:02", "2026/11/17", "20261117", "26.11.17", "11/17"(연도 없음) 등을 읽는다.
// 연도가 없으면 올해로 보고, 그러면 미래가 되는 경우 작년으로 본다 (카드 문자 해석과 같은 규칙).
export function parseDate(value: Cell, now: Date = new Date()): string | null {
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  if (typeof value === 'number') return fromExcelSerial(value);
  const text = String(value ?? '').trim();
  if (!text) return null;

  let m = text.match(/^(\d{4})[.\-/년\s]+(\d{1,2})[.\-/월\s]+(\d{1,2})/);
  if (m && isValidDate(+m[1], +m[2], +m[3])) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;

  m = text.match(/^(\d{4})(\d{2})(\d{2})(?:\D|$)/);
  if (m && isValidDate(+m[1], +m[2], +m[3])) return `${m[1]}-${m[2]}-${m[3]}`;

  m = text.match(/^(\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:\D|$)/);
  if (m && isValidDate(2000 + +m[1], +m[2], +m[3])) return `${2000 + +m[1]}-${pad(+m[2])}-${pad(+m[3])}`;

  m = text.match(/^(\d{1,2})[.\-/월]\s*(\d{1,2})(?:일)?(?:\D|$)/);
  if (m) {
    const month = +m[1];
    const day = +m[2];
    let year = now.getFullYear();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    if (new Date(year, month - 1, day) > tomorrow) year -= 1;
    if (isValidDate(year, month, day)) return `${year}-${pad(month)}-${pad(day)}`;
  }
  return null;
}

// "12,500", "12500원", "-12,500", "(12,500)"(회계식 음수), 숫자 셀을 읽는다. 0이나 못 읽으면 null.
export function parseAmount(value: Cell): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0 ? Math.round(value) : null;
  const text = String(value ?? '').trim();
  if (!text) return null;
  const negative = /^-|^\(.*\)$|^△|^▲/.test(text);
  const digits = text.replace(/[^\d.]/g, '');
  if (!digits) return null;
  const n = Math.round(Number(digits));
  if (!Number.isFinite(n) || n === 0) return null;
  return negative ? -n : n;
}

// 표 → 지출 후보. 헤더 아래 행을 차례로 읽고, 합계/빈 줄은 건너뛴다.
export function toCandidates(rows: Cell[][], table: DetectedTable, now: Date = new Date()): ImportCandidate[] {
  const { mapping } = table;
  const at = (row: Cell[], index: number | null): Cell => (index === null ? null : row[index]);
  const result: ImportCandidate[] = [];

  for (let i = table.headerRow + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    if (row.every((c) => String(c ?? '').trim() === '')) continue;
    const merchant = String(at(row, mapping.merchant) ?? '').trim();
    const rawDate = at(row, mapping.date);
    // "합계", "소계", "총 이용금액" 같은 요약 줄은 거래가 아니다
    const firstText = row.map((c) => String(c ?? '')).join(' ');
    if (/^\s*(합\s*계|소\s*계|총\s*계|총\s*이용)/.test(firstText) || /^(합\s*계|소\s*계)$/.test(merchant)) continue;

    const occurredOn = parseDate(rawDate, now);
    const signed = parseAmount(at(row, mapping.amount));
    const statusText = String(at(row, mapping.status) ?? '');
    const isCancel = (signed !== null && signed < 0) || /취소|환불|반품/.test(statusText) || /취소|환불/.test(merchant);

    let problem: string | null = null;
    if (!occurredOn) problem = '날짜를 읽지 못했어요';
    else if (signed === null) problem = '금액을 읽지 못했어요';

    result.push({
      rowIndex: i,
      occurredOn,
      merchant: merchant || '(가맹점 없음)',
      amount: signed === null ? null : Math.abs(signed),
      isCancel,
      problem,
    });
  }
  return result;
}

// 이미 가계부에 있는 내역과 같은 건인지: 같은 날짜 + 같은 금액이면 중복으로 본다.
// (가게 이름은 카드 문자·직접 입력·파일마다 표기가 달라서 비교하지 않는다. 같은 날 같은 금액을 두 번 쓴 경우는
//  둘 다 중복으로 보일 수 있으니, 화면에서 체크를 다시 켤 수 있게 둔다)
export function duplicateKey(occurredOn: string, amount: number): string {
  return `${occurredOn}|${amount}`;
}

export function markDuplicates(
  candidates: ImportCandidate[],
  existing: { occurredOn: string; amount: number; type: string }[]
): Set<number> {
  // 같은 날 같은 금액이 여러 번이면 그 횟수만큼만 중복으로 센다
  const counts = new Map<string, number>();
  for (const e of existing) {
    if (e.type !== 'expense') continue;
    const key = duplicateKey(e.occurredOn, e.amount);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const dup = new Set<number>();
  for (const c of candidates) {
    if (!c.occurredOn || c.amount === null) continue;
    const key = duplicateKey(c.occurredOn, c.amount);
    const left = counts.get(key) ?? 0;
    if (left > 0) {
      dup.add(c.rowIndex);
      counts.set(key, left - 1);
    }
  }
  return dup;
}
