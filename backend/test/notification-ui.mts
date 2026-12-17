import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { formatDateTimeDDMMYYYY } from '../../frontend/src/lib/dates.ts';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const ts = require('typescript');
function source(file: string) {
  return ts.transpileModule(fs.readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
}
function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) };
}
function events() {
  const listeners = new Map<string, Set<Function>>();
  return {
    addEventListener: (name: string, fn: Function) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(fn); },
    removeEventListener: (name: string, fn: Function) => listeners.get(name)?.delete(fn),
    emit: (name: string, event: any = {}) => [...(listeners.get(name) || [])].forEach(fn => fn(event)),
  };
}
const localStorage = storage(), sessionStorage = storage(), windowEvents = events(), workerEvents = events();
const windowStub = { ...windowEvents, localStorage, sessionStorage, isSecureContext: true, Notification: {}, location: {} };
const documentStub = { ...events(), visibilityState: 'visible' };
const navigatorStub = { serviceWorker: { ...workerEvents } };

function host(file: string, dependencies: Record<string, any>, name = 'default') {
  const hooks: any[] = [], effects: Array<() => void> = [];
  let position = 0, tree: any;
  const contexts = new Map<symbol, any>();
  const changed = (before: any[], after: any[]) => !before || after.some((v, i) => v !== before[i]);
  const react = {
    createElement(type: any, props: any, ...children: any[]) {
      if (contexts.has(type)) contexts.get(type).current = props.value;
      return { type, props: { ...props, children: children.flat(Infinity) } };
    },
    Fragment: Symbol('Fragment'),
    createContext(current: any) { const context = { current, Provider: Symbol('Provider') }; contexts.set(context.Provider, context); return context; },
    useContext(context: any) { return context.current; },
    useState(initial: any) { const i = position++; if (!hooks[i]) hooks[i] = { value: typeof initial === 'function' ? initial() : initial }; return [hooks[i].value, (value: any) => { hooks[i].value = typeof value === 'function' ? value(hooks[i].value) : value; }]; },
    useRef(initial: any) { const i = position++; if (!hooks[i]) hooks[i] = { current: initial }; return hooks[i]; },
    useEffect(effect: Function, deps: any[]) { const i = position++; if (!hooks[i] || changed(hooks[i].deps, deps)) { const old = hooks[i]?.cleanup; hooks[i] = { deps }; effects.push(() => { old?.(); hooks[i].cleanup = effect(); }); } },
    useMemo(factory: Function, deps: any[]) { const i = position++; if (!hooks[i] || changed(hooks[i].deps, deps)) hooks[i] = { deps, value: factory() }; return hooks[i].value; },
    useCallback(callback: Function, deps: any[]) { return react.useMemo(() => callback, deps); },
  };
  const module = { exports: {} as any };
  vm.runInNewContext(source(file), {
    module, exports: module.exports, window: windowStub, document: documentStub, navigator: navigatorStub, localStorage, sessionStorage, Error, Date,
    require: (key: string) => key === 'react' ? react : dependencies[key] || {},
  });
  const render = () => { position = 0; tree = module.exports[name]({ children: 'Signed-in content' }); while (effects.length) effects.shift()!(); return tree; };
  const settle = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); render(); } };
  const nodes = (node: any = tree): any[] => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
  const text = (node: any): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : '';
  const find = (predicate: (node: any) => boolean) => { const node = nodes().find(predicate); assert(node, 'Control missing'); return node; };
  const button = (label: string) => find(node => node.type === 'button' && text(node) === label);
  render();
  return { render, settle, find, button, text, value: () => tree.props.value, cleanup: () => hooks.forEach(hook => hook?.cleanup?.()) };
}

