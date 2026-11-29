import { describe, expect, it } from 'vitest';
import { detectTable, mapColumns, markDuplicates, parseAmount, parseDate, toCandidates } from './statementImport';
import { decodeText, parseCsv, parseHtmlTable } from './statementFile';

const NOW = new Date(2026, 10, 29); // 2026-11-29

// 실제 카드사 파일을 아직 받지 못해서, 흔한 모양을 흉내 낸 예시다 (실제 파일을 받으면 그대로 케이스로 추가).
// 신한카드 흉내: .xls라고 내려받지만 내용은 HTML 표. 위에 조회 조건 표, 아래에 합계 줄.
const SHINHAN_LIKE = `<html><head><meta charset="utf-8"></head><body>
<table><tr><td>조회기간</td><td>2026.11.01 ~ 2026.11.30</td></tr></table>
<table>
<tr><th>이용일자</th><th>이용카드</th><th>이용가맹점</th><th>이용금액</th><th>취소여부</th></tr>
<tr><td>2026.11.17</td><td>본인 1234</td><td>스타벅스 강남점</td><td>12,500</td><td></td></tr>
<tr><td>2026.11.16</td><td>본인 1234</td><td>쿠팡</td><td>38,900</td><td>취소</td></tr>
<tr><td colspan="3">합계</td><td>51,400</td><td></td></tr>
</table></body></html>`;

// 삼성카드 흉내: 위에 안내 문구 줄이 있는 CSV, 금액에 쉼표(따옴표로 감쌈), 환불은 음수.
const SAMSUNG_LIKE = [
  '삼성카드 이용내역',
  '조회기간,2026-11-01~2026-11-30',
  '',
  '승인일자,승인시각,가맹점명,승인금액(원),할부개월,승인번호',
  '2026-11-15,19:40,아웃백 잠실점,"64,000",일시불,12345678',
  '2026-11-10,13:22,"쿠팡, 로켓배송",-1290000,03,22223333',
  '2026-11-09,,메가MGC커피,4500,일시불,',
].join('\r\n');

describe('카드사 파일 → 지출 후보', () => {
  it('신한카드 모양(HTML 표): 조회 조건 표는 건너뛰고, 취소·합계 줄을 구분한다', () => {
    const rows = parseHtmlTable(SHINHAN_LIKE);
    const table = detectTable(rows)!;
    expect(table.mapping).toMatchObject({ date: 0, merchant: 2, amount: 3, status: 4 });
    expect(toCandidates(rows, table, NOW)).toEqual([
      { rowIndex: 1, occurredOn: '2026-11-17', merchant: '스타벅스 강남점', amount: 12500, isCancel: false, problem: null },
      { rowIndex: 2, occurredOn: '2026-11-16', merchant: '쿠팡', amount: 38900, isCancel: true, problem: null },
    ]);
  });

  it('삼성카드 모양(CSV): 위쪽 안내 줄 다음의 헤더를 찾고, 따옴표 안 쉼표와 음수 금액을 처리한다', () => {
    const rows = parseCsv(SAMSUNG_LIKE);
    const table = detectTable(rows)!;
    expect(table.headerRow).toBe(3);
    expect(table.mapping).toMatchObject({ date: 0, merchant: 2, amount: 3 });
    const result = toCandidates(rows, table, NOW);
    expect(result.map((c) => [c.occurredOn, c.merchant, c.amount, c.isCancel])).toEqual([
      ['2026-11-15', '아웃백 잠실점', 64000, false],
      ['2026-11-10', '쿠팡, 로켓배송', 1290000, true],
      ['2026-11-09', '메가MGC커피', 4500, false],
    ]);
  });

  it('.xlsx처럼 날짜 셀(Date)·숫자 셀이 섞여 와도 읽는다', () => {
    const rows = [['이용일', '사용처', '금액'], [new Date(2026, 10, 3), '김밥천국', 7000], [46343, '택시', 8900]];
    const table = detectTable(rows)!;
    expect(toCandidates(rows, table, NOW).map((c) => [c.occurredOn, c.amount])).toEqual([
      ['2026-11-03', 7000],
      ['2026-11-17', 8900],
    ]);
  });

  it('날짜나 금액을 못 읽은 줄은 problem으로 표시한다 (기본 선택 안 함)', () => {
    const rows = [['이용일자', '가맹점명', '이용금액'], ['어제', '편의점', '3,000'], ['2026.11.01', '편의점', '-']];
    const result = toCandidates(rows, detectTable(rows)!, NOW);
    expect(result.map((c) => c.problem)).toEqual(['날짜를 읽지 못했어요', '금액을 읽지 못했어요']);
  });

  it('날짜·금액 열을 못 찾으면 null (화면에서 사용자가 열을 고른다)', () => {
    expect(detectTable([['A', 'B', 'C'], ['1', '2', '3']])).toBeNull();
  });
});

