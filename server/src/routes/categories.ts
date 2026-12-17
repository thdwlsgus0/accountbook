import { Request, Response, Router } from 'express';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { requireAuth } from '../middlewares/auth.js';
import { requireHouseholdMember } from '../middlewares/household.js';

const router = Router({ mergeParams: true });
router.use(requireAuth, requireHouseholdMember);

type CategoryType = 'income' | 'expense';

interface CategoryRow extends RowDataPacket {
  id: number;
  name: string;
  type: CategoryType;
  color: string;
  isDate: boolean;
  transactionCount: number;
}

interface CategoryBody {
  name?: unknown;
  type?: unknown;
  color?: unknown;
  isDate?: unknown;
}

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const MAX_NAME_LENGTH = 50;
const isType = (v: unknown): v is CategoryType => v === 'income' || v === 'expense';

// 카테고리를 가리키는 테이블들. 삭제할 때 다른 카테고리로 옮기는 대상이다.
// (budgets는 카테고리별 금액이라 옮기면 같은 달 예산이 겹치므로, 지우면 함께 지워진다 — ON DELETE CASCADE)
const REFERENCING_TABLES = ['transactions', 'recurring_transactions', 'expense_templates', 'purchase_requests'];

function parseName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim();
  return name && name.length <= MAX_NAME_LENGTH ? name : null;
}

async function nameTaken(householdId: number, type: CategoryType, name: string, exceptId?: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id FROM categories WHERE household_id = ? AND type = ? AND name = ? AND id <> ?',
    [householdId, type, name, exceptId ?? 0]
  );
  return rows.length > 0;
}

const DUPLICATE_NAME = { error: { code: 'duplicate_name', message: '같은 이름의 카테고리가 이미 있어요.' } };

// 목록. 관리 화면에서 "내역 N건"을 보여주고 삭제 전에 얼마나 옮겨지는지 알려주려고 건수도 함께 준다.
router.get('/', async (req: Request, res: Response) => {
  const [rows] = await pool.query<CategoryRow[]>(
    `SELECT c.id, c.name, c.type, c.color, c.is_date AS isDate,
            (SELECT COUNT(*) FROM transactions t WHERE t.category_id = c.id) AS transactionCount
     FROM categories c
     WHERE c.household_id = ?
     ORDER BY c.type, c.sort_order, c.id`,
    [req.householdId]
  );
  // MySQL BOOLEAN은 0/1 숫자로 오므로 프론트 타입에 맞게 boolean으로 바꾼다.
  res.json({
    categories: rows.map((r) => ({ ...r, isDate: !!r.isDate, transactionCount: Number(r.transactionCount) })),
  });
});

