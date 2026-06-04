const assert = require('node:assert/strict');

const cleanText = value => String(value ?? '').trim();
const normalizePhone = value => cleanText(value).replace(/\D/g, '');
const generateWorkerCode = worker => cleanText(worker.workerCode) || (normalizePhone(worker.phone) ? `phone_${normalizePhone(worker.phone)}` : `code_${cleanText(worker.id)}`);
const getWorkerIdentityKey = worker => normalizePhone(worker.phone) ? `phone:${normalizePhone(worker.phone)}` : `code:${generateWorkerCode(worker)}`;
const maskSecretText = value => cleanText(value).replace(/AIza[0-9A-Za-z_-]{20,}/g, '[hidden API key]');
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

async function fetchWithKeyFallback(keys, fakeFetch) {
  const failures = [];
  for (let index = 0; index < keys.length; index++) {
    const response = await fakeFetch(keys[index]);
    if (response.ok) return { key: keys[index], index };
    failures.push(`Key ${index + 1} failed`);
  }
  throw new Error(failures.join('\n'));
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

assert.deepEqual(state.geminiApiKeys, ['key-one', 'key-two'], 'multiple Gemini keys are parsed and deduped');
assert.equal(formatGeminiFailureForUser(new Error('INVALID_ARGUMENT: API key AIzaSyExampleSecretValue1234567890 is not valid.')), 'INVALID_ARGUMENT: API key [hidden API key] is not valid.', 'Gemini errors mask saved API keys');

fetchWithKeyFallback(['bad-key', 'good-key'], async key => ({ ok: key === 'good-key' })).then(result => {
  assert.equal(result.key, 'good-key', 'fallback uses the next Gemini key when the first fails');
  console.log('Regression checks passed.');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