describe('mapColumns', () => {
  it('실제로 쓴 날(이용일자)을 결제일보다 먼저 고른다', () => {
    expect(mapColumns(['결제예정일', '이용일자', '가맹점명', '이용금액']).date).toBe(1);
  });
  it('같은 열을 두 역할에 쓰지 않는다', () => {
    const m = mapColumns(['거래일시', '거래내용', '출금액', '입금액']);
    expect(m).toMatchObject({ date: 0, merchant: 1, amount: 2 });
  });
});

describe('parseDate', () => {
  it.each([
    ['2026.11.17', '2026-11-17'],
    ['2026-11-17 14:02', '2026-11-17'],
    ['2026/1/5', '2026-01-05'],
    ['20261117', '2026-11-17'],
    ['26.11.17', '2026-11-17'],
    ['2026년 11월 17일', '2026-11-17'],
    ['11/17', '2026-11-17'],
    ['12/24', '2025-12-24'], // 연도 없는 미래 날짜 → 작년
    ['2026.02.30', null], // 없는 날짜
    ['', null],
  ])('%s → %s', (input, expected) => {
    expect(parseDate(input, NOW)).toBe(expected);
  });
});

describe('parseAmount', () => {
  it.each([
    ['12,500', 12500],
    ['12500원', 12500],
    ['-12,500', -12500],
    ['(12,500)', -12500],
    [8900, 8900],
    ['0', null],
    ['-', null],
  ])('%s → %s', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });
});

describe('markDuplicates', () => {
  const c = (rowIndex: number, occurredOn: string, amount: number) => ({
    rowIndex,
    occurredOn,
    merchant: 'x',
    amount,
    isCancel: false,
    problem: null,
  });

  it('같은 날 같은 금액이 이미 있으면 중복, 수입은 비교하지 않는다', () => {
    const dup = markDuplicates(
      [c(1, '2026-11-17', 12500), c(2, '2026-11-17', 3000), c(3, '2026-11-18', 5000)],
      [
        { occurredOn: '2026-11-17', amount: 12500, type: 'expense' },
        { occurredOn: '2026-11-18', amount: 5000, type: 'income' },
      ]
    );
    expect([...dup]).toEqual([1]);
  });

  it('같은 날 같은 금액이 파일에 두 번, 가계부엔 한 번이면 하나만 중복', () => {
    const dup = markDuplicates(
      [c(1, '2026-11-17', 4500), c(2, '2026-11-17', 4500)],
      [{ occurredOn: '2026-11-17', amount: 4500, type: 'expense' }]
    );
    expect([...dup]).toEqual([1]);
  });
});

describe('decodeText / parseCsv', () => {
  it('EUC-KR로 저장된 CSV도 한글이 깨지지 않는다', () => {
    // "날짜" (EUC-KR: B3AF C2A5)
    expect(decodeText(new Uint8Array([0xb3, 0xaf, 0xc2, 0xa5]).buffer)).toBe('날짜');
  });

  it('UTF-8 BOM을 지운다', () => {
    expect(decodeText(new TextEncoder().encode('﻿날짜').buffer)).toBe('날짜');
  });

  it('탭으로 구분된 파일도 읽는다', () => {
    expect(parseCsv('이용일자\t금액\n2026.11.01\t1,000')).toEqual([
      ['이용일자', '금액'],
      ['2026.11.01', '1,000'],
    ]);
  });

  it('따옴표 안의 줄바꿈과 "" 이스케이프', () => {
    expect(parseCsv('a,b\n"줄\n바꿈","말 ""인용"""')).toEqual([
      ['a', 'b'],
      ['줄\n바꿈', '말 "인용"'],
    ]);
  });
});
