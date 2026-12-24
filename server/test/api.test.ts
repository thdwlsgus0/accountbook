import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, ok, useDefaultHandlers } from './helpers/fakeDb.js';

// DB는 가짜 pool로, 서버 시작 시 스키마 맞추기(migrate)는 건너뛴다.
vi.mock('../src/config/db.js', async () => ({ pool: (await import('./helpers/fakeDb.js')).fakeDb.pool }));
vi.mock('../src/db/migrate.js', () => ({ ensureSchema: () => Promise.resolve() }));

const { default: app } = await import('../src/app.js');
const { signToken } = await import('../src/utils/jwt.js');

const H = 1; // 가계부 id
const ME = 10;
const auth = { Authorization: `Bearer ${signToken({ userId: ME })}` };
const base = `/api/households/${H}`;

beforeEach(() => {
  fakeDb.reset();
  useDefaultHandlers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('공통', () => {
  it('로그인 안 하면 401', async () => {
    const res = await request(app).get(`${base}/transactions`);
    expect(res.status).toBe(401);
  });

  it('상태 확인은 DB 왕복 시간을 알려준다', async () => {
    fakeDb.on(/^SELECT 1$/, [{ 1: 1 }]);
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'connected' });
    expect(typeof res.body.dbRoundTripMs).toBe('number');
    expect(res.headers['server-timing']).toMatch(/^app;dur=/);
  });

  it('처리 중 에러가 나면 500과 안내 문구 (에러 내용은 밖으로 내보내지 않음)', async () => {
    fakeDb.on(/FROM transactions t/, () => {
      throw new Error('secret db detail');
    });
    const res = await request(app).get(`${base}/transactions`).set(auth);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });
});

describe('POST /transactions (기록하기)', () => {
  const valid = { type: 'expense', amount: 12500, occurredOn: '2026-11-25', memo: '스타벅스' };

  it.each([
    ['금액이 없음', { ...valid, amount: undefined }],
    ['금액이 0', { ...valid, amount: 0 }],
    ['날짜가 없음', { ...valid, occurredOn: undefined }],
    ['종류가 이상함', { ...valid, type: 'gift' }],
    ['분담 비율이 범위 밖', { ...valid, splitType: 'shared', payerSharePercent: 100 }],
    ['결제수단이 이상함', { ...valid, paymentMethod: 'bitcoin' }],
  ])('%s → 400, DB에 쓰지 않는다', async (_name, body) => {
    const res = await request(app).post(`${base}/transactions`).set(auth).send(body);
    expect(res.status).toBe(400);
    expect(fakeDb.callsMatching(/INSERT INTO transactions/)).toHaveLength(0);
  });

  it('지출을 기록하고 새 id를 돌려준다 (작성자는 로그인한 사람)', async () => {
    fakeDb.on(/t\.occurred_on = \? AND t\.amount = \?/, []);
    fakeDb.on(/INSERT INTO transactions/, ok({ insertId: 77 }));
    const res = await request(app)
      .post(`${base}/transactions`)
      .set(auth)
      .send({ ...valid, paymentMethod: 'card', splitType: 'shared', payerSharePercent: 60 });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: 77 });
    const [insert] = fakeDb.callsMatching(/INSERT INTO transactions/);
    expect(insert.params).toEqual([H, ME, null, 'expense', 12500, '스타벅스', '2026-11-25', 'shared', 60, 'card']);
  });

  it('수입은 결제수단을 저장하지 않는다', async () => {
    fakeDb.on(/INSERT INTO transactions/, ok());
    await request(app)
      .post(`${base}/transactions`)
      .set(auth)
      .send({ type: 'income', amount: 3000000, occurredOn: '2026-11-25', paymentMethod: 'card' });
    const [insert] = fakeDb.callsMatching(/INSERT INTO transactions/);
    expect(insert.params.at(-1)).toBeNull();
  });
});

describe('GET /transactions/search (검색)', () => {
  const row = (id: number, memo: string, type = 'expense', amount = 10000) => ({
    id,
    memo,
    type,
    amount,
    hasReceipt: 0,
  });

  it('#여행으로 찾으면 #여행지는 빼고, 건수·합계를 계산한다', async () => {
    fakeDb.on(/LIMIT 5000/, [row(1, '흑돼지 #여행', 'expense', 30000), row(2, '숙소 #여행지', 'expense', 90000), row(3, '#여행 환불', 'income', 5000)]);
    const res = await request(app).get(`${base}/transactions/search`).query({ tag: '여행' }).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.transactions.map((t: { id: number }) => t.id)).toEqual([1, 3]);
    expect(res.body).toMatchObject({ count: 2, expense: 30000, income: 5000, truncated: false });
    expect(res.body.transactions[0].hasReceipt).toBe(false);
  });

  it('검색어의 %, _는 LIKE 와일드카드가 아니라 글자로 찾는다', async () => {
    fakeDb.on(/LIMIT 5000/, []);
    await request(app).get(`${base}/transactions/search`).query({ q: '50%_할인' }).set(auth);
    const [call] = fakeDb.callsMatching(/LIMIT 5000/);
    expect(call.params).toContain('%50\\%\\_할인%');
  });

  it('준 조건만 SQL에 들어가고, 잘못된 값은 무시한다', async () => {
    fakeDb.on(/LIMIT 5000/, []);
    await request(app)
      .get(`${base}/transactions/search`)
      .query({ from: '2026-11-01', to: 'not-a-date', min: '1000', type: 'gift', categoryId: 'none', paymentMethod: 'cash' })
      .set(auth);
    const [call] = fakeDb.callsMatching(/LIMIT 5000/);
    expect(call.sql).toContain('t.occurred_on >= ?');
    expect(call.sql).not.toContain('t.occurred_on <= ?');
    expect(call.sql).toContain('t.amount >= ?');
    expect(call.sql).not.toContain('t.type = ?');
    expect(call.sql).toContain('t.category_id IS NULL');
    expect(call.sql).toContain('t.payment_method = ?');
    expect(call.params).toEqual([H, '2026-11-01', 1000, 'cash']);
  });

  it('300건이 넘으면 목록은 300건만, truncated로 알려준다', async () => {
    fakeDb.on(/LIMIT 5000/, Array.from({ length: 301 }, (_, i) => row(i, `메모${i}`)));
    const res = await request(app).get(`${base}/transactions/search`).query({ q: '메모' }).set(auth);
    expect(res.body.transactions).toHaveLength(300);
    expect(res.body).toMatchObject({ count: 301, truncated: true });
  });
});

describe('GET /transactions/tags', () => {
  it('태그별 건수·지출 합계, 많이 쓴 순', async () => {
    fakeDb.on(/memo LIKE '%#%'/, [
      { memo: '#여행 흑돼지', type: 'expense', amount: 30000 },
      { memo: '#여행 #생일', type: 'expense', amount: 50000 },
      { memo: '#생일 축하금', type: 'income', amount: 100000 },
      { memo: '#여행 숙소', type: 'expense', amount: 90000 },
    ]);
    const res = await request(app).get(`${base}/transactions/tags`).set(auth);
    expect(res.body.tags).toEqual([
      { tag: '여행', count: 3, expense: 170000 },
      { tag: '생일', count: 2, expense: 50000 },
    ]);
  });
});

describe('영수증 사진', () => {
  it('이미지가 아니면 400', async () => {
    const res = await request(app)
      .put(`${base}/transactions/5/receipt`)
      .set(auth)
      .set('Content-Type', 'application/pdf')
      .send(Buffer.from('pdf'));
    expect(res.status).toBe(400);
  });

  it('3MB가 넘으면 413', async () => {
    const res = await request(app)
      .put(`${base}/transactions/5/receipt`)
      .set(auth)
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.alloc(3 * 1024 * 1024 + 1));
    expect(res.status).toBe(413);
    expect(res.body.error.message).toBe('파일이 너무 큽니다.');
  });

  it('다른 가계부의 거래에는 붙일 수 없다 (404)', async () => {
    fakeDb.on(/SELECT id FROM transactions WHERE id = \? AND household_id = \?/, []);
    const res = await request(app)
      .put(`${base}/transactions/5/receipt`)
      .set(auth)
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.from([0xff, 0xd8, 0xff]));
    expect(res.status).toBe(404);
    expect(fakeDb.callsMatching(/INSERT INTO transaction_receipts/)).toHaveLength(0);
  });
});

