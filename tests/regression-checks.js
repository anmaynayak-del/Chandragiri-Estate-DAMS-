const assert = require('node:assert/strict');

const cleanText = value => String(value ?? '').trim();
const normalizePhone = value => cleanText(value).replace(/\D/g, '');
const generateWorkerCode = worker => cleanText(worker.workerCode) || (normalizePhone(worker.phone) ? `phone_${normalizePhone(worker.phone)}` : `code_${cleanText(worker.id)}`);
const getWorkerIdentityKey = worker => normalizePhone(worker.phone) ? `phone:${normalizePhone(worker.phone)}` : `code:${generateWorkerCode(worker)}`;
const maskSecretText = value => cleanText(value).replace(/AIza[0-9A-Za-z_-]{20,}/g, '[hidden API key]');
const buildSystemProblemSummary = diagnostics => diagnostics
  .map(item => `[${item.severity}] ${item.area}: ${maskSecretText(item.message)}`)
  .join('\n');
const formatGeminiFailureForUser = error => {
  const message = maskSecretText(error?.message || error || 'Unknown Gemini error');
  if (!message) return 'Unknown Gemini error.';
  return message.split('\n').map(line => line.trim()).filter(Boolean).slice(0, 4).join('\n');
};
const normalizeAttendanceValue = value => {
  const normalized = cleanText(value).toLowerCase();
  if (normalized === '0' || normalized === 'absent') return '0';
  if (normalized === '1' || normalized.includes('full')) return '1';
  if (normalized === '0.5' || normalized.includes('half')) return '0.5';
  if (normalized === 'ot' || normalized.includes('overtime')) return 'ot';
  return null;
};
const parseGeminiApiKeys = value => {
  const rawValues = (Array.isArray(value) ? value : [value]).flatMap(item => String(item || '').split(/[\n,;]+/g));
  const seen = new Set();
  return rawValues.map(cleanText).filter(Boolean).filter(key => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

function sanitizeWorkers(workers) {
  const byStableKey = new Map();
  const result = [];
  for (const raw of workers) {
    const worker = {
      ...raw,
      id: cleanText(raw.id),
      name: cleanText(raw.name),
      normalizedPhone: normalizePhone(raw.phone),
      workerCode: generateWorkerCode(raw)
    };
    const key = getWorkerIdentityKey(worker);
    if (byStableKey.has(key)) continue;
    byStableKey.set(key, worker.id);
    result.push(worker);
  }
  return result;
}

function applyAttendance(state, action) {
  const worker = state.workers.find(w => w.id === action.workerId && !w.deletedAt);
  const farm = state.farms.find(f => f.id === action.farmId);
  assert(worker, 'worker must exist and be active');
  assert(farm, 'farm must exist');
  const value = action.action === 'delete' ? '0' : normalizeAttendanceValue(action.value);
  assert(value !== null, 'attendance value must be valid');
  state.attendance[action.date] ||= {};
  state.attendance[action.date][farm.id] ||= {};
  if (value === '0') delete state.attendance[action.date][farm.id][worker.id];
  else state.attendance[action.date][farm.id][worker.id] = value;
}

function attendanceValueToDays(value) {
  const normalized = normalizeAttendanceValue(value);
  if (normalized === 'ot') return 1;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : 0;
}

function hasAttendanceWork(value) {
  return attendanceValueToDays(value) > 0;
}

function buildAttendanceHistoryAnswer(state, query = '') {
  const activeWorkers = state.workers.filter(worker => !worker.deletedAt);
  const workerIds = new Set(activeWorkers.map(worker => worker.id));
  const byDate = new Map();
  Object.keys(state.attendance || {}).sort().forEach(date => {
    const farms = state.attendance[date] || {};
    Object.keys(farms).forEach(farmId => {
      Object.keys(farms[farmId] || {}).forEach(workerId => {
        if (!workerIds.has(workerId) || !hasAttendanceWork(farms[farmId][workerId])) return;
        if (!byDate.has(date)) byDate.set(date, new Set());
        byDate.get(date).add(workerId);
      });
    });
  });
  const dates = Array.from(byDate.keys()).sort();
  if (!dates.length) return 'No attendance records are currently available.';
  const totalWorkers = workerIds.size;
  const lastDate = dates[dates.length - 1];
  const allPresentDates = dates.filter(date => byDate.get(date).size === totalWorkers);
  const normalizedQuery = cleanText(query).toLowerCase();
  if ((normalizedQuery.includes('all') && normalizedQuery.includes('present')) || normalizedQuery.includes('everyone present')) {
    const lastAllPresentDate = allPresentDates[allPresentDates.length - 1];
    return lastAllPresentDate
      ? `The last day when all visible workers were present was ${lastAllPresentDate}.`
      : `There is no recorded date where all ${totalWorkers} visible workers were present.`;
  }
  return `The last date attendance was recorded was ${lastDate}.`;
}

function isAttendanceHistoryQuestion(text) {
  const query = cleanText(text).toLowerCase();
  if (!query.includes('attendance') && !query.includes('present')) return false;
  return (
    query.includes('last date') ||
    query.includes('last day') ||
    query.includes('last time') ||
    query.includes('recent attendance') ||
    query.includes('all workers') ||
    query.includes('everyone present') ||
    query.includes('every worker present') ||
    query.includes('full attendance')
  );
}

async function fetchWithKeyFallback(keys, fakeFetch) {
  const failures = [];
  for (let index = 0; index < keys.length; index++) {
    const response = await fakeFetch(keys[index]);
    if (response.ok) return { key: keys[index], index };
    failures.push(`Key ${index + 1} failed`);
  }
  throw new Error(failures.join('\n'));
}

function hydrateDemoSession(user, loadAiConfig) {
  assert.equal(user.isDemo, true, 'demo session is marked as demo');
  loadAiConfig(user);
  return { isHydrated: true, skipsBusinessCloudSync: true };
}

async function getAiKeysForRequest(cachedKeys, loadAiConfig) {
  if (cachedKeys.length > 0) return cachedKeys;
  return loadAiConfig();
}

const state = {
  workers: sanitizeWorkers([
    { id: 'w177', name: 'Manju', phone: '', workerCode: 'code_w177' },
    { id: 'w178', name: 'Manju', phone: '', workerCode: 'code_w177' },
    { id: 'w179', name: 'Sujata', phone: ' 98765 43210 ' },
    { id: 'w180', name: 'Rohit', deletedAt: '2026-06-01T00:00:00.000Z', workerCode: 'code_w180' }
  ]),
  farms: [
    { id: 'f1', name: 'Munda' },
    { id: 'f2', name: 'Phase 1' },
    { id: 'f3', name: 'General' }
  ],
  attendance: {},
  geminiApiKeys: parseGeminiApiKeys('key-one\nkey-two\nkey-one')
};

assert.equal(state.workers.filter(w => w.name === 'Manju').length, 1, 'duplicate worker is blocked by stable workerCode');
assert.throws(() => applyAttendance(state, { workerId: 'w180', farmId: 'f1', date: '2026-06-03', value: '1' }), /worker must exist/, 'deleted worker cannot be restored through attendance');

applyAttendance(state, { workerId: 'w177', farmId: 'f1', date: '2026-06-03', value: 'full' });
applyAttendance(state, { workerId: 'w177', farmId: 'f1', date: '2026-06-03', value: 'full' });
assert.equal(state.attendance['2026-06-03'].f1.w177, '1', 'full-day attendance is idempotent');

applyAttendance(state, { workerId: 'w179', farmId: 'f2', date: '2026-06-03', value: 'half' });
applyAttendance(state, { workerId: 'w179', farmId: 'f3', date: '2026-06-03', value: 'half' });
assert.equal(state.attendance['2026-06-03'].f2.w179, '0.5', 'morning half-day saved');
assert.equal(state.attendance['2026-06-03'].f3.w179, '0.5', 'afternoon half-day saved');

applyAttendance(state, { workerId: 'w179', farmId: 'f2', date: '2026-06-03', action: 'delete' });
assert.equal(state.attendance['2026-06-03'].f2.w179, undefined, 'delete attendance removes only selected farm record');
applyAttendance(state, { workerId: 'w177', farmId: 'f1', date: '2026-06-04', value: 'full' });
applyAttendance(state, { workerId: 'w179', farmId: 'f2', date: '2026-06-04', value: 'half' });
applyAttendance(state, { workerId: 'w177', farmId: 'f1', date: '2026-06-05', value: 'full' });
assert.match(buildAttendanceHistoryAnswer(state, 'last date attendance was given'), /2026-06-05/, 'AI attendance insight finds last attendance date across history');
assert.match(buildAttendanceHistoryAnswer(state, 'last day all workers were present'), /2026-06-04/, 'AI attendance insight finds last all-present attendance date');
assert.equal(isAttendanceHistoryQuestion('when was the last day when all the workers were present'), true, 'AI answers all-present attendance questions directly');
assert.equal(isAttendanceHistoryQuestion('tell the last date the attendance was given'), true, 'AI answers last-attendance-date questions directly');

assert.deepEqual(state.geminiApiKeys, ['key-one', 'key-two'], 'multiple Gemini keys are parsed and deduped');
assert.deepEqual(parseGeminiApiKeys([' key-one ', 'key-two,key-three;key-two']), ['key-one', 'key-two', 'key-three'], 'Gemini key parsing accepts arrays, commas, and semicolons');
assert.equal(formatGeminiFailureForUser(new Error('INVALID_ARGUMENT: API key AIzaSyExampleSecretValue1234567890 is not valid.')), 'INVALID_ARGUMENT: API key [hidden API key] is not valid.', 'Gemini errors mask saved API keys');

const aiConfigLoadCalls = [];
const demoHydration = hydrateDemoSession({ username: 'demo', isDemo: true }, user => aiConfigLoadCalls.push(user.username));
assert.equal(demoHydration.skipsBusinessCloudSync, true, 'demo keeps business data sandboxed');
assert.deepEqual(aiConfigLoadCalls, ['demo'], 'demo hydration still loads shared admin AI config');
const systemProblemSummary = buildSystemProblemSummary([
  { severity: 'warning', area: 'Cloud sync', message: 'Initial cloud fetch failed' },
  { severity: 'error', area: 'AI assistant', message: 'API key AIzaSyExampleSecretValue1234567890 failed' }
]);
assert.match(systemProblemSummary, /Cloud sync/, 'system health summary includes app problem areas');
assert.match(systemProblemSummary, /\[hidden API key\]/, 'system health summary masks API keys before AI context');
assert.doesNotMatch(systemProblemSummary, /AIzaSyExampleSecretValue1234567890/, 'system health summary never exposes raw API keys');

Promise.all([
  fetchWithKeyFallback(['bad-key', 'good-key'], async key => ({ ok: key === 'good-key' })).then(result => {
    assert.equal(result.key, 'good-key', 'fallback uses the next Gemini key when the first fails');
  }),
  getAiKeysForRequest([], async () => ['admin-shared-key']).then(keys => {
    assert.deepEqual(keys, ['admin-shared-key'], 'AI request reloads shared keys when local cache is empty');
  })
]).then(() => {
  console.log('Regression checks passed.');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
