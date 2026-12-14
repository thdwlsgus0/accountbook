import { Request, Response, Router } from 'express';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { requireAuth } from '../middlewares/auth.js';
import { forgetMembership, requireHouseholdMember } from '../middlewares/household.js';

const router = Router();
router.use(requireAuth);

interface HouseholdRow extends RowDataPacket {
  id: number;
  name: string;
  invite_code: string;
}

interface MembershipRow extends RowDataPacket {
  id: number;
}

interface CountRow extends RowDataPacket {
  count: number;
}

interface MyHouseholdRow extends RowDataPacket {
  id: number;
  name: string;
  inviteCode: string;
  role: 'owner' | 'member';
}

interface MemberDetailRow extends RowDataPacket {
  id: number;
  name: string;
  email: string;
  role: 'owner' | 'member';
}

// 커플 가계부이므로 기본 카테고리를 미리 채워둔다 — 매번 처음부터 카테고리를
// 직접 만들지 않아도 바로 기록을 시작할 수 있게 하는 것이 "실용성"의 핵심.
// isDate: 데이트/기념일 카테고리. 이 카테고리 지출이 "연간 데이트 비용" 통계에 들어간다.
const DEFAULT_CATEGORIES: Array<{ name: string; type: 'income' | 'expense'; color: string; isDate?: boolean }> = [
  { name: '식비', type: 'expense', color: '#f97362' },
  { name: '카페/간식', type: 'expense', color: '#f6b93b' },
  { name: '교통', type: 'expense', color: '#4a90d9' },
  { name: '데이트', type: 'expense', color: '#e879b9', isDate: true },
  { name: '기념일', type: 'expense', color: '#ff6b81', isDate: true },
  { name: '문화/여가', type: 'expense', color: '#9b6bd6' },
  { name: '쇼핑', type: 'expense', color: '#3fb9a8' },
  { name: '주거/통신', type: 'expense', color: '#6b7280' },
  { name: '의료/건강', type: 'expense', color: '#2ecc71' },
  { name: '경조사', type: 'expense', color: '#a0522d' },
  { name: '기타', type: 'expense', color: '#95a5a6' },
  { name: '월급', type: 'income', color: '#2f9e44' },
  { name: '용돈', type: 'income', color: '#1c7ed6' },
  { name: '부수입', type: 'income', color: '#087f5b' },
  { name: '기타수입', type: 'income', color: '#495057' },
];

// 가계부 최대 인원. 커플(2인)에서 시작했지만 가족/룸메이트도 쓸 수 있게 늘렸다.
// 정산은 N명 기준으로 계산된다 (utils/settlement.ts).
const MAX_MEMBERS = 6;

function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0/O, 1/I 제외
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