describe('템플릿 원탭 기록', () => {
  it('날짜 형식이 틀리면 400', async () => {
    const res = await request(app).post(`${base}/templates/3/use`).set(auth).send({ occurredOn: '11/25' });
    expect(res.status).toBe(400);
  });

  it('템플릿 내용 그대로, 누른 사람이 낸 사람으로 기록한다', async () => {
    fakeDb.on(/FROM expense_templates\s+WHERE id = \?/, [
      { name: '아메리카노 2잔', amount: 9000, categoryId: 2, splitType: 'shared', payerSharePercent: 50, paymentMethod: 'naverpay' },
    ]);
    fakeDb.on(/t\.occurred_on = \? AND t\.amount = \?/, []);
    fakeDb.on(/INSERT INTO transactions/, ok({ insertId: 55 }));
    const res = await request(app).post(`${base}/templates/3/use`).set(auth).send({ occurredOn: '2026-11-25' });
    expect(res.status).toBe(201);
    const [insert] = fakeDb.callsMatching(/INSERT INTO transactions/);
    expect(insert.params).toEqual([H, ME, 2, 9000, '아메리카노 2잔', '2026-11-25', 'shared', 50, 'naverpay']);
  });

  it('없는 템플릿이면 404', async () => {
    fakeDb.on(/FROM expense_templates\s+WHERE id = \?/, []);
    const res = await request(app).post(`${base}/templates/3/use`).set(auth).send({ occurredOn: '2026-11-25' });
    expect(res.status).toBe(404);
  });
});

describe('"이거 사도 될까?" 요청', () => {
  it('혼자 쓰는 가계부면 물어볼 수 없다', async () => {
    fakeDb.on(/COUNT\(\*\) AS memberCount/, [{ memberCount: 1 }]);
    const res = await request(app).post(`${base}/purchase-requests`).set(auth).send({ title: '에어팟', amount: 300000 });
    expect(res.status).toBe(400);
    expect(fakeDb.callsMatching(/INSERT INTO purchase_requests/)).toHaveLength(0);
  });

  it('승인/거절 말고 다른 답은 400', async () => {
    const res = await request(app).post(`${base}/purchase-requests/4/respond`).set(auth).send({ decision: 'maybe' });
    expect(res.status).toBe(400);
  });

  it('본인 요청이거나 이미 처리된 요청이면 409 (조건이 UPDATE에 걸려 있다)', async () => {
    fakeDb.on(/UPDATE purchase_requests\s+SET status = \?/, ok({ affectedRows: 0 }));
    const res = await request(app).post(`${base}/purchase-requests/4/respond`).set(auth).send({ decision: 'approved' });
    expect(res.status).toBe(409);
    const [update] = fakeDb.callsMatching(/UPDATE purchase_requests\s+SET status = \?/);
    expect(update.sql).toContain("status = 'pending' AND requester_id <> ?");
    expect(update.params).toEqual(['approved', ME, null, '4', H, ME]);
  });

  it('승인된 내 요청을 "샀어요"로 기록하면 한 트랜잭션으로 지출을 만들고 상태를 바꾼다', async () => {
    fakeDb.on(/FROM purchase_requests\s+WHERE id = \? AND household_id = \? AND requester_id = \? AND status = 'approved'/, [
      { title: '에어팟', amount: 300000, categoryId: 6, splitType: 'shared', payerSharePercent: 50 },
    ]);
    fakeDb.on(/t\.occurred_on = \? AND t\.amount = \?/, []);
    fakeDb.on(/INSERT INTO transactions/, ok({ insertId: 88 }));
    fakeDb.on(/SET status = 'purchased'/, ok());
    const res = await request(app)
      .post(`${base}/purchase-requests/4/purchase`)
      .set(auth)
      .send({ occurredOn: '2026-11-25', amount: 289000 });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ transactionId: 88 });
    const [insert] = fakeDb.callsMatching(/INSERT INTO transactions/);
    expect(insert.params).toContain(289000); // 실제 결제 금액으로 덮어씀
    expect(fakeDb.connection.commit).toHaveBeenCalled();
  });

  describe('"샀어요" 중복 확인', () => {
    const approved = () =>
      fakeDb.on(/FROM purchase_requests\s+WHERE id = \? AND household_id = \? AND requester_id = \? AND status = 'approved'/, [
        { title: '에어팟', amount: 300000, categoryId: 6, splitType: 'shared', payerSharePercent: 50 },
      ]);
    const DUP = [{ id: 9, memo: '쿠팡', userName: '지수', categoryName: '쇼핑' }];

    it('같은 날 같은 금액(바꾼 금액 기준) 지출이 있으면 409와 기존 내역, 요청은 승인 상태 그대로', async () => {
      approved();
      fakeDb.on(/t\.occurred_on = \? AND t\.amount = \?/, DUP);
      const res = await request(app)
        .post(`${base}/purchase-requests/4/purchase`)
        .set(auth)
        .send({ occurredOn: '2026-11-25', amount: 289000 });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('duplicate');
      expect(res.body.duplicates).toEqual(DUP);
      expect(fakeDb.callsMatching(/t\.occurred_on = \? AND t\.amount = \?/)[0].params).toEqual([H, '2026-11-25', 289000, H, '2026-11-25', 289000]);
      expect(fakeDb.callsMatching(/INSERT INTO transactions|SET status = 'purchased'/)).toHaveLength(0);
      expect(fakeDb.connection.rollback).toHaveBeenCalled();
    });

    it('"그래도 기록"(allowDuplicate)이면 확인 없이 기록한다', async () => {
      approved();
      fakeDb.on(/INSERT INTO transactions/, ok({ insertId: 89 }));
      fakeDb.on(/SET status = 'purchased'/, ok());
      const res = await request(app)
        .post(`${base}/purchase-requests/4/purchase`)
        .set(auth)
        .send({ occurredOn: '2026-11-25', allowDuplicate: true });
      expect(res.status).toBe(201);
      expect(fakeDb.callsMatching(/t\.occurred_on = \? AND t\.amount = \?/)).toHaveLength(0);
      expect(fakeDb.callsMatching(/INSERT INTO transactions/)[0].params).toContain(300000);
    });
  });

  it('승인 안 된 요청이면 409이고 아무것도 쓰지 않는다 (롤백)', async () => {
    fakeDb.on(/FROM purchase_requests\s+WHERE id = \?/, []);
    const res = await request(app).post(`${base}/purchase-requests/4/purchase`).set(auth).send({ occurredOn: '2026-11-25' });
    expect(res.status).toBe(409);
    expect(fakeDb.connection.rollback).toHaveBeenCalled();
    expect(fakeDb.callsMatching(/INSERT INTO transactions/)).toHaveLength(0);
  });
});

describe('GET /summary/settlement (이번 달 정산)', () => {
  it('공동 지출로 구성원별 받을/보낼 돈과 송금 목록을 만든다', async () => {
    fakeDb.on(/FROM household_members hm/, [
      { userId: 1, userName: '지수', paid: 90000 },
      { userId: 2, userName: '민호', paid: 30000 },
      { userId: 3, userName: '서연', paid: 0 },
    ]);
    fakeDb.on(/split_type = 'shared' AND is_settled = FALSE/, [
      { userId: 1, amount: 90000, payerSharePercent: 50 },
      { userId: 2, amount: 30000, payerSharePercent: 50 },
    ]);
    fakeDb.on(/FROM settlement_payments/, []);
    const res = await request(app).get(`${base}/summary/settlement`).query({ month: '2026-11' }).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.totalExpense).toBe(120000);
    expect(res.body.members.map((m: { balance: number }) => m.balance)).toEqual([50000, -10000, -40000]);
    expect(res.body.settlements).toEqual([
      { fromUserId: 3, fromUserName: '서연', toUserId: 1, toUserName: '지수', amount: 40000 },
      { fromUserId: 2, fromUserName: '민호', toUserId: 1, toUserName: '지수', amount: 10000 },
    ]);
  });
});

