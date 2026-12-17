import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { request, REQUEST_TIMEOUT_MS } from '../../frontend/src/lib/api.ts';
import * as wages from '../../frontend/src/lib/wages.ts';
import * as access from '../../frontend/src/lib/access.ts';
import { AttendanceAutosave } from '../../frontend/src/lib/attendanceAutosave.ts';
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY, parseDDMMYYYYToIso, normalizeDateToIso } from '../../frontend/src/lib/dates.ts';
import { workerPendingUnits, workerAttendanceTotals } from '../../frontend/src/lib/attendanceTotals.ts';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const ts = require('typescript');
function compile(file: string) {
  return ts.transpileModule(fs.readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
}
function attempts(store: Map<string, string>, blocked = false) {
  const module = { exports: {} as any };
  vm.runInNewContext(compile('../../frontend/src/lib/paymentAttempts.ts'), {
    module, exports: module.exports, crypto: { randomUUID },
    window: { sessionStorage: {
      getItem: (key: string) => { if (blocked) throw new Error('Blocked'); return store.get(key) ?? null; },
      setItem: (key: string, value: string) => { if (blocked) throw new Error('Blocked'); store.set(key, value); },
      removeItem: (key: string) => { if (blocked) throw new Error('Blocked'); store.delete(key); },
    } },
  });
  return module.exports;
}
const store = new Map<string, string>();
const draft = { worker_id: 'worker', amount: 10.25, type: 'wage', date: '2026-11-30', notes: 'Test' };
const first = attempts(store), requestId = first.pendingPaymentId('admin', draft);
assert.equal(first.pendingPaymentId('admin', draft), requestId);
const reloaded = attempts(store);
assert.equal(reloaded.pendingPaymentId('admin', draft), requestId, 'A lost response followed by a page reload must reuse the request ID');
assert.notEqual(reloaded.pendingPaymentId('another-account', draft), requestId);
assert.notEqual(reloaded.pendingPaymentId('admin', { ...draft, amount: 20 }), requestId);
reloaded.finishPaymentAttempt('admin', draft, 'unrelated-id');
assert.equal(reloaded.pendingPaymentId('admin', draft), requestId);
reloaded.finishPaymentAttempt('admin', draft, requestId);
assert.notEqual(reloaded.pendingPaymentId('admin', draft), requestId, 'A confirmed payment must not prevent a later intentional identical payment');
const blocked = attempts(new Map(), true);
assert.equal(blocked.pendingPaymentId('admin', draft), blocked.pendingPaymentId('admin', draft));
const damaged = attempts(new Map([['chandragiri_pending_payments:admin', '{broken']]));
assert.match(damaged.pendingPaymentId('admin', draft), /^[0-9a-f-]{36}$/);

// Drive the real page handlers with a small React hook host. API calls are
// disposable doubles; assertions concern requests and visible controls.
type Node = { type: any; props: Record<string, any> };
function pageHarness(file: string, api: object, extras: Record<string, any> = {}, props?: object) {
  const hooks: any[] = [], effects: Array<() => void> = [], listeners = new Map<string, Function>();
  let index = 0, tree: any;
  const toasts: string[] = [];
  const Modal = Symbol('Modal');
  const react = {
    createElement(type: any, props: any, ...children: any[]) {
      if (type === Modal && !props.isOpen) return null;
      return { type, props: { ...props, children: children.flat(Infinity) } };
    },
    Fragment: Symbol('Fragment'),
    useState(initial: any) {
      const i = index++;
      if (!hooks[i]) hooks[i] = { value: typeof initial === 'function' ? initial() : initial };
      return [hooks[i].value, (value: any) => { hooks[i].value = typeof value === 'function' ? value(hooks[i].value) : value; }];
    },
    useRef(initial: any) { const i = index++; if (!hooks[i]) hooks[i] = { current: initial }; return hooks[i]; },
    useEffect(effect: Function, dependencies: any[]) {
      const i = index++, previous = hooks[i];
      if (!previous || dependencies.some((v, j) => v !== previous.dependencies[j])) {
        hooks[i] = { dependencies, cleanup: previous?.cleanup };
        effects.push(() => { hooks[i].cleanup?.(); hooks[i].cleanup = effect(); });
      }
    },
    useCallback(callback: any, dependencies: any[]) {
      const i = index++, previous = hooks[i];
      if (!previous || dependencies.some((value, j) => value !== previous.dependencies[j])) hooks[i] = { dependencies, callback };
      return hooks[i].callback;
    },
    useMemo(callback: Function) { index++; return callback(); },
  };
  const showToast = (message: string) => toasts.push(message);
  const module = { exports: {} as any };
  const deps: Record<string, any> = {
    '../../../lib/api': { api },
    '../../../context/I18nContext': { useI18n: () => ({ t: (key: string) => key }) },
    '../../../context/ToastContext': { useToast: () => ({ showToast }) },
    '../../../context/AuthContext': { useAuth: () => ({ isAdmin: true, user: { id: 'admin', role: 'admin' } }) },
    '../../../components/Modal': { __esModule: true, default: Modal },
    '../../../components/DateInput': { __esModule: true, default: Symbol('DateInput') },
    './Modal': { __esModule: true, default: Modal },
    './DateInput': { __esModule: true, default: Symbol('DateInput') },
    '../lib/api': { api },
    '../lib/dates': { localDateString: () => '2026-11-30', formatDateDDMMYYYY, formatDateTimeDDMMYYYY, parseDDMMYYYYToIso, normalizeDateToIso },
    '../lib/wages': wages,
    '../../../lib/dates': { localDateString: () => '2026-11-30', formatDateDDMMYYYY, formatDateTimeDDMMYYYY, parseDDMMYYYYToIso, normalizeDateToIso },
    '../../../lib/wages': wages,
    '../../../lib/access': access,
    '../../../lib/useRefreshOnFocus': { useRefreshOnFocus() {} },
    '../../../lib/attendanceTotals': { workerAttendanceTotals: () => ({}), workerPendingUnits },
    '../../../lib/attendanceAutosave': { AttendanceAutosave },
    '../../../lib/lazyExports': { downloadEstateReport: async () => {}, downloadWorkbook: async () => {} },
    '../../../lib/paymentAttempts': attempts(new Map()),
    ...extras,
  };
  vm.runInNewContext(compile(file), {
    module, exports: module.exports, crypto: { randomUUID }, URLSearchParams,
    require: (name: string) => name === 'react' ? { ...react, useLayoutEffect: react.useEffect } : deps[name] || {},
    window: {
      confirm: () => true,
      location: { search: '' },
      matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
      addEventListener: (name: string, fn: Function) => listeners.set(name, fn),
      removeEventListener: (name: string, fn: Function) => { if (listeners.get(name) === fn) listeners.delete(name); },
    },
  });
  function render() { index = 0; tree = module.exports.default(props); while (effects.length) effects.shift()!(); return tree; }
  function all(node: any = tree): Node[] {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(n => all(n));
    return [node, ...all(node.props?.children)];
  }
  const text = (node: any): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : '';
  const find = (predicate: (node: Node) => boolean) => { const result = all().find(predicate); assert(result, 'Control not found'); return result; };
  const button = (name: string) => find(n => n.type === 'button' && text(n) === name);
  async function settle() { for (let i = 0; i < 4; i++) { await Promise.resolve(); render(); } }
  render();
  return { render, settle, find, button, toasts, listeners, Modal, text };
}

const dateInputChanges: string[] = [];
const dateInputHost = pageHarness('../../frontend/src/components/DateInput.tsx', {}, {
  'lucide-react': { Calendar: Symbol('Calendar') },
  '../lib/dates': { localDateString: () => '2026-11-30', formatDateDDMMYYYY, isValidIsoDate: (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v, parseDDMMYYYYToIso },
}, { id: 'test-date', value: '2026-11-30', onChange: (e: { target: { value: string } }) => dateInputChanges.push(e.target.value) });
const dateTextInput = () => dateInputHost.find(n => n.type === 'input' && n.props.type === 'text');
assert.equal(dateTextInput().props.value, '30-11-2026');
assert.equal(dateTextInput().props.placeholder, 'DD-MM-YYYY');
dateTextInput().props.onChange({ target: { value: '17122026' } }); dateInputHost.render();
assert.equal(dateTextInput().props.value, '17-12-2026');
assert.equal(dateInputChanges.at(-1), '2026-12-17');
const countBeforeInvalid = dateInputChanges.length;
dateTextInput().props.onChange({ target: { value: '29022023' } }); dateInputHost.render();
assert.equal(dateInputChanges.length, countBeforeInvalid, 'Invalid DD-MM-YYYY dates must not emit to parent state');

const worker = { id: 'worker', name: 'Test Worker', daily_wage: 500, overtime_charge: 80, loan_amount: 0, paid_amount: 0, is_active: true };
assert.equal(formatDateDDMMYYYY('2026-11-30'), '30-11-2026');
assert.equal(parseDDMMYYYYToIso('30-11-2026'), '2026-11-30');
assert.equal(parseDDMMYYYYToIso('29-02-2023'), null);
assert.equal(normalizeDateToIso('17-12-2026'), '2026-12-17');
assert.match(formatDateTimeDDMMYYYY(Date.UTC(2026, 11, 17, 1, 0, 0)), /^17-12-2026, /);
let saved: Record<string, string> = { worker: '1' }, version: string | null = 'prior-version';
const attendanceRequests: any[] = [];
const attendance = pageHarness('../../frontend/src/app/(app)/attendance/page.tsx', {
  getAttendanceSetup: async () => ({ farms: [{ id: 'farm', name: 'Test Farm' }], workers: [worker] }),
  getAttendance: async () => ({ attendance: { '2026-11-30': { farm: { ...saved } } }, versions: { worker: version } }),
  deleteAttendance: async () => { saved = {}; version = null; },
  recordAttendance: async (body: any) => {
    attendanceRequests.push(body);
    assert.equal(body.expected.worker, version);
    saved = { ...saved, ...body.records }; version = 'new-version';
    return { versions: { worker: version } };
  },
}, { '../../../lib/estateExport': { downloadEstateReport: async () => {} } });
await attendance.settle();
attendance.find(n => n.type === 'select' && !n.props['aria-label']).props.onChange({ target: { value: 'farm' } });
await attendance.settle();
attendance.button('Save Excel & Delete Attendance').props.onClick(); attendance.render();
await attendance.button('Yes, download & delete').props.onClick(); await attendance.settle();
assert.equal(Object.keys(saved).length, 0);
attendance.find(n => n.props['aria-label'] === 'Attendance for Test Worker').props.onChange({ target: { value: '1' } });
attendance.render();
let prevented = false;
attendance.listeners.get('beforeunload')!({ preventDefault: () => { prevented = true; }, returnValue: undefined });
assert(prevented, 'Navigating away with unsaved attendance must warn');
await attendance.settle();
assert.equal(attendanceRequests.length, 1, 'Re-entering the previous attendance after deletion must save it again');
assert.equal(attendanceRequests[0].expected.worker, null);
assert.equal(saved.worker, '1');
assert.equal(attendance.listeners.has('beforeunload'), false);

let finishPayment!: () => void;
const paymentRequests: any[] = [];
const payments = pageHarness('../../frontend/src/app/(app)/payments/page.tsx', {
  getPaymentsSnapshot: async () => ({ workers: [worker], payments: [], attendanceRecords: [] }),
  recordPayment: async (body: any) => { paymentRequests.push(body); await new Promise<void>(resolve => { finishPayment = resolve; }); },
});
await payments.settle(); payments.button('Pay').props.onClick(); payments.render();
payments.find(n => n.type === 'input' && n.props.type === 'number').props.onChange({ target: { value: '10.25' } }); payments.render();
const form = payments.find(n => n.type === 'form');
const submitting = form.props.onSubmit({ preventDefault() {} });
await form.props.onSubmit({ preventDefault() {} });
assert.equal(paymentRequests.length, 1, 'Rapid duplicate submits must send one payment request');
assert.match(paymentRequests[0].request_id, /^[0-9a-f-]{36}$/);
payments.render();
assert.equal(payments.find(n => n.type === 'select').props.disabled, true);
payments.find(n => n.type === payments.Modal).props.onClose(); payments.render();
assert(payments.find(n => n.type === payments.Modal), 'The payment modal must stay open while saving');
finishPayment(); await submitting; await payments.settle();

let staffPaid = 0;
const staffPayments = pageHarness('../../frontend/src/app/(app)/payments/page.tsx', {
  getWorkers: async () => ({ workers: [{ ...worker, paid_amount: staffPaid }] }),
  getPaymentsSnapshot: async () => assert.fail('Restricted staff must use the worker list'),
  recordPayment: async (body: any) => {
    assert.equal(body.worker_id, worker.id);
    assert.equal(body.type, 'wage');
    staffPaid += body.amount;
  },
}, {
  '../../../context/AuthContext': { useAuth: () => ({ user: { id: 'staff', role: 'user', permissions: { farm_ids: ['farm'] } } }) },
});
await staffPayments.settle();
assert.doesNotMatch(staffPayments.text(staffPayments.render()), /Export Payments|DAYS PENDING|EARNED/);
staffPayments.button('Pay').props.onClick(); staffPayments.render();
staffPayments.find(n => n.type === 'input' && n.props.type === 'number').props.onChange({ target: { value: '75.5' } }); staffPayments.render();
await staffPayments.find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
await staffPayments.settle();
assert.equal(staffPaid, 75.5);
assert.match(staffPayments.text(staffPayments.render()), /₹75\.5/);

let setupAttempts = 0;
const recoveringAttendance = pageHarness('../../frontend/src/app/(app)/attendance/page.tsx', {
  getAttendanceSetup: async () => {
    if (++setupAttempts === 1) throw new Error('Temporary connection failure');
    return { farms: [{ id: 'farm', name: 'Test Farm' }], workers: [worker] };
  },
});
await recoveringAttendance.settle();
assert.equal(recoveringAttendance.find(n => n.type === 'select').props.disabled, true);
recoveringAttendance.button('Retry loading farms and workers').props.onClick();
await recoveringAttendance.settle();
assert.equal(setupAttempts, 2);
assert.equal(recoveringAttendance.find(n => n.type === 'select').props.disabled, false);

let invalidHourSaves = 0;
const hourlyAttendance = pageHarness('../../frontend/src/app/(app)/attendance/page.tsx', {
  getAttendanceSetup: async () => ({ farms: [{ id: 'farm', name: 'Test Farm' }], workers: [{ ...worker, employment_type: 'hourly', hourly_rate: 100 }] }),
  getAttendance: async () => ({ attendance: {}, versions: {} }),
  recordAttendance: async () => { invalidHourSaves++; return { versions: {} }; },
});
await hourlyAttendance.settle();
hourlyAttendance.find(n => n.type === 'select').props.onChange({ target: { value: 'farm' } }); await hourlyAttendance.settle();
for (const value of ['25', '-1', '2.345']) {
  hourlyAttendance.find(n => n.props['aria-label'] === 'Hours for Test Worker').props.onChange({ target: { value } });
}
await hourlyAttendance.settle();
assert.equal(invalidHourSaves, 0, 'Invalid hourly input must not block the automatic save queue');
assert.equal(hourlyAttendance.toasts.length, 3);

let releaseFarm!: () => void, farmCreates = 0;
const farmPage = pageHarness('../../frontend/src/app/(app)/farms/page.tsx', {
  getFarms: async () => ({ farms: [] }),
  createFarm: async () => { farmCreates++; await new Promise<void>(resolve => { releaseFarm = resolve; }); },
}, { '../../../context/AuthContext': { useAuth: () => ({ isAdmin: true, user: { id: 'admin', role: 'admin' }, refreshProfile: async () => {} }) } });
await farmPage.settle();
farmPage.button('+ Add Farm').props.onClick(); farmPage.render();
farmPage.find(n => n.type === 'input' && n.props.placeholder === 'e.g. Munda, Phase 1').props.onChange({ target: { value: 'New Farm' } }); farmPage.render();
const farmForm = farmPage.find(n => n.type === 'form');
const creatingFarm = farmForm.props.onSubmit({ preventDefault() {} });
await farmForm.props.onSubmit({ preventDefault() {} });
assert.equal(farmCreates, 1, 'Rapid farm submits must not create duplicate farms');
farmPage.render(); farmPage.find(n => n.type === farmPage.Modal).props.onClose(); farmPage.render();
assert(farmPage.find(n => n.type === farmPage.Modal), 'A saving farm form must not close before the result');
releaseFarm(); await creatingFarm; await farmPage.settle();

let refreshPayments!: () => Promise<void>, releaseStaleSnapshot!: (value: any) => void, snapshotReads = 0;
const refreshRace = pageHarness('../../frontend/src/app/(app)/payments/page.tsx', {
  getPaymentsSnapshot: async () => {
    if (++snapshotReads === 2) return new Promise(resolve => { releaseStaleSnapshot = resolve; });
    return { workers: [{ ...worker, paid_amount: snapshotReads > 2 ? 10.25 : 0 }], payments: [], attendanceRecords: [] };
  },
  recordPayment: async () => ({}),
}, { '../../../lib/useRefreshOnFocus': { useRefreshOnFocus(refresh: () => Promise<void>) { refreshPayments = refresh; } } });
await refreshRace.settle();
const refreshingPayments = refreshPayments(); refreshRace.render();
assert.equal(refreshRace.button('Export Payments (Excel)').props.disabled, true, 'Exports must wait for fresh payment data');
refreshRace.button('Pay').props.onClick(); refreshRace.render();
refreshRace.find(n => n.type === 'input' && n.props.type === 'number').props.onChange({ target: { value: '10.25' } }); refreshRace.render();
await refreshRace.find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
releaseStaleSnapshot({ workers: [worker], payments: [], attendanceRecords: [] });
await refreshingPayments; await refreshRace.settle();
assert.equal(snapshotReads, 3, 'A completed payment must queue a fresh read after an older in-flight snapshot');
assert(refreshRace.find(n => n.type === 'td' && refreshRace.text(n) === '₹10.25'), 'The visible paid balance must include the new payment');

const paidHourly = { ...worker, employment_type: 'hourly', hourly_rate: 100, paid_amount: 200 };
const paidHourlyRecords = [{ worker_id: worker.id, status: 'H:2', date: '2026-11-30' }];
let paymentExport: any;
const paidHourlyPage = pageHarness('../../frontend/src/app/(app)/payments/page.tsx', {}, {
  '../../../lib/api': { api: { getPaymentsSnapshot: async () => ({ workers: [paidHourly], payments: [], attendanceRecords: paidHourlyRecords }) }, request: async () => ({ changes: [] }) },
  '../../../lib/attendanceTotals': { workerAttendanceTotals, workerPendingUnits },
  '../../../lib/lazyExports': { downloadWorkbook: async (_name: string, sheets: any) => { paymentExport = sheets; } },
});
await paidHourlyPage.settle();
await paidHourlyPage.button('Export Payments (Excel)').props.onClick();
assert.equal(paymentExport['Worker Balances'][0]['Total Hours Worked'], 2, 'Paid hourly work must remain in exports');
assert.equal(paymentExport['Worker Balances'][0]['Hours Pending (approx.)'], 0);
console.log('PASS: attendance setup retry, duplicate farm prevention, farm dialog locking, fresh payment refresh after overlapping reads, and fully paid hourly work in exports.');

// A regular, farm-assigned account must have the same worker editor fields.
let editableWorker: any = { ...worker, updated_at: 10, role: 'Field Worker', gender: null, phone: null, employment_type: 'daily', hourly_rate: 0, loan_amount: 25, paid_amount: 50 };
const workerRequests: any[] = [];
let rejectWorkerSave = false;
const workerPage = pageHarness('../../frontend/src/app/(app)/workers/page.tsx', {
  getWorkers: async () => ({ workers: [editableWorker] }),
  updateWorker: async (id: string, payload: any) => {
    workerRequests.push({ id, ...payload });
    if (rejectWorkerSave) throw Object.assign(new Error('Worker changed while this form was open'), { status: 409 });
    editableWorker = { ...editableWorker, ...payload, updated_at: editableWorker.updated_at + 1 };
    return { worker: editableWorker };
  },
}, { '../../../context/AuthContext': { useAuth: () => ({ isAdmin: false, user: { id: 'staff', role: 'user', permissions: { farm_ids: ['farm'] } } }) } });
await workerPage.settle();
workerPage.find(n => n.props['aria-label'] === 'Edit Test Worker').props.onClick(); workerPage.render();
for (const [id, value] of [['worker-name', 'Edited worker'], ['worker-gender', 'female'], ['worker-phone', '9876543210'], ['worker-wage', '550'], ['worker-overtime-rate', '90'], ['worker-loan', '30.5'], ['worker-paid', '75.25'], ['worker-role', 'Supervisor'], ['wage-effective-date', '2026-12-01']]) {
  const control = workerPage.find(n => n.props.id === id);
  assert(!control.props.disabled, `${id} must be editable by regular staff`);
  control.props.onChange({ target: { value } }); workerPage.render();
}
const workerForm = workerPage.find(n => n.type === 'form');
const firstWorkerSave = workerForm.props.onSubmit({ preventDefault() {} });
await workerForm.props.onSubmit({ preventDefault() {} });
await firstWorkerSave; await workerPage.settle();
assert.equal(workerRequests.length, 1);
assert.equal(workerRequests[0].daily_wage, 550); assert.equal(workerRequests[0].overtime_charge, 90);
assert.equal(workerRequests[0].loan_amount, 30.5); assert.equal(workerRequests[0].paid_amount, 75.25);
assert.equal(workerRequests[0].gender, 'female'); assert.equal(workerRequests[0].name, 'Edited worker');
assert.equal(workerRequests[0].role, 'Supervisor'); assert.equal(workerRequests[0].expected_updated_at, 10);
workerPage.find(n => n.props['aria-label'] === 'Edit Edited worker').props.onClick(); workerPage.render();
rejectWorkerSave = true;
await workerPage.find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }); workerPage.render();
assert.equal(workerPage.button('Save Worker').props.disabled, true, 'A conflicting form must reload before another save');
const callsBeforeRetry = workerRequests.length;
await workerPage.find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
assert.equal(workerRequests.length, callsBeforeRetry, 'Enter must not resubmit a conflicting form');
assert.equal(workerPage.find(n => n.props.id === 'worker-name').props.value, 'Edited worker', 'Conflicts must preserve the unsaved form');
editableWorker = { ...editableWorker, name: 'Newer update', updated_at: 12 };
await workerPage.button('Reload worker details').props.onClick(); await workerPage.settle();
assert.equal(workerPage.find(n => n.props.id === 'worker-name').props.value, 'Newer update');
assert.equal(workerPage.button('Save Worker').props.disabled, false);
workerPage.find(n => n.props['aria-label'] === 'Worker basis').props.onChange({ target: { value: 'hourly' } }); workerPage.render();
assert.equal(workerPage.find(n => n.props['aria-label'] === 'Hourly work type').props.disabled, false);
workerPage.find(n => n.props['aria-label'] === 'Hourly work type').props.onChange({ target: { value: 'JCB' } }); workerPage.render();
rejectWorkerSave = false;
await workerPage.find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }); await workerPage.settle();
assert.equal(workerRequests.at(-1).employment_type, 'hourly'); assert.equal(workerRequests.at(-1).role, 'JCB');
assert.equal(workerRequests.at(-1).expected_updated_at, 12);