router.post('/', async (req: Request<{}, {}, { name?: string }>, res: Response) => {
  const { name } = req.body;
  if (!name) {
    return res.status(400).json({ error: { message: '가계부 이름을 입력해주세요.' } });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    let inviteCode = generateInviteCode();
    for (let attempt = 0; attempt < 5; attempt++) {
      const [dup] = await conn.query<RowDataPacket[]>('SELECT id FROM households WHERE invite_code = ?', [
        inviteCode,
      ]);
      if (dup.length === 0) break;
      inviteCode = generateInviteCode();
    }

    const [result] = await conn.query<ResultSetHeader>('INSERT INTO households (name, invite_code) VALUES (?, ?)', [
      name,
      inviteCode,
    ]);
    const householdId = result.insertId;

    await conn.query('INSERT INTO household_members (household_id, user_id, role) VALUES (?, ?, ?)', [
      householdId,
      req.userId,
      'owner',
    ]);

    for (const cat of DEFAULT_CATEGORIES) {
      await conn.query('INSERT INTO categories (household_id, name, type, color, is_date) VALUES (?, ?, ?, ?, ?)', [
        householdId,
        cat.name,
        cat.type,
        cat.color,
        !!cat.isDate,
      ]);
    }

    await conn.commit();
    res.status(201).json({ id: householdId, name, inviteCode });
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
});

router.post('/join', async (req: Request<{}, {}, { inviteCode?: string }>, res: Response) => {
  const { inviteCode } = req.body;
  if (!inviteCode) {
    return res.status(400).json({ error: { message: '초대 코드를 입력해주세요.' } });
  }

  const [households] = await pool.query<HouseholdRow[]>('SELECT * FROM households WHERE invite_code = ?', [
    inviteCode.toUpperCase(),
  ]);
  const household = households[0];
  if (!household) {
    return res.status(404).json({ error: { message: '유효하지 않은 초대 코드입니다.' } });
  }

  const [existing] = await pool.query<MembershipRow[]>(
    'SELECT id FROM household_members WHERE household_id = ? AND user_id = ?',
    [household.id, req.userId]
  );
  if (existing.length > 0) {
    return res.status(409).json({ error: { message: '이미 참여 중인 가계부입니다.' } });
  }

  const [[{ count }]] = await pool.query<CountRow[]>(
    'SELECT COUNT(*) AS count FROM household_members WHERE household_id = ?',
    [household.id]
  );
  if (Number(count) >= MAX_MEMBERS) {
    return res
      .status(409)
      .json({ error: { message: `이 가계부는 이미 인원이 가득 찼습니다. (최대 ${MAX_MEMBERS}명)` } });
  }

  await pool.query('INSERT INTO household_members (household_id, user_id, role) VALUES (?, ?, ?)', [
    household.id,
    req.userId,
    'member',
  ]);

  res.status(201).json({ id: household.id, name: household.name, inviteCode: household.invite_code });
});

router.get('/mine', async (req: Request, res: Response) => {
  const [rows] = await pool.query<MyHouseholdRow[]>(
    `SELECT h.id, h.name, h.invite_code AS inviteCode, hm.role
     FROM households h
     JOIN household_members hm ON hm.household_id = h.id
     WHERE hm.user_id = ?
     ORDER BY h.created_at ASC`,
    [req.userId]
  );
  res.json({ households: rows });
});

router.get('/:householdId', requireHouseholdMember, async (req: Request, res: Response) => {
  const [members] = await pool.query<MemberDetailRow[]>(
    `SELECT u.id, u.name, u.email, hm.role
     FROM household_members hm
     JOIN users u ON u.id = hm.user_id
     WHERE hm.household_id = ?`,
    [req.householdId]
  );
  const [[household]] = await pool.query<HouseholdRow[]>(
    'SELECT id, name, invite_code AS inviteCode FROM households WHERE id = ?',
    [req.householdId]
  );
  res.json({ ...household, members });
});

// ───────────────────────── 구성원 관리 ─────────────────────────
// - 누구나: 가계부 나가기. 단, 관리자(owner)는 다른 사람에게 관리자를 넘긴 뒤에 나갈 수 있고(관리자 없는 가계부 방지),
//   마지막 한 명은 나갈 수 없다(아무도 없는 가계부에 기록만 남는 것 방지).
// - 관리자만: 구성원 내보내기, 관리자 넘기기, 초대 코드 다시 만들기.
// 나간 사람의 지난 기록은 그대로 둔다 — 지난 내역·정산 기록이 바뀌지 않게. (정산은 남은 구성원끼리만 계산한다)
// 구성원 확인은 인스턴스마다 1분 기억하므로(middlewares/household.ts) 바뀐 사람의 기억은 바로 지운다.
// 다른 서버 인스턴스의 기억은 최대 1분 남을 수 있다.

interface MemberRoleRow extends RowDataPacket {
  userId: number;
  role: 'owner' | 'member';
}

async function membersOf(householdId: number) {
  const [rows] = await pool.query<MemberRoleRow[]>(
    'SELECT user_id AS userId, role FROM household_members WHERE household_id = ?',
    [householdId]
  );
  return rows;
}

const ownerOnly = (req: Request, res: Response) => {
  if (req.householdRole === 'owner') return true;
  res.status(403).json({ error: { message: '관리자만 할 수 있어요.' } });
  return false;
};

router.post('/:householdId/leave', requireHouseholdMember, async (req: Request, res: Response) => {
  const members = await membersOf(req.householdId);
  if (members.length <= 1) {
    return res.status(409).json({ error: { message: '마지막 구성원은 가계부를 나갈 수 없어요.' } });
  }
  if (req.householdRole === 'owner') {
    return res.status(409).json({ error: { message: '다른 구성원에게 관리자를 넘긴 뒤에 나갈 수 있어요.' } });
  }
  await pool.query('DELETE FROM household_members WHERE household_id = ? AND user_id = ?', [
    req.householdId,
    req.userId,
  ]);
  forgetMembership(req.householdId, req.userId);
  res.status(204).end();
});

router.delete(
  '/:householdId/members/:userId',
  requireHouseholdMember,
  async (req: Request<{ householdId: string; userId: string }>, res: Response) => {
    if (!ownerOnly(req, res)) return;
    const target = Number(req.params.userId);
    if (target === req.userId) {
      return res.status(400).json({ error: { message: '나 자신은 내보낼 수 없어요. "가계부 나가기"를 써주세요.' } });
    }
    const [result] = await pool.query<ResultSetHeader>(
      'DELETE FROM household_members WHERE household_id = ? AND user_id = ?',
      [req.householdId, target]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: { message: '이 가계부의 구성원이 아니에요.' } });
    }
    forgetMembership(req.householdId, target);
    res.status(204).end();
  }
);

router.post(
  '/:householdId/owner',
  requireHouseholdMember,
  async (req: Request<{ householdId: string }, {}, { userId?: number }>, res: Response) => {
    if (!ownerOnly(req, res)) return;
    const target = req.body.userId;
    if (typeof target !== 'number' || target === req.userId) {
      return res.status(400).json({ error: { message: '관리자를 넘길 구성원을 골라주세요.' } });
    }
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [promoted] = await conn.query<ResultSetHeader>(
        "UPDATE household_members SET role = 'owner' WHERE household_id = ? AND user_id = ?",
        [req.householdId, target]
      );
      if (promoted.affectedRows === 0) {
        await conn.rollback();
        return res.status(404).json({ error: { message: '이 가계부의 구성원이 아니에요.' } });
      }
      await conn.query("UPDATE household_members SET role = 'member' WHERE household_id = ? AND user_id = ?", [
        req.householdId,
        req.userId,
      ]);
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
    // 역할도 같이 기억해 두므로 두 사람 다 지운다
    forgetMembership(req.householdId, req.userId);
    forgetMembership(req.householdId, target);
    res.status(204).end();
  }
);

// 초대 코드가 원하지 않는 사람에게 퍼졌을 때 새로 만든다. 예전 코드로는 더 이상 들어올 수 없다.
router.post('/:householdId/invite-code', requireHouseholdMember, async (req: Request, res: Response) => {
  if (!ownerOnly(req, res)) return;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateInviteCode();
    try {
      await pool.query('UPDATE households SET invite_code = ? WHERE id = ?', [code, req.householdId]);
      return res.json({ inviteCode: code });
    } catch (err) {
      // 다른 가계부와 코드가 겹치면(UNIQUE) 새 코드로 다시 시도
      if ((err as { code?: string }).code !== 'ER_DUP_ENTRY') throw err;
    }
  }
  res.status(500).json({ error: { message: '초대 코드를 만들지 못했어요. 다시 시도해주세요.' } });
});

export default router;
