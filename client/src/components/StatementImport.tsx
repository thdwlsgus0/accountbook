import { useEffect, useMemo, useState } from 'react';
import { api, getErrorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import { Category, PaymentMethod, SplitType, Transaction } from '../types';
import { formatCurrency } from '../utils/format';
import { MemoCategory, suggestCategories } from '../utils/categorySuggest';
import { readStatementFile, StatementFileError } from '../utils/statementFile';
import { Cell, ColumnMapping, detectTable, ImportCandidate, mapColumns, markDuplicates, toCandidates } from '../utils/statementImport';
import PaymentMethodPicker from './PaymentMethodPicker';
import SplitControl from './SplitControl';
import Spinner from './Spinner';

interface StatementImportProps {
  householdId: number;
  categories: Category[];
  onImported: () => void;
}

const BULK_LIMIT = 500; // 서버 /transactions/bulk 한도와 같다

interface Row extends ImportCandidate {
  categoryId: string;
  checked: boolean;
  duplicate: boolean;
}

const MAPPING_LABELS: { key: keyof ColumnMapping; label: string; required: boolean }[] = [
  { key: 'date', label: '날짜', required: true },
  { key: 'merchant', label: '가게', required: false },
  { key: 'amount', label: '금액', required: true },
  { key: 'status', label: '취소 구분', required: false },
];

// 위쪽 40줄 중 칸이 가장 많이 찬 줄을 헤더로 짐작한다 (열 이름으로 못 찾았을 때 사용자가 열을 고르는 기준).
function guessHeaderRow(rows: Cell[][]): number {
  let best = 0;
  let bestCount = -1;
  rows.slice(0, 40).forEach((r, i) => {
    const count = r.filter((c) => String(c ?? '').trim() !== '').length;
    if (count > bestCount) {
      best = i;
      bestCount = count;
    }
  });
  return best;
}

// "2026-09" ~ "2026-11" → ["2026-09", "2026-10", "2026-11"]. 중복 확인용으로 그 달들의 내역을 받아온다.
// 3년치가 넘는 파일은 앞 36개월만 확인한다.
function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  const [fromYear, fromMonth] = from.split('-').map(Number);
  const cursor = new Date(fromYear, fromMonth - 1, 1);
  while (months.length < 36) {
    const month = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`;
    if (month > to) break;
    months.push(month);
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return months;
}

// 카드사·은행 이용내역 파일 가져오기. 파일은 브라우저에서만 읽고, 고른 줄만 서버에 기록한다.
export default function StatementImport({ householdId, categories, onImported }: StatementImportProps) {
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [fileName, setFileName] = useState('');
  const [sheet, setSheet] = useState<Cell[][] | null>(null);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [memoHistory, setMemoHistory] = useState<MemoCategory[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | null>('card');
  const [split, setSplit] = useState<{ splitType: SplitType; payerSharePercent: number }>({
    splitType: 'shared',
    payerSharePercent: 50,
  });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const expenseCategories = useMemo(() => categories.filter((c) => c.type === 'expense'), [categories]);
  const headers = useMemo(() => (sheet?.[headerRow] ?? []).map((c) => String(c ?? '').trim()), [sheet, headerRow]);

  useEffect(() => {
    if (!open) return;
    api
      .get<{ memoCategories: MemoCategory[] }>(`/households/${householdId}/transactions/memo-categories`)
      .then((res) => setMemoHistory(res.data.memoCategories))
      .catch(() => setMemoHistory([]));
  }, [open, householdId]);

  // 표나 열 선택이 바뀌면 후보를 다시 만들고, 가계부에 이미 있는 내역과 겹치는지 확인한다.
  useEffect(() => {
    if (!sheet || !mapping || mapping.date === null || mapping.amount === null) {
      setRows([]);
      return;
    }
    let cancelled = false;
    const candidates = toCandidates(sheet, { headerRow, headers, mapping });
    const dates = candidates.map((c) => c.occurredOn).filter((d): d is string => !!d).sort();
    const months = dates.length ? monthsBetween(dates[0].slice(0, 7), dates[dates.length - 1].slice(0, 7)) : [];

    setLoading(true);
    Promise.all(
      months.map((month) =>
        api
          .get<{ transactions: Transaction[] }>(`/households/${householdId}/transactions`, { params: { month } })
          .then((res) => res.data.transactions)
      )
    )
      .then((lists) => {
        if (cancelled) return;
        const duplicates = markDuplicates(candidates, lists.flat());
        setRows(
          candidates.map((c) => {
            const duplicate = duplicates.has(c.rowIndex);
            const suggestion = suggestCategories(c.merchant, 'expense', memoHistory, expenseCategories)[0];
            return {
              ...c,
              duplicate,
              categoryId: suggestion ? String(suggestion.categoryId) : '',
              checked: !c.problem && !c.isCancel && !duplicate,
            };
          })
        );
      })
      .catch((err) => !cancelled && setError(getErrorMessage(err, '기존 내역을 확인하지 못했어요.')))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [sheet, headerRow, headers, mapping, householdId, memoHistory, expenseCategories]);

  async function handleFile(file: File) {
    setError('');
    setSheet(null);
    setMapping(null);
    setFileName(file.name);
    try {
      const data = await readStatementFile(file);
      const table = detectTable(data);
      const header = table ? table.headerRow : guessHeaderRow(data);
      setSheet(data);
      setHeaderRow(header);
      setMapping(table ? table.mapping : mapColumns((data[header] ?? []).map((c) => String(c ?? ''))));
      if (!table) setError('날짜·금액 열을 자동으로 찾지 못했어요. 아래에서 열을 직접 골라주세요.');
    } catch (err) {
      setError(err instanceof StatementFileError ? err.message : '파일을 읽지 못했어요. 엑셀(.xlsx)이나 CSV 파일인지 확인해주세요.');
    }
  }

  function reset() {
    setSheet(null);
    setMapping(null);
    setRows([]);
    setFileName('');
    setError('');
  }

  const selected = rows.filter((r) => r.checked);
  const selectedTotal = selected.reduce((sum, r) => sum + (r.amount ?? 0), 0);

  async function handleImport() {
    setError('');
    setSaving(true);
    try {
      const items = selected.map((r) => ({
        type: 'expense',
        amount: r.amount,
        occurredOn: r.occurredOn,
        memo: r.merchant.slice(0, 255),
        categoryId: r.categoryId ? Number(r.categoryId) : null,
        paymentMethod,
        ...split,
      }));
      let inserted = 0;
      for (let i = 0; i < items.length; i += BULK_LIMIT) {
        const res = await api.post<{ inserted: number }>(`/households/${householdId}/transactions/bulk`, {
          items: items.slice(i, i + BULK_LIMIT),
        });
        inserted += res.data.inserted;
      }
      showToast(`${inserted}건 기록했어요`);
      reset();
      setOpen(false);
      onImported();
    } catch (err) {
      setError(getErrorMessage(err, '기록에 실패했어요.'));
    } finally {
      setSaving(false);
    }
  }

  const update = (rowIndex: number, patch: Partial<Row>) =>
    setRows((prev) => prev.map((r) => (r.rowIndex === rowIndex ? { ...r, ...patch } : r)));

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}>
        📄 카드·은행 내역 가져오기
      </button>
    );
  }

  return (
    <section className="card statement-import">
      <div className="statement-import-header">
        <h3>카드·은행 내역 가져오기</h3>
        <button
          type="button"
          className="sms-close"
          aria-label="내역 가져오기 닫기"
          onClick={() => {
            reset();
            setOpen(false);
          }}
        >
          ×
        </button>
      </div>
      <p className="muted small">
        카드사·은행 홈페이지나 앱에서 받은 이용내역 파일(엑셀 .xlsx, .xls, CSV)을 올리세요. 파일은 이 기기에서만 읽고,
        고른 내역만 기록해요.
      </p>

      <label className="receipt-picker-button">
        📂 {fileName || '파일 고르기'}
        <input
          id="statement-file"
          type="file"
          accept=".xlsx,.xls,.csv,.txt,.htm,.html"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFile(file);
            e.target.value = '';
          }}
        />
      </label>

      {error && <p className="error">{error}</p>}

      {sheet && mapping && (
        <div className="statement-mapping" role="group" aria-label="열 선택">
          <label>
            <span>헤더 줄</span>
            <select
              id="statement-header-row"
              value={headerRow}
              onChange={(e) => {
                const next = Number(e.target.value);
                setHeaderRow(next);
                setMapping(mapColumns((sheet[next] ?? []).map((c) => String(c ?? ''))));
              }}
            >
              {sheet.slice(0, 40).map((r, i) => (
                <option key={i} value={i}>
                  {i + 1}번째 줄: {r.map((c) => String(c ?? '')).filter(Boolean).slice(0, 3).join(' · ').slice(0, 30)}
                </option>
              ))}
            </select>
          </label>
          {MAPPING_LABELS.map(({ key, label, required }) => (
            <label key={key}>
              <span>
                {label}
                {required && ' *'}
              </span>
              <select
                id={`statement-col-${key}`}
                value={mapping[key] ?? ''}
                onChange={(e) => setMapping({ ...mapping, [key]: e.target.value === '' ? null : Number(e.target.value) })}
              >
                <option value="">{required ? '골라주세요' : '없음'}</option>
                {headers.map((h, i) => (
                  <option key={i} value={i}>
                    {h || `${i + 1}번째 열`}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}

      {loading && <Spinner />}

      {rows.length > 0 && !loading && (
        <>
          <div className="statement-options">
            <PaymentMethodPicker value={paymentMethod} onChange={setPaymentMethod} allowClear />
            <SplitControl splitType={split.splitType} payerSharePercent={split.payerSharePercent} onChange={setSplit} />
          </div>

          <div className="statement-table-wrap">
            <table className="statement-table">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="전체 선택"
                      checked={rows.every((r) => r.checked || r.problem)}
                      onChange={(e) =>
                        setRows((prev) => prev.map((r) => ({ ...r, checked: e.target.checked && !r.problem })))
                      }
                    />
                  </th>
                  <th>날짜</th>
                  <th>가게</th>
                  <th className="num">금액</th>
                  <th>카테고리</th>
                  <th>상태</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.rowIndex} className={r.checked ? '' : 'is-off'}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${r.merchant} 선택`}
                        checked={r.checked}
                        disabled={!!r.problem}
                        onChange={(e) => update(r.rowIndex, { checked: e.target.checked })}
                      />
                    </td>
                    <td>{r.occurredOn ?? '-'}</td>
                    <td>{r.merchant}</td>
                    <td className="num">{r.amount === null ? '-' : formatCurrency(r.amount)}</td>
                    <td>
                      <select
                        aria-label={`${r.merchant} 카테고리`}
                        value={r.categoryId}
                        onChange={(e) => update(r.rowIndex, { categoryId: e.target.value })}
                      >
                        <option value="">미분류</option>
                        {expenseCategories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {r.problem ? (
                        <span className="status-badge rejected">{r.problem}</span>
                      ) : r.isCancel ? (
                        <span className="status-badge rejected">취소·환불</span>
                      ) : r.duplicate ? (
                        <span className="status-badge pending">이미 있음</span>
                      ) : (
                        <span className="status-badge approved">새 내역</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            취소·환불 줄과 가계부에 같은 날 같은 금액이 이미 있는 줄은 빼 두었어요. 필요하면 다시 체크하세요.
          </p>

          <button type="submit" disabled={selected.length === 0 || saving} onClick={handleImport}>
            {saving && <Spinner size="sm" variant="on-primary" />}
            {selected.length}건 · {formatCurrency(selectedTotal)} 기록하기
          </button>
        </>
      )}

      {sheet && mapping && mapping.date !== null && mapping.amount !== null && rows.length === 0 && !loading && (
        <p className="muted">이 열 선택으로는 읽을 수 있는 내역이 없어요. 헤더 줄이나 열을 바꿔보세요.</p>
      )}
    </section>
  );
}