// The simplified chat must keep confirmation tokens and prevent accidental
// duplicate sends or resetting a conversation while a reply is pending.
const aiRequests: any[] = [];
let finishAiReply!: (reply: object) => void;
const AiEditor = Symbol('AiAttendanceEditor');
const aiPage = pageHarness('../../frontend/src/app/(app)/ask-ai/page.tsx', {
  getAiStatus: async () => ({ available: true }),
  getChats: async () => ({ conversations: [] }),
  getChat: async (id: string) => ({ id, messages: [] }),
  chatWithAi: async (body: any) => { aiRequests.push(body); return new Promise(resolve => { finishAiReply = resolve; }); },
}, { '../../../lib/useRecordedVoice': { useRecordedVoice: () => ({ status: 'idle', error: '', toggle: async () => {} }) }, '../../../components/AiAttendanceEditor': { __esModule: true, default: AiEditor } });
await aiPage.settle();
assert.equal(aiPage.find(n => n.props['aria-label'] === 'Send message').props.disabled, true);
const aiInput = () => aiPage.find(n => n.type === 'textarea');
aiInput().props.onChange({ target: { value: 'Summarize my estate.' } }); aiPage.render();
assert.equal(aiRequests.length, 0, 'Composing a draft must not send it');
assert.equal(aiInput().props.value, 'Summarize my estate.');
let enterPrevented = false, submittedWithEnter = 0;
const enter = { key: 'Enter', shiftKey: false, nativeEvent: { isComposing: true }, preventDefault() { enterPrevented = true; }, currentTarget: { form: { requestSubmit() { submittedWithEnter++; } } } };
aiInput().props.onKeyDown(enter); assert.equal(submittedWithEnter, 0, 'Composing non-English text must not submit the form');
aiInput().props.onKeyDown({ ...enter, nativeEvent: { isComposing: false }, shiftKey: true }); assert.equal(submittedWithEnter, 0);
aiInput().props.onKeyDown({ ...enter, nativeEvent: { isComposing: false } }); assert.equal(submittedWithEnter, 1); assert(enterPrevented);
aiInput().props.onChange({ target: { value: 'Asha full day, North Farm, 2026-11-30' } }); aiPage.render();
const aiForm = aiPage.find(n => n.type === 'form');
aiForm.props.onSubmit({ preventDefault() {} }); aiForm.props.onSubmit({ preventDefault() {} }); aiPage.render();
assert.equal(aiRequests.length, 1);
assert.equal(aiPage.find(n => n.props['aria-label'] === 'Start new conversation').props.disabled, true);
aiPage.find(n => n.props['aria-label'] === 'Start new conversation').props.onClick(); aiPage.render();
finishAiReply({ reply: 'Review attendance for Asha.', mode: 'confirm', pendingToken: 'pending-attendance' }); await aiPage.settle();
assert.equal(aiPage.button('Yes, save').props.disabled, false);
aiPage.button('No, edit').props.onClick(); aiPage.render();
assert.equal(aiRequests.at(-1).prompt, 'no'); assert.equal(aiRequests.at(-1).pendingToken, 'pending-attendance');
finishAiReply({ reply: 'What should change?', mode: 'edit', pendingToken: 'editing-attendance' }); await aiPage.settle();
aiInput().props.onChange({ target: { value: 'Asha half day instead' } }); aiPage.render();
aiPage.find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }); aiPage.render();
assert.equal(aiRequests.at(-1).pendingToken, 'editing-attendance');
finishAiReply({ reply: 'Review half-day attendance.', mode: 'confirm', pendingToken: 'confirmed-draft' }); await aiPage.settle();
aiPage.button('Yes, save').props.onClick(); aiPage.button('Yes, save').props.onClick(); aiPage.render();
assert.equal(aiRequests.length, 4); assert.equal(aiRequests.at(-1).pendingToken, 'confirmed-draft');
finishAiReply({ reply: 'Attendance saved.' }); await aiPage.settle();
aiPage.find(n => n.props['aria-label'] === 'Voice options').props.onClick(); aiPage.render();
assert.equal(aiPage.find(n => n.props.id === 'speech-language').props.value, 'en-IN');
aiInput().props.onChange({ target: { value: 'Unsaved draft' } }); aiPage.render();
aiPage.find(n => n.props['aria-label'] === 'Start new conversation').props.onClick(); aiPage.render();
assert.equal(aiInput().props.value, ''); assert.equal(aiPage.find(n => n.props['aria-label'] === 'Open attendance editor').props.disabled, false);
assert.equal(aiPage.find(n => n.props['aria-label'] === 'Voice options').props['aria-expanded'], false);
aiInput().props.onChange({ target: { value: 'Hello' } }); aiPage.render();
aiPage.find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }); aiPage.render();
assert.equal(aiRequests.at(-1).pendingToken, undefined, 'New chat must discard an earlier attendance confirmation');
finishAiReply({ reply: 'Hello.' }); await aiPage.settle();
aiPage.find(n => n.props['aria-label'] === 'Start new conversation').props.onClick(); aiPage.render();
aiPage.find(n => n.props['aria-label'] === 'Open attendance editor').props.onClick(); aiPage.render();
assert.equal(aiPage.find(n => n.type === AiEditor).props.isOpen, true, 'The attendance shortcut must open the picker');
aiPage.find(n => n.type === AiEditor).props.onClose(); aiPage.render();
aiInput().props.onChange({ target: { value: 'edit attendance' } }); aiPage.render();
const aiCallsBeforePicker = aiRequests.length;
aiPage.find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }); aiPage.render();
assert.equal(aiPage.find(n => n.type === AiEditor).props.isOpen, true);
assert.equal(aiRequests.length, aiCallsBeforePicker, 'A plain attendance command must open the picker without querying Gemini');