describe('POST /transactions/bulk (이용내역 파일 가져오기)', () => {
  const item = (patch: Record<string, unknown> = {}) => ({
    type: 'expense',
    amount: 12500,
    occurredOn: '2026-11-17',
    memo: '스타벅스',
    paymentMethod: 'card',
    ...patch,
  });

  it('여러 건을 INSERT 한 번으로 기록한다', async () => {
    fakeDb.on(/INSERT INTO transactions/, ok({ affectedRows: 2 }));
    const res = await request(app)
      .post(`${base}/transactions/bulk`)
      .set(auth)
      .send({ items: [item(), item({ amount: 64000, memo: '아웃백', splitType: 'personal' })] });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ inserted: 2 });
    const inserts = fakeDb.callsMatching(/INSERT INTO transactions/);
    expect(inserts).toHaveLength(1);
    expect(inserts[0].params).toEqual([
      [
        [H, ME, null, 'expense', 12500, '스타벅스', '2026-11-17', 'shared', 50, 'card'],
        [H, ME, null, 'expense', 64000, '아웃백', '2026-11-17', 'personal', 100, 'card'],
      ],
    ]);
  });

  it('하나라도 틀리면 몇 번째인지 알려주고 아무것도 저장하지 않는다', async () => {
    const res = await request(app)
      .post(`${base}/transactions/bulk`)
      .set(auth)
      .send({ items: [item(), item({ amount: 0 }), item()] });
    expect(res.status).toBe(400);
    expect(res.body.index).toBe(1);
    expect(res.body.error.message).toMatch(/^2번째 내역/);
    expect(fakeDb.callsMatching(/INSERT INTO transactions/)).toHaveLength(0);
  });

  it.each([
    ['빈 목록', { items: [] }],
    ['목록이 아님', { items: 'nope' }],
    ['501건', { items: Array.from({ length: 501 }, () => item()) }],
    ['날짜 형식이 이상함', { items: [item({ occurredOn: '2026/11/17' })] }],
  ])('%s → 400', async (_name, body) => {
    const res = await request(app).post(`${base}/transactions/bulk`).set(auth).send(body);
    expect(res.status).toBe(400);
    expect(fakeDb.callsMatching(/INSERT INTO transactions/)).toHaveLength(0);
  });

  it('다른 가계부의 카테고리를 붙이려 하면 거절한다', async () => {
    fakeDb.on(/SELECT id FROM categories WHERE household_id = \? AND id IN/, [{ id: 3 }]);
    const res = await request(app)
      .post(`${base}/transactions/bulk`)
      .set(auth)
      .send({ items: [item({ categoryId: 3 }), item({ categoryId: 999 })] });
    expect(res.status).toBe(400);
    expect(fakeDb.callsMatching(/INSERT INTO transactions/)).toHaveLength(0);
  });
});

describe('정산 송금 기록 (보냈어요 / 받았어요)', () => {
  const MEMBERS = [
    { userId: 1, userName: '지수', paid: 90000 },
    { userId: 2, userName: '민호', paid: 30000 },
    { userId: 3, userName: '서연', paid: 0 },
  ];
  const SHARED = [
    { userId: 1, amount: 90000, payerSharePercent: 50 },
    { userId: 2, amount: 30000, payerSharePercent: 50 },
  ];
  const settlementWith = async (payments: unknown[]) => {
    fakeDb.on(/FROM household_members hm/, MEMBERS);
    fakeDb.on(/split_type = 'shared' AND is_settled = FALSE/, SHARED);
    fakeDb.on(/FROM settlement_payments/, payments);
    const res = await request(app).get(`${base}/summary/settlement`).query({ month: '2026-11' }).set(auth);
    return res.body;
  };

  it('이미 보낸 송금은 빼고 남은 송금만 보여준다 (서연 4만 중 3만 보냄 → 1만 남음)', async () => {
    const body = await settlementWith([{ id: 1, fromUserId: 3, toUserId: 1, amount: 30000, status: 'sent' }]);
    // 둘 다 1만원이라 순서는 정해져 있지 않다
    expect(body.settlements).toHaveLength(2);
    expect(body.settlements).toEqual(
      expect.arrayContaining([
        { fromUserId: 3, fromUserName: '서연', toUserId: 1, toUserName: '지수', amount: 10000 },
        { fromUserId: 2, fromUserName: '민호', toUserId: 1, toUserName: '지수', amount: 10000 },
      ])
    );
    expect(body.payments[0]).toMatchObject({ fromUserName: '서연', toUserName: '지수', status: 'sent' });
    expect(body.settled).toBe(false);
  });

  it('다 보냈어도 받았다고 확인되기 전엔 정산 끝이 아니다', async () => {
    const sent = [
      { id: 1, fromUserId: 3, toUserId: 1, amount: 40000, status: 'confirmed' },
      { id: 2, fromUserId: 2, toUserId: 1, amount: 10000, status: 'sent' },
    ];
    expect((await settlementWith(sent)).settlements).toEqual([]);
    expect((await settlementWith(sent)).settled).toBe(false);
    sent[1].status = 'confirmed';
    expect((await settlementWith(sent)).settled).toBe(true);
  });

  it('"보냈어요"는 로그인한 사람이 보낸 것으로 기록한다', async () => {
    fakeDb.on(/SELECT 1 FROM household_members WHERE household_id = \? AND user_id = \?/, [{ 1: 1 }]);
    fakeDb.on(/INSERT INTO settlement_payments/, ok({ insertId: 9 }));
    const res = await request(app)
      .post(`${base}/settlement-payments`)
      .set(auth)
      .send({ month: '2026-11', toUserId: 1, amount: 40000 });
    expect(res.status).toBe(201);
    const [insert] = fakeDb.callsMatching(/INSERT INTO settlement_payments/);
    expect(insert.params).toEqual([H, '2026-11', ME, 1, 40000]);
  });

  it.each([
    ['달 형식이 이상함', { month: '2026-13', toUserId: 1, amount: 1000 }],
    ['금액이 0', { month: '2026-11', toUserId: 1, amount: 0 }],
    ['금액이 소수', { month: '2026-11', toUserId: 1, amount: 10.5 }],
    ['나에게 보냄', { month: '2026-11', toUserId: ME, amount: 1000 }],
  ])('%s → 400', async (_name, body) => {
    const res = await request(app).post(`${base}/settlement-payments`).set(auth).send(body);
    expect(res.status).toBe(400);
    expect(fakeDb.callsMatching(/INSERT INTO settlement_payments/)).toHaveLength(0);
  });

  it('다른 가계부 사람에게는 보낼 수 없다', async () => {
    fakeDb.on(/SELECT 1 FROM household_members WHERE household_id = \? AND user_id = \?/, []);
    const res = await request(app).post(`${base}/settlement-payments`).set(auth).send({ month: '2026-11', toUserId: 42, amount: 1000 });
    expect(res.status).toBe(400);
  });

  it('"받았어요"는 받는 사람만, 확인 전 송금만 (조건이 UPDATE에 걸려 있다)', async () => {
    fakeDb.on(/UPDATE settlement_payments SET status = 'confirmed'/, ok({ affectedRows: 0 }));
    const res = await request(app).post(`${base}/settlement-payments/5/confirm`).set(auth);
    expect(res.status).toBe(409);
    const [update] = fakeDb.callsMatching(/UPDATE settlement_payments/);
    expect(update.sql).toContain("to_user_id = ? AND status = 'sent'");
    expect(update.params).toEqual(['5', H, ME]);
  });

  it('확인된 송금은 지울 수 없고, 확인 전 송금은 보낸 사람·받는 사람만 지운다', async () => {
    fakeDb.on(/DELETE FROM settlement_payments/, ok({ affectedRows: 0 }));
    const res = await request(app).delete(`${base}/settlement-payments/5`).set(auth);
    expect(res.status).toBe(409);
    const [del] = fakeDb.callsMatching(/DELETE FROM settlement_payments/);
    expect(del.sql).toContain("status = 'sent' AND (from_user_id = ? OR to_user_id = ?)");
  });

  it('지난 기록은 공동 지출도 송금도 없던 달을 빼고 달마다 남은 금액을 준다', async () => {
    fakeDb.on(/FROM household_members hm/, MEMBERS);
    // 공동 지출은 쿼리 파라미터의 시작일이 2026-11-01인 달에만 있다고 흉내 낸다
    fakeDb.on(/split_type = 'shared' AND is_settled = FALSE/, (params: unknown[]) =>
      params[1] === '2026-11-01' ? SHARED : []
    );
    fakeDb.on(/FROM settlement_payments/, []);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 7));
    const res = await request(app).get(`${base}/settlement-payments/history`).query({ months: 3 }).set(auth);
    vi.useRealTimers();
    expect(res.status).toBe(200);
    expect(res.body.months).toHaveLength(1);
    expect(res.body.months[0]).toMatchObject({ month: '2026-11', sharedExpense: 120000, remaining: 50000, settled: false });
  });
});

