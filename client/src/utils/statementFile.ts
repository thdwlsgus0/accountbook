import { Cell } from './statementImport';

// 카드사·은행 이용내역 파일을 "행 배열"로 읽는다. 파일은 브라우저에서만 읽고 서버로 보내지 않는다.
// 확장자보다 파일 내용을 보고 형식을 정한다 — 한국 카드사가 주는 .xls는 실제로는 HTML 표인 경우가 많다.
// - .xlsx (내용이 zip, "PK"로 시작)  → read-excel-file
// - HTML 표 (.xls/.html 등, 내용이 "<"로 시작) → 브라우저의 DOMParser
// - CSV/TXT → 직접 파싱 (EUC-KR로 저장된 파일도 처리)
// - 예전 바이너리 .xls (D0 CF 11 E0로 시작) → 읽지 못하니 .xlsx나 CSV로 저장해 달라고 안내

export class StatementFileError extends Error {}

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  return signature.every((b, i) => bytes[i] === b);
}

// UTF-8로 먼저 읽어 보고, 깨진 글자(�)가 나오면 EUC-KR(윈도우 한글 엑셀이 CSV로 저장하는 기본값)로 다시 읽는다.
export function decodeText(buffer: ArrayBuffer): string {
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  if (!utf8.includes('�')) return utf8.replace(/^﻿/, '');
  try {
    return new TextDecoder('euc-kr').decode(buffer);
  } catch {
    return utf8;
  }
}

// 쉼표 구분 CSV를 읽는다. 큰따옴표로 감싼 칸 안의 쉼표·줄바꿈·"" 이스케이프를 처리한다.
// 탭으로 구분된 파일(TSV)도 첫 줄에 탭이 더 많으면 탭으로 나눈다.
export function parseCsv(text: string): Cell[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim()));
}

// HTML 안의 표들 중 행이 가장 많은 표를 이용내역으로 본다 (위쪽 조회 조건 표 등은 보통 짧다).
// 병합된 칸(colspan)은 같은 내용을 그만큼 반복해서 열 위치가 어긋나지 않게 한다.
export function parseHtmlTable(html: string): Cell[][] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const tables = Array.from(doc.querySelectorAll('table'));
  if (tables.length === 0) return [];
  const toRows = (table: HTMLTableElement): Cell[][] =>
    Array.from(table.rows).map((tr) =>
      Array.from(tr.cells).flatMap((td) => {
        const text = (td.textContent ?? '').replace(/\s+/g, ' ').trim();
        return Array.from({ length: Math.max(1, td.colSpan || 1) }, () => text);
      })
    );
  return tables.map(toRows).reduce((best, rows) => (rows.length > best.length ? rows : best), [] as Cell[][]);
}

export async function readStatementFile(file: File): Promise<Cell[][]> {
  const buffer = await file.arrayBuffer();
  const head = new Uint8Array(buffer.slice(0, 8));

  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) {
    // .xlsx — 큰 라이브러리라 이 기능을 쓸 때만 불러온다
    const { readSheet } = await import('read-excel-file/universal');
    return (await readSheet(buffer)) as Cell[][];
  }
  if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0])) {
    throw new StatementFileError(
      '예전 엑셀(.xls) 형식이라 읽을 수 없어요. 엑셀에서 열어 "다른 이름으로 저장 → Excel 통합 문서(.xlsx)"나 CSV로 저장해서 올려주세요.'
    );
  }

  const text = decodeText(buffer);
  if (/^\s*</.test(text)) {
    const rows = parseHtmlTable(text);
    if (rows.length === 0) throw new StatementFileError('파일 안에서 표를 찾지 못했어요.');
    return rows;
  }
  return parseCsv(text);
}