const pickerPreview = { date: '2026-11-30', farmId: 'farm', farmName: 'North Farm', entries: [{ workerId: 'worker', workerName: 'Test Worker', before: '0', after: '1' }, { workerId: 'hourly', workerName: 'Hourly', before: null, after: 'H:2.5' }] };
const pickerRequests: any[] = [], pickerWrites: any[] = [], pickerSaved: any[] = [];
let pickerClosed = 0, releasePreview!: (value: object) => void, releaseSave!: (value: object) => void;
const picker = pageHarness('../../frontend/src/components/AiAttendanceEditor.tsx', {
  getAttendanceSetup: async () => ({ farms: [{ id: 'farm', name: 'North Farm' }], workers: [worker, { ...worker, id: 'hourly', name: 'Hourly', employment_type: 'hourly' }, { ...worker, id: 'inactive', is_active: false }] }),
  getAttendance: async () => ({ attendance: { '2026-11-30': { farm: { worker: '0' } } }, versions: { worker: 'original-version' } }),
  previewAiAttendance: async (body: any) => { pickerRequests.push(body); return new Promise(resolve => { releasePreview = resolve; }); },
  chatWithAi: async (body: any) => { pickerWrites.push(body); return new Promise(resolve => { releaseSave = resolve; }); },
}, {}, { isOpen: true, onClose: () => { pickerClosed++; }, onSaved: (...args: any[]) => pickerSaved.push(args) });
await picker.settle();
picker.find(n => n.props['aria-label'] === 'AI attendance farm').props.onChange({ target: { value: 'farm' } }); await picker.settle();
picker.find(n => n.props['aria-label'] === 'Attendance for Test Worker').props.onChange({ target: { value: '1' } }); picker.render();
picker.find(n => n.props['aria-label'] === 'Hours for Hourly').props.onChange({ target: { value: '2.5' } }); picker.render();
assert.equal(pickerWrites.length, 0);
const pickerReviewButton = picker.button('Review attendance');
const preparing = pickerReviewButton.props.onClick(); pickerReviewButton.props.onClick(); picker.render();
assert.equal(pickerRequests.length, 1);
assert.equal(pickerRequests[0].expected.worker, 'original-version'); assert.equal(pickerRequests[0].expected.hourly, null);
assert.deepEqual(JSON.parse(JSON.stringify(pickerRequests[0].records)), { worker: '1', hourly: 'H:2.5' });
picker.find(n => n.type === picker.Modal).props.onClose(); assert.equal(pickerClosed, 0, 'Preparing a preview must lock the dialog');
releasePreview({ pendingToken: 'picker-token', attendancePreview: pickerPreview }); await preparing; await picker.settle();
assert.equal(pickerWrites.length, 0, 'Reviewing the overview must not write attendance');
const yesButton = picker.button('Yes, update attendance');
const writing = yesButton.props.onClick(); yesButton.props.onClick(); picker.render();
assert.equal(pickerWrites.length, 1); assert.equal(pickerWrites[0].pendingToken, 'picker-token'); assert.equal(pickerWrites[0].prompt, 'yes');
picker.find(n => n.type === picker.Modal).props.onClose(); assert.equal(pickerClosed, 0, 'Saving must lock the dialog');
releaseSave({ changed: true, reply: 'Saved in Firestore.' }); await writing; await picker.settle();
assert.equal(pickerClosed, 1); assert.equal(pickerSaved.length, 1);