router.post('/', async (req: Request<{}, {}, CategoryBody>, res: Response) => {
  const { type } = req.body;
  const name = parseName(req.body.name);
  if (!name || !isType(type)) {
    return res.status(400).json({ error: { message: '카테고리 이름(50자 이내)과 종류(수입/지출)를 확인해주세요.' } });
  }
  const color = req.body.color === undefined ? '#888888' : req.body.color;
  if (typeof color !== 'string' || !COLOR_PATTERN.test(color)) {
    return res.status(400).json({ error: { message: '색상을 확인해주세요.' } });
  }
  // 데이트 카테고리는 지출에만 의미가 있다.
  const isDate = type === 'expense' && req.body.isDate === true;

  if (await nameTaken(req.householdId!, type, name)) {
    return res.status(409).json(DUPLICATE_NAME);
  }
  // 새 카테고리는 맨 뒤에 붙인다.
  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO categories (household_id, name, type, color, is_date, sort_order)
     SELECT ?, ?, ?, ?, ?, COALESCE(MAX(sort_order), 0) + 1 FROM categories WHERE household_id = ? AND type = ?`,
    [req.householdId, name, type, color, isDate, req.householdId, type]
  );
  res.status(201).json({ id: result.insertId, name, type, color, isDate, transactionCount: 0 });
});

// 순서 바꾸기: 한 종류(지출/수입)의 카테고리 id를 원하는 순서대로 받는다.
// 이 가계부의 그 종류 카테고리를 빠짐없이 한 번씩 보내야 한다 (다른 사람이 그사이 추가/삭제했으면 409).
router.put('/order', async (req: Request<{}, {}, { type?: unknown; ids?: unknown }>, res: Response) => {
  const { type, ids } = req.body;
  if (!isType(type) || !Array.isArray(ids) || ids.length === 0 || !ids.every((id) => Number.isInteger(id))) {
    return res.status(400).json({ error: { message: '잘못된 요청입니다.' } });
  }
  const [rows] = await pool.query<RowDataPacket[]>('SELECT id FROM categories WHERE household_id = ? AND type = ?', [
    req.householdId,
    type,
  ]);
  const current = new Set(rows.map((r) => Number(r.id)));
  const wanted = new Set(ids as number[]);
  if (wanted.size !== ids.length || wanted.size !== current.size || [...wanted].some((id) => !current.has(id))) {
    return res.status(409).json({ error: { message: '카테고리 목록이 바뀌었어요. 새로고침 후 다시 시도해주세요.' } });
  }
  // 한 번의 UPDATE로 순서를 매긴다 (CASE id WHEN ? THEN ? ...).
  const cases = (ids as number[]).map(() => 'WHEN ? THEN ?').join(' ');
  const params = (ids as number[]).flatMap((id, i) => [id, i + 1]);
  await pool.query(
    `UPDATE categories SET sort_order = CASE id ${cases} END WHERE household_id = ? AND type = ?`,
    [...params, req.householdId, type]
  );
  res.status(204).end();
});

// 이름·색상·데이트 여부 바꾸기. 보낸 것만 바꾼다. (종류는 바꿀 수 없다: 이미 쌓인 내역의 수입/지출과 어긋난다)
router.patch('/:id', async (req: Request<{ id: string }, {}, CategoryBody>, res: Response) => {
  const [[category]] = await pool.query<RowDataPacket[]>(
    'SELECT id, type FROM categories WHERE id = ? AND household_id = ?',
    [req.params.id, req.householdId]
  );
  if (!category) {
    return res.status(404).json({ error: { message: '카테고리를 찾을 수 없습니다.' } });
  }

  const sets: string[] = [];
  const values: unknown[] = [];
  if (req.body.name !== undefined) {
    const name = parseName(req.body.name);
    if (!name) return res.status(400).json({ error: { message: '이름은 1~50자로 적어주세요.' } });
    if (await nameTaken(req.householdId!, category.type, name, req.params.id)) {
      return res.status(409).json(DUPLICATE_NAME);
    }
    sets.push('name = ?');
    values.push(name);
  }
  if (req.body.color !== undefined) {
    if (typeof req.body.color !== 'string' || !COLOR_PATTERN.test(req.body.color)) {
      return res.status(400).json({ error: { message: '색상을 확인해주세요.' } });
    }
    sets.push('color = ?');
    values.push(req.body.color);
  }
  if (req.body.isDate !== undefined) {
    if (typeof req.body.isDate !== 'boolean' || category.type !== 'expense') {
      return res.status(400).json({ error: { message: '데이트 카테고리는 지출 카테고리만 정할 수 있어요.' } });
    }
    sets.push('is_date = ?');
    values.push(req.body.isDate);
  }
  if (sets.length === 0) {
    return res.status(400).json({ error: { message: '바꿀 내용이 없습니다.' } });
  }

  await pool.query(`UPDATE categories SET ${sets.join(', ')} WHERE id = ? AND household_id = ?`, [
    ...values,
    req.params.id,
    req.householdId,
  ]);
  res.status(204).end();
});

// 삭제. ?moveTo=<id>를 주면 이 카테고리를 쓰던 내역·고정비·템플릿·구매 요청을 그 카테고리로 옮긴 뒤 지운다.
// 안 주면 그것들은 "미분류"가 된다 (FK가 ON DELETE SET NULL). 이 카테고리의 예산은 함께 지워진다.
router.delete('/:id', async (req: Request<{ id: string }>, res: Response) => {
  const moveToRaw = req.query.moveTo;
  const moveTo = moveToRaw === undefined || moveToRaw === '' ? null : Number(moveToRaw);
  if (moveTo !== null && !Number.isInteger(moveTo)) {
    return res.status(400).json({ error: { message: '옮길 카테고리를 확인해주세요.' } });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [found] = await conn.query<RowDataPacket[]>(
      'SELECT id, type FROM categories WHERE household_id = ? AND id IN (?, ?) FOR UPDATE',
      [req.householdId, req.params.id, moveTo ?? 0]
    );
    const target = found.find((c) => String(c.id) === req.params.id);
    if (!target) {
      await conn.rollback();
      return res.status(404).json({ error: { message: '카테고리를 찾을 수 없습니다.' } });
    }
    if (moveTo !== null) {
      const dest = found.find((c) => Number(c.id) === moveTo);
      // 같은 가계부의, 같은 종류(지출→지출)의, 다른 카테고리로만 옮길 수 있다.
      if (!dest || dest.id === target.id || dest.type !== target.type) {
        await conn.rollback();
        return res.status(400).json({ error: { message: '같은 종류의 다른 카테고리로만 옮길 수 있어요.' } });
      }
      for (const table of REFERENCING_TABLES) {
        await conn.query(`UPDATE ${table} SET category_id = ? WHERE category_id = ? AND household_id = ?`, [
          moveTo,
          target.id,
          req.householdId,
        ]);
      }
    }

    await conn.query('DELETE FROM categories WHERE id = ? AND household_id = ?', [target.id, req.householdId]);
    await conn.commit();
    res.status(204).end();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
});

export default router;
