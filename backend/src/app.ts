import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { db } from './db/estate';
import { authRouter } from './routes/auth';
import { farmsRouter } from './routes/farms';
import { workersRouter } from './routes/workers';
import { attendanceRouter } from './routes/attendance';
import { paymentsRouter } from './routes/payments';
import { usersRouter } from './routes/users';
import { logsRouter } from './routes/logs';
import { aiRouter } from './routes/ai';
import { snapshotRouter } from './routes/snapshot';
import { notificationsRouter } from './routes/notifications';
import { reportsRouter } from './routes/reports';
import { backupRouter } from './routes/backup';

export const app = express();
app.disable('x-powered-by');
app.disable('etag');

// Apply before parsers and CORS so errors and preflight responses cannot cache.
app.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('CDN-Cache-Control', 'no-store');
  res.set('Cloudflare-CDN-Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
  res.set('Expires', 'Thu, 01 Jan 1970 00:00:00 GMT');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

const allowedOrigins = [
  ...[3000, 3001, 3002].flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]),
  ...(process.env.CORS_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
];

// Cross-Origin Resource Sharing
app.use(
  cors({
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
  })
);

app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false, limit: '256kb' }));

// Health Check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'Chandragiri Estate API',
    timestamp: Date.now(),
  });
});

app.get('/api/health/ready', async (_req, res) => {
  try {
    await db.checkConnection();
    res.json({ status: 'ok', database: 'firestore' });
  } catch (error) {
    console.error('Firestore readiness check failed:', error);
    res.status(503).json({ status: 'unavailable', database: 'firestore' });
  }
});

// Mount Feature Routers under /api
app.use('/api/auth', authRouter);
app.use('/api/farms', farmsRouter);
app.use('/api/workers', workersRouter);
app.use('/api/attendance', attendanceRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/users', usersRouter);
app.use('/api/logs', logsRouter);
app.use('/api/ai', aiRouter);
app.use('/api/snapshot', snapshotRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/backup', backupRouter);

// 404 Handler
app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Global Error Handler
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Unhandled server error:', err);
  const status = err.status || 500;
  res.status(status).json({
    error: status >= 500 ? 'Internal server error' : err.message || 'Invalid request',
  });
});