let conflictVersion = 'v1', conflictClosed = 0;
const conflictPicker = pageHarness('../../frontend/src/components/AiAttendanceEditor.tsx', {
  getAttendanceSetup: async () => ({ farms: [{ id: 'farm', name: 'North Farm' }], workers: [worker] }),
  getAttendance: async () => ({ attendance: {}, versions: { worker: conflictVersion } }),
  previewAiAttendance: async () => ({ pendingToken: 'conflicting-picker', attendancePreview: { ...pickerPreview, entries: [pickerPreview.entries[0]] } }),
  chatWithAi: async () => { throw Object.assign(new Error('Attendance changed. Reload first.'), { status: 409 }); },
}, {}, { isOpen: true, onClose: () => { conflictClosed++; }, onSaved: () => assert.fail('A conflict must never report success') });
await conflictPicker.settle();
conflictPicker.find(n => n.props['aria-label'] === 'AI attendance farm').props.onChange({ target: { value: 'farm' } }); await conflictPicker.settle();
conflictPicker.find(n => n.props['aria-label'] === 'Attendance for Test Worker').props.onChange({ target: { value: '1' } }); conflictPicker.render();
await conflictPicker.button('Review attendance').props.onClick(); await conflictPicker.settle();
await conflictPicker.button('Yes, update attendance').props.onClick(); await conflictPicker.settle();
assert.equal(conflictPicker.button('Yes, update attendance').props.disabled, true); assert.equal(conflictClosed, 0);
conflictVersion = 'v2';
conflictPicker.button('Back to edit').props.onClick(); conflictPicker.render();
conflictPicker.button('Reload attendance').props.onClick(); await conflictPicker.settle();
assert.equal(conflictPicker.find(n => n.props['aria-label'] === 'Attendance for Test Worker').props.value, '');
assert.equal(conflictPicker.button('Review attendance').props.disabled, true, 'Reload must clear stale selections');