describe('고정비 자동 감지', () => {
  const tx = (memo: string, occurredOn: string, amount: number) => ({
    memo,
    amount,
    occurredOn,
    categoryId: 4,
    splitType: 'shared',
    payerSharePercent: 50,
  });

  it('후보를 찾되, 이미 등록한 고정비와 "아니에요"로 넘긴 메모는 뺀다', async () => {
    fakeDb.on(/FROM transactions\s+WHERE household_id = \? AND amount > 0 AND occurred_on >= \?/, [
      ...['09', '10', '11'].map((m) => tx('넷플릭스', `2026-${m}-05`, 17000)),
      ...['09', '10', '11'].map((m) => tx('월세', `2026-${m}-01`, 500000)),
      ...['09', '10', '11'].map((m) => tx('헬스장', `2026-${m}-10`, 50000)),
      ...['09', '10', '11'].map((m) => ({ ...tx('월급', `2026-${m}-25`, 3000000), type: 'income' })),
      ...['09', '10', '11'].map((m) => ({ ...tx('', `2026-${m}-10`, 200000), type: 'income', categoryId: 7 })),
    ]);
    // 등록된 고정비: 월세(지출), 메모 없는 카테고리 7 수입
    fakeDb.on(/FROM recurring_transactions WHERE household_id = \?/, [
      { type: 'expense', memo: '월세', categoryId: 4 },
      { type: 'income', memo: null, categoryId: 7 },
    ]);
    fakeDb.on(/FROM recurring_suggestion_dismissals/, [{ memoKey: '헬스장' }]);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 12));
    const res = await request(app).get(`${base}/recurring/suggestions`).set(auth);
    vi.useRealTimers();
    expect(res.status).toBe(200);
    expect(res.body.suggestions.map((s: { type: string; memo: string }) => `${s.type}:${s.memo}`)).toEqual([
      'expense:넷플릭스',
      'income:월급',
    ]);
    // 최근 6개월(7월 1일부터)만, 환불·나눈 조각은 빼고 본다. 수입은 메모가 없어도 본다.
    const [call] = fakeDb.callsMatching(/AND amount > 0 AND occurred_on >= \?/);
    expect(call.params).toEqual([H, '2026-07-01']);
    expect(call.sql).toContain('refund_of IS NULL AND bundle_id IS NULL');
    expect(call.sql).toContain("type = 'income' OR (memo IS NOT NULL AND memo <> '')");
  });

  it('"아니에요"는 가계부 전체에 기억하고, 같은 메모를 두 번 넘겨도 에러가 나지 않는다', async () => {
    fakeDb.on(/INSERT IGNORE INTO recurring_suggestion_dismissals/, ok());
    const res = await request(app).post(`${base}/recurring/suggestions/dismiss`).set(auth).send({ key: '넷플릭스' });
    expect(res.status).toBe(204);
    expect(fakeDb.callsMatching(/INSERT IGNORE/)[0].params).toEqual([H, '넷플릭스']);
  });

  it('등록할 때 skipMonth를 주면 그 달은 이미 만든 것으로 둬서 다음 달부터 자동 기록한다', async () => {
    fakeDb.on(/INSERT INTO recurring_transactions/, ok({ insertId: 3 }));
    const res = await request(app)
      .post(`${base}/recurring`)
      .set(auth)
      .send({ type: 'expense', amount: 17000, memo: '넷플릭스', dayOfMonth: 5, skipMonth: '2026-12' });
    expect(res.status).toBe(201);
    const [insert] = fakeDb.callsMatching(/INSERT INTO recurring_transactions/);
    expect(insert.sql).toContain('last_generated_month');
    expect(insert.params.at(-1)).toBe('2026-12');
  });

  it('skipMonth 형식이 이상하면 400', async () => {
    const res = await request(app)
      .post(`${base}/recurring`)
      .set(auth)
      .send({ type: 'expense', amount: 17000, dayOfMonth: 5, skipMonth: '12월' });
    expect(res.status).toBe(400);
  });
});

describe('중복 기록 막기', () => {
  const DUP = [{ id: 9, memo: '스타벅스', userName: '지수', categoryName: '카페/간식' }];
  const expense = { type: 'expense', amount: 12500, occurredOn: '2026-12-13', memo: '스타벅스 강남' };

  it('같은 날 같은 금액의 지출이 있으면 저장하지 않고 409와 기존 내역을 알려준다', async () => {
    fakeDb.on(/t\.occurred_on = \? AND t\.amount = \?/, DUP);
    const res = await request(app).post(`${base}/transactions`).set(auth).send(expense);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('duplicate');
    expect(res.body.duplicates).toEqual(DUP);
    expect(fakeDb.callsMatching(/INSERT INTO transactions/)).toHaveLength(0);
    expect(fakeDb.callsMatching(/t\.amount = \?/)[0].params).toEqual([H, '2026-12-13', 12500, H, '2026-12-13', 12500]);
  });

  it('"그래도 기록"(allowDuplicate)이면 확인 없이 저장한다', async () => {
    fakeDb.on(/INSERT INTO transactions/, ok({ insertId: 10 }));
    const res = await request(app).post(`${base}/transactions`).set(auth).send({ ...expense, allowDuplicate: true });
    expect(res.status).toBe(201);
    expect(fakeDb.callsMatching(/t\.amount = \?/)).toHaveLength(0);
  });

  it('수입은 중복 확인을 하지 않는다', async () => {
    fakeDb.on(/INSERT INTO transactions/, ok());
    const res = await request(app).post(`${base}/transactions`).set(auth).send({ ...expense, type: 'income' });
    expect(res.status).toBe(201);
    expect(fakeDb.callsMatching(/t\.amount = \?/)).toHaveLength(0);
  });

  it('템플릿 원탭도 같은 규칙으로 확인하고, allowDuplicate면 기록한다', async () => {
    fakeDb.on(/FROM expense_templates\s+WHERE id = \?/, [
      { name: '아메리카노', amount: 4500, categoryId: 2, splitType: 'shared', payerSharePercent: 50, paymentMethod: 'card' },
    ]);
    fakeDb.on(/t\.occurred_on = \? AND t\.amount = \?/, DUP);
    const first = await request(app).post(`${base}/templates/3/use`).set(auth).send({ occurredOn: '2026-12-13' });
    expect(first.status).toBe(409);
    fakeDb.on(/INSERT INTO transactions/, ok({ insertId: 11 }));
    const second = await request(app)
      .post(`${base}/templates/3/use`)
      .set(auth)
      .send({ occurredOn: '2026-12-13', allowDuplicate: true });
    expect(second.status).toBe(201);
  });
});

