import { createServer } from 'node:http';
import { handleAsNodeRequest } from 'cloudflare:node';
import { app } from '../backend/src/app';
import { configureRuntime } from '../backend/src/config/runtime';
import { configurePasswordHasher } from '../backend/src/services/passwordService';
import { DurableObject } from 'cloudflare:workers';
import bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';
import { syncGoogleSheets, configureBackupCoordinator } from '../backend/src/services/sheetsService';
import { configureBackgroundTasks } from '../backend/src/services/auditService';
import { applyNoStoreHeaders, freshAssetRequest } from './src/lib/cachePolicy';
import { processPendingNotifications, monthlyExportReminder } from '../backend/src/services/notificationService';

const port = 8080;
let serverStarted = false;

export class PasswordHasher extends DurableObject {
  private syncQueue: Promise<unknown> = Promise.resolve();

  async syncSheets(options: Parameters<typeof syncGoogleSheets>[0] = {}) {
    const task = this.syncQueue.catch(() => {}).then(() => {
      configureRuntime(this.env as Record<string, string | undefined>);
      return syncGoogleSheets(options);
    });
    this.syncQueue = task;
    return task;
  }
  constructor(ctx: ConstructorParameters<typeof DurableObject>[0], env: ConstructorParameters<typeof DurableObject>[1]) {
    super(ctx, env);
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS auth_attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)');
  }

  async countAttempt(namespace: string, key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
    if (namespace.length > 40 || key.length > 100 || windowMs < 1 || windowMs > 3_600_000) throw new Error('Invalid rate limit input');
    const storageKey = `attempt:${createHash('sha256').update(`${namespace}:${key}`).digest('hex')}`;
    const now = Date.now();
    this.ctx.storage.sql.exec('DELETE FROM auth_attempts WHERE reset_at <= ?', now);
    const previous = this.ctx.storage.sql.exec('SELECT count, reset_at FROM auth_attempts WHERE key = ?', storageKey).toArray()[0] as { count: number; reset_at: number } | undefined;
    const attempt = { count: (previous?.count ?? 0) + 1, resetAt: previous?.reset_at ?? now + windowMs };
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO auth_attempts (key, count, reset_at) VALUES (?, ?, ?)', storageKey, attempt.count, attempt.resetAt);
    return attempt;
  }

  async hashPassword(password: string): Promise<string> {
    if (typeof password !== 'string' || password.length > 128) throw new Error('Invalid password input');
    return bcrypt.hash(password, 12);
  }

  async verifyPassword(password: string, hash: string): Promise<boolean> {
    if (typeof password !== 'string' || password.length > 128 || typeof hash !== 'string' || !/^\$2[aby]\$\d\d\$/.test(hash)) {
      return false;
    }
    return bcrypt.compare(password, hash);
  }
}

function secureResponse(response: Response, isHttps: boolean) {
  const isDocument = response.headers.get('Content-Type')?.includes('text/html') === true;
  const headers = applyNoStoreHeaders(new Headers(response.headers), isHttps && isDocument);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  headers.set('Content-Security-Policy', "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://api.open-meteo.com https://script.google.com https://script.googleusercontent.com; worker-src 'self';");
  if (isHttps) headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const worker = {
  async scheduled(controller: { cron: string }, env: Record<string, string | undefined> & { PASSWORD_HASHER: { getByName(name: string): PasswordHasher } }, ctx: { waitUntil(promise: Promise<unknown>): void }) {
    configureRuntime(env);
    const coordinator = env.PASSWORD_HASHER.getByName('backups');
    ctx.waitUntil(coordinator.syncSheets({ auditOnly: controller.cron !== '35 18 * * *' }));
    ctx.waitUntil(monthlyExportReminder().then(() => processPendingNotifications()));
  },
  async fetch(request: Request, env: {
    ASSETS: { fetch(request: Request): Promise<Response> };
    JWT_SECRET?: string;
    FIRESTORE_PROJECT_ID?: string;
    FIRESTORE_DATABASE_ID?: string;
    FIRESTORE_SERVICE_ACCOUNT?: string;
    GEMINI_API_KEY?: string;
    GEMINI_API_KEYS?: string;
    GEMINI_MODEL?: string;
    GOOGLE_SHEETS_ID?: string;
    PASSWORD_HASHER: { getByName(name: string): PasswordHasher };
  }, ctx: { waitUntil(promise: Promise<unknown>): void }) {
    configureRuntime(env);
    configureBackgroundTasks((task) => ctx.waitUntil(task));
    const path = new URL(request.url).pathname;
    if (path === '/api' || path.startsWith('/api/')) {
      if (!serverStarted) {
        createServer(app).listen(port);
        serverStarted = true;
      }
      configurePasswordHasher(env.PASSWORD_HASHER.getByName('passwords'));
      configureBackupCoordinator((options) => env.PASSWORD_HASHER.getByName('backups').syncSheets(options));
      return secureResponse(await handleAsNodeRequest(port, request), new URL(request.url).protocol === 'https:');
    }
    return secureResponse(await env.ASSETS.fetch(freshAssetRequest(request)), new URL(request.url).protocol === 'https:');
  },
};

export default worker;