// Exercise the actual browser token helper across separate module loads.
const apiContext = () => {
  const module = { exports: {} as any };
  vm.runInNewContext(source('../../frontend/src/lib/api.ts'), { module, exports: module.exports, window: { ...windowStub, dispatchEvent() {} }, localStorage, sessionStorage, process: { env: { NODE_ENV: 'production' } }, Error, Event, AbortController, setTimeout, clearTimeout });
  return module.exports;
};
apiContext().setToken('persisted-test-token', true);
assert.equal(apiContext().getToken(), 'persisted-test-token');
assert.equal(sessionStorage.getItem('chandragiri_token'), null);
let failProfile = false, expireProfile = false, failLogout = false, resumed = 0;
const redirects: string[] = [], toasts: string[] = [];
const user = { id: 'user', role: 'user', updated_at: 1 };
const deps = {
  'next/navigation': { usePathname: () => '/dashboard/' },
  '../lib/navigation': { replacePage: (url: string) => redirects.push(url) },
  '../lib/notifications': { refreshNotificationSubscription: async () => { resumed++; } },
  './ToastContext': { useToast: () => ({ showToast: (message: string) => toasts.push(message) }) },
  '../lib/api': { USER_KEY: 'legacy-user', TOKEN_KEY: 'chandragiri_token', getToken: () => localStorage.getItem('chandragiri_token'), clearToken: () => localStorage.removeItem('chandragiri_token'),
    api: {
      getProfile: async () => { if (expireProfile) throw Object.assign(new Error('Deployment updated'), { status: 401 }); if (failProfile) throw new Error('Offline'); return { user }; },
      logout: async () => { if (failLogout) throw new Error('Offline'); },
    },
  },
};
const auth = host('../../frontend/src/context/AuthContext.tsx', deps, 'AuthProvider'); await auth.settle();
assert.equal(auth.value().user.id, 'user'); assert.equal(redirects.length, 0); assert.equal(resumed, 1);
failProfile = true; await auth.value().refreshProfile(); await auth.settle();
assert.equal(auth.value().user.id, 'user'); assert.equal(localStorage.getItem('chandragiri_token'), 'persisted-test-token'); assert.equal(redirects.length, 0);
failProfile = false; failLogout = true; await auth.value().logout(); await auth.settle();
assert.equal(auth.value().user.id, 'user'); assert.equal(toasts.length, 1);
failLogout = false; await auth.value().logout(); await auth.settle();
assert.equal(auth.value().user, null); assert.equal(localStorage.getItem('chandragiri_token'), null); assert(redirects.includes('/login'));
auth.cleanup();
localStorage.setItem('chandragiri_token', 'still-signed-in');
failProfile = true; redirects.length = 0;
const offline = host('../../frontend/src/context/AuthContext.tsx', deps, 'AuthProvider'); await offline.settle();
offline.find(node => node.props?.role === 'alert'); assert.equal(redirects.length, 0);
failProfile = false; await offline.button('Retry sign-in check').props.onClick(); await offline.settle(); assert.equal(offline.value().user.id, 'user');
expireProfile = true; await offline.value().refreshProfile(); await offline.settle();
assert.equal(offline.value().user, null); assert.equal(localStorage.getItem('chandragiri_token'), null); offline.cleanup();

let rows = [{ id: 'one', title: 'Attendance updated', message: 'Test farm updated', url: '/attendance/', created_at: Date.now(), read_at: null as number | null }];
let unread = 1, inboxFails = false, readCalls = 0;
const Modal = Symbol('Modal'), Link = Symbol('Link');
const bell = host('../../frontend/src/components/NotificationBell.tsx', {
  '../context/AuthContext': { useAuth: () => ({ user }) },
  '../lib/api': { api: {
    getNotificationInbox: async () => { if (inboxFails) throw new Error('Offline'); return { notifications: rows, unread, next_cursor: null }; },
    markNotificationsRead: async () => { readCalls++; rows = rows.map(row => ({ ...row, read_at: Date.now() })); unread = 0; },
  } },
  './Modal': { __esModule: true, default: Modal }, './PageLink': { __esModule: true, default: Link },
  '../lib/dates': { formatDateTimeDDMMYYYY },
});
await bell.settle();
bell.find(node => node.props?.['aria-label'] === 'Notifications, 1 unread').props.onClick(); await bell.settle();
assert.equal(bell.find(node => node.type === Modal).props.isOpen, true);
assert.match(bell.text(bell.find(node => node.type === 'li')), /\d{2}-\d{2}-\d{4}/);
await bell.button('Mark as read').props.onClick(); await bell.settle();
assert.equal(readCalls, 1); bell.find(node => node.props?.['aria-label'] === 'Notifications');
inboxFails = true; bell.find(node => node.props?.['aria-label'] === 'Notifications').props.onClick(); await bell.settle();
assert.equal(bell.text(bell.find(node => node.props?.role === 'alert')).includes('Offline'), true);
inboxFails = false; await bell.button('Retry').props.onClick(); await bell.settle();
assert.equal(bell.find(node => node.type === Link).props.href, '/attendance/');
bell.cleanup();
console.log('PASS: persistent sign-in across reloads, transient failure recovery, confirmed logout, deployment rejection, existing push renewal, inbox badge/read/retry/navigation and cleanup.');
