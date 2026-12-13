import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import * as cachePolicy from '../../frontend/src/lib/cachePolicy.ts';
import { browserFreshnessScript } from '../../frontend/src/lib/browserFreshness.ts';
import { wageHistory } from '../src/services/wages.ts';
import { buildCacheHeaders, isVersionedAsset, IMMUTABLE_CACHE_CONTROL } from '../../frontend/scripts/cache-headers.mjs';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const ts = require('typescript');
const assetRequests: Request[] = [];
const deps: Record<string, any> = {
  'node:http': { createServer: () => ({ listen() {} }) },
  'cloudflare:node': { handleAsNodeRequest: async () => Response.json({ success: true }, { headers: { 'Cache-Control': 'public, max-age=3600', ETag: 'old-api' } }) },
  'cloudflare:workers': { DurableObject: class {} },
  '../backend/src/app': { app: {} },
  '../backend/src/config/runtime': { configureRuntime() {} },
  '../backend/src/services/passwordService': { configurePasswordHasher() {} },
  '../backend/src/services/sheetsService': { configureBackupCoordinator() {} },
  '../backend/src/services/auditService': { configureBackgroundTasks() {} },
  '../backend/src/services/notificationService': { processPendingNotifications: async () => {}, monthlyExportReminder: async () => {} },
  './src/lib/cachePolicy': cachePolicy,
  bcryptjs: {},
  'node:crypto': {},
};
const module = { exports: {} as any };
const javascript = ts.transpileModule(readFileSync(new URL('../../frontend/worker.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
runInNewContext(javascript, { module, exports: module.exports, Headers, Response, Request, URL, require: (name: string) => { assert(name in deps, `Unexpected dependency: ${name}`); return deps[name]; } });
const env = {
  ASSETS: { fetch: async (request: Request) => {
    assetRequests.push(request);
    if (request.headers.has('If-None-Match') || request.headers.has('If-Modified-Since')) return new Response(null, { status: 304 });
    const pathname = new URL(request.url).pathname;
    return new Response(request.method === 'HEAD' ? null : 'fresh asset', {
      status: pathname === '/missing/' ? 404 : 200,
      headers: { 'Content-Type': pathname.endsWith('/') ? 'text/html' : 'application/javascript', 'Cache-Control': 'public, max-age=31536000, immutable', ETag: 'old-copy', 'Last-Modified': 'Mon, 01 Jan 2024 00:00:00 GMT', Age: '86400', 'Clear-Site-Data': '"cache"' },
    });
  } },
  PASSWORD_HASHER: { getByName: () => ({}) },
};
const ctx = { waitUntil() {} };
for (const [path, method] of [['/workers/', 'GET'], ['/_next/static/test.js', 'GET'], ['/missing/', 'GET'], ['/workers/', 'HEAD'], ['/api/health', 'GET']]) {
  const response = await module.exports.default.fetch(new Request(`https://example.com${path}`, { method, headers: { 'If-None-Match': 'old-copy', 'If-Modified-Since': 'Mon, 01 Jan 2024 00:00:00 GMT' } }), env, ctx);
  assert.notEqual(response.status, 304, 'A stale conditional request must receive a fresh response');
  for (const [name, value] of Object.entries(cachePolicy.NO_STORE_HEADERS)) assert.equal(response.headers.get(name), value, `${method} ${path}: ${name}`);
  for (const name of ['ETag', 'Last-Modified', 'Age']) assert.equal(response.headers.has(name), false);
  assert.equal(response.headers.has('Clear-Site-Data'), false, 'Responses must not trigger blocking Chrome cache purges');
  if (method === 'HEAD') assert.equal(await response.text(), '');
}
for (const request of assetRequests) assert.equal(request.cache, 'no-store');

// Production assets normally bypass the Worker, so verify the actual _headers
// rules for documents, scripts, icons, the push worker and error responses.
function headersFor(source: string, path: string) {
  const rules: Array<{ pattern: string; lines: string[] }> = [];
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) rules.push({ pattern: line.trim(), lines: [] });
    else rules.at(-1)!.lines.push(line.trim());
  }
  const headers = new Headers({ 'Cache-Control': 'public, max-age=0, must-revalidate', ETag: 'old-copy' });
  const written = new Set<string>();
  for (const rule of rules) {
    const pattern = rule.pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    if (!new RegExp('^' + pattern + '$').test(path)) continue;
    for (const line of rule.lines) {
      if (line.startsWith('! ')) { const key = line.slice(2).toLowerCase(); headers.delete(key); written.delete(key); }
      else {
        const separator = line.indexOf(':');
        const key = line.slice(0, separator).toLowerCase(), value = line.slice(separator + 1).trim();
        // Cloudflare joins repeated custom headers unless explicitly detached.
        if (written.has(key)) headers.append(key, value); else headers.set(key, value);
        written.add(key);
      }
    }
  }
  return headers;
}
const base = readFileSync(new URL('../../frontend/public/_headers', import.meta.url), 'utf8');
const staticPaths = ['/_next/static/chunks/app/(app)/attendance/page-abcd1234.js', '/_next/static/css/1234abcd.css', '/_next/static/media/abcdef0123456789-s.p.woff2'];
const generated = buildCacheHeaders(base, [...staticPaths, ...staticPaths, '/sw.js', '/api/attendance', '/_next/static/manifest.js']);
assert.equal(generated.assets.length, 3, 'Only existing fingerprinted assets get immutable rules, without duplicates');
for (const path of staticPaths) {
  assert(isVersionedAsset(path));
  const headers = headersFor(generated.headers, path);
  for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control']) assert.equal(headers.get(name), IMMUTABLE_CACHE_CONTROL, 'No conflicting no-store/immutable directives');
  for (const name of ['Pragma', 'Expires', 'Clear-Site-Data']) assert.equal(headers.has(name), false);
  assert.equal(headers.get('X-Content-Type-Options'), 'nosniff');
}
for (const path of ['/', '/workers/', '/attendance/', '/404.html', '/_next/static/chunk.js', '/_next/static/missing-abcd1234.js', '/_next/static/chunk-abcd1234.js.map', '/icon-honey.png', '/sw.js', '/manifest.json', '/api/attendance', '/api/payments', '/api/auth/profile']) {
  const headers = headersFor(generated.headers, path);
  for (const [name, value] of Object.entries(cachePolicy.NO_STORE_HEADERS)) assert.equal(headers.get(name), value, path + ': ' + name);
  assert.equal(headers.has('ETag'), false);
  assert.equal(headers.has('Clear-Site-Data'), false);
}
const nextBuild = buildCacheHeaders(base, ['/_next/static/chunks/app/(app)/attendance/page-eeee9999.js']);
assert.equal(headersFor(nextBuild.headers, staticPaths[0]).get('Cache-Control'), 'no-store', 'Old/missing build assets must not receive immutable error responses');
assert.equal(headersFor(nextBuild.headers, '/_next/static/chunks/app/(app)/attendance/page-eeee9999.js').get('Cache-Control'), IMMUTABLE_CACHE_CONTROL);
const oversized = buildCacheHeaders(base, Array.from({ length: 130 }, (_, i) => '/_next/static/chunks/chunk-' + i.toString(16).padStart(8, '0') + '.js'));
assert.equal(oversized.assets.length, 99, 'Keep within Cloudflare header limits; extra assets safely retain no-store');

const deleted: string[] = [], registrations: any[] = [];
const handlers = new Map<string, Function>();
let reloads = 0;
const browser = {
  caches: { keys: async () => ['old-estate-pages', 'old-estate-api'], delete: async (key: string) => { deleted.push(key); return true; } },
  localStorage: { token: 'keep-session' }, sessionStorage: { pendingPayment: 'keep-retry-key' },
  location: { protocol: 'https:', hostname: 'example.com', reload: () => reloads++ },
  addEventListener: (name: string, callback: Function) => handlers.set(name, callback),
};
runInNewContext(browserFreshnessScript, { window: browser, navigator: { serviceWorker: { register: async (url: string, options: any) => registrations.push({ url, options }) } } });
for (let i = 0; i < 5; i++) await Promise.resolve();
assert.deepEqual(deleted, ['old-estate-pages', 'old-estate-api']);
assert.equal(browser.localStorage.token, 'keep-session');
assert.equal(browser.sessionStorage.pendingPayment, 'keep-retry-key');
assert.equal(registrations[0].url, '/sw.js'); assert.equal(registrations[0].options.updateViaCache, 'none');
handlers.get('pageshow')!({ persisted: false }); assert.equal(reloads, 0);
handlers.get('pageshow')!({ persisted: true }); assert.equal(reloads, 1);

const wageWorker = { wage_history: JSON.stringify([{ effective_from: '2026-01-01', daily_wage: 500 }]) };
const editableCopy = wageHistory(wageWorker); editableCopy[0].daily_wage = 999;
assert.equal(wageHistory(wageWorker)[0].daily_wage, 500, 'Calculations must use the worker document, not a reused parsed-history cache');
console.log('PASS: exact-build immutable static assets, fresh HTML/API/missing files, Cloudflare header merging and limits, no-store Worker responses, fresh conditional requests, legacy cache cleanup, fresh browser history restores, retained login/payment/push storage and uncached wage history.');