describe('구성원 관리', () => {
  // 구성원 확인은 1분 기억되므로(캐시), 역할별 테스트는 서로 다른 가계부 번호를 쓴다.
  // 가계부 50번대: ME가 구성원(member), 60번대: ME가 관리자(owner)
  const roleFor = (householdId: unknown, userId: unknown) => {
    if (userId === ME) return Number(householdId) >= 60 ? [{ role: 'owner' }] : [{ role: 'member' }];
    return [{ role: 'member' }];
  };
  beforeEach(() => {
    fakeDb.on(/FROM household_members WHERE household_id = \? AND user_id = \?/, (p: unknown[]) => roleFor(p[0], p[1]));
  });
  const members = (n: number) => Array.from({ length: n }, (_, i) => ({ userId: i + 1, role: i === 0 ? 'owner' : 'member' }));

  it('구성원은 가계부를 나갈 수 있다', async () => {
    fakeDb.on(/SELECT user_id AS userId, role FROM household_members/, members(3));
    fakeDb.on(/DELETE FROM household_members/, ok());
    const res = await request(app).post('/api/households/50/leave').set(auth);
    expect(res.status).toBe(204);
    expect(fakeDb.callsMatching(/DELETE FROM household_members/)[0].params).toEqual([50, ME]);
  });

  it('관리자는 관리자를 넘기기 전엔 나갈 수 없다', async () => {
    fakeDb.on(/SELECT user_id AS userId, role FROM household_members/, members(3));
    const res = await request(app).post('/api/households/60/leave').set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/관리자를 넘긴 뒤/);
  });

  it('마지막 한 명은 나갈 수 없다', async () => {
    fakeDb.on(/SELECT user_id AS userId, role FROM household_members/, members(1));
    const res = await request(app).post('/api/households/51/leave').set(auth);
    expect(res.status).toBe(409);
    expect(fakeDb.callsMatching(/DELETE FROM household_members/)).toHaveLength(0);
  });

  it.each([
    ['내보내기', (r: request.Agent) => r.delete('/api/households/52/members/7')],
    ['관리자 넘기기', (r: request.Agent) => r.post('/api/households/52/owner').send({ userId: 7 })],
    ['초대 코드 다시 만들기', (r: request.Agent) => r.post('/api/households/52/invite-code')],
  ])('관리자가 아니면 %s를 할 수 없다 (403)', async (_name, call) => {
    const res = await call(request.agent(app).set(auth) as unknown as request.Agent);
    expect(res.status).toBe(403);
  });

  it('관리자는 다른 구성원을 내보낼 수 있고, 나 자신은 내보낼 수 없다', async () => {
    fakeDb.on(/DELETE FROM household_members/, ok());
    expect((await request(app).delete(`/api/households/61/members/${ME}`).set(auth)).status).toBe(400);
    const res = await request(app).delete('/api/households/61/members/7').set(auth);
    expect(res.status).toBe(204);
    expect(fakeDb.callsMatching(/DELETE FROM household_members/)[0].params).toEqual([61, 7]);
  });

  it('내보낸 사람은 1분 기억(캐시)이 남지 않고 바로 접근이 막힌다', async () => {
    const other = { Authorization: `Bearer ${signToken({ userId: 7 })}` };
    let stillMember = true;
    fakeDb.on(/FROM household_members WHERE household_id = \? AND user_id = \?/, (p: unknown[]) =>
      p[1] === 7 ? (stillMember ? [{ role: 'member' }] : []) : roleFor(p[0], p[1])
    );
    fakeDb.on(/FROM transactions t/, []);
    fakeDb.on(/DELETE FROM household_members/, ok());

    expect((await request(app).get('/api/households/62/transactions').set(other)).status).toBe(200); // 7번이 기억됨
    expect((await request(app).delete('/api/households/62/members/7').set(auth)).status).toBe(204);
    stillMember = false;
    expect((await request(app).get('/api/households/62/transactions').set(other)).status).toBe(403);
  });

  it('관리자 넘기기는 한 트랜잭션으로 상대를 관리자, 나를 구성원으로 바꾼다', async () => {
    fakeDb.on(/SET role = 'owner'/, ok());
    fakeDb.on(/SET role = 'member'/, ok());
    const res = await request(app).post('/api/households/63/owner').set(auth).send({ userId: 7 });
    expect(res.status).toBe(204);
    expect(fakeDb.callsMatching(/SET role = 'owner'/)[0].params).toEqual([63, 7]);
    expect(fakeDb.callsMatching(/SET role = 'member'/)[0].params).toEqual([63, ME]);
    expect(fakeDb.connection.commit).toHaveBeenCalled();
  });

  it('구성원이 아닌 사람에게는 관리자를 넘길 수 없다 (롤백)', async () => {
    fakeDb.on(/SET role = 'owner'/, ok({ affectedRows: 0 }));
    const res = await request(app).post('/api/households/64/owner').set(auth).send({ userId: 99 });
    expect(res.status).toBe(404);
    expect(fakeDb.connection.rollback).toHaveBeenCalled();
    expect(fakeDb.callsMatching(/SET role = 'member'/)).toHaveLength(0);
  });

  it('초대 코드를 새로 만들고, 다른 가계부 코드와 겹치면 다시 만든다', async () => {
    let tries = 0;
    fakeDb.on(/UPDATE households SET invite_code/, () => {
      tries++;
      if (tries === 1) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
      return ok();
    });
    const res = await request(app).post('/api/households/65/invite-code').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.inviteCode).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(tries).toBe(2);
  });
});

describe('카테고리 관리', () => {
  const cat = `${base}/categories`;

  it('목록은 순서대로, 내역 건수를 숫자로 준다', async () => {
    fakeDb.on(/FROM categories c\s+WHERE c\.household_id = \?/, [
      { id: 1, name: '식비', type: 'expense', color: '#ff0000', isDate: 0, transactionCount: '12' },
    ]);
    const res = await request(app).get(cat).set(auth);
    expect(res.body.categories).toEqual([
      { id: 1, name: '식비', type: 'expense', color: '#ff0000', isDate: false, transactionCount: 12 },
    ]);
    expect(fakeDb.callsMatching(/ORDER BY c\.type, c\.sort_order, c\.id/)).toHaveLength(1);
  });

  describe('추가', () => {
    it.each([
      ['이름이 비어 있음', { name: '  ', type: 'expense' }],
      ['이름이 50자 초과', { name: '가'.repeat(51), type: 'expense' }],
      ['종류가 이상함', { name: '간식', type: 'gift' }],
      ['색상이 이상함', { name: '간식', type: 'expense', color: 'red' }],
    ])('%s → 400', async (_n, body) => {
      const res = await request(app).post(cat).set(auth).send(body);
      expect(res.status).toBe(400);
      expect(fakeDb.callsMatching(/INSERT INTO categories/)).toHaveLength(0);
    });

    it('같은 종류에 같은 이름이 있으면 409', async () => {
      fakeDb.on(/AND type = \? AND name = \?/, [{ id: 3 }]);
      const res = await request(app).post(cat).set(auth).send({ name: '식비', type: 'expense' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('duplicate_name');
      expect(fakeDb.callsMatching(/INSERT INTO categories/)).toHaveLength(0);
    });

    it('이름 앞뒤 공백을 지우고 맨 뒤 순서로 추가한다 (수입은 데이트 표시 안 함)', async () => {
      fakeDb.on(/AND type = \? AND name = \?/, []);
      fakeDb.on(/INSERT INTO categories/, ok({ insertId: 40 }));
      const res = await request(app)
        .post(cat)
        .set(auth)
        .send({ name: ' 부업 ', type: 'income', color: '#00AA00', isDate: true });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: 40, name: '부업', isDate: false });
      const [insert] = fakeDb.callsMatching(/INSERT INTO categories/);
      expect(insert.sql).toMatch(/MAX\(sort_order\)/);
      expect(insert.params).toEqual([H, '부업', 'income', '#00AA00', false, H, 'income']);
    });
  });

  describe('수정', () => {
    const found = (type: string) => fakeDb.on(/SELECT id, type FROM categories WHERE id = \?/, [{ id: 5, type }]);

    it('다른 가계부의 카테고리면 404', async () => {
      fakeDb.on(/SELECT id, type FROM categories WHERE id = \?/, []);
      const res = await request(app).patch(`${cat}/5`).set(auth).send({ name: '간식' });
      expect(res.status).toBe(404);
    });

    it('보낸 것만 바꾼다 (이름 + 색상)', async () => {
      found('expense');
      fakeDb.on(/AND type = \? AND name = \?/, []);
      fakeDb.on(/UPDATE categories SET/, ok());
      const res = await request(app).patch(`${cat}/5`).set(auth).send({ name: '간식', color: '#123456' });
      expect(res.status).toBe(204);
      const [update] = fakeDb.callsMatching(/UPDATE categories SET/);
      expect(update.sql).toMatch(/SET name = \?, color = \? WHERE/);
      expect(update.params).toEqual(['간식', '#123456', '5', H]);
      // 이름 중복 확인에서 자기 자신은 뺀다
      expect(fakeDb.callsMatching(/AND name = \?/)[0].sql).toMatch(/AND id <> \?/);
      expect(fakeDb.callsMatching(/AND name = \?/)[0].params).toEqual([H, 'expense', '간식', '5']);
    });

    it('다른 카테고리와 이름이 겹치면 409', async () => {
      found('expense');
      fakeDb.on(/AND type = \? AND name = \?/, [{ id: 6 }]);
      const res = await request(app).patch(`${cat}/5`).set(auth).send({ name: '식비' });
      expect(res.status).toBe(409);
      expect(fakeDb.callsMatching(/UPDATE categories/)).toHaveLength(0);
    });

    it('수입 카테고리는 데이트 표시를 할 수 없다', async () => {
      found('income');
      const res = await request(app).patch(`${cat}/5`).set(auth).send({ isDate: true });
      expect(res.status).toBe(400);
    });

    it('바꿀 내용이 없으면 400', async () => {
      found('expense');
      const res = await request(app).patch(`${cat}/5`).set(auth).send({});
      expect(res.status).toBe(400);
    });
  });

  describe('순서 바꾸기', () => {
    it('그 종류의 카테고리를 전부 보내면 한 번에 순서를 매긴다', async () => {
      fakeDb.on(/SELECT id FROM categories WHERE household_id = \? AND type = \?/, [{ id: 1 }, { id: 2 }, { id: 3 }]);
      fakeDb.on(/UPDATE categories SET sort_order/, ok({ affectedRows: 3 }));
      const res = await request(app).put(`${cat}/order`).set(auth).send({ type: 'expense', ids: [3, 1, 2] });
      expect(res.status).toBe(204);
      const [update] = fakeDb.callsMatching(/UPDATE categories SET sort_order/);
      expect(update.params).toEqual([3, 1, 1, 2, 2, 3, H, 'expense']);
    });

    it.each([
      ['하나가 빠짐', [3, 1]],
      ['다른 가계부 것이 섞임', [3, 1, 99]],
      ['같은 id가 두 번', [3, 1, 1, 2]],
    ])('%s → 409, 바꾸지 않는다', async (_n, ids) => {
      fakeDb.on(/SELECT id FROM categories WHERE household_id = \? AND type = \?/, [{ id: 1 }, { id: 2 }, { id: 3 }]);
      const res = await request(app).put(`${cat}/order`).set(auth).send({ type: 'expense', ids });
      expect(res.status).toBe(409);
      expect(fakeDb.callsMatching(/UPDATE categories/)).toHaveLength(0);
    });
  });

  describe('삭제', () => {
    const rows = (list: Array<{ id: number; type: string }>) => fakeDb.on(/FOR UPDATE/, list);

    it('옮길 곳 없이 지우면 내역은 미분류가 된다 (옮기는 UPDATE 없음)', async () => {
      rows([{ id: 5, type: 'expense' }]);
      fakeDb.on(/DELETE FROM categories/, ok());
      const res = await request(app).delete(`${cat}/5`).set(auth);
      expect(res.status).toBe(204);
      expect(fakeDb.callsMatching(/SET category_id/)).toHaveLength(0);
      expect(fakeDb.connection.commit).toHaveBeenCalled();
    });

    it('moveTo를 주면 내역·고정비·템플릿·구매 요청을 옮기고 지운다', async () => {
      rows([
        { id: 5, type: 'expense' },
        { id: 7, type: 'expense' },
      ]);
      fakeDb.on(/SET category_id = \?/, ok());
      fakeDb.on(/DELETE FROM categories/, ok());
      const res = await request(app).delete(`${cat}/5?moveTo=7`).set(auth);
      expect(res.status).toBe(204);
      const moves = fakeDb.callsMatching(/SET category_id = \?/);
      expect(moves.map((m) => m.sql.match(/UPDATE (\w+)/)![1])).toEqual([
        'transactions',
        'recurring_transactions',
        'expense_templates',
        'purchase_requests',
      ]);
      expect(moves.every((m) => JSON.stringify(m.params) === JSON.stringify([7, 5, H]))).toBe(true);
      expect(fakeDb.callsMatching(/DELETE FROM categories/)[0].params).toEqual([5, H]);
    });

    it.each([
      ['다른 종류(수입)로', [{ id: 5, type: 'expense' }, { id: 7, type: 'income' }], 7],
      ['다른 가계부 카테고리로', [{ id: 5, type: 'expense' }], 7],
      ['자기 자신으로', [{ id: 5, type: 'expense' }], 5],
    ])('%s 옮기려 하면 400, 아무것도 바꾸지 않는다', async (_n, list, moveTo) => {
      rows(list);
      const res = await request(app).delete(`${cat}/5?moveTo=${moveTo}`).set(auth);
      expect(res.status).toBe(400);
      expect(fakeDb.callsMatching(/SET category_id|DELETE FROM categories/)).toHaveLength(0);
      expect(fakeDb.connection.rollback).toHaveBeenCalled();
    });

    it('없는 카테고리면 404', async () => {
      rows([]);
      const res = await request(app).delete(`${cat}/5`).set(auth);
      expect(res.status).toBe(404);
    });
  });
});

