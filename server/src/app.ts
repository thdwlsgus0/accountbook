import 'express-async-errors';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { pool } from './config/db.js';
import { ensureSchema } from './db/migrate.js';
import authRouter from './routes/auth.js';
import householdsRouter from './routes/households.js';
import categoriesRouter from './routes/categories.js';
import transactionsRouter from './routes/transactions.js';
import summaryRouter from './routes/summary.js';
import recurringRouter from './routes/recurring.js';
import budgetsRouter from './routes/budgets.js';
import goalsRouter from './routes/goals.js';
import templatesRouter from './routes/templates.js';
import purchaseRequestsRouter from './routes/purchaseRequests.js';
import settlementPaymentsRouter from './routes/settlementPayments.js';

dotenv.config();

const app = express();
// 배포 환경에서는 nginx/Vercel이 앞단에서 리버스 프록시를 하므로, X-Forwarded-* 헤더를 신뢰해
// req.ip 등이 프록시의 주소가 아니라 실제 접속자 IP를 가리키게 한다.
app.set('trust proxy', 1);
// CSV 내보내기 응답의 파일명을 프론트에서 읽을 수 있도록 Content-Disposition을 노출한다.
// (노출시키지 않으면 브라우저가 CORS 세이프리스트에 없는 헤더라서 읽지 못하고, 코드에서는
//  그냥 fallback 파일명을 쓰게 되어 동작은 하지만 서버가 정한 파일명이 무시된다)
app.use(cors({ exposedHeaders: ['Content-Disposition'] }));
app.use(express.json());
app.use(cookieParser());

// 요청마다 걸린 시간을 Server-Timing 헤더로 내려주고(브라우저 개발자도구 Network 탭에서 보임),
// 오래 걸린 요청은 로그로 남긴다. 느려졌을 때 어디가 느린지 추측하지 않고 바로 확인하려는 용도.
const SLOW_REQUEST_MS = 800;
app.use((req: Request, res: Response, next: NextFunction) => {
  const start = process.hrtime.bigint();
  const writeHead = res.writeHead;
  res.writeHead = function (this: Response, ...args: Parameters<Response['writeHead']>) {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    if (!res.headersSent) res.setHeader('Server-Timing', `app;dur=${ms.toFixed(1)}`);
    if (ms > SLOW_REQUEST_MS) console.log(`[slow] ${req.method} ${req.originalUrl.split('?')[0]} ${Math.round(ms)}ms`);
    return writeHead.apply(this, args);
  } as Response['writeHead'];
  next();
});

// 라우트가 DB를 쓰기 전에, 필요한 테이블/컬럼이 앱의 DB에 있는지 확인하고 없으면 추가한다 (인스턴스당 1회).
app.use(async (req: Request, res: Response, next: NextFunction) => {
  await ensureSchema();
  next();
});

app.get('/api/health', async (req: Request, res: Response) => {
  try {
    // DB까지 한 번 왕복하는 데 걸린 시간. 서버(Vercel 함수)와 DB가 멀리 떨어져 있으면 여기서 바로 드러난다.
    const start = process.hrtime.bigint();
    await pool.query('SELECT 1');
    const dbMs = Number(process.hrtime.bigint() - start) / 1e6;
    res.json({ status: 'ok', db: 'connected', dbRoundTripMs: Math.round(dbMs), region: process.env.VERCEL_REGION ?? null });
  } catch (err) {
    res.status(500).json({ status: 'error', message: (err as Error).message });
  }
});

app.use('/api/auth', authRouter);
app.use('/api/households', householdsRouter);
app.use('/api/households/:householdId/categories', categoriesRouter);
app.use('/api/households/:householdId/transactions', transactionsRouter);
app.use('/api/households/:householdId/summary', summaryRouter);
app.use('/api/households/:householdId/recurring', recurringRouter);
app.use('/api/households/:householdId/budgets', budgetsRouter);
app.use('/api/households/:householdId/goals', goalsRouter);
app.use('/api/households/:householdId/templates', templatesRouter);
app.use('/api/households/:householdId/purchase-requests', purchaseRequestsRouter);
app.use('/api/households/:householdId/settlement-payments', settlementPaymentsRouter);

// 공통 에러 핸들러. express-async-errors 덕분에 라우트 핸들러의 async 함수 안에서
// 던진(throw) 에러도 각 라우트에서 try/catch 없이 여기로 모인다.
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  // express.json/raw가 크기 한도를 넘는 본문(예: 너무 큰 영수증 사진)을 만나면 이 type의 에러를 던진다.
  if ((err as { type?: string }).type === 'entity.too.large') {
    return res.status(413).json({ error: { message: '파일이 너무 큽니다.' } });
  }
  console.error(err);
  res.status(500).json({ error: { message: '서버 오류가 발생했습니다.' } });
});

export default app;