// Exercise client deadlines without waiting a minute, including a stalled body.
const originalFetch = globalThis.fetch, originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
let deadline: (() => void) | undefined;
let activeTimers = 0;
globalThis.setTimeout = ((callback: () => void, duration: number) => { assert.equal(duration, REQUEST_TIMEOUT_MS); deadline = callback; activeTimers++; return 1; }) as any;
globalThis.clearTimeout = (() => { activeTimers--; }) as any;
try {
  globalThis.fetch = async (_url, options) => new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
  const hungWrite = request('/payments', { method: 'POST', body: '{}' }); deadline!();
  await assert.rejects(hungWrite, /check whether your change was saved/); assert.equal(activeTimers, 0);
  globalThis.fetch = async (_url, options) => ({ ok: true, status: 200, json: () => new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))) }) as Response;
  const hungBody = request('/workers'); await Promise.resolve(); deadline!();
  await assert.rejects(hungBody, /too long/); assert.equal(activeTimers, 0);
  globalThis.fetch = async (_url, options) => { assert.equal(options?.cache, 'no-store'); return Response.json({ success: true }); };
  assert.deepEqual(await request('/health'), { success: true }); assert.equal(activeTimers, 0);
  globalThis.fetch = async () => Response.json({ error: 'Someone updated this attendance' }, { status: 409 });
  await assert.rejects(request('/attendance', { method: 'POST' }), (error: any) => error.status === 409); assert.equal(activeTimers, 0);
  globalThis.fetch = async () => new Response('broken JSON');
  await assert.rejects(request('/workers'), /invalid API response/); assert.equal(activeTimers, 0);
} finally { globalThis.fetch = originalFetch; globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; }
console.log('PASS: chat suggestions, composing text, confirmation/edit tokens, duplicate sends and new-chat recovery; regular-user worker editor, wages/work type/balances, duplicate worker submissions, conflict/reload recovery; payment retries across reloads/account isolation/storage failures, rapid double submits, locked payment form, attendance delete/re-entry, unsaved navigation warning, request/body timeouts and timer cleanup.');