describe('예산 쉽게 잡기', () => {
  const b = `${base}/budgets`;
  const expenseCats = (ids: number[]) =>
    fakeDb.on(/SELECT id FROM categories WHERE household_id = \? AND type = 'expense'/, ids.map((id) => ({ id })));

  describe('한 카테고리 저장', () => {
    it('다른 가계부나 수입 카테고리에는 예산을 붙이지 않는다', async () => {
      expenseCats([1, 2]);
      const res = await request(app).put(b).set(auth).send({ categoryId: 99, month: '2026-12', amountLimit: 1000 });
      expect(res.status).toBe(400);
      expect(fakeDb.callsMatching(/INSERT INTO budgets/)).toHaveLength(0);
    });

    it.each([
      ['월 형식이 이상함', { categoryId: 1, month: '2026-13', amountLimit: 1000 }],
      ['금액이 음수', { categoryId: 1, month: '2026-12', amountLimit: -1 }],
      ['금액이 소수', { categoryId: 1, month: '2026-12', amountLimit: 10.5 }],
    ])('%s → 400', async (_n, body) => {
      expenseCats([1]);
      const res = await request(app).put(b).set(auth).send(body);
      expect(res.status).toBe(400);
    });

    it('저장한다', async () => {
      expenseCats([1]);
      fakeDb.on(/INSERT INTO budgets/, ok());
      const res = await request(app).put(b).set(auth).send({ categoryId: 1, month: '2026-12', amountLimit: 300000 });
      expect(res.status).toBe(204);
      expect(fakeDb.callsMatching(/INSERT INTO budgets/)[0].params).toEqual([[[H, 1, '2026-12', 300000]]]);
    });
  });

  describe('한 번에 저장', () => {
    it('여러 카테고리를 쿼리 한 번으로 저장한다', async () => {
      expenseCats([1, 2]);
      fakeDb.on(/INSERT INTO budgets/, ok({ affectedRows: 2 }));
      const res = await request(app)
        .put(`${b}/bulk`)
        .set(auth)
        .send({ month: '2026-12', items: [{ categoryId: 1, amountLimit: 300000 }, { categoryId: 2, amountLimit: 0 }] });
      expect(res.status).toBe(204);
      const calls = fakeDb.callsMatching(/INSERT INTO budgets/);
      expect(calls).toHaveLength(1);
      expect(calls[0].params).toEqual([[[H, 1, '2026-12', 300000], [H, 2, '2026-12', 0]]]);
    });

    it.each([
      ['남의 카테고리가 섞임', [{ categoryId: 1, amountLimit: 1 }, { categoryId: 9, amountLimit: 1 }]],
      ['같은 카테고리가 두 번', [{ categoryId: 1, amountLimit: 1 }, { categoryId: 1, amountLimit: 2 }]],
      ['금액이 이상함', [{ categoryId: 1, amountLimit: '많이' }]],
      ['비어 있음', []],
    ])('%s → 400, 하나도 저장하지 않는다', async (_n, items) => {
      expenseCats([1, 2]);
      const res = await request(app).put(`${b}/bulk`).set(auth).send({ month: '2026-12', items });
      expect(res.status).toBe(400);
      expect(fakeDb.callsMatching(/INSERT INTO budgets/)).toHaveLength(0);
    });
  });

  it('지난달 예산 가져오기는 이번 달에 이미 정한 카테고리를 건드리지 않는다', async () => {
    fakeDb.on(/INSERT INTO budgets[\s\S]*FROM budgets prev/, ok({ affectedRows: 4 }));
    const res = await request(app).post(`${b}/copy`).set(auth).send({ month: '2026-01' });
    expect(res.body).toEqual({ from: '2025-12', copied: 4 });
    const [copy] = fakeDb.callsMatching(/FROM budgets prev/);
    expect(copy.sql).toMatch(/NOT EXISTS/);
    expect(copy.params).toEqual(['2026-01', H, '2025-12', '2026-01']);
  });

  it('추천 예산: 지출이 있었던 달 수로 평균을 내고 올림한다', async () => {
    fakeDb.on(/SUM\(amount\) AS total/, [
      { categoryId: 1, total: '700000' }, // 2달 평균 350,000 → 350,000
      { categoryId: 2, total: '61001' }, // 평균 30,500.5 → 30,501 → 31,000
    ]);
    fakeDb.on(/COUNT\(DISTINCT DATE_FORMAT/, [{ months: 2 }]);
    fakeDb.on(/amount_limit AS amountLimit FROM budgets WHERE household_id = \? AND month = \?/, [
      { categoryId: 1, amountLimit: 400000 },
      { categoryId: 3, amountLimit: 50000 },
    ]);
    const res = await request(app).get(`${b}/suggestions?month=2026-02`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ month: '2026-02', previousMonth: '2026-01', basedOnMonths: 2 });
    expect(res.body.suggestions).toEqual([
      { categoryId: 1, previousLimit: 400000, average: 350000, suggested: 350000 },
      { categoryId: 2, previousLimit: null, average: 30501, suggested: 31000 },
      { categoryId: 3, previousLimit: 50000, average: 0, suggested: 0 },
    ]);
    // 이번 달 전 3개월: 2025-11-01 ~ 2026-02-01 (해를 넘김)
    expect(fakeDb.callsMatching(/SUM\(amount\) AS total/)[0].params).toEqual([H, '2025-11-01', '2026-02-01']);
  });

  it('기록이 아예 없으면 0으로 나누지 않는다', async () => {
    fakeDb.on(/SUM\(amount\) AS total/, []);
    fakeDb.on(/COUNT\(DISTINCT DATE_FORMAT/, [{ months: 0 }]);
    fakeDb.on(/amount_limit AS amountLimit FROM budgets WHERE household_id = \? AND month = \?/, []);
    const res = await request(app).get(`${b}/suggestions?month=2026-02`).set(auth);
    expect(res.body).toMatchObject({ basedOnMonths: 0, suggestions: [] });
  });
});

describe('한 결제를 여러 카테고리로 나누기', () => {
  const ORIGINAL = {
    id: 50,
    user_id: 11,
    type: 'expense',
    amount: 50000,
    memo: '이마트',
    occurred_on: '2026-12-20',
    split_type: 'shared',
    payer_share_percent: 60,
    is_settled: 0,
    payment_method: 'card',
    bundle_id: null as string | null,
    refund_of: null as number | null,
  };
  const original = (row: object | null = ORIGINAL) =>
    fakeDb.on(/FROM transactions WHERE id = \? AND household_id = \? FOR UPDATE/, row ? [row] : []);
  const categoriesOk = (ids: number[]) =>
    fakeDb.on(/FROM categories WHERE household_id = \? AND type = 'expense' AND id IN/, ids.map((id) => ({ id })));
  const divide = (parts: unknown) => request(app).post(`${base}/transactions/50/divide`).set(auth).send({ parts });

  it('원래 내역을 첫 조각으로 바꾸고, 나머지는 같은 날짜·낸 사람·분담·결제수단으로 만든다', async () => {
    categoriesOk([1, 2]);
    original();
    fakeDb.on(/UPDATE transactions SET category_id = \?, amount = \?, bundle_id = \?/, ok());
    fakeDb.on(/INSERT INTO transactions/, ok({ insertId: 51 }));
    const res = await divide([
      { categoryId: 1, amount: 30000 },
      { categoryId: 2, amount: 15000 },
      { categoryId: null, amount: 5000 },
    ]);
    expect(res.status).toBe(201);
    const bundleId = res.body.bundleId;
    expect(bundleId).toMatch(/^[0-9a-f-]{36}$/);
    expect(fakeDb.callsMatching(/UPDATE transactions SET category_id/)[0].params).toEqual([1, 30000, bundleId, 50]);
    const [insert] = fakeDb.callsMatching(/INSERT INTO transactions/);
    expect(insert.params).toEqual([
      [
        [H, 11, 2, 'expense', 15000, '이마트', '2026-12-20', 'shared', 60, 0, 'card', bundleId],
        [H, 11, null, 'expense', 5000, '이마트', '2026-12-20', 'shared', 60, 0, 'card', bundleId],
      ],
    ]);
    expect(fakeDb.connection.commit).toHaveBeenCalled();
  });

  it('이미 나눈 조각을 또 나누면 같은 묶음에 넣는다', async () => {
    original({ ...ORIGINAL, bundle_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    fakeDb.on(/UPDATE transactions SET category_id/, ok());
    fakeDb.on(/INSERT INTO transactions/, ok());
    const res = await divide([{ amount: 25000 }, { amount: 25000 }]);
    expect(res.body.bundleId).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    // 카테고리를 하나도 안 골랐으면 카테고리 확인 쿼리도 없다
    expect(fakeDb.callsMatching(/FROM categories/)).toHaveLength(0);
  });

  it('합계가 원래 금액과 다르면 400, 아무것도 바꾸지 않는다', async () => {
    original();
    const res = await divide([{ amount: 30000 }, { amount: 10000 }]);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('40,000원');
    expect(fakeDb.callsMatching(/UPDATE transactions|INSERT INTO transactions/)).toHaveLength(0);
    expect(fakeDb.connection.rollback).toHaveBeenCalled();
  });

  it.each([
    ['한 조각뿐', [{ amount: 50000 }]],
    ['0원 조각', [{ amount: 50000 }, { amount: 0 }]],
    ['소수 금액', [{ amount: 49999.5 }, { amount: 0.5 }]],
    ['11조각', Array.from({ length: 11 }, () => ({ amount: 1 }))],
  ])('%s → 400', async (_n, parts) => {
    const res = await divide(parts);
    expect(res.status).toBe(400);
  });

  it('다른 가계부나 수입 카테고리가 섞이면 400', async () => {
    categoriesOk([1]);
    const res = await divide([
      { categoryId: 1, amount: 25000 },
      { categoryId: 99, amount: 25000 },
    ]);
    expect(res.status).toBe(400);
    expect(fakeDb.callsMatching(/FOR UPDATE/)).toHaveLength(0);
  });

  it('수입은 나눌 수 없다', async () => {
    original({ ...ORIGINAL, type: 'income' });
    const res = await divide([{ amount: 25000 }, { amount: 25000 }]);
    expect(res.status).toBe(400);
  });

  it('없는 내역이면 404', async () => {
    original(null);
    const res = await divide([{ amount: 25000 }, { amount: 25000 }]);
    expect(res.status).toBe(404);
  });

  describe('합치기 (나누기 되돌리기)', () => {
    const merge = () => request(app).post(`${base}/transactions/50/merge`).set(auth);
    const target = (bundle: string | null) =>
      fakeDb.on(/SELECT id, bundle_id FROM transactions WHERE id = \?/, [{ id: 50, bundle_id: bundle }]);
    const pieces = () =>
      fakeDb.on(/WHERE household_id = \? AND bundle_id = \? FOR UPDATE/, [
        { id: 50, amount: 30000 },
        { id: 51, amount: 15000 },
        { id: 52, amount: 5000 },
      ]);

    it('조각들을 이 내역 하나로 합치고 나머지를 지운다', async () => {
      target('b1');
      pieces();
      fakeDb.on(/FROM transaction_receipts WHERE transaction_id IN/, [{ id: 50 }]);
      fakeDb.on(/DELETE FROM transactions WHERE id IN/, ok({ affectedRows: 2 }));
      fakeDb.on(/UPDATE transactions SET amount = \?, bundle_id = NULL/, ok());
      const res = await merge();
      expect(res.body).toEqual({ amount: 50000, merged: 2 });
      expect(fakeDb.callsMatching(/DELETE FROM transactions WHERE id IN/)[0].params).toEqual([[51, 52], H]);
      expect(fakeDb.callsMatching(/bundle_id = NULL/)[0].params).toEqual([50000, 50]);
      // 이 내역에 영수증이 이미 있으면 옮기지 않는다
      expect(fakeDb.callsMatching(/UPDATE transaction_receipts/)).toHaveLength(0);
    });

    it('이 내역엔 영수증이 없고 다른 조각에 있으면 옮겨온다', async () => {
      target('b1');
      pieces();
      fakeDb.on(/FROM transaction_receipts WHERE transaction_id IN/, [{ id: 52 }]);
      fakeDb.on(/UPDATE transaction_receipts SET transaction_id/, ok());
      fakeDb.on(/DELETE FROM transactions WHERE id IN/, ok());
      fakeDb.on(/bundle_id = NULL/, ok());
      await merge();
      expect(fakeDb.callsMatching(/UPDATE transaction_receipts/)[0].params).toEqual([50, 52]);
    });

    it('나눈 결제가 아니면 404', async () => {
      target(null);
      const res = await merge();
      expect(res.status).toBe(404);
      expect(fakeDb.callsMatching(/DELETE FROM transactions/)).toHaveLength(0);
    });
  });
});

describe('환불·취소', () => {
  const ORIGINAL = {
    id: 70,
    user_id: 11,
    type: 'expense',
    amount: 89000,
    memo: '무신사 셔츠',
    category_id: 4,
    split_type: 'shared',
    payer_share_percent: 50,
    payment_method: 'card',
    refund_of: null as number | null,
    categoryName: '쇼핑',
  };
  const original = (row: object | null = ORIGINAL) =>
    fakeDb.on(/FROM transactions t LEFT JOIN categories c ON c\.id = t\.category_id\s+WHERE t\.id = \?/, row ? [row] : []);
  const refunded = (amount: number) => fakeDb.on(/AS refunded FROM transactions WHERE refund_of = \?/, [{ refunded: amount }]);
  const refund = (body: object) => request(app).post(`${base}/transactions/70/refund`).set(auth).send(body);

  it('원래 지출의 카테고리·낸 사람·분담·결제수단을 가진 음수 지출로 기록한다 (정산 완료 표시는 물려받지 않음)', async () => {
    original();
    refunded(0);
    fakeDb.on(/INSERT INTO transactions/, ok({ insertId: 71 }));
    const res = await refund({ amount: 89000, occurredOn: '2026-12-21' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: 71, refundable: 0 });
    const [insert] = fakeDb.callsMatching(/INSERT INTO transactions/);
    expect(insert.sql).not.toContain('is_settled');
    expect(insert.params).toEqual([H, 11, 4, -89000, '환불: 무신사 셔츠', '2026-12-21', 'shared', 50, 'card', 70]);
    expect(fakeDb.connection.commit).toHaveBeenCalled();
  });

  it('부분 환불은 남은 금액까지만 된다', async () => {
    original();
    refunded(50000);
    const res = await refund({ amount: 40000, occurredOn: '2026-12-21' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('39,000원');
    expect(fakeDb.callsMatching(/INSERT INTO transactions/)).toHaveLength(0);
    expect(fakeDb.connection.rollback).toHaveBeenCalled();
  });

  it('메모를 적으면 그 메모로 남긴다', async () => {
    original();
    refunded(0);
    fakeDb.on(/INSERT INTO transactions/, ok({ insertId: 72 }));
    const res = await refund({ amount: 10000, occurredOn: '2026-12-21', memo: ' 사이즈 교환 차액 ' });
    expect(res.body.refundable).toBe(79000);
    expect(fakeDb.callsMatching(/INSERT INTO transactions/)[0].params[4]).toBe('사이즈 교환 차액');
  });

  it.each([
    ['수입', { type: 'income' }],
    ['이미 환불 기록인 것', { refund_of: 3, amount: -1000 }],
  ])('%s은 환불할 수 없다', async (_n, patch) => {
    original({ ...ORIGINAL, ...patch });
    const res = await refund({ amount: 1000, occurredOn: '2026-12-21' });
    expect(res.status).toBe(400);
  });

  it.each([
    ['금액 0', { amount: 0, occurredOn: '2026-12-21' }],
    ['소수 금액', { amount: 10.5, occurredOn: '2026-12-21' }],
    ['날짜 형식', { amount: 1000, occurredOn: '12/21' }],
  ])('%s → 400, DB를 건드리지 않는다', async (_n, body) => {
    const res = await refund(body);
    expect(res.status).toBe(400);
    expect(fakeDb.callsMatching(/FROM transactions/)).toHaveLength(0);
  });

  it('없는 내역이면 404', async () => {
    original(null);
    const res = await refund({ amount: 1000, occurredOn: '2026-12-21' });
    expect(res.status).toBe(404);
  });

  it('환불 기록은 수정할 수 없다 (UPDATE 조건에 refund_of IS NULL)', async () => {
    fakeDb.on(/UPDATE transactions\s+SET type = \?/, ok({ affectedRows: 0 }));
    const res = await request(app)
      .put(`${base}/transactions/71`)
      .set(auth)
      .send({ type: 'expense', amount: 1000, occurredOn: '2026-12-21' });
    expect(res.status).toBe(404);
    expect(fakeDb.callsMatching(/UPDATE transactions\s+SET type = \?/)[0].sql).toContain('refund_of IS NULL');
  });

  it('지출을 지우면 그 환불 기록도 같이 지운다', async () => {
    fakeDb.on(/DELETE FROM transactions WHERE \(id = \? OR refund_of = \?\)/, ok());
    const res = await request(app).delete(`${base}/transactions/70`).set(auth);
    expect(res.status).toBe(204);
    expect(fakeDb.callsMatching(/DELETE FROM transactions/)[0].params).toEqual(['70', '70', H]);
  });

  describe('취소 문자 → 원래 지출 찾기', () => {
    it('같은 금액, 90일 안, 아직 환불 안 된 지출을 최근 것부터 준다', async () => {
      fakeDb.on(/AND t\.refund_of IS NULL AND t\.amount = \?/, [
        { id: 70, amount: 89000, hasReceipt: 0, refundedAmount: '0', refundOf: null },
      ]);
      const res = await request(app).get(`${base}/transactions/refund-candidates?amount=89000&date=2026-12-21`).set(auth);
      expect(res.status).toBe(200);
      expect(res.body.transactions).toEqual([
        { id: 70, amount: 89000, hasReceipt: false, refundedAmount: 0, refundOf: null },
      ]);
      const [call] = fakeDb.callsMatching(/AND t\.refund_of IS NULL AND t\.amount = \?/);
      expect(call.sql).toMatch(/INTERVAL 90 DAY/);
      expect(call.sql).toMatch(/NOT EXISTS \(SELECT 1 FROM transactions r WHERE r\.refund_of = t\.id\)/);
      expect(call.params).toEqual([H, 89000, '2026-12-21', '2026-12-21']);
    });

    it('금액이나 날짜가 이상하면 400', async () => {
      const res = await request(app).get(`${base}/transactions/refund-candidates?amount=-5&date=2026-12-21`).set(auth);
      expect(res.status).toBe(400);
    });
  });
});

describe('목표 자동 적립 설정', () => {
  const goals = `${base}/goals`;

  it('목록을 볼 때 이번 달 자동 적립을 먼저 하고, 설정을 함께 준다', async () => {
    fakeDb.on(/auto_amount IS NOT NULL AND auto_day <= \?/, []);
    fakeDb.on(/FROM savings_goals g\s+LEFT JOIN users au/, [
      { id: 3, name: '제주도', autoAmount: 100000, autoDay: 25, autoUserName: '지수' },
    ]);
    const res = await request(app).get(goals).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.goals[0]).toMatchObject({ autoAmount: 100000, autoDay: 25, autoUserName: '지수' });
    const order = fakeDb.calls.map((c) => c.sql).filter((s) => /savings_goals/.test(s));
    expect(order[0]).toMatch(/auto_amount IS NOT NULL/); // 적립 확인이 먼저
  });

  describe('켜기', () => {
    const put = (body: object) => request(app).put(`${goals}/3/auto`).set(auth).send(body);
    const today = new Date();
    const thisMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;

    it('적립일이 이번 달에 이미 지났으면 기본은 다음 달부터 (이번 달은 건너뜀 표시)', async () => {
      fakeDb.on(/UPDATE savings_goals\s+SET auto_amount = \?/, ok());
      const res = await put({ amount: 100000, dayOfMonth: 1 });
      expect(res.status).toBe(204);
      expect(fakeDb.callsMatching(/SET auto_amount = \?/)[0].params).toEqual([100000, 1, ME, thisMonth, '3', H]);
    });

    it('"이번 달 것도 적립"이면 건너뜀 표시 없이 저장해서 바로 적립되게 한다', async () => {
      fakeDb.on(/UPDATE savings_goals\s+SET auto_amount = \?/, ok());
      await put({ amount: 100000, dayOfMonth: 1, includeThisMonth: true });
      expect(fakeDb.callsMatching(/SET auto_amount = \?/)[0].params[3]).toBeNull();
    });

    it.each([
      ['금액 0', { amount: 0, dayOfMonth: 5 }],
      ['29일', { amount: 1000, dayOfMonth: 29 }],
      ['0일', { amount: 1000, dayOfMonth: 0 }],
      ['금액이 문자', { amount: '십만원', dayOfMonth: 5 }],
    ])('%s → 400', async (_n, body) => {
      const res = await put(body);
      expect(res.status).toBe(400);
      expect(fakeDb.callsMatching(/UPDATE savings_goals/)).toHaveLength(0);
    });

    it('다른 가계부 목표면 404', async () => {
      fakeDb.on(/UPDATE savings_goals\s+SET auto_amount = \?/, ok({ affectedRows: 0 }));
      const res = await put({ amount: 100000, dayOfMonth: 5 });
      expect(res.status).toBe(404);
    });
  });

  it('끄면 설정만 지우고 적립된 금액은 그대로 둔다', async () => {
    fakeDb.on(/SET auto_amount = NULL/, ok());
    const res = await request(app).delete(`${goals}/3/auto`).set(auth);
    expect(res.status).toBe(204);
    const [call] = fakeDb.callsMatching(/SET auto_amount = NULL/);
    expect(call.sql).not.toContain('current_amount');
    expect(call.params).toEqual(['3', H]);
  });
});
