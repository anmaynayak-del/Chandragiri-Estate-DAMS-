import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { pageHref, replacePage } from '../../frontend/src/lib/navigation.ts';

// Canonical static-page URLs must preserve filters and anchors without a
// redirect loop or adding another slash on an already canonical URL.
assert.equal(pageHref('/workers'), '/workers/');
assert.equal(pageHref('/workers/'), '/workers/');
assert.equal(pageHref('/attendance?date=2026-11-30#workers'), '/attendance/?date=2026-11-30#workers');
assert.equal(pageHref('/'), '/');
const destinations: string[] = [];
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { replace: (url: string) => destinations.push(url) } } });
try {
  replacePage('/login');
  replacePage('/dashboard/');
  assert.deepEqual(destinations, ['/login/', '/dashboard/']);
} finally {
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
  else Reflect.deleteProperty(globalThis, 'window');
}

// A service worker must leave normal document/script/API requests to the
// browser, while its activation cleanup and push notifications still work.
const handlers = new Map<string, (event: any) => void>();
let skipped = false;
let claimed = false;
const deleted: string[] = [];
const notifications: { title: string; options: any }[] = [];
runInNewContext(readFileSync(new URL('../../frontend/public/sw.js', import.meta.url), 'utf8'), {
  self: {
    addEventListener: (name: string, handler: (event: any) => void) => handlers.set(name, handler),
    skipWaiting: () => { skipped = true; },
    clients: { claim: async () => { claimed = true; }, matchAll: async () => [] },
    registration: { showNotification: async (title: string, options: any) => { notifications.push({ title, options }); } },
  },
  caches: { keys: async () => ['legacy-estate-cache'], delete: async (name: string) => { deleted.push(name); return true; } },
});
assert.equal(handlers.has('fetch'), false, 'The service worker must not intercept requests or serve cached responses');
handlers.get('install')!({});
let pending: Promise<unknown> = Promise.resolve();
handlers.get('activate')!({ waitUntil: (task: Promise<unknown>) => { pending = task; } });
await pending;
assert.ok(skipped && claimed);
assert.deepEqual(deleted, ['legacy-estate-cache']);
handlers.get('push')!({ data: { json: () => ({ title: 'Estate update', body: 'Attendance updated' }) }, waitUntil: (task: Promise<unknown>) => { pending = task; } });
await pending;
assert.equal(notifications[0].title, 'Estate update');
assert.equal(notifications[0].options.body, 'Attendance updated');
assert.equal(notifications[0].options.data.url, '/dashboard/');
console.log('PASS: canonical page navigation, history replacement, cache cleanup and push-only service worker.');
