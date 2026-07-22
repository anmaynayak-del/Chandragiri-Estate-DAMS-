/**
 * FarmWorker Pro - Client-side UI Logic (Version 6.1.0)
 * Weekly Payment Cycle System, Smart Export, Backup Management & Improved UI
 */
const APP_VERSION = '6.1.1';


// 1. Firebase System Node Configuration
// NOTE: Firebase Web API keys are intentionally public for client-side apps.
// Security is enforced by Firestore Security Rules (not by hiding these keys).
// See: https://firebase.google.com/docs/projects/api-keys
const firebaseConfig = {
    apiKey: "AIzaSyD3N48EeQTf-CkNvaJ-n61X_KJ1hnA-Z_M",
    authDomain: "changragiri-estate.firebaseapp.com",
    projectId: "changragiri-estate",
    storageBucket: "changragiri-estate.firebasestorage.app",
    messagingSenderId: "560230400253",
    appId: "1:560230400253:web:ae74c4aab9a060adb8fe94"
};

// Application State
let isHydrated = false;
let hasCompletedInitialCloudSync = false;
let isUsingLocalFallback = false;
let hasPendingLocalChanges = false;
let cloudStateUnsubscribe = null;
let state = {
    farms: [],
    workers: [],
    deletedWorkers: {},
    attendance: {},
    paymentHistory: [],
    auditLogs: [],
    extraWages: {},
    backupMeta: { lastBackupAt: null, type: '', monthKey: '' },
    weatherConfig: { lat: 14.6191, lon: 74.8441, locationName: 'Chandragiri Estate' },
    googleSheetsConfig: { webhookUrl: '', lastSyncAt: 0, updatedAt: 0 },
    syncMeta: { updatedAt: 0, updatedBy: '', appVersion: APP_VERSION }
};

let currentUser = null;

// --- AI Key Sync ---
// In-memory cache of Gemini API keys loaded from Firestore.
// Keys are stored in Firestore at appSettings/aiConfig so ALL accounts share
// the same admin-saved key configuration. localStorage is only used as a
// read-once migration fallback on the very first admin save.
let _cachedAiKeys = [];
let _aiOfflineDetected = false; // Prevents repeated auto-saves per session.
let _aiConfigLoadPromise = null;
let systemProblemLog = [];
const USER_DELETE_UNDO_MS = 10000;
const pendingUserDeletes = new Map();
const AUTO_BACKUP_STALE_MS = 24 * 60 * 60 * 1000;
const AUTO_BACKUP_INTERVAL_MS = 60 * 60 * 1000;
const CORRUPTION_CHECK_INTERVAL_MS = 30000;
const SYSTEM_PROBLEM_LOG_LIMIT = 12;
const FIRESTORE_SYNC_DEBOUNCE_MS = 2500;
const SPLASH_FADE_DURATION_MS = 650;
const LOAD_TIMEOUT_MS = 2500;
const RENDER_DEBOUNCE_MS = 50;
const PAYMENT_VALIDATION_DELAY_MS = 50;
const GUEST_ACCESS_HOUR_MS = 60 * 60 * 1000;
const GUEST_ACCESS_DAY_MS = 24 * 60 * 60 * 1000;

// === DATA PROTECTION LAYER v3 ===


// Emergency Backup System
window.emergencyBackup = function () {
    // Emergency backup now exports live state directly — not from localStorage cache
    console.warn('emergencyBackup: business data is no longer cached in localStorage.');
    return null;
};

// Data Integrity Validator
function validateDataIntegrity() {
    const errors = [];

    if (!state) {
        errors.push('State is null/undefined');
        return false;
    }

    // Validate workers
    if (state.workers) {
        state.workers.forEach((w, i) => {
            if (!w?.id) errors.push(`Worker ${i} missing id`);
            if (!w?.name || w.name.includes('undefined')) errors.push(`Worker ${i} has invalid name`);
            if (w.dailyWage && w.dailyWage < 0) errors.push(`Worker ${w.name} has negative wage`);
            if (w.initialDebt && w.initialDebt < 0) errors.push(`Worker ${w.name} has negative initial debt`);
        });
    }

    // Validate dates in attendance
    if (state.attendance) {
        Object.keys(state.attendance).forEach(date => {
            if (!isValidISODateKey(date)) errors.push(`Invalid date in attendance: ${date}`);
        });
    }

    if (errors.length > 0) {
        console.warn('Data integrity issues:', errors);
        recordSystemProblem('Data integrity', errors.join('; '), { severity: 'error' });
        return false;
    }
    return true;
}

// Auto-backup interval disabled: business data is no longer cached locally.
let autoBackupInterval = null;

// Lightweight corruption detection; checks structure, not full serialization.
let corruptionCheckInterval = setInterval(() => {
    if (!isHydrated) return; // FIX 5: Skip corruption check before data loads
    try {
        // Lightweight check: verify core arrays/objects are still valid types
        if (!Array.isArray(state.workers) || !Array.isArray(state.farms) || typeof state.attendance !== 'object') {
            throw new Error('Core state structure corrupted');
        }
    } catch (e) {
        console.error('DATA CORRUPTION DETECTED!', e.message);
        recordSystemProblem('Data corruption', e?.message || 'Core state structure corrupted', { severity: 'error' });
        window.emergencyBackup();
        showToast(t('recovery.dataCorruptionBackupCreated'), true);
    }
}, CORRUPTION_CHECK_INTERVAL_MS);


// === END DATA PROTECTION LAYER ===

// --- Database Engine Setup ---
function createUnavailableDb() {
    const unavailable = () => Promise.reject(new Error('Cloud sync unavailable'));
    const docRef = {
        set: unavailable, get: unavailable, update: unavailable, delete: unavailable,
        onSnapshot: (n, e) => { if (e) setTimeout(() => e(new Error('Offline')), 0); return () => { }; }
    };
    return { collection: () => ({ doc: () => docRef, get: unavailable }) };
}

let db = createUnavailableDb();
if (typeof firebase !== 'undefined') {
    try {
        if (!firebase.apps || !firebase.apps.length) firebase.initializeApp(firebaseConfig);
        db = firebase.firestore();
        // Firestore persistent caching is disabled so the app loads fresh network data.
        // Persistent Firestore caching is intentionally disabled so the app loads
        // fresh network data instead of keeping IndexedDB cache state between runs.
    } catch (e) { console.warn('Firebase unavailable', e); }
}

// --- Session Management ---
const SESSION_DURATION_MS = 2 * 60 * 60 * 1000;
function setSession(user) {
    localStorage.setItem('sessionUser', JSON.stringify(sanitizeUserForSession(user)));
    localStorage.setItem('sessionExpiry', Date.now() + SESSION_DURATION_MS);
}
function clearSession() {
    localStorage.removeItem('sessionUser');
    localStorage.removeItem('sessionExpiry');
}
function getValidSession() {
    try {
        const userStr = localStorage.getItem('sessionUser');
        const expiry = parseInt(localStorage.getItem('sessionExpiry'));
        if (userStr && expiry && Date.now() < expiry) {
            const user = sanitizeUserForSession(JSON.parse(userStr));
            if (user.accessExpiry && Date.now() > user.accessExpiry) {
                clearSession();
                return null;
            }
            localStorage.setItem('sessionUser', JSON.stringify(user));
            return user;
        }
        if (userStr) clearSession();
    } catch (e) {
        console.warn('Stored session could not be restored; clearing session.', e);
        clearSession();
    }
    return null;
}

const SAFE_YEAR_MIN = 2000;
const SAFE_YEAR_MAX = 2100;
const MAX_DAILY_WORK_CAPACITY = 1;
const GOOGLE_SHEETS_WEBHOOK_STORAGE_KEY = 'chandragiri_google_sheets_webhook_url';
const GOOGLE_SHEETS_LAST_SYNC_STORAGE_KEY = 'chandragiri_google_sheets_last_sync_at';
const DEFAULT_GOOGLE_SHEETS_CONFIG = Object.freeze({ webhookUrl: '', lastSyncAt: 0, updatedAt: 0 });
const DEFAULT_THEME = 'estate-green';
const DEFAULT_THEME_MODES = Object.freeze(['estate-green', 'forest-sand', 'olive-cream', 'charcoal-green', 'light', 'dark']);
const LEGACY_THEME_ALIASES = Object.freeze({
    vibrant: 'estate-green',
    comfort: 'olive-cream'
});
const THEME_LABEL_KEYS = Object.freeze({
    'estate-green': 'menu.estateGreenMode',
    'forest-sand': 'menu.forestSandMode',
    'olive-cream': 'menu.oliveCreamMode',
    'charcoal-green': 'menu.charcoalGreenMode',
    light: 'menu.lightMode',
    dark: 'menu.darkMode'
});

function normalizeTheme(theme) {
    if (DEFAULT_THEME_MODES.includes(theme)) return theme;
    return LEGACY_THEME_ALIASES[theme] || DEFAULT_THEME;
}

function getAllowedThemes(user = currentUser) {
    if (!user) return [...DEFAULT_THEME_MODES];
    if (user.isAdmin) return [...DEFAULT_THEME_MODES];

    const storedThemes = Array.isArray(user.allowedThemes)
        ? user.allowedThemes
        : [...DEFAULT_THEME_MODES];
    const storedThemeSet = new Set(storedThemes.map(normalizeTheme));
    const normalizedThemes = DEFAULT_THEME_MODES.filter(theme => storedThemeSet.has(theme));

    return normalizedThemes.length ? normalizedThemes : [DEFAULT_THEME];
}

function renderThemeSelectOptions(selectEl, user = currentUser) {
    if (!selectEl) return;

    const allowedThemes = getAllowedThemes(user);
    let currentTheme = user?.theme || '';
    if (!currentTheme) {
        try {
            currentTheme = localStorage.getItem('appTheme') || '';
        } catch (_error) {
            currentTheme = '';
        }
    }

    selectEl.innerHTML = allowedThemes.map(theme => (
        `<option value="${theme}" data-i18n="${THEME_LABEL_KEYS[theme]}">${t(THEME_LABEL_KEYS[theme])}</option>`
    )).join('');
    currentTheme = normalizeTheme(currentTheme);
    selectEl.value = allowedThemes.includes(currentTheme) ? currentTheme : allowedThemes[0];
}

function syncAdminShortcuts() {
    const isAdmin = !!currentUser?.isAdmin;
    ['dashboard-admin-shortcut'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = isAdmin ? '' : 'none';
    });
}


// --- Utility Functions ---

function getWorkerSettlementMeta(worker) {
    const meta = { settledRanges: [] };
    if (!worker) return meta;

    // Legacy support
    if (worker.lastSettledDate) {
        meta.settledRanges.push({
            start: '1970-01-01',
            end: worker.lastSettledDate
        });
    }

    // Modern support
    if (Array.isArray(worker.settledPeriods)) {
        worker.settledPeriods.forEach(period => {
            if (period && period.start && period.end) {
                meta.settledRanges.push({
                    start: period.start,
                    end: period.end
                });
            }
        });
    }

    return meta;
}

function isWorkerDateSettled(worker, date, settlementMeta) {
    if (!date) return false;
    const meta = settlementMeta || getWorkerSettlementMeta(worker);
    const checkDate = new Date(date).getTime();

    for (const range of meta.settledRanges) {
        const start = new Date(range.start).getTime();
        const end = new Date(range.end).getTime();
        if (checkDate >= start && checkDate <= end) {
            return true;
        }
    }
    return false;
}

window.formatCountValue = function (number) {
    const num = Number(number);
    if (!Number.isFinite(num)) return '0';
    return num % 1 === 0 ? String(num) : num.toFixed(2).replace(/\.?0+$/, '');
};

window.formatLocalizedDayCount = function (value) {
    const num = Number(value || 0);
    const countStr = window.formatCountValue(num);
    // Use the translation function t() if it exists
    const suffix = Math.abs(num - 1) < 0.001
        ? (typeof t === 'function' ? t('common.daySingular') : 'Day')
        : (typeof t === 'function' ? t('common.dayPlural') : 'Days');
    return `${countStr} ${suffix}`;
};

// Bug 1 fix: window.getCurrentLocale is defined correctly in i18n.js.
// The override that was here read from localStorage keys ('appLocale', 'language')
// that are never set anywhere in the codebase, causing locale-dependent formatting
// (dates, numbers) to always fall back to the browser locale and ignore the user's
// chosen in-app language. The correct implementation in i18n.js uses
// window.LANGUAGE_LOCALES[window.appLanguage] and must not be overridden.

function cleanText(value) {
    return String(value ?? '').trim();
}

function maskSensitiveText(value) {
    return cleanText(value).replace(/AIza[0-9A-Za-z_-]{20,}/g, '[hidden API key]');
}

function recordSystemProblem(source, message, options = {}) {
    const safeSource = maskSensitiveText(source || 'System').slice(0, 80) || 'System';
    const safeMessage = maskSensitiveText(message || 'Unknown issue').replace(/\s+/g, ' ').slice(0, 240);
    if (!safeMessage) return null;

    const severity = ['error', 'warning', 'info'].includes(options.severity) ? options.severity : 'warning';
    const now = Date.now();
    const key = `${severity}:${safeSource}:${safeMessage}`;
    const existing = systemProblemLog.find(item => item.key === key);
    if (existing) {
        existing.count = (existing.count || 1) + 1;
        existing.lastSeenAt = now;
        return existing;
    }

    const entry = {
        key,
        severity,
        source: safeSource,
        message: safeMessage,
        firstSeenAt: now,
        lastSeenAt: now,
        count: 1
    };
    systemProblemLog.unshift(entry);
    systemProblemLog = systemProblemLog.slice(0, SYSTEM_PROBLEM_LOG_LIMIT);
    return entry;
}

function getRecentSystemProblems(limit = 5) {
    return systemProblemLog.slice(0, limit);
}

if (typeof window !== 'undefined' && !window.__chandragiriProblemListenersInstalled) {
    window.__chandragiriProblemListenersInstalled = true;
    window.addEventListener('error', event => {
        recordSystemProblem('Browser runtime', event?.message || 'A browser script error occurred.', { severity: 'error' });
    });
    window.addEventListener('unhandledrejection', event => {
        const reason = event?.reason;
        recordSystemProblem('Unhandled promise', reason?.message || reason || 'A promise failed without a handler.', { severity: 'error' });
    });
}

function isCorruptedLabel(value) {
    const normalized = cleanText(value).toLowerCase();
    return !normalized ||
        normalized === 'n/a' ||
        normalized === 'null' ||
        normalized === 'undefined' ||
        normalized === '[object object]' ||
        normalized.includes('system.xml.xmlelement');
}

function isValidISODateKey(value) {
    const date = cleanText(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const [year, month, day] = date.split('-').map(Number);
    if (year < SAFE_YEAR_MIN || year > SAFE_YEAR_MAX) return false;
    if (month < 1 || month > 12) return false;
    if (day < 1 || day > 31) return false;
    // Use UTC component checks to avoid timezone shifts (e.g. IST) that can invalidate valid dates.
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return !Number.isNaN(parsed.getTime()) &&
        parsed.getUTCFullYear() === year &&
        (parsed.getUTCMonth() + 1) === month &&
        parsed.getUTCDate() === day;
}

function normalizeAttendanceValue(value) {
    const normalized = cleanText(value).toLowerCase().replace(',', '.');
    if (normalized === 'ot' || normalized === 'overtime') return 'ot';
    if (normalized === '') return null;
    if (normalized === '0.5' || normalized === '.5' || normalized === '1/2' || normalized.includes('half')) return '0.5';
    if (normalized === '1' || normalized === 'full' || normalized.includes('full')) return '1';
    const num = Number(normalized);
    if (!Number.isFinite(num)) return null;
    if (num <= 0) return '0';
    if (num > 1) return null;
    if (Math.abs(num - 1) < 0.0001) return '1';
    if (Math.abs(num - 0.5) < 0.0001) return '0.5';
    return String(Math.round(num * 100) / 100);
}

function isOvertimeValue(value) {
    return normalizeAttendanceValue(value) === 'ot';
}

function hasAttendanceWork(value) {
    const normalized = normalizeAttendanceValue(value);
    return normalized === 'ot' || (Number(normalized) > 0);
}

function buildValidatedISODate(year, month, day) {
    const yyyy = Number(year);
    const mm = Number(month);
    const dd = Number(day);
    if (!Number.isInteger(yyyy) || !Number.isInteger(mm) || !Number.isInteger(dd)) return '';
    const iso = `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    return isValidISODateKey(iso) ? iso : '';
}

function parseImportedDate(rawValue) {
    if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
        const dateObj = new Date(Math.round((rawValue - 25569) * 86400 * 1000));
        const iso = dateObj.toISOString().split('T')[0];
        return isValidISODateKey(iso) ? iso : '';
    }
    const raw = cleanText(rawValue);
    if (!raw) return '';
    if (isValidISODateKey(raw)) return raw;
    const slashDate = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (slashDate) {
        const [, dd, mm, yyyy] = slashDate;
        return buildValidatedISODate(yyyy, mm, dd);
    }
    return '';
}

function parseImportedJsonArray(rawValue) {
    if (Array.isArray(rawValue)) return rawValue;
    const raw = cleanText(rawValue);
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch (_error) {
        return [];
    }
}

function sanitizeFarmName(name, farmId = '') {
    const text = cleanText(name);
    if (isCorruptedLabel(text)) return farmId ? t('common.farmLabel', { id: farmId }) : '';
    return text;
}

function sanitizeWorkerName(name, workerId = '') {
    const text = cleanText(name);
    if (isCorruptedLabel(text)) return workerId ? t('common.workerLabel', { id: workerId }) : '';
    return text;
}

function sanitizeAttendance(attendance, options = {}) {
    const cleaned = {};
    const farms = Array.isArray(options.farms) ? options.farms : [];
    const workers = Array.isArray(options.workers) ? options.workers : [];
    const farmIdSet = new Set(farms.map(f => cleanText(f?.id)).filter(Boolean));
    const workerIdSet = new Set(workers.map(w => cleanText(w?.id)).filter(Boolean));
    const farmNameToId = new Map();
    const workerNameToId = new Map();
    farms.forEach(farm => {
        const normalizedName = cleanText(farm?.name).toLowerCase();
        const farmId = cleanText(farm?.id);
        if (normalizedName && farmId && !farmNameToId.has(normalizedName)) farmNameToId.set(normalizedName, farmId);
    });
    workers.forEach(worker => {
        const normalizedName = cleanText(worker?.name).toLowerCase();
        const workerId = cleanText(worker?.id);
        if (normalizedName && workerId && !workerNameToId.has(normalizedName)) workerNameToId.set(normalizedName, workerId);
    });
    if (!attendance || typeof attendance !== 'object') return cleaned;
    Object.keys(attendance).forEach(dateKey => {
        const safeDate = parseImportedDate(dateKey) || cleanText(dateKey);
        if (!isValidISODateKey(safeDate)) return;
        const farmMap = attendance[dateKey];
        if (!farmMap || typeof farmMap !== 'object') return;
        Object.keys(farmMap).forEach(farmId => {
            const rawFarmKey = cleanText(farmId);
            if (!rawFarmKey) return;
            const safeFarmId = farmIdSet.has(rawFarmKey)
                ? rawFarmKey
                : (farmNameToId.get(rawFarmKey.toLowerCase()) || rawFarmKey);
            if (!safeFarmId) return;
            const workerMap = farmMap[farmId];
            if (!workerMap || typeof workerMap !== 'object') return;
            Object.keys(workerMap).forEach(workerId => {
                const rawWorkerKey = cleanText(workerId);
                if (!rawWorkerKey) return;
                const safeWorkerId = workerIdSet.has(rawWorkerKey)
                    ? rawWorkerKey
                    : workerNameToId.get(rawWorkerKey.toLowerCase());
                if (!safeWorkerId) return; // FIX: Completely drop attendance for workers who have been deleted
                const safeValue = normalizeAttendanceValue(workerMap[workerId]);
                // Skip storing '0' values; absent means no entry.
                if (safeValue === null || safeValue === '0') return;
                if (!cleaned[safeDate]) cleaned[safeDate] = {};
                if (!cleaned[safeDate][safeFarmId]) cleaned[safeDate][safeFarmId] = {};
                cleaned[safeDate][safeFarmId][safeWorkerId] = safeValue;
            });
            if (cleaned[safeDate] && Object.keys(cleaned[safeDate][safeFarmId] || {}).length === 0) {
                delete cleaned[safeDate][safeFarmId];
            }
        });
        if (cleaned[safeDate] && Object.keys(cleaned[safeDate]).length === 0) {
            delete cleaned[safeDate];
        }
    });
    return cleaned;
}

function sanitizeFarms(farms) {
    if (!Array.isArray(farms)) return [];
    const byId = new Map();
    farms.forEach(raw => {
        const farmId = cleanText(raw?.id);
        if (!farmId) return;
        const existing = byId.get(farmId) || {};
        const safeName = sanitizeFarmName(raw?.name, farmId) || sanitizeFarmName(existing.name, farmId);
        byId.set(farmId, {
            ...existing,
            ...raw,
            id: farmId,
            name: safeName,
            location: cleanText(raw?.location || existing.location),
            capacity: cleanText(raw?.capacity || existing.capacity)
        });
    });
    return Array.from(byId.values()).filter(farm => cleanText(farm.name));
}

function normalizeSettledPeriods(periods) {
    if (!Array.isArray(periods)) return [];
    return periods
        .map(p => normalizeDateRange(cleanText(p?.start), cleanText(p?.end)))
        .filter(Boolean);
}

function sanitizeOvertimeEntries(entries) {
    const rawEntries = Array.isArray(entries) ? entries : parseImportedJsonArray(entries);
    return rawEntries
        .map((rawEntry, index) => {
            if (!rawEntry || typeof rawEntry !== 'object') return null;
            const safeDate = parseImportedDate(rawEntry.date || rawEntry.entryDate || rawEntry.loggedAt) || '';
            const amount = Number(rawEntry.amount ?? rawEntry.value ?? rawEntry.wage ?? 0);
            if (!Number.isFinite(amount)) return null;
            return {
                ...rawEntry,
                id: cleanText(rawEntry.id) || `ot_${safeDate || 'undated'}_${index}`,
                date: safeDate,
                amount: Number(amount.toFixed(2)),
                note: cleanText(rawEntry.note || rawEntry.reason || rawEntry.label)
            };
        })
        .filter(Boolean);
}

function sanitizeWorkers(workers, attendance = {}, deletedWorkers = {}) {
    if (!Array.isArray(workers)) workers = [];
    const deletedMap = deletedWorkers || {};
    const filteredWorkers = workers.filter(w => !w.id || !deletedMap[w.id]);

    const byStableKey = new Map();
    const result = [];
    
    filteredWorkers.forEach(raw => {
        const workerId = cleanText(raw?.id);
        if (!workerId) return;
        
        const existing = byStableKey.get(workerId) || {};
        const phone = cleanText(raw?.phone || existing?.phone);
        const normalizedPhone = phone.replace(/\D/g, '');
        const workerCode = cleanText(raw?.workerCode) || (normalizedPhone ? `phone_${normalizedPhone}` : `code_${workerId}`);
        
        const identityKey = normalizedPhone ? `phone:${normalizedPhone}` : `code:${workerCode}`;
        
        if (byStableKey.has(identityKey) && byStableKey.get(identityKey) !== workerId) {
            console.warn(`[Sanitize] Blocked duplicate worker ${raw.name} due to stable identity key: ${identityKey}`);
            return;
        }

        const safeName = sanitizeWorkerName(raw?.name, workerId) || sanitizeWorkerName(existing.name, workerId);
        
        const sanitizedWorker = {
            ...existing,
            ...raw,
            id: workerId,
            name: safeName,
            role: cleanText(raw?.role || existing?.role) || 'Daily Worker',
            dailyWage: Number(raw?.dailyWage ?? existing?.dailyWage ?? 0) || 0,
            overtimeCharge: Number(raw?.overtimeCharge ?? existing?.overtimeCharge ?? 0) || 0,
            initialDebt: Number(raw?.initialDebt ?? existing?.initialDebt ?? 0) || 0,
            paidAmount: Number(raw?.paidAmount ?? existing?.paidAmount ?? 0) || 0,
            loanAmount: Math.max(0, Number(raw?.loanAmount ?? existing?.loanAmount ?? 0) || 0),
            phone: phone,
            bankName: cleanText(raw?.bankName || existing?.bankName),
            accountNum: cleanText(raw?.accountNum || existing?.accountNum),
            ifsc: cleanText(raw?.ifsc || existing?.ifsc),
            settledPeriods: Array.isArray(raw?.settledPeriods) ? raw.settledPeriods : (Array.isArray(existing?.settledPeriods) ? existing.settledPeriods : []),
            overtime: Array.isArray(raw?.overtime) ? raw.overtime : (Array.isArray(existing?.overtime) ? existing.overtime : []),
            loanResetBaseline: Number(raw?.loanResetBaseline ?? existing?.loanResetBaseline ?? 0) || 0,
            lastSettledDate: cleanText(raw?.lastSettledDate || existing?.lastSettledDate),
            createdBy: cleanText(raw?.createdBy || existing?.createdBy),
            workerCode: workerCode
        };
        
        byStableKey.set(identityKey, workerId);
        result.push(sanitizedWorker);
    });

    return result.filter(worker => !cleanText(worker.name).toLowerCase().includes('recovered worker'));
}

function sanitizePaymentHistory(entries) {
    if (!Array.isArray(entries)) return [];
    return entries
        .map(raw => {
            const loggedAt = cleanText(raw?.loggedAt);
            const entryDate = parseImportedDate(raw?.entryDate) ||
                (loggedAt ? cleanText(loggedAt).split('T')[0] : '');
            const workerId = cleanText(raw?.workerId);
            const workerName = sanitizeWorkerName(raw?.workerName, workerId);
            const type = cleanText(raw?.type || 'payment');
            const entryId = cleanText(raw?.id) || [
                workerId || 'worker',
                type || 'event',
                entryDate || 'date',
                cleanText(raw?.loggedAt || ''),
                cleanText(raw?.amount || raw?.paidAmount || raw?.loanAmount || '0')
            ].join('_');
            return {
                id: entryId,
                loggedAt: loggedAt || new Date().toISOString(),
                entryDate: isValidISODateKey(entryDate) ? entryDate : getTodayLocalISO(),
                workerId,
                workerName,
                type,
                paidAmount: Number(raw?.paidAmount ?? raw?.amount ?? 0) || 0,
                addedLoanAmount: Number(raw?.addedLoanAmount ?? 0) || 0,
                setLoanAmount: Number(raw?.setLoanAmount ?? 0) || 0,
                previousPaidAmount: Number(raw?.previousPaidAmount ?? 0) || 0,
                newPaidAmount: Number(raw?.newPaidAmount ?? 0) || 0,
                previousLoanAmount: Number(raw?.previousLoanAmount ?? 0) || 0,
                newLoanAmount: Number(raw?.newLoanAmount ?? 0) || 0,
                settledRangeStart: parseImportedDate(raw?.settledRangeStart) || '',
                settledRangeEnd: parseImportedDate(raw?.settledRangeEnd) || '',
                note: cleanText(raw?.note)
            };
        })
        .filter(entry => entry.workerId && entry.workerName)
        .sort((a, b) => {
            if (a.entryDate !== b.entryDate) return a.entryDate.localeCompare(b.entryDate);
            if (a.loggedAt !== b.loggedAt) return a.loggedAt.localeCompare(b.loggedAt);
            return a.id.localeCompare(b.id);
        });
}

function sanitizeStateForPersistence(rawState) {
    const next = { ...rawState };
    if (!next.deletedWorkers || typeof next.deletedWorkers !== 'object') next.deletedWorkers = {};
    next.farms = sanitizeFarms(next.farms);
    next.workers = sanitizeWorkers(next.workers, next.attendance, next.deletedWorkers);
    next.attendance = sanitizeAttendance(next.attendance, { farms: next.farms, workers: next.workers });
    next.paymentHistory = sanitizePaymentHistory(next.paymentHistory);
    if (!Array.isArray(next.auditLogs)) next.auditLogs = [];
    if (!next.extraWages || typeof next.extraWages !== 'object') next.extraWages = {};
    if (!next.backupMeta || typeof next.backupMeta !== 'object') next.backupMeta = { lastBackupAt: null, type: '', monthKey: '' };
    // Fix 4: Ensure weatherConfig is always initialized (previously missing from sanitize)
    if (!next.weatherConfig || typeof next.weatherConfig !== 'object') {
        next.weatherConfig = { lat: 14.6191, lon: 74.8441, locationName: 'Chandragiri Estate' };
    }
    if (next.lastWeather) {
        next.lastWeather = {
            temperature: next.lastWeather.temperature,
            weathercode: next.lastWeather.weathercode,
            windspeed: next.lastWeather.windspeed,
            time: next.lastWeather.time,
            condition: next.lastWeather.condition
        };
    } else {
        next.lastWeather = null;
    }
    next.googleSheetsConfig = sanitizeGoogleSheetsConfig(next.googleSheetsConfig, getLegacyGoogleSheetsConfig());
    next.syncMeta = sanitizeSyncMeta(next.syncMeta);
    return next;
}

function mergeRecordsById(cloudItems, localItems) {
    const merged = new Map();
    (Array.isArray(cloudItems) ? cloudItems : []).forEach(item => {
        const itemId = cleanText(item?.id);
        if (!itemId) return;
        merged.set(itemId, { ...item, id: itemId });
    });
    (Array.isArray(localItems) ? localItems : []).forEach(item => {
        const itemId = cleanText(item?.id);
        if (!itemId) return;
        merged.set(itemId, { ...(merged.get(itemId) || {}), ...item, id: itemId });
    });
    return Array.from(merged.values());
}


function getFirestoreStatePayload(sourceState = state) {
    const safeState = sanitizeStateForPersistence(sourceState);
    return {
        farms: safeState.farms,
        workers: safeState.workers,
        deletedWorkers: safeState.deletedWorkers || {},
        attendance: safeState.attendance,
        paymentHistory: safeState.paymentHistory || [],
        paymentCycles: safeState.paymentCycles || [],
        currentPaymentCycleId: safeState.currentPaymentCycleId || '',
        currentCycleStartDate: safeState.currentCycleStartDate || '',
        auditLogs: safeState.auditLogs || [],
        extraWages: safeState.extraWages || {},
        backupMeta: safeState.backupMeta || {},
        weatherConfig: safeState.weatherConfig || {},
        lastWeather: safeState.lastWeather || null,
        googleSheetsConfig: safeState.googleSheetsConfig || DEFAULT_GOOGLE_SHEETS_CONFIG,
        syncMeta: safeState.syncMeta || sanitizeSyncMeta()
    };
}

function syncStateToFirestore(sourceState = state, options = { merge: true }) {
    if (!currentUser || currentUser.isDemo) return Promise.resolve();
    return db.collection("appData").doc("masterState").set(getFirestoreStatePayload(sourceState), options);
}

function getFirestoreFieldPath(...segments) {
    if (typeof firebase !== 'undefined' && firebase.firestore?.FieldPath) {
        return new firebase.firestore.FieldPath(...segments);
    }
    return segments.join('.');
}

function getFirestoreDeleteFieldValue() {
    if (typeof firebase !== 'undefined' && firebase.firestore?.FieldValue?.delete) {
        return firebase.firestore.FieldValue.delete();
    }
    return null;
}

function persistAttendanceFarmToFirestore(selectedDate, selectedFarm, sourceState = state) {
    const safeDate = isValidISODateKey(selectedDate) ? selectedDate : '';
    const safeFarm = cleanText(selectedFarm);
    if (!safeDate || !safeFarm || !isHydrated || !currentUser || currentUser.isDemo) {
        return Promise.resolve();
    }

    const safeState = sanitizeStateForPersistence(sourceState);
    const dayEntries = safeState.attendance?.[safeDate] || {};
    const farmEntries = dayEntries[safeFarm] || {};
    const ref = db.collection("appData").doc("masterState");
    const farmPath = getFirestoreFieldPath('attendance', safeDate, safeFarm);
    const syncMeta = safeState.syncMeta || sanitizeSyncMeta();
    const hasFarmAttendance = Object.keys(farmEntries).length > 0;

    if (hasFarmAttendance) {
        return ref.update(farmPath, farmEntries, 'syncMeta', syncMeta)
            .catch(e => {
                console.error('Attendance date/farm sync failed; retrying full state sync:', e);
                return syncStateToFirestore(safeState, { merge: false });
            });
    }

    const deleteField = getFirestoreDeleteFieldValue();
    if (!deleteField) {
        return syncStateToFirestore(safeState, { merge: false });
    }

    const hasOtherFarmAttendance = Object.keys(dayEntries).length > 0;
    const deletePath = hasOtherFarmAttendance
        ? farmPath
        : getFirestoreFieldPath('attendance', safeDate);

    return ref.update(deletePath, deleteField, 'syncMeta', syncMeta)
        .catch(e => {
            console.error('Attendance deletion sync failed; retrying full state sync:', e);
            return syncStateToFirestore(safeState, { merge: false });
        });
}

function isValidGoogleSheetsWebhookUrl(url) {
    const text = cleanText(url);
    return /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec(?:\?.*)?$/i.test(text);
}

function sanitizeGoogleSheetsConfig(rawConfig, legacyConfig = {}) {
    const fallback = legacyConfig && typeof legacyConfig === 'object' ? legacyConfig : {};
    const rawWebhookUrl = cleanText(
        rawConfig?.webhookUrl ??
        rawConfig?.url ??
        fallback.webhookUrl ??
        DEFAULT_GOOGLE_SHEETS_CONFIG.webhookUrl
    );
    const rawLastSyncAt = Number(
        rawConfig?.lastSyncAt ??
        rawConfig?.lastUploadedAt ??
        fallback.lastSyncAt ??
        DEFAULT_GOOGLE_SHEETS_CONFIG.lastSyncAt
    );
    const rawUpdatedAt = Number(
        rawConfig?.updatedAt ??
        fallback.updatedAt ??
        rawLastSyncAt ??
        DEFAULT_GOOGLE_SHEETS_CONFIG.updatedAt
    );
    return {
        webhookUrl: isValidGoogleSheetsWebhookUrl(rawWebhookUrl) ? rawWebhookUrl : '',
        lastSyncAt: Number.isFinite(rawLastSyncAt) && rawLastSyncAt > 0 ? rawLastSyncAt : 0,
        updatedAt: Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0 ? rawUpdatedAt : 0
    };
}

function sanitizeSyncMeta(rawMeta) {
    const updatedAt = Number(rawMeta?.updatedAt ?? 0);
    return {
        updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0,
        updatedBy: cleanText(rawMeta?.updatedBy),
        appVersion: cleanText(rawMeta?.appVersion) || APP_VERSION
    };
}

function getStateUpdatedAt(rawState) {
    const updatedAt = Number(rawState?.syncMeta?.updatedAt ?? 0);
    return Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0;
}

function getStoredGoogleSheetsWebhookUrl() {
    try {
        return cleanText(localStorage.getItem(GOOGLE_SHEETS_WEBHOOK_STORAGE_KEY));
    } catch (_error) {
        return '';
    }
}

function setStoredGoogleSheetsWebhookUrl(url) {
    try {
        if (url) localStorage.setItem(GOOGLE_SHEETS_WEBHOOK_STORAGE_KEY, cleanText(url));
        else localStorage.removeItem(GOOGLE_SHEETS_WEBHOOK_STORAGE_KEY);
    } catch (_error) {
        console.warn('Unable to update stored Google Sheets webhook URL.', _error);
    }
}

function getStoredGoogleSheetsLastSyncAt() {
    try {
        const raw = Number(localStorage.getItem(GOOGLE_SHEETS_LAST_SYNC_STORAGE_KEY));
        return Number.isFinite(raw) && raw > 0 ? raw : 0;
    } catch (_error) {
        return 0;
    }
}

function setStoredGoogleSheetsLastSyncAt(timestamp) {
    try {
        localStorage.setItem(GOOGLE_SHEETS_LAST_SYNC_STORAGE_KEY, String(timestamp));
    } catch (_error) {
        console.warn('Unable to update stored Google Sheets sync timestamp.', _error);
    }
}

function clearStoredGoogleSheetsLastSyncAt() {
    try {
        localStorage.removeItem(GOOGLE_SHEETS_LAST_SYNC_STORAGE_KEY);
    } catch (_error) {
        console.warn('Unable to clear stored Google Sheets sync timestamp.', _error);
    }
}

function getLegacyGoogleSheetsConfig() {
    return sanitizeGoogleSheetsConfig({
        webhookUrl: getStoredGoogleSheetsWebhookUrl(),
        lastSyncAt: getStoredGoogleSheetsLastSyncAt()
    });
}

function getGoogleSheetsConfig() {
    return sanitizeGoogleSheetsConfig(state.googleSheetsConfig, getLegacyGoogleSheetsConfig());
}

function syncLegacyGoogleSheetsStorage(rawConfig = state.googleSheetsConfig) {
    const safeConfig = sanitizeGoogleSheetsConfig(rawConfig);
    if (safeConfig.webhookUrl) setStoredGoogleSheetsWebhookUrl(safeConfig.webhookUrl);
    else setStoredGoogleSheetsWebhookUrl('');
    if (safeConfig.lastSyncAt > 0) setStoredGoogleSheetsLastSyncAt(safeConfig.lastSyncAt);
    else clearStoredGoogleSheetsLastSyncAt();
    return safeConfig;
}

function updateGoogleSheetsSyncStatus() {
    const statusEl = document.getElementById('google-sheets-sync-status');
    if (!statusEl) return;
    const { webhookUrl, lastSyncAt } = syncLegacyGoogleSheetsStorage(getGoogleSheetsConfig());
    if (!webhookUrl) {
        statusEl.innerText = t('sheets.syncNotConfigured');
        return;
    }
    if (!lastSyncAt) {
        statusEl.innerText = t('sheets.readyToUpload');
        return;
    }
    const savedAt = new Date(lastSyncAt).toLocaleString(window.getCurrentLocale?.() || undefined, { dateStyle: 'medium', timeStyle: 'short' });
    statusEl.innerText = t('sheets.lastUpload', { savedAt });
}

// --- Persistence ---
let firestoreSyncTimer; // FIX 7: Module-level variable for debouncing Firestore writes
function saveState() {
    state.googleSheetsConfig = syncLegacyGoogleSheetsStorage(getGoogleSheetsConfig());
    state.syncMeta = {
        ...sanitizeSyncMeta(state.syncMeta),
        updatedAt: Date.now(),
        updatedBy: cleanText(currentUser?.username || state.syncMeta?.updatedBy),
        appVersion: APP_VERSION
    };
    state = sanitizeStateForPersistence(state);
    // Run data integrity check here instead of in the broken wrapper.
    if (!validateDataIntegrity()) {
        console.warn('saveState: Data integrity issue detected; saving anyway but check logs.');
    }
    if (currentUser) setSession(currentUser);
    const key = currentUser?.isDemo ? 'farmWorkerState_demo' : 'farmWorkerState';
    // Business data is no longer cached in localStorage — Firestore is the only source of truth.
    // We still keep the key variable for compatibility with demo mode checks below.

    if (!hasCompletedInitialCloudSync && currentUser && !currentUser.isDemo) {
        hasPendingLocalChanges = true;
    }

    // SAFETY: Never write to Firestore before real data has loaded OR if in demo mode
    if (!isHydrated || (currentUser && currentUser.isDemo)) return;

    if (currentUser && !currentUser.isDemo) {
        clearTimeout(firestoreSyncTimer); // FIX 7: Clear previously queued syncs to prevent API hammering
        firestoreSyncTimer = setTimeout(() => { // FIX 7: Debounce Firestore writes
            syncStateToFirestore(state, { merge: true }).catch(e => console.error("Sync Error", e));
        }, FIRESTORE_SYNC_DEBOUNCE_MS);
    }
}

let _loadingHideTimer = null;
function showLoading(show) {
    const el = document.getElementById('splash-screen');
    if (!el) return;
    if (show) {
        clearTimeout(_loadingHideTimer);
        el.style.display = 'flex';
        el.classList.remove('fade-out');
    } else {
        if (el.classList.contains('fade-out')) return; // Already hiding
        el.classList.add('fade-out');
        _loadingHideTimer = setTimeout(() => {
            el.style.display = 'none';
        }, SPLASH_FADE_DURATION_MS);
    }
}

function loadState() {
    showLoading(true);
    isHydrated = false;
    hasCompletedInitialCloudSync = false;
    isUsingLocalFallback = false;
    hasPendingLocalChanges = false;
    if (typeof cloudStateUnsubscribe === 'function') {
        cloudStateUnsubscribe();
        cloudStateUnsubscribe = null;
    }
    // Business data is no longer read from localStorage — always load from Firestore.
    // Clear any old cached business data that may still exist in the browser.
    try {
        localStorage.removeItem('farmWorkerState');
        localStorage.removeItem('farmWorkerState_demo');
        localStorage.removeItem('farmWorkerDeletedAttendanceSnapshot');
    } catch (_e) { /* ignore */ }
    const hasLocalCache = false;
    syncLegacyGoogleSheetsStorage(getGoogleSheetsConfig());

    let pendingInitialSnapshot = null;
    let hasServerInitialFetchSettled = false;
    const isNavigatorOnline = () => typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    const persistHydratedState = nextState => {
        state = sanitizeStateForPersistence(nextState);
        state.googleSheetsConfig = syncLegacyGoogleSheetsStorage(getGoogleSheetsConfig());
        // Business data is NOT written back to localStorage — Firestore is the only source of truth.
    };
    const analyzeInitialSources = cloudData => {
        const safeLocal = sanitizeStateForPersistence(state);
        const safeCloud = sanitizeStateForPersistence({ 
            ...safeLocal, 
            ...(cloudData || {}),
            attendance: cloudData?.attendance || {},
            workers: cloudData?.workers || [],
            farms: cloudData?.farms || [],
            paymentHistory: cloudData?.paymentHistory || [],
            deletedWorkers: cloudData?.deletedWorkers || {}
        });
        const localHasData = (safeLocal.workers?.length > 0 || safeLocal.farms?.length > 0);
        const cloudHasData = (safeCloud.workers?.length > 0 || safeCloud.farms?.length > 0);
        return {
            safeLocal,
            safeCloud,
            localHasData,
            cloudHasData
        };
    };
    const finalizeHydration = (nextState, options = {}) => {
        const { usingLocalFallback = false, syncBackToCloud = false, force = false } = options;
        if (isHydrated && !force) return; // Guard against stale hydration unless forced by server data.

        persistHydratedState(nextState);
        isHydrated = true;
        isUsingLocalFallback = usingLocalFallback;
        showLoading(false);

        // Auto-repair: remove cross-farm duplicate attendance from historical data.
        // If any are found, immediately sync the cleaned state to Firestore.
        const crossFarmFixed = fixCrossFarmDuplicates();
        
        // FIX: Startup Cleanup Routine - Purge any ghost records that survived previous deletions
        let cleanedGhosts = false;
        if (state.deletedWorkers && Object.keys(state.deletedWorkers).length > 0) {
            const deletedIds = new Set(Object.keys(state.deletedWorkers));
            
            if (state.attendance) {
                Object.keys(state.attendance).forEach(date => {
                    Object.keys(state.attendance[date]).forEach(farm => {
                        deletedIds.forEach(id => {
                            if (state.attendance[date][farm][id] !== undefined) {
                                delete state.attendance[date][farm][id];
                                cleanedGhosts = true;
                            }
                        });
                        if (Object.keys(state.attendance[date][farm]).length === 0) {
                            delete state.attendance[date][farm];
                        }
                    });
                    if (Object.keys(state.attendance[date]).length === 0) {
                        delete state.attendance[date];
                    }
                });
            }
            
            if (state.paymentHistory) {
                const initialLen = state.paymentHistory.length;
                state.paymentHistory = state.paymentHistory.filter(entry => !deletedIds.has(entry.workerId));
                if (state.paymentHistory.length !== initialLen) cleanedGhosts = true;
            }
            
            if (state.extraWages) {
                deletedIds.forEach(id => {
                    if (state.extraWages[id]) {
                        delete state.extraWages[id];
                        cleanedGhosts = true;
                    }
                });
            }
        }

        if ((crossFarmFixed > 0 || cleanedGhosts) && currentUser && !currentUser.isDemo) {
            console.warn('Data corruption/ghost records fixed on load. Syncing clean data to Firestore...');
            syncStateToFirestore(state, { merge: false }).catch(e => console.error('Sync after repair failed:', e));
        }
        renderAll();

        // Load AI config (keys) from Firestore so all users, including demo,
        // see the admin-saved configuration.
        if (currentUser) {
            loadAiConfig();
        }

        if (syncBackToCloud && currentUser && !currentUser.isDemo) {
            hasPendingLocalChanges = false;
            syncStateToFirestore(state, { merge: true }).catch(e => console.error("Sync Error", e));
        }
    };

    // Safety timeout: if Firestore is slow, only use cloud snapshot, never raw local cache.
    const loadTimeout = setTimeout(() => {
        showLoading(false);
        if (!hasCompletedInitialCloudSync) {
            if (pendingInitialSnapshot?.exists) {
                const { safeCloud } = analyzeInitialSources(pendingInitialSnapshot.data());
                console.warn("Load timeout: using pending cloud snapshot.");
                finalizeHydration(safeCloud, { usingLocalFallback: false });
                return;
            }
            if (!isHydrated) {
                // Truly offline — show local cache as read-only fallback only
                console.warn("Load timeout: no cloud snapshot available, showing local cache as fallback.");
                finalizeHydration(state, { usingLocalFallback: true });
            }
            return;
        }
    }, LOAD_TIMEOUT_MS);

    if (currentUser?.isDemo) {
        clearTimeout(loadTimeout);
        hasCompletedInitialCloudSync = true;
        isHydrated = true;
        isUsingLocalFallback = false;
        showLoading(false);
        loadAiConfig();
        renderAll();
        return;
    }

    // --- INSTANT HYDRATION ---
    // If we have local data, show it immediately so the app feels instant
    if (hasLocalCache) {

        finalizeHydration(state, { usingLocalFallback: true });
    }

    // Initial hydration prefers the explicit server fetch. onSnapshot still handles
    // live updates and offline fallback after the server request settles.
    db.collection("appData").doc("masterState").get({ source: 'server' }).then(doc => {
        hasServerInitialFetchSettled = true;
        clearTimeout(loadTimeout);
        hasCompletedInitialCloudSync = true;
        if (doc.exists) {
            const cloudData = doc.data();
            const { safeCloud } = analyzeInitialSources(cloudData);
            finalizeHydration(safeCloud, { usingLocalFallback: false, force: true });
        } else {
            // Cloud is empty — start clean, do NOT restore from local cache.
            const emptyState = sanitizeStateForPersistence({});
            finalizeHydration(emptyState, { usingLocalFallback: false, force: true });
        }
    }).catch(e => {
        hasServerInitialFetchSettled = true;
        // Server fetch failed (offline) - onSnapshot or the timeout will handle it
        console.warn('Server fetch failed, falling back to onSnapshot/cache:', e.message);
        recordSystemProblem('Cloud sync', `Initial cloud fetch failed: ${e?.message || e}`, { severity: 'warning' });
    });

    cloudStateUnsubscribe = db.collection("appData").doc("masterState").onSnapshot({ includeMetadataChanges: true }, doc => {
        if (!hasCompletedInitialCloudSync && !hasServerInitialFetchSettled) {
            if (!doc.metadata.hasPendingWrites) pendingInitialSnapshot = doc;
            return;
        }

        clearTimeout(loadTimeout);

        if (!hasCompletedInitialCloudSync) {
            hasCompletedInitialCloudSync = true;
            // Initial load only.
            if (doc.exists) {
                const cloudData = doc.data();
                const { safeCloud } = analyzeInitialSources(cloudData);
                finalizeHydration(safeCloud, { usingLocalFallback: false, force: true });
                return;
            } else {
                const emptyState = sanitizeStateForPersistence({});
                finalizeHydration(emptyState, { usingLocalFallback: false, force: true });
                return;
            }
        }

        // Live updates after initial load.
        // Skip snapshots caused by our OWN pending writes.
        // hasPendingWrites = true means Firestore applied the write locally
        // but has not confirmed it with the server yet; our local state is
        // already correct, so overwriting it here is what caused the revert.
        if (doc.metadata.hasPendingWrites) return;
        if (doc.metadata.fromCache && isNavigatorOnline()) return;

        // This is a server-confirmed update (or a change from another tab/user).
        if (doc.exists) {
            const cloudData = doc.data();
            persistHydratedState({ 
                ...state, 
                ...cloudData,
                attendance: cloudData?.attendance || {},
                workers: cloudData?.workers || [],
                farms: cloudData?.farms || [],
                paymentHistory: cloudData?.paymentHistory || [],
                deletedWorkers: cloudData?.deletedWorkers || {}
            });
            renderAll();
            return;
        }
    }, err => {
        console.error("Firestore Error:", err);
        recordSystemProblem('Cloud sync', `Firestore listener failed: ${err?.message || err}`, { severity: 'error' });
        clearTimeout(loadTimeout);
        hasCompletedInitialCloudSync = true;
        isHydrated = true;
        isUsingLocalFallback = false;
        showLoading(false);
        renderAll();
    });
}

let renderTimer;
let workerStatsCache = new Map();

function renderAll() {
    state = sanitizeStateForPersistence(state);

    // Debounce renderAll to prevent performance collapse during rapid state changes
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
        workerStatsCache.clear();
        renderDashboard();
        renderFarmsList();
        renderWorkersList();
        updateFarmDropdown();
        if (currentUser?.permissions?.canEdit) renderAttendanceView();
        else renderAttendanceSummary();
        renderPaymentsTable();
        updateGreetings();
        if (document.getElementById('admin-modal')?.classList.contains('active')) {
            window.renderActivityLog();
            window.refreshUserList();
        }
        if (typeof window.repairMojibakeText === 'function') {
            window.repairMojibakeText(document.getElementById('main-container') || document.body);
        }
    }, RENDER_DEBOUNCE_MS); // Problem 5 fix: was 200, reduced to 50ms
}

// --- Auth & Navigation ---
// Async helper that hashes a plaintext string with SHA-256 and returns a hex string.
async function hashPassword(str) {
    const msgBuffer = new TextEncoder().encode(str); // FIX 1: Encode the string as UTF-8 bytes
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer); // FIX 1: SHA-256 hash
    const hashArray = Array.from(new Uint8Array(hashBuffer)); // FIX 1: Convert buffer to byte array
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join(''); // FIX 1: Convert to hex string
}

function isSha256Hash(value) {
    return /^[a-f0-9]{64}$/i.test(cleanText(value));
}

function sanitizeUserForSession(user) {
    const safeUser = { ...(user || {}) };
    delete safeUser.password;
    delete safeUser.passwordHash;
    // Ensure the app owner always has admin rights, even if the DB flag is missing
    const uname = (safeUser.username || '').toLowerCase();
    if (uname === 'admin' || uname === 'anmay' || uname === 'anmaynayak') {
        safeUser.isAdmin = true;
    }
    return safeUser;
}

async function verifyUserPassword(userData, plaintextPassword) {
    const storedPassword = cleanText(userData?.password);
    if (storedPassword === plaintextPassword) {
        return { ok: true, shouldUpgrade: false };
    }

    // Fallback: check if they have a legacy hashed password
    const storedHash = cleanText(userData?.passwordHash);
    if (isSha256Hash(storedHash)) {
        const passwordHash = await hashPassword(plaintextPassword);
        return { ok: storedHash.toLowerCase() === passwordHash, shouldUpgrade: false };
    }

    return { ok: false, shouldUpgrade: false };
}

function initializeLoginPasswordToggle() {
    const passwordInput = document.getElementById('login-pass');
    const toggleButton = passwordInput?.parentElement?.querySelector('button[type="button"]');
    if (!passwordInput || !toggleButton || toggleButton.dataset.passwordToggleBound === 'true') return;

    toggleButton.removeAttribute('onclick');
    toggleButton.dataset.passwordToggleBound = 'true';
    toggleButton.textContent = passwordInput.type === 'password' ? 'Show' : 'Hide';
    toggleButton.style.fontSize = '0.8rem';
    toggleButton.style.fontWeight = '700';
    toggleButton.style.color = 'var(--text-muted)';
    toggleButton.addEventListener('click', () => {
        const showingPassword = passwordInput.type === 'password';
        passwordInput.type = showingPassword ? 'text' : 'password';
        toggleButton.textContent = showingPassword ? 'Hide' : 'Show';
    });
}

function sanitizeStaticUiText() {
    const signInLabel = document.querySelector('#login-screen [data-i18n="login.signIn"]');
    if (signInLabel) signInLabel.textContent = t('login.signIn') || 'Sign In';

    const signInIcon = signInLabel?.nextElementSibling;
    if (signInIcon) {
        signInIcon.textContent = '->';
        signInIcon.setAttribute('aria-hidden', 'true');
    }

    const loginError = document.getElementById('login-error');
    if (loginError && loginError.style.display !== 'block') {
        loginError.textContent = t('login.invalid') || 'Incorrect username or password.';
    }

    const logoutIcon = document.querySelector('#nav-logout .logout-icon-text');
    if (logoutIcon) logoutIcon.remove();

    const profileLanguage = document.getElementById('profile-language');
    if (profileLanguage instanceof HTMLSelectElement) {
        Array.from(profileLanguage.options).forEach(option => {
            if (option.value === 'kn') option.textContent = 'Kannada';
            if (option.value === 'hi') option.textContent = 'Hindi';
        });
    }

    const dashboardPending = document.getElementById('dashboard-pending-payouts');
    if (dashboardPending && /[\u00C3\u00C2\u00E2\u00E0\u00F0]/.test(dashboardPending.textContent || '')) {
        dashboardPending.textContent = '\u20B90';
    }

    ['current-paid-display', 'current-loan-display'].forEach(id => {
        const el = document.getElementById(id);
        if (el && /[\u00C3\u00C2\u00E2\u00E0\u00F0]/.test(el.textContent || '')) {
            el.textContent = '\u20B90';
        }
    });

    ['#workers-search-input', '#payments-search-input'].forEach(selector => {
        const input = document.querySelector(selector);
        const icon = input?.previousElementSibling;
        if (icon) icon.textContent = '\u{1F50D}';
    });

    ['workers-no-results', 'payments-no-results'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;

        const label = el.querySelector('[data-i18n]');
        if (label) {
            el.textContent = '';
            el.append('\u{1F50D} ', label);
        }
    });

    const bankDetailsIcon = document.querySelector('#worker-modal h3 span[aria-hidden="true"]');
    if (bankDetailsIcon) bankDetailsIcon.remove();
}

function normalizeEnglishUiCopies() {
    if (!window.I18N?.en) return;

    Object.assign(window.I18N.en, {
        'login.signIn': 'Sign In',
        'nav.adminPanel': 'Admin Panel',
        'dashboard.clearAllPayments': 'Clear All Payments (Admin Only)',
        'workerModal.dailyWage': 'Daily Wage (Rs.)',
        'workerModal.overtimeCharge': 'Overtime Charge (Rs.)',
        'workerModal.bankDetails': 'Bank Details (for Money Transfer)',
        'paymentModal.payAmount': '+ Pay Amount (Rs.)',
        'paymentModal.giveLoan': '+ Give Loan (Rs.)',
        'paymentModal.fullySettled': 'Mark as Fully Settled (Reset Balance)',
        'breakdown.viewDates': 'View Specific Dates',
        'breakdown.exportLog': 'Export Log',
        'breakdown.amount': 'Amount (Rs.)',
        'admin.title': 'Admin Panel'
    });
}

window.doLogin = async function (event) {
    if (event && event.preventDefault) event.preventDefault();
    const localT = typeof window.t === 'function' ? window.t : (k => k);
    const user = document.getElementById('login-user').value.trim().toLowerCase();
    const pass = document.getElementById('login-pass').value;
    const errEl = document.getElementById('login-error');

    if (!user || !pass) {
        errEl.innerText = localT('login.invalid') || 'Please enter both username and password.';
        errEl.style.display = 'block';
        return;
    }

    try {
        let authUser = null;
        const email = user + '@chandragiri.com';

        if (user === 'demo') {
            const snap = await Promise.race([
                db.collection('users').doc(user).get(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Cloud timeout')), 5000))
            ]);
            const d = snap.exists ? snap.data() : null;
            const passwordCheck = d ? await verifyUserPassword(d, pass) : { ok: false };
            if (snap.exists && passwordCheck.ok) {
                currentUser = sanitizeUserForSession({ ...d, username: user });
                setSession(currentUser);
                const allowedT = getAllowedThemes(currentUser);
                let activeTheme = normalizeTheme(currentUser.theme || localStorage.getItem('appTheme') || DEFAULT_THEME);
                if (!allowedT.includes(activeTheme)) activeTheme = allowedT[0] || DEFAULT_THEME;
                applyTheme(activeTheme);
                setLanguage(currentUser.language || 'en', { rerender: false });
                document.getElementById('login-screen').style.display = 'none';
                document.getElementById('main-container').style.display = 'block';
                applyPermissions(currentUser.permissions || {});
                loadState();
                if (window.recordLoginActivity) window.recordLoginActivity(user);
                return;
            } else {
                errEl.innerText = localT('login.invalid') || 'Incorrect username or password.';
                errEl.style.display = 'block';
                return;
            }
        }

        if (typeof firebase !== 'undefined' && firebase.auth) {
            try {
                const authResult = await firebase.auth().signInWithEmailAndPassword(email, pass);
                authUser = authResult.user;
                // Wait until the fresh Firebase ID token is available before the
                // following Firestore read. Without this, a first login can race
                // the SDK's auth-state propagation and be rejected by the rules.
                await authUser.getIdToken();
            } catch (authErr) {
                console.warn("[Auth] Firebase Auth failed, attempting database fallback login:", authErr);
                
                // Fallback: Verify password hash directly using Firestore (e.g. if Auth provider is disabled or running on file://)
                const snap = await db.collection('users').doc(user).get();
                if (snap.exists) {
                    const d = snap.data();
                    const passwordCheck = await verifyUserPassword(d, pass);
                    if (passwordCheck.ok) {
                        // User verified via local verification! Log them in.
                        currentUser = sanitizeUserForSession({ ...d, username: user });
                        setSession(currentUser);
                        const allowedT = getAllowedThemes(currentUser);
                        let activeTheme = normalizeTheme(currentUser.theme || localStorage.getItem('appTheme') || DEFAULT_THEME);
                        if (!allowedT.includes(activeTheme)) activeTheme = allowedT[0] || DEFAULT_THEME;
                        applyTheme(activeTheme);
                        setLanguage(currentUser.language || 'en', { rerender: false });
                        document.getElementById('login-screen').style.display = 'none';
                        document.getElementById('main-container').style.display = 'block';
                        applyPermissions(currentUser.permissions || {});
                        loadState();
                        if (window.recordLoginActivity) window.recordLoginActivity(user);
                        return;
                    }
                }
                
                // If even the fallback verification fails, throw the original authentication error
                throw authErr;
            }
        }

        const snap = await db.collection('users').doc(user).get();
        const d = snap.exists ? snap.data() : null;

        if (snap.exists) {
            if (d.accessExpiry && Date.now() > d.accessExpiry) {
                errEl.innerText = localT('login.accessExpired') || 'Temporary access has expired.';
                errEl.style.display = 'block';
                if (typeof firebase !== 'undefined' && firebase.auth) {
                    firebase.auth().signOut().catch(err => console.warn(err));
                }
                return;
            }

            currentUser = sanitizeUserForSession({ ...d, username: user });
            setSession(currentUser);

            const allowedT = getAllowedThemes(currentUser);
            let activeTheme = normalizeTheme(currentUser.theme || localStorage.getItem('appTheme') || DEFAULT_THEME);
            if (!allowedT.includes(activeTheme)) activeTheme = allowedT[0] || DEFAULT_THEME;
            applyTheme(activeTheme);

            setLanguage(currentUser.language || 'en', { rerender: false });
            document.getElementById('login-screen').style.display = 'none';
            document.getElementById('main-container').style.display = 'block';
            applyPermissions(currentUser.permissions || {});
            loadState();
            if (window.recordLoginActivity) window.recordLoginActivity(user);
        } else {
            errEl.innerText = localT('login.invalid') || 'Incorrect username or password.';
            errEl.style.display = 'block';
        }
    } catch (e) {
        console.warn("Login failed:", e);
        const errorCode = e?.code || '';
        const errorMessage = String(e?.message || '');
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

        if (errorCode === 'auth/wrong-password' || errorCode === 'auth/invalid-credential' || errorCode === 'auth/user-not-found') {
            errEl.innerText = localT('login.invalid') || 'Incorrect username or password.';
        } else if (errorCode === 'resource-exhausted') {
            errEl.innerText = localT('login.serverQuotaExceeded') || 'Server quota exceeded. Please try again later.';
        } else if (isOffline) {
            errEl.innerText = localT('login.noInternet') || 'No internet connection.';
        } else if (errorCode === 'permission-denied') {
            errEl.innerText = 'Cloud database access is blocked. Check Firestore rules and deployment settings.';
        } else if (errorCode === 'unavailable' || /cloud sync unavailable|firebase/i.test(errorMessage)) {
            errEl.innerText = 'Cloud login is temporarily unavailable. Refresh and try again.';
        } else {
            errEl.innerText = 'Login failed. Please refresh and try again.';
        }

        errEl.style.display = 'block';
    }
};

window.doLogout = function () {
    clearRuntimeTimers();
    currentUser = null;
    clearSession();
    if (typeof firebase !== 'undefined' && firebase.auth) {
        firebase.auth().signOut().catch(err => console.warn(err));
    }
    window.location.reload();
};

function clearRuntimeTimers() {
    clearTimeout(firestoreSyncTimer);
    clearTimeout(renderTimer);
    clearTimeout(_loadingHideTimer);
    if (autoBackupInterval) {
        clearInterval(autoBackupInterval);
        autoBackupInterval = null;
    }
    if (corruptionCheckInterval) {
        clearInterval(corruptionCheckInterval);
        corruptionCheckInterval = null;
    }
    pendingUserDeletes.forEach(entry => {
        clearTimeout(entry.timeoutId);
        clearInterval(entry.intervalId);
    });
    pendingUserDeletes.clear();
}

function applyPermissions(perms) {
    const hide = (id, show) => {
        const el = document.getElementById(id);
        if (el) el.parentElement.style.display = show !== false ? '' : 'none';
    };

    hide('nav-farms', perms.farms);
    hide('nav-workers', perms.workers);
    hide('nav-attendance', perms.attendance);
    hide('nav-payments', perms.payments);

    // NEW: Hide backup features if user doesn't have permission
    const backupPanel = document.getElementById('admin-backup-panel');
    const exportBtn = document.querySelector('[onclick*="exportAttendanceExcel"]');
    const backupBtn = document.querySelector('[onclick*="backupNow"]');
    const sheetsInput = document.getElementById('google-sheets-webhook-url');
    const sheetsSyncBtn = document.getElementById('sync-google-sheets-btn');

    if (backupPanel) backupPanel.style.display = (perms.canManageBackup && currentUser?.isAdmin) ? 'flex' : 'none';
    if (exportBtn) exportBtn.style.display = perms.canManageBackup ? '' : 'none';
    if (backupBtn) backupBtn.style.display = perms.canManageBackup ? '' : 'none';
    if (sheetsInput) sheetsInput.style.display = perms.canManageBackup ? '' : 'none';
    if (sheetsSyncBtn) sheetsSyncBtn.style.display = perms.canManageBackup ? '' : 'none';

    // ADMIN-ONLY: Hide AI Settings button for non-admin users.
    const aiSettingsBtn = document.getElementById('ai-chat-settings-btn');
    if (aiSettingsBtn) aiSettingsBtn.style.display = currentUser?.isAdmin ? '' : 'none';

    syncAdminShortcuts();

    document.querySelectorAll('.edit-gate').forEach(el => el.style.display = perms.canEdit ? '' : 'none');

    // Auto-select first farm if none selected
    const farmSelect = document.getElementById('attendance-farm-select');
    if (farmSelect && !farmSelect.value && state.farms.length > 0) {
        farmSelect.value = state.farms[0].id;
    }

    if (perms.canEdit) {
        window.renderAttendanceView();
    } else {
        window.renderAttendanceSummary();
    }

    activateSection('dashboard');
}

window.activateSection = function (id) {
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.getAttribute('data-target') === id));
    document.querySelectorAll('.view-section').forEach(s => s.classList.toggle('active', s.id === id));
    if (id === 'attendance') {
        if (currentUser?.permissions?.canEdit) renderAttendanceView();
        else renderAttendanceSummary();
    }
    if (id === 'payments') renderPaymentsTable();
    if (id === 'dashboard') renderDashboard();
    if (id === 'farms') renderFarmsList();
    if (id === 'workers') renderWorkersList();
    if (id === 'profile') populateProfileForm();
    window.closeMobileSidebar();
};

function updateBodyScrollState() {
    const shouldLockBody =
        document.body.classList.contains('mobile-nav-open') ||
        !!document.querySelector('.modal-overlay.active');
    document.body.classList.toggle('ui-lock-scroll', shouldLockBody);
}

window.closeMobileSidebar = function () {
    document.body.classList.remove('mobile-nav-open');
    const sidebar = document.querySelector('.sidebar');
    if (sidebar && sidebar.classList.contains('active')) {
        sidebar.classList.remove('active');
    }
    updateBodyScrollState();
};

window.toggleMobileSidebar = function () {
    const willOpen = !document.body.classList.contains('mobile-nav-open');
    document.body.classList.toggle('mobile-nav-open', willOpen);
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) sidebar.classList.toggle('active', willOpen);
    updateBodyScrollState();
};

function applyTheme(theme) {
    const nextTheme = normalizeTheme(theme);
    document.documentElement.setAttribute('data-theme', nextTheme);
    try { localStorage.setItem('appTheme', nextTheme); } catch (_error) {
        console.warn('Unable to persist selected theme.', _error);
    }
    document.querySelectorAll('.theme-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-tb') === nextTheme);
    });
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) {
        const colors = {
            'estate-green': '#286140',
            'forest-sand': '#365C3C',
            'olive-cream': '#596B2F',
            'charcoal-green': '#111815',
            light: '#286140',
            dark: '#050505'
        };
        themeColor.setAttribute('content', colors[nextTheme] || colors[DEFAULT_THEME]);
    }
    const themeSel = document.getElementById('profile-theme');
    if (themeSel && themeSel.value !== nextTheme) themeSel.value = nextTheme;
}

window.setTheme = function (theme) {
    const allowedT = getAllowedThemes(currentUser);
    const normalizedTheme = normalizeTheme(theme);
    const themeToApply = allowedT.includes(normalizedTheme) ? normalizedTheme : (allowedT[0] || DEFAULT_THEME);
    applyTheme(themeToApply);
};

// --- Weather Feature ---
let lastWeatherFetch = 0;
let isFetchingWeather = false;
const WEATHER_CACHE_MS = 2 * 60 * 1000;

window.refreshWeatherWidget = function () {
    console.log('[Weather] Manual refresh button clicked');
    fetchWeather({ force: true, reason: 'manual-refresh' });
};

async function fetchWeather(options = {}) {
    const { force = false, reason = 'dashboard-render' } = options;
    const config = state.weatherConfig;
    console.log('[Weather] fetchWeather called', {
        reason,
        force,
        isFetchingWeather,
        lastWeatherFetch,
        weatherConfig: config
    });

    if (!config?.lat || !config?.lon) {
        console.error('[Weather] Missing weather coordinates', config);
        recordSystemProblem('Weather', 'Weather location coordinates are missing.', { severity: 'warning' });
        lastWeatherFetch = 0;
        renderWeatherOffline(config?.locationName || 'Location not configured', 'Location not configured');
        return null;
    }

    if (isFetchingWeather) {
        console.log('[Weather] Fetch skipped because a request is already in progress');
        return state.lastWeather || null;
    }

    const now = Date.now();
    const cacheAge = now - lastWeatherFetch;
    if (!force && lastWeatherFetch && cacheAge < WEATHER_CACHE_MS) {
        console.log('[Weather] Fetch skipped because cached weather is still fresh', {
            cacheAge,
            cacheMs: WEATHER_CACHE_MS
        });
        return state.lastWeather || null;
    }

    const { lat, lon, locationName } = config;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true&windspeed_unit=kmh`;

    isFetchingWeather = true;
    console.log('[Weather] Fetching weather from Open-Meteo', { url, lat, lon, locationName });

    try {
        const res = await fetch(url, { cache: 'no-store' });
        console.log('[Weather] API response received', {
            ok: res.ok,
            status: res.status,
            statusText: res.statusText
        });

        if (!res.ok) {
            throw new Error(`Weather API HTTP ${res.status} ${res.statusText}`.trim());
        }

        const data = await res.json();
        console.log('[Weather] Parsed weather payload', data);

        const normalizedCurrent = data?.current_weather || (data?.current ? {
            temperature: data.current.temperature_2m,
            weathercode: data.current.weather_code,
            windspeed: data.current.wind_speed_10m,
            time: data.current.time
        } : null);

        if (!normalizedCurrent) {
            throw new Error('Weather response did not include current weather data');
        }

        lastWeatherFetch = Date.now();
        const weatherInfo = getWeatherIconInfo(normalizedCurrent.weathercode);
        state.lastWeather = {
            temperature: normalizedCurrent.temperature,
            weathercode: normalizedCurrent.weathercode,
            windspeed: normalizedCurrent.windspeed,
            time: normalizedCurrent.time,
            condition: t(weatherInfo.d)
        };
        if (typeof saveState === 'function') saveState();

        renderWeatherUI(normalizedCurrent, locationName);
        console.log('[Weather] Weather UI rendered successfully', {
            locationName,
            temperature: normalizedCurrent.temperature,
            weathercode: normalizedCurrent.weathercode,
            windspeed: normalizedCurrent.windspeed
        });
        return state.lastWeather;
    } catch (error) {
        console.error('[Weather] Weather fetch failed', error);
        recordSystemProblem('Weather', error?.message || 'Weather failed to load', { severity: 'warning' });
        lastWeatherFetch = 0;
        renderWeatherOffline(locationName, error?.message || 'Weather failed to load');
        return { error: true, message: error?.message || 'Weather failed to load' };
    } finally {
        isFetchingWeather = false;
        console.log('[Weather] Fetch cycle finished', {
            isFetchingWeather,
            lastWeatherFetch
        });
    }
}

let weatherLiveClockInterval = null;
function startLiveClock() {
    if (weatherLiveClockInterval) {
        clearInterval(weatherLiveClockInterval);
    }
    const updateTime = () => {
        const clockEl = document.getElementById('weather-live-clock');
        if (clockEl) {
            const locale = window.getCurrentLocale?.() || undefined;
            clockEl.textContent = new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        } else {
            clearInterval(weatherLiveClockInterval);
            weatherLiveClockInterval = null;
        }
    };
    weatherLiveClockInterval = setInterval(updateTime, 1000);
}

function getWeatherIconInfo(code) {
    const hour = new Date().getHours();
    const isNight = hour >= 18 || hour < 6;
    if (code === 0) return { i: isNight ? '\u{1F319}' : '\u2600\uFE0F', c: isNight ? 'icon-moon' : 'icon-sun', d: 'weather.clear' };
    if (code <= 3) return { i: isNight ? '\u2601\uFE0F' : '\u26C5', c: 'icon-cloud', d: 'weather.cloudy' };
    if (code >= 51 && code <= 67) return { i: '\u{1F327}\uFE0F', c: 'icon-rain', d: 'weather.rain' };
    if (code >= 80 && code <= 82) return { i: '\u{1F326}\uFE0F', c: 'icon-rain', d: 'weather.showers' };
    if (code >= 95) return { i: '\u26C8\uFE0F', c: 'icon-storm', d: 'weather.storm' };
    return { i: '\u2601\uFE0F', c: 'icon-cloud', d: 'weather.cloudy' };
}

function renderWeatherUI(curr, name) {
    console.log('[Weather] renderWeatherUI called', { current: curr, locationName: name });

    const legacyContainer = document.getElementById('dashboard-weather-container');
    if (!legacyContainer) {
        console.error('[Weather] dashboard-weather-container not found in DOM');
        return;
    }

    const weatherInfo = getWeatherIconInfo(curr.weathercode);
    const locale = window.getCurrentLocale?.() || undefined;
    const currentTime = new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const temperature = Number.isFinite(Number(curr?.temperature)) ? Math.round(Number(curr.temperature)) : '--';
    const windspeed = Number.isFinite(Number(curr?.windspeed)) ? `${Math.round(Number(curr.windspeed))} km/h` : t('common.notAvailable');

    legacyContainer.innerHTML = `
        <div class="weather-card stagger-anim">
            <div class="weather-info-main">
                <div class="weather-icon-container ${weatherInfo.c}">${weatherInfo.i}</div>
                <div class="weather-temp">${temperature}&deg;C</div>
                <div class="weather-meta">
                    <div class="weather-city">${escapeHtml(name)}</div>
                    <div class="weather-desc">${t(weatherInfo.d)}</div>
                </div>
            </div>
            <div class="weather-details-grid">
                <div class="weather-detail-item"><div class="weather-detail-label">${t('common.wind')}</div><div class="weather-detail-val">${windspeed}</div></div>
                <div class="weather-detail-item"><div class="weather-detail-label">${t('common.timeLabel')}</div><div class="weather-detail-val" id="weather-live-clock">${currentTime}</div></div>
                <div class="weather-detail-item">
                    <button
                        type="button"
                        class="btn"
                        onclick="window.refreshWeatherWidget()"
                        style="background: var(--weather-detail-bg); color: var(--on-primary); border: 1px solid var(--weather-detail-border); min-width: 120px;"
                    >${escapeHtml(t('weather.refresh'))}</button>
                </div>
            </div>
        </div>
    `;
    legacyContainer.style.display = 'block';
    console.log('[Weather] Weather markup inserted', {
        exists: !!legacyContainer,
        display: legacyContainer.style.display,
        htmlLength: legacyContainer.innerHTML.length
    });
    startLiveClock();
}

function renderWeatherOffline(name, message) {
    console.warn('[Weather] renderWeatherOffline called', { locationName: name, message });
    const legacyContainer = document.getElementById('dashboard-weather-container');
    if (!legacyContainer) {
        console.error('[Weather] Cannot render offline state because dashboard-weather-container is missing');
        return;
    }

    const locale = window.getCurrentLocale?.() || undefined;
    const currentTime = new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    legacyContainer.innerHTML = `
        <div class="weather-card">
            <div class="weather-info-main">
                <div class="weather-icon-container icon-cloud">☁️</div>
                <div class="weather-meta">
                    <div class="weather-city">${escapeHtml(name)}</div>
                    <div class="weather-desc">${escapeHtml(t('weather.failedToLoad'))}</div>
                    <div class="weather-desc">${escapeHtml(message || t('weather.offline'))}</div>
                </div>
            </div>
            <div class="weather-details-grid">
                <div class="weather-detail-item"><div class="weather-detail-label">${t('common.timeLabel')}</div><div class="weather-detail-val" id="weather-live-clock">${currentTime}</div></div>
                <div class="weather-detail-item">
                    <button
                        type="button"
                        class="btn"
                        onclick="window.refreshWeatherWidget()"
                        style="background: var(--weather-detail-bg); color: var(--on-primary); border: 1px solid var(--weather-detail-border); min-width: 120px;"
                    >${escapeHtml(t('weather.refresh'))}</button>
                </div>
            </div>
        </div>
    `;
    legacyContainer.style.display = 'block';
    console.log('[Weather] Offline weather markup inserted', {
        exists: !!legacyContainer,
        display: legacyContainer.style.display,
        htmlLength: legacyContainer.innerHTML.length
    });
    startLiveClock();
}

window.saveWeatherConfig = function () {
    const lat = parseFloat(document.getElementById('admin-weather-lat').value);
    const lon = parseFloat(document.getElementById('admin-weather-lon').value);
    const name = document.getElementById('admin-weather-location-name').value.trim();
    if (isNaN(lat) || isNaN(lon) || !name) return showToast(t('weather.fillAllFields', true));
    state.weatherConfig = { lat, lon, locationName: name };
    saveState();
    lastWeatherFetch = 0;
    isFetchingWeather = false;
    fetchWeather();
    showToast(t('weather.updated'));
};

// --- Admin Panel ---
window.openAdminPanel = function () {
    if (!currentUser?.isAdmin) return;
    window.closeMobileSidebar();
    window.toggleModal('admin-modal');
    window.refreshUserList();
    window.renderActivityLog();
    if (state.weatherConfig) {
        document.getElementById('admin-weather-lat').value = state.weatherConfig.lat || '';
        document.getElementById('admin-weather-lon').value = state.weatherConfig.lon || '';
        document.getElementById('admin-weather-location-name').value = state.weatherConfig.locationName || '';
    }
};

function refreshAdminUserFormText(usernameOverride) {
    const titleEl = document.getElementById('admin-form-title');
    const submitEl = document.getElementById('admin-user-submit');
    const usernameEl = document.getElementById('new-username');
    const editingUsername = cleanText(usernameOverride || usernameEl?.value || '');
    const isEditing = !!(usernameEl?.readOnly && editingUsername);
    if (titleEl) {
        titleEl.innerText = isEditing
            ? t('admin.editUserTitle', { username: editingUsername })
            : t('admin.addNewUser');
    }
    if (submitEl) submitEl.innerText = isEditing ? t('common.save') : t('admin.addUser');
}

function getPendingUserDeleteSecondsRemaining(username) {
    const entry = pendingUserDeletes.get(username);
    if (!entry) return 0;
    return Math.max(0, Math.ceil((entry.expiresAt - Date.now()) / 1000));
}

function updateUserDeleteToastStackState() {
    const stack = document.getElementById('user-delete-toast-stack');
    if (stack) stack.classList.toggle('active', stack.childElementCount > 0);
}

function findUserDeleteToast(username) {
    const stack = document.getElementById('user-delete-toast-stack');
    if (!stack) return { stack: null, toast: null };
    const toast = Array.from(stack.children).find(node => node.dataset.username === username) || null;
    return { stack, toast };
}

function removeUserDeleteToast(username) {
    const { stack, toast } = findUserDeleteToast(username);
    if (toast) toast.remove();
    if (stack) updateUserDeleteToastStackState();
}

function renderUserDeleteToast(username) {
    const { stack, toast: existingToast } = findUserDeleteToast(username);
    if (!stack) return;

    const seconds = getPendingUserDeleteSecondsRemaining(username);
    if (seconds <= 0) {
        removeUserDeleteToast(username);
        return;
    }

    const toast = existingToast || document.createElement('div');
    toast.className = 'undo-toast';
    toast.dataset.username = username;

    const copy = document.createElement('div');
    copy.className = 'undo-toast-copy';

    const title = document.createElement('div');
    title.className = 'undo-toast-title';
    title.textContent = t('admin.deletedToast', { username });

    const note = document.createElement('div');
    note.className = 'undo-toast-note';
    note.textContent = t('admin.undoAvailable', { seconds });

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'undo-toast-btn';
    undoBtn.textContent = t('common.undo');
    undoBtn.addEventListener('click', () => window.undoPendingUserDelete(username));

    copy.append(title, note);
    toast.replaceChildren(copy, undoBtn);

    if (!existingToast) stack.appendChild(toast);
    updateUserDeleteToastStackState();
}

function clearPendingUserDelete(username, options = {}) {
    const entry = pendingUserDeletes.get(username);
    if (!entry) return;
    clearTimeout(entry.timeoutId);
    clearInterval(entry.intervalId);
    pendingUserDeletes.delete(username);
    removeUserDeleteToast(username);
    if (options.refreshList !== false) window.refreshUserList();
}

async function finalizePendingUserDelete(username) {
    const entry = pendingUserDeletes.get(username);
    if (!entry) return;

    clearTimeout(entry.timeoutId);
    clearInterval(entry.intervalId);
    pendingUserDeletes.delete(username);
    removeUserDeleteToast(username);

    try {
        await db.collection('users').doc(username).delete();
        window.refreshUserList();
        showToast(t('admin.deletedToast', { username }));
    } catch (_error) {
        window.refreshUserList();
        showToast(t('admin.deleteUserError'), true);
    }
}

window.undoPendingUserDelete = function (username) {
    const safeUsername = cleanText(username).toLowerCase();
    if (!pendingUserDeletes.has(safeUsername)) return;
    clearPendingUserDelete(safeUsername);
    showToast(t('common.undo'));
};

window.refreshUserList = async function () {
    const list = document.getElementById('admin-user-list');
    if (!list) return;
    try {
        const snap = await db.collection('users').get();
        // Fix 6: Collect all HTML first, then set innerHTML once (avoids innerHTML += loop corruption)
        const rows = [];
        snap.forEach(doc => {
            const u = doc.data();
            const username = cleanText(u.username || doc.id).toLowerCase();
            const isPendingDelete = pendingUserDeletes.has(username);
            const pendingNote = isPendingDelete
                ? `<div style="color:var(--text-muted); font-size:0.75rem; margin-top:4px;">${escapeHtml(t('admin.undoAvailable', { seconds: getPendingUserDeleteSecondsRemaining(username) }))}</div>`
                : '';
            // FIX 4: Use data-username attribute instead of inline onclick with JSON.stringify to prevent XSS
            const editButton = `
                <button
                    class="btn btn-secondary user-edit-btn"
                    data-username="${escapeHtml(username)}"
                    style="padding:4px 10px; font-size:0.75rem;${isPendingDelete ? ' opacity:0.6; cursor:not-allowed;' : ''}"
                    ${isPendingDelete ? 'disabled' : ''}
                >${escapeHtml(t('common.edit'))}</button>
            `; // FIX 4
            // FIX 4: Use data-username attribute instead of inline onclick with JSON.stringify to prevent XSS
            const deleteButton = isPendingDelete
                ? `<button class="btn user-undo-btn" data-username="${escapeHtml(username)}" style="padding:4px 10px; font-size:0.75rem; border:1px solid var(--primary); color:var(--primary); background:transparent;">${escapeHtml(t('common.undo'))}</button>` // FIX 4
                : `<button class="btn user-delete-btn" data-username="${escapeHtml(username)}" style="padding:4px 10px; font-size:0.75rem; border:1px solid var(--danger); color:var(--danger); background:transparent;">${escapeHtml(t('common.delete'))}</button>`; // FIX 4
            rows.push(`
                <div class="admin-user-card" style="background:var(--surface-solid); padding:16px; border-radius:var(--radius-sm); border:1px solid var(--border); margin-bottom:12px;">
                    <div class="admin-user-header" style="display:flex; justify-content:space-between; align-items:center;">
                        <div>
                            <strong>${escapeHtml(username)}</strong>
                            ${u.isAdmin ? `<span style="color:var(--primary); font-size:0.75rem;">(${t('common.adminTag')})</span>` : ''}
                            ${u.isGuest ? `<span style="color:var(--text-warning); font-size:0.75rem;">(${t('common.guestTag')})</span>` : ''}
                            ${(u.accessExpiry && Date.now() > u.accessExpiry) ? `<span style="color:var(--danger); font-size:0.75rem; font-weight:bold;">(Expired)</span>` : ''}
                            ${pendingNote}
                        </div>
                        <div style="display:flex; gap:8px;">
                            ${editButton}
                            ${deleteButton}
                        </div>
                    </div>
                </div>`);
        });
        list.innerHTML = rows.join('') || `<p class="text-muted">${t('admin.noUsers')}</p>`;
        // FIX 4: Attach event listeners after innerHTML is set, reading username safely from data-username attribute
        list.querySelectorAll('.user-edit-btn').forEach(btn => {
            btn.addEventListener('click', () => window.editUser(btn.dataset.username)); // FIX 4
        });
        list.querySelectorAll('.user-delete-btn').forEach(btn => {
            btn.addEventListener('click', () => window.deleteUser(btn.dataset.username)); // FIX 4
        });
        list.querySelectorAll('.user-undo-btn').forEach(btn => {
            btn.addEventListener('click', () => window.undoPendingUserDelete(btn.dataset.username)); // FIX 4
        });
    } catch (e) { list.innerHTML = `<p class="text-muted">${t('admin.errorLoadingUsers')}</p>`; }
};

window.editUser = async function (user) {
    const safeUser = cleanText(user).toLowerCase();
    if (pendingUserDeletes.has(safeUser)) {
        showToast(t('admin.pendingDeleteWait'), true);
        return;
    }
    try {
        const snap = await db.collection('users').doc(safeUser).get();
        if (!snap.exists) return;
        const u = snap.data();
        document.getElementById('new-username').value = u.username;
        const passwordInput = document.getElementById('new-password');
        if (passwordInput) {
            passwordInput.value = '';
            passwordInput.placeholder = t('admin.newPasswordPlaceholder') || 'New password (leave blank to keep current)';
        }
        document.getElementById('new-is-admin').checked = !!u.isAdmin;
        document.getElementById('new-is-guest').checked = !!u.isGuest;
        document.getElementById('guest-duration-config').style.display = u.isGuest ? 'flex' : 'none';
        document.getElementById('guest-duration-val').value = '5';
        document.getElementById('guest-duration-unit').value = 'hours';
        document.getElementById('guest-global-access').checked = !!u.globalAccess;

        const allowed = getAllowedThemes(u);
        document.getElementById('allow-theme-estate-green').checked = allowed.includes('estate-green');
        document.getElementById('allow-theme-forest-sand').checked = allowed.includes('forest-sand');
        document.getElementById('allow-theme-olive-cream').checked = allowed.includes('olive-cream');
        document.getElementById('allow-theme-charcoal-green').checked = allowed.includes('charcoal-green');
        document.getElementById('allow-theme-light').checked = allowed.includes('light');
        document.getElementById('allow-theme-dark').checked = allowed.includes('dark');

        document.getElementById('new-is-demo').checked = !!u.isDemo;

        const p = u.permissions || {};
        document.getElementById('p-farms').checked = !!p.farms;
        document.getElementById('p-workers').checked = !!p.workers;
        document.getElementById('p-attendance').checked = !!p.attendance;
        document.getElementById('p-payments').checked = !!p.payments;
        document.getElementById('p-edit').checked = !!p.canEdit;
        document.getElementById('p-backup').checked = !!p.canManageBackup; // NEW PERMISSION

        document.getElementById('new-username').readOnly = true;
        refreshAdminUserFormText(safeUser);

        showToast(t('admin.editingUser', { username: safeUser }));
    } catch (e) { showToast(t('admin.failedLoadUserData', true)); }
};

window.clearUserForm = function () {
    document.getElementById('new-username').value = '';
    document.getElementById('new-username').readOnly = false;
    const passwordInput = document.getElementById('new-password');
    if (passwordInput) {
        passwordInput.value = '';
        passwordInput.placeholder = t('admin.passwordPlaceholder') || 'Password';
    }
    document.getElementById('new-is-admin').checked = false;
    document.getElementById('new-is-guest').checked = false;
    document.getElementById('guest-duration-config').style.display = 'none';
    document.getElementById('guest-duration-val').value = '5';
    document.getElementById('guest-duration-unit').value = 'hours';
    document.getElementById('guest-global-access').checked = false;
    document.getElementById('allow-theme-estate-green').checked = true;
    document.getElementById('allow-theme-forest-sand').checked = true;
    document.getElementById('allow-theme-olive-cream').checked = true;
    document.getElementById('allow-theme-charcoal-green').checked = true;
    document.getElementById('allow-theme-light').checked = true;
    document.getElementById('allow-theme-dark').checked = true;
    document.getElementById('new-is-demo').checked = false;

    document.getElementById('p-farms').checked = true;
    document.getElementById('p-workers').checked = true;
    document.getElementById('p-attendance').checked = true;
    document.getElementById('p-payments').checked = true;
    document.getElementById('p-edit').checked = true;
    document.getElementById('p-backup').checked = false; // NEW PERMISSION - default false for security

    refreshAdminUserFormText();
};

window.renderActivityLog = function () {
    const logEl = document.getElementById('admin-activity-log');
    if (!logEl) return;
    logEl.innerHTML = (state.auditLogs || []).map(l => `
        <div style="margin-bottom:8px; padding-bottom:4px; border-bottom:1px solid var(--border);">
            <div style="font-weight:600; color:var(--primary); font-size:0.75rem;">${new Date(l.time).toLocaleString(window.getCurrentLocale?.() || undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} - ${escapeHtml(l.user)}</div>
            <div style="font-size:0.8rem;">${escapeHtml(l.action)}</div>
        </div>
    `).join('') || `<p class="text-muted">${t('admin.noRecentActivity')}</p>`;
};

window.addNewUser = async function () {
    const u = document.getElementById('new-username').value.trim().toLowerCase();
    const p = document.getElementById('new-password').value;
    const isEditingUser = !!document.getElementById('new-username').readOnly;
    if (!u || (!isEditingUser && !p)) return showToast(t('admin.fillBothFields', true));
    const perms = {
        farms: document.getElementById('p-farms').checked,
        workers: document.getElementById('p-workers').checked,
        attendance: document.getElementById('p-attendance').checked,
        payments: document.getElementById('p-payments').checked,
        canEdit: document.getElementById('p-edit').checked,
        canManageBackup: document.getElementById('p-backup').checked // NEW PERMISSION
    };
    const isAdmin = document.getElementById('new-is-admin').checked;
    const isGuest = document.getElementById('new-is-guest').checked;
    const isDemo = document.getElementById('new-is-demo').checked;

    let accessExpiry = null;
    let globalAccess = false;

    const allowedThemes = [];
    if (document.getElementById('allow-theme-estate-green').checked) allowedThemes.push('estate-green');
    if (document.getElementById('allow-theme-forest-sand').checked) allowedThemes.push('forest-sand');
    if (document.getElementById('allow-theme-olive-cream').checked) allowedThemes.push('olive-cream');
    if (document.getElementById('allow-theme-charcoal-green').checked) allowedThemes.push('charcoal-green');
    if (document.getElementById('allow-theme-light').checked) allowedThemes.push('light');
    if (document.getElementById('allow-theme-dark').checked) allowedThemes.push('dark');

    // Enforce max 6 themes (skip for admin)
    if (!isAdmin && allowedThemes.length > 6) {
        return showToast(t('admin.maxThemesError', true) || 'Maximum 6 themes allowed per user.');
    }
    if (allowedThemes.length === 0) allowedThemes.push(DEFAULT_THEME);

    if (isGuest) {
        const val = parseInt(document.getElementById('guest-duration-val').value) || 5;
        const unit = document.getElementById('guest-duration-unit').value;
        const msDuration = val * (unit === 'days' ? GUEST_ACCESS_DAY_MS : GUEST_ACCESS_HOUR_MS);
        accessExpiry = Date.now() + msDuration;
        globalAccess = document.getElementById('guest-global-access').checked;
    }

    try {
        const userPayload = {
            username: u,
            isAdmin,
            isGuest,
            isDemo,
            permissions: perms,
            language: 'en',
            accessExpiry,
            globalAccess,
            allowedThemes
        };
        if (p) {
            userPayload.password = p;
            const deleteField = getFirestoreDeleteFieldValue();
            if (deleteField) userPayload.passwordHash = deleteField;

            // Provision user in Firebase Auth safely
            if (typeof firebase !== 'undefined' && firebase.auth && u !== 'demo') {
                const email = u + '@chandragiri.com';
                const secondaryApp = firebase.initializeApp(firebaseConfig, "AdminApp_" + Date.now());
                try {
                    await secondaryApp.auth().createUserWithEmailAndPassword(email, p);
                    console.log(`[Auth] Created Firebase Auth user for ${u}`);
                } catch (err) {
                    if (err.code === 'auth/email-already-in-use') {
                        console.log(`[Auth] User ${u} already exists in Firebase Auth.`);
                    } else {
                        console.error("[Auth] Error provisioning user in Firebase Auth:", err);
                    }
                } finally {
                    await secondaryApp.delete();
                }
            }
        }

        await db.collection('users').doc(u).set(userPayload, { merge: true });

        showToast(t('admin.userSaved'));
        window.clearUserForm();
        window.refreshUserList();
    } catch (e) {
        showToast(t('admin.addUserError', true));
    }
};
// --- Helpers ---
function roundCurrency(value) {
    return Number(Number(value || 0).toFixed(2)) || 0;
}

function getWorkerLoanBalance(worker) {
    const loan = Number(worker?.loanAmount || 0);
    if (!Number.isFinite(loan)) return 0;
    if (loan < 0) {
        console.warn('Worker loan balance was negative and has been clamped to zero:', worker?.id || worker?.name || 'unknown');
        return 0;
    }
    return roundCurrency(loan);
}

function roundDayValue(value) {
    return Math.round((Number(value || 0) + Number.EPSILON) * 10000) / 10000;
}



function calculateWorkerAttendanceTotals(workerId) {
    const w = state.workers.find(x => x.id === workerId);
    if (!w) return { totalDays: 0, earnedAmount: 0, extraAmount: 0 };

    const dailyWage = Number(w.dailyWage || 0) || 0;
    const overtimeCharge = Number(w.overtimeCharge || 0) || 0;
    let totalDays = 0;
    let earnedAttendance = 0;

    for (const date in state.attendance) {
        for (const fId in state.attendance[date]) {
            const val = state.attendance[date][fId][workerId];
            if (!hasAttendanceWork(val)) continue;
            if (isOvertimeValue(val)) {
                totalDays += 1;
                earnedAttendance += dailyWage + overtimeCharge;
            } else {
                const rawF = parseFloat(normalizeAttendanceValue(val));
                const f = Number.isFinite(rawF) ? Math.round(rawF * 10000) / 10000 : 0;
                totalDays = Math.round((totalDays + f) * 10000) / 10000;
                earnedAttendance += f * dailyWage;
            }
        }
    }

    return {
        totalDays: Number(Number(totalDays).toFixed(2)),
        earnedAmount: Number(earnedAttendance.toFixed(2))
    };
}

function buildWorkerOutstandingLineItems(workerId) {
    const worker = state.workers.find(x => x.id === workerId);
    if (!worker) return [];

    const settlementMeta = getWorkerSettlementMeta(worker);
    const dailyWage = Number(worker.dailyWage || 0) || 0;
    const overtimeCharge = Number(worker.overtimeCharge || 0) || 0;
    const items = [];

    Object.keys(state.attendance || {}).sort().forEach(date => {
        if (isWorkerDateSettled(worker, date, settlementMeta)) return;
        const farmsForDate = state.attendance[date] || {};
        Object.keys(farmsForDate).sort().forEach(farmId => {
            const value = farmsForDate[farmId]?.[workerId];
            if (!hasAttendanceWork(value)) return;

            const normalizedValue = normalizeAttendanceValue(value);
            const days = isOvertimeValue(value) ? 1 : attendanceValueToDays(normalizedValue);
            const amount = isOvertimeValue(value)
                ? (dailyWage + overtimeCharge)
                : (days * dailyWage);
            const farm = state.farms.find(x => x.id === farmId);
            if (currentUser?.isGuest && !currentUser?.globalAccess && farm && farm.createdBy !== currentUser.username) return;

            items.push({
                id: `attendance_${date}_${farmId}_${workerId}`,
                kind: 'attendance',
                date,
                farmId,
                farmName: farm?.name || t('common.deletedFarm', { id: farmId }),
                label: getAttendanceStatusLabel(normalizedValue),
                value: normalizedValue,
                days: roundDayValue(days),
                amount: roundCurrency(amount)
            });
        });
    });

    (worker.overtime || []).forEach((entry, index) => {
        const entryDate = parseImportedDate(entry?.date) || '';
        if (entryDate && isWorkerDateSettled(worker, entryDate, settlementMeta)) return;
        const amount = roundCurrency(entry?.amount);
        if (amount <= 0) return;
        items.push({
            id: cleanText(entry?.id) || `extra_${entryDate || 'undated'}_${index}`,
            kind: 'extra',
            date: entryDate,
            farmId: '',
            farmName: '',
            label: cleanText(entry?.note) || t('breakdown.extraWages'),
            note: cleanText(entry?.note),
            value: '',
            days: 0,
            amount
        });
    });

    return items.sort((a, b) => {
        const safeDateA = a.date || '9999-12-31';
        const safeDateB = b.date || '9999-12-31';
        if (safeDateA !== safeDateB) return safeDateA.localeCompare(safeDateB);
        if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
        if (a.farmId !== b.farmId) return a.farmId.localeCompare(b.farmId);
        return a.id.localeCompare(b.id);
    });
}

function allocateCreditAcrossWorkerItems(items, creditAmount = 0) {
    let remainingCredit = Math.max(0, roundCurrency(creditAmount));
    return items.map(item => {
        const amount = roundCurrency(item.amount);
        const appliedAmount = roundCurrency(Math.min(remainingCredit, amount));
        remainingCredit = roundCurrency(remainingCredit - appliedAmount);
        const remainingAmount = roundCurrency(amount - appliedAmount);
        return {
            ...item,
            appliedAmount,
            remainingAmount,
            remainingDays: roundDayValue(item.days * (remainingAmount / (amount || 1)))
        };
    });
}

function toBreakdownDomKey(value) {
    return String(value || '').replace(/[^a-zA-Z0-9_-]+/g, '_');
}

function calculateWorkerStats(workerId) {
    if (workerStatsCache.has(workerId)) return workerStatsCache.get(workerId);

    const w = state.workers.find(x => x.id === workerId);
    if (!w) {
        return {
            totalDays: 0,
            totalEarned: 0,
            unpaidDays: 0,
            unpaidEarnings: 0,
            initialDebt: 0,
            pendingAmount: 0,
            paidAmount: 0,
            loanAmount: 0,
            farmBreakdown: []
        };
    }

    const paid = Number(w.paidAmount || 0) || 0;
    const loan = Number(w.loanAmount || 0) || 0;
    const initialDebt = Number(w.initialDebt || 0) || 0;

    const lineItems = buildWorkerOutstandingLineItems(workerId);
    const earnedAmount = lineItems.reduce((sum, item) => sum + item.amount, 0);
    const totalDays = lineItems
        .filter(item => item.kind === 'attendance')
        .reduce((sum, item) => sum + item.days, 0);
    const creditApplied = Math.min(paid, earnedAmount);
    const unpaidEarnings = Math.max(0, earnedAmount - creditApplied);
    let unpaidDays = 0;
    if (earnedAmount > 0) {
        unpaidDays = roundDayValue(totalDays * (unpaidEarnings / earnedAmount));
    }

    const pendingAmount = roundCurrency(earnedAmount + initialDebt - paid - loan);
    const ratio = earnedAmount > 0 ? unpaidEarnings / earnedAmount : 0;

    // Simple Farm Breakdown for UI details (rebuilt from outstanding line items only)
    const farmMap = new Map();
    lineItems.forEach(item => {
        if (item.kind !== 'attendance') return;
        const fId = item.farmId;
        const current = farmMap.get(fId) || { farmId: fId, farmName: item.farmName, totalDays: 0, pendingAmount: 0, entries: [] };
        current.totalDays = roundDayValue(current.totalDays + (item.days || 0));
        current.pendingAmount = roundCurrency(current.pendingAmount + (item.amount || 0));
        current.entries.push({ date: item.date, amount: item.amount, days: item.days, label: item.value });
        farmMap.set(fId, current);
    });

    const farmBreakdown = Array.from(farmMap.values()).map(farmSummary => ({
        ...farmSummary,
        displayDays: roundDayValue(farmSummary.totalDays * ratio),
        displayAmount: roundCurrency(farmSummary.pendingAmount * ratio)
    }));

    const result = {
        totalDays: totalDays,
        totalEarned: roundCurrency(earnedAmount),
        unpaidDays,
        unpaidEarnings: roundCurrency(unpaidEarnings),
        initialDebt,
        pendingAmount: pendingAmount,
        paidAmount: paid,
        loanAmount: loan,
        farmBreakdown
    };

    workerStatsCache.set(workerId, result);
    return result;
}

function calculateWorkerOvertimeBreakdown(workerId) {
    const w = state.workers.find(x => x.id === workerId);
    if (!w) {
        return {
            overtimeDays: 0,
            attendanceOvertimeAmount: 0,
            extraWageEntries: 0,
            extraWageAmount: 0,
            totalOvertimeAmount: 0
        };
    }

    const settlementMeta = getWorkerSettlementMeta(w);
    let overtimeDays = 0;
    let attendanceOvertimeAmount = 0;

    for (const date in state.attendance) {
        if (isWorkerDateSettled(w, date, settlementMeta)) continue;

        for (const fId in state.attendance[date]) {
            const val = state.attendance[date][fId][workerId];
            if (!hasAttendanceWork(val) || !isOvertimeValue(val)) continue;
            overtimeDays += 1;
            attendanceOvertimeAmount += (w.overtimeCharge || 0);
        }
    }

    let extraWageEntries = 0;
    let extraWageAmount = 0;
    (w.overtime || []).forEach(entry => {
        const overtimeDate = cleanText(entry?.date);
        if (overtimeDate && isWorkerDateSettled(w, overtimeDate, settlementMeta)) return;
        extraWageEntries += 1;
        extraWageAmount += Number(entry?.amount || 0) || 0;
    });

    return {
        overtimeDays,
        attendanceOvertimeAmount,
        extraWageEntries,
        extraWageAmount,
        totalOvertimeAmount: attendanceOvertimeAmount + extraWageAmount
    };
}

window.deleteUser = async function (u) {
    const username = cleanText(u).toLowerCase();
    if (!username) return;
    if (username === 'admin') return showToast(t('admin.cannotDeleteAdmin', true));
    if (username === currentUser?.username?.toLowerCase()) return showToast('You cannot delete your own account while logged in.', true); // FIX 6
    if (pendingUserDeletes.has(username)) {
        showToast(t('admin.pendingDeleteWait'), true);
        return;
    }
    if (!confirm(t('admin.deleteConfirm', { username }))) return;

    const entry = {
        expiresAt: Date.now() + USER_DELETE_UNDO_MS,
        timeoutId: null,
        intervalId: null
    };

    entry.timeoutId = setTimeout(() => {
        finalizePendingUserDelete(username);
    }, USER_DELETE_UNDO_MS);
    entry.intervalId = setInterval(() => {
        if (!pendingUserDeletes.has(username)) return;
        renderUserDeleteToast(username);
    }, 1000);

    pendingUserDeletes.set(username, entry);
    renderUserDeleteToast(username);
    window.refreshUserList();
};

window.recordLoginActivity = function (u) { logActivity(t('activity.userLoggedIn', { username: u })); };

function escapeHtml(s) { return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function formatCurrency(a) { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(a); }
function formatDateToDDMMYYYY(d) { if (!d) return ''; const p = d.split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : d; }
window.formatDateToDDMMYYYY = formatDateToDDMMYYYY; // Exported for use in buildAttendanceSheetRows
function getTodayLocalISO() { return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0]; }
function normalizeDateRange(start, end) {
    if (!start && !end) return null;
    const safeStart = start || end;
    const safeEnd = end || start || safeStart;
    return safeStart <= safeEnd ? { start: safeStart, end: safeEnd } : { start: safeEnd, end: safeStart };
}
function isDateWithinRange(date, range) { return !range || (date >= range.start && date <= range.end); }
function attendanceValueToDays(value) {
    const normalized = normalizeAttendanceValue(value);
    if (normalized === 'ot') return 1;
    const num = parseFloat(normalized);
    return Number.isFinite(num) ? num : 0;
}

function getWorkerOtherFarmLoad(date, farmId, workerId) {
    if (!isValidISODateKey(date)) return 0;
    const farmsForDate = state.attendance?.[date] || {};
    let total = 0;
    Object.keys(farmsForDate).forEach(otherFarmId => {
        if (otherFarmId === farmId) return;
        total += attendanceValueToDays(farmsForDate[otherFarmId]?.[workerId]);
    });
    return Number(total.toFixed(2));
}

function isAttendanceSelectionAllowed(date, farmId, workerId, value) {
    const normalized = normalizeAttendanceValue(value);
    if (!isValidISODateKey(date) || !normalized) return false;
    if (normalized === '0') return true;
    const currentValue = normalizeAttendanceValue(state.attendance?.[date]?.[farmId]?.[workerId]) || '0';
    if (normalized === currentValue) return true;
    const otherFarmLoad = getWorkerOtherFarmLoad(date, farmId, workerId);
    const remainingCapacity = Math.max(0, MAX_DAILY_WORK_CAPACITY - otherFarmLoad);
    return attendanceValueToDays(normalized) <= (remainingCapacity + 0.0001);
}

function getOtherFarmAttendanceStatus(date, farmId, workerId) {
    const otherFarmLoad = getWorkerOtherFarmLoad(date, farmId, workerId);
    if (otherFarmLoad <= 0) return '';
    if (otherFarmLoad >= MAX_DAILY_WORK_CAPACITY - 0.0001) return t('attendance.maxCapacity');
    const days = window.formatCountValue ? window.formatCountValue(otherFarmLoad) : otherFarmLoad;
    return t('attendance.otherFarmStatus', { days });
}

/**
 * Scans all attendance data and removes cross-farm over-capacity entries.
 * A worker cannot work more than MAX_DAILY_WORK_CAPACITY (1 day) across all farms
 * on the same date. Attendance rows do not store edit timestamps, so conflicts are
 * resolved deterministically: larger day values are kept first, then farm name/id.
 * Returns the number of conflicting entries removed.
 */
function fixCrossFarmDuplicates() {
    const attendance = state.attendance || {};
    let removedCount = 0;

    Object.keys(attendance).forEach(date => {
        if (!isValidISODateKey(date)) return;
        const dayData = attendance[date] || {};
        const farmIds = Object.keys(dayData);
        if (farmIds.length < 2) return; // Only one farm; no conflict possible.

        const entriesByWorker = new Map();
        farmIds.forEach(farmId => {
            const farmWorkers = dayData[farmId] || {};
            Object.keys(farmWorkers).forEach(workerId => {
                const val = normalizeAttendanceValue(farmWorkers[workerId]);
                if (!val || val === '0') return;
                const days = attendanceValueToDays(val);
                if (days <= 0) return;
                const farmName = cleanText(state.farms.find(f => f.id === farmId)?.name || farmId).toLowerCase();
                const workerEntries = entriesByWorker.get(workerId) || [];
                workerEntries.push({ farmId, workerId, days, farmName });
                entriesByWorker.set(workerId, workerEntries);
            });
        });

        entriesByWorker.forEach(workerEntries => {
            if (workerEntries.length < 2) return;
            let total = 0;
            workerEntries
                .sort((a, b) => {
                    if (b.days !== a.days) return b.days - a.days;
                    if (a.farmName !== b.farmName) return a.farmName.localeCompare(b.farmName);
                    return a.farmId.localeCompare(b.farmId);
                })
                .forEach(entry => {
                    if (total + entry.days <= MAX_DAILY_WORK_CAPACITY + 0.0001) {
                        total = roundDayValue(total + entry.days);
                        return;
                    }

                    if (dayData[entry.farmId]?.[entry.workerId] !== undefined) {
                        delete dayData[entry.farmId][entry.workerId];
                        removedCount++;
                    }
                });
        });

        farmIds.forEach(farmId => {
            if (dayData[farmId] && Object.keys(dayData[farmId]).length === 0) delete dayData[farmId];
        });
        if (Object.keys(dayData).length === 0) delete attendance[date];
    });

    if (removedCount > 0) {
        console.warn('[fixCrossFarmDuplicates] Removed ' + removedCount + ' cross-farm duplicate attendance entries.');
        workerStatsCache.clear();
    }
    return removedCount;
}
function mergeDateRanges(periods = []) {
    const normalized = periods
        .map(p => normalizeDateRange(p?.start, p?.end))
        .filter(Boolean)
        .sort((a, b) => a.start.localeCompare(b.start));
    const merged = [];
    normalized.forEach(period => {
        const prev = merged[merged.length - 1];
        if (!prev || period.start > prev.end) merged.push({ ...period });
        else if (period.end > prev.end) prev.end = period.end;
    });
    return merged;
}
function getAttendanceRangeFromControls() {
    const start = document.getElementById('attendance-date')?.value || getTodayLocalISO();
    const endGroup = document.getElementById('end-date-group');
    const isSummaryViewActive = endGroup && endGroup.style.display !== 'none';
    const end = isSummaryViewActive ? (document.getElementById('attendance-date-end')?.value || start) : start;
    return normalizeDateRange(start, end);
}
function getAttendanceEntries(filters = {}) {
    const range = filters.range || null;
    const farmId = filters.farmId || '';
    const rows = [];
    for (const date of Object.keys(state.attendance || {}).sort()) {
        if (!isDateWithinRange(date, range)) continue;
        const farmsForDate = state.attendance[date] || {};
        for (const currentFarmId of Object.keys(farmsForDate)) {
            if (farmId && farmId !== 'all' && currentFarmId !== farmId) continue;
            const workersForFarm = farmsForDate[currentFarmId] || {};
            for (const workerId of Object.keys(workersForFarm)) {
                const value = workersForFarm[workerId];
                if (!hasAttendanceWork(value)) continue;
                const farm = state.farms.find(x => x.id === currentFarmId);
                const worker = state.workers.find(x => x.id === workerId);
                // Skip entries for deleted farms or workers
                if (!farm || !worker) continue;
                // Tenant isolation guest user checks
                if (currentUser?.isGuest) {
                    if (worker && worker.createdBy !== currentUser.username) continue;
                    if (!currentUser.globalAccess && farm && farm.createdBy !== currentUser.username) continue;
                }
                rows.push({
                    date,
                    farmId: currentFarmId,
                    farmName: farm?.name || t('common.deletedFarm', { id: currentFarmId }),
                    workerId,
                    workerName: worker?.name || t('common.deletedWorker', { id: workerId }),
                    value,
                    present: t('common.yes'),
                    workType: isOvertimeValue(value)
                        ? t('attendance.overtime')
                        : normalizeAttendanceValue(value) === '0.5'
                            ? t('attendance.halfDay')
                            : normalizeAttendanceValue(value) === '1'
                                ? t('attendance.fullDay')
                                : (window.formatLocalizedDayCount ? window.formatLocalizedDayCount(value) : String(value))
                });
            }
        }
    }
    return rows;
}

window.repairAttendanceData = function () {
    state = sanitizeStateForPersistence(state);
    saveState();
    renderAll();
    const summary = {
        workers: state.workers.length,
        farms: state.farms.length,
        attendanceDates: Object.keys(state.attendance || {}).length,
        attendanceRows: getAttendanceEntries().length
    };

    showToast(t('recovery.attendanceRepaired', { rows: summary.attendanceRows }));
    return summary;
};

window.checkCloudAttendance = async function () {
    try {
        const snap = await db.collection("appData").doc("masterState").get();
        const data = snap.data() || {};
        const attendance = data.attendance || {};
        let rows = 0;
        Object.keys(attendance).forEach(date => {
            const farms = attendance[date] || {};
            Object.keys(farms).forEach(farmId => {
                const workers = farms[farmId] || {};
                rows += Object.keys(workers).length;
            });
        });
        const summary = {
            appVersion: APP_VERSION,
            workers: Array.isArray(data.workers) ? data.workers.length : 0,
            farms: Array.isArray(data.farms) ? data.farms.length : 0,
            attendanceDates: Object.keys(attendance).length,
            attendanceRows: rows
        };

        return summary;
    } catch (error) {
        console.error(error);
        showToast(t('recovery.cloudCheckFailed', { message: error?.message || error }, true));
        return null;
    }
};

window.forceRecoverAttendance = async function () {
    try {
        const ref = db.collection("appData").doc("masterState");
        const snap = await ref.get();
        if (!snap.exists) {
            showToast(t('recovery.cloudCheckFailed', { message: 'No data found in cloud' }), true);
            return null;
        }
        const cloud = snap.data() || {};

        // Cloud is the ONLY source of truth — never fall back to localStorage
        const cloudAttendance = (cloud.attendance && typeof cloud.attendance === 'object') ? cloud.attendance : {};
        if (!Object.keys(cloudAttendance).length) {
            showToast(t('recovery.cloudCheckFailed', { message: 'No attendance found in cloud' }), true);
            return null;
        }

        const workers = Array.isArray(cloud.workers) ? cloud.workers : state.workers;
        const farms = Array.isArray(cloud.farms) ? cloud.farms : state.farms;

        state = sanitizeStateForPersistence({ ...state, farms, workers, attendance: cloudAttendance });
        renderAll();

        const summary = {
            source: 'cloud',
            workers: state.workers.length,
            farms: state.farms.length,
            attendanceDates: Object.keys(state.attendance || {}).length,
            attendanceRows: getAttendanceEntries().length
        };

        showToast(t('recovery.completeRows', { rows: summary.attendanceRows }));
        return summary;
    } catch (error) {
        console.error(error);
        showToast(t('recovery.failed', { message: error?.message || error }, true));
        return null;
    }
};

// === ENHANCED EXPORT SYSTEM ===
function safeSpreadsheetValue(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string' && /^[=+\-@]/.test(value.trimStart())) return `'${value}`;
    return value;
}

function getReportMonthKeys(entries = []) {
    return Array.from(new Set(entries.filter(entry => isValidISODateKey(entry?.date)).map(entry => entry.date.slice(0, 7)))).sort();
}

function getExcelColumnName(index) {
    let value = index + 1;
    let result = '';
    while (value > 0) {
        const remainder = (value - 1) % 26;
        result = String.fromCharCode(65 + remainder) + result;
        value = Math.floor((value - 1) / 26);
    }
    return result;
}

function getMasterSheetRows(farms = [], workers = []) {
    return {
        farms: Object.fromEntries(farms.map((farm, index) => [farm.id, index + 2])),
        workers: Object.fromEntries(workers.map((worker, index) => [worker.id, index + 2]))
    };
}

function buildAttendanceCalendarReport(farms = [], workers = [], attendanceEntries = [], reportRange = null, masterRows = {}) {
    const values = [], monthRows = [], formulas = [], farmRows = [], rowIndex = {};
    const months = getReportMonthKeys(attendanceEntries);
    if (!months.length) return { values: [['Attendance Report - No attendance records']], monthRows, formulas, farmRows, rowIndex };

    months.forEach(monthKey => {
        const [year, month] = monthKey.split('-').map(Number);
        const displayDays = Array.from({ length: new Date(year, month, 0).getDate() }, (_, i) => i + 1)
            .filter(day => isDateWithinRange(`${monthKey}-${String(day).padStart(2, '0')}`, reportRange));
        if (!displayDays.length) return;
        const titleRow = values.length + 1;
        const monthInfo = { row: titleRow, year, month, displayDays, endRow: titleRow };
        monthRows.push(monthInfo);
        values.push([safeSpreadsheetValue(getMonthLabel(monthKey))]);
        values.push(['Worker Name', ...displayDays.map(day => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(year, month - 1, day)).getUTCDay()]), 'Total Days']);
        values.push(['', ...displayDays, '']);

        farms.forEach(farm => {
            const farmRowNumber = values.length + 1;
            farmRows.push(farmRowNumber);
            values.push([safeSpreadsheetValue(farm?.name || '')]);
            const masterFarmRow = masterRows.farms?.[farm.id];
            if (masterFarmRow) formulas.push({ row: farmRowNumber - 1, col: 0, formula: `='Farms'!$B$${masterFarmRow}`, value: safeSpreadsheetValue(farm?.name || ''), type: 's' });
            workers.forEach(worker => {
                const rowNumber = values.length + 1;
                const farmEntries = attendanceEntries.filter(entry => entry.date.startsWith(monthKey) && entry.farmId === farm.id && entry.workerId === worker.id);
                const row = [safeSpreadsheetValue(worker?.name || '')];
                let totalDays = 0, overtimeCount = 0;
                displayDays.forEach(day => {
                    const entries = farmEntries.filter(entry => entry.date === `${monthKey}-${String(day).padStart(2, '0')}`);
                    const dayTotal = entries.reduce((sum, entry) => sum + attendanceValueToDays(entry.value), 0);
                    totalDays += dayTotal;
                    overtimeCount += entries.filter(entry => isOvertimeValue(entry.value)).length;
                    row.push(entries.some(entry => isOvertimeValue(entry.value)) ? 'OT' : (dayTotal || ''));
                });
                row.push('');
                values.push(row);
                const dayStart = 1, dayEnd = displayDays.length, totalColumn = displayDays.length + 1;
                const masterWorkerRow = masterRows.workers?.[worker.id];
                if (masterWorkerRow) formulas.push({ row: rowNumber - 1, col: 0, formula: `='Workers'!$B$${masterWorkerRow}`, value: safeSpreadsheetValue(worker?.name || ''), type: 's' });
                formulas.push({ row: rowNumber - 1, col: totalColumn, formula: `=SUM(${getExcelColumnName(dayStart)}${rowNumber}:${getExcelColumnName(dayEnd)}${rowNumber})+COUNTIF(${getExcelColumnName(dayStart)}${rowNumber}:${getExcelColumnName(dayEnd)}${rowNumber},"OT")`, value: roundDayValue(totalDays) });
                rowIndex[`${monthKey}|${farm.id}|${worker.id}`] = { row: rowNumber, dayStart, dayEnd, totalColumn, totalDays: roundDayValue(totalDays), overtimeCount };
            });
        });
        values.push([]);
        monthInfo.endRow = values.length;
    });
    return { values, monthRows, formulas, farmRows, rowIndex };
}

function buildPaymentLedgerReport(farms = [], workers = [], attendanceEntries = [], attendanceReport = null, masterRows = {}) {
    const values = [], monthRows = [], formulas = [], merges = [];
    const months = getReportMonthKeys(attendanceEntries);
    if (!months.length) return { values: [['Payment Report - No attendance records']], monthRows, formulas, merges };
    months.forEach(monthKey => {
        const titleRow = values.length + 1;
        monthRows.push(titleRow);
        values.push([safeSpreadsheetValue(getMonthLabel(monthKey))]);
        // Farm names appear only in this upper, merged section row.
        const groupRow = ['', '', '', ''];
        farms.forEach(farm => groupRow.push(safeSpreadsheetValue(farm?.name || ''), ''));
        groupRow.push('Total', '');
        values.push(groupRow);
        farms.forEach((farm, index) => {
            const masterFarmRow = masterRows.farms?.[farm.id];
            if (masterFarmRow) formulas.push({ row: titleRow, col: 4 + index * 2, formula: `='Farms'!$B$${masterFarmRow}`, value: safeSpreadsheetValue(farm?.name || ''), type: 's' });
        });
        values.push(['Month', 'Name', 'Wages', 'OT Charge', ...farms.flatMap(() => ['W. Days', 'Amount']), 'W. Days', 'Amount']);
        const paymentStartRow = values.length + 1;
        const monthlyTotals = Array(4 + farms.length * 2 + 2).fill(0);
        workers.forEach(worker => {
            const rowNumber = values.length + 1;
            const row = [monthKey, safeSpreadsheetValue(worker?.name || ''), Number(worker?.dailyWage || 0) || 0, Number(worker?.overtimeCharge || 0) || 0];
            const masterWorkerRow = masterRows.workers?.[worker.id];
            if (masterWorkerRow) {
                formulas.push({ row: rowNumber - 1, col: 1, formula: `='Workers'!$B$${masterWorkerRow}`, value: safeSpreadsheetValue(worker?.name || ''), type: 's' });
                formulas.push({ row: rowNumber - 1, col: 2, formula: `='Workers'!$D$${masterWorkerRow}`, value: Number(worker?.dailyWage || 0) || 0 });
                formulas.push({ row: rowNumber - 1, col: 3, formula: `='Workers'!$E$${masterWorkerRow}`, value: Number(worker?.overtimeCharge || 0) || 0 });
            }
            const dayCells = [], amountCells = [];
            farms.forEach(farm => {
                const source = attendanceReport?.rowIndex?.[`${monthKey}|${farm.id}|${worker.id}`];
                const dayColumn = row.length, amountColumn = dayColumn + 1;
                row.push('', '');
                if (source) {
                    const daysRange = `'Attendance'!${getExcelColumnName(source.dayStart)}${source.row}:${getExcelColumnName(source.dayEnd)}${source.row}`;
                    const amount = roundCurrency(source.totalDays * (Number(worker?.dailyWage || 0) || 0) + source.overtimeCount * (Number(worker?.overtimeCharge || 0) || 0));
                    formulas.push({ row: rowNumber - 1, col: dayColumn, formula: `='Attendance'!${getExcelColumnName(source.totalColumn)}${source.row}`, value: source.totalDays });
                    formulas.push({ row: rowNumber - 1, col: amountColumn, formula: `=${getExcelColumnName(dayColumn)}${rowNumber}*$C${rowNumber}+COUNTIF(${daysRange},"OT")*$D${rowNumber}`, value: amount });
                    monthlyTotals[dayColumn] += source.totalDays;
                    monthlyTotals[amountColumn] += amount;
                }
                dayCells.push(`${getExcelColumnName(dayColumn)}${rowNumber}`);
                amountCells.push(`${getExcelColumnName(amountColumn)}${rowNumber}`);
            });
            const totalDaysColumn = row.length, totalAmountColumn = row.length + 1;
            const days = roundDayValue(farms.reduce((sum, farm) => sum + Number(attendanceReport?.rowIndex?.[`${monthKey}|${farm.id}|${worker.id}`]?.totalDays || 0), 0));
            const amount = roundCurrency(farms.reduce((sum, farm) => {
                const source = attendanceReport?.rowIndex?.[`${monthKey}|${farm.id}|${worker.id}`];
                return sum + Number(source?.totalDays || 0) * (Number(worker?.dailyWage || 0) || 0) + Number(source?.overtimeCount || 0) * (Number(worker?.overtimeCharge || 0) || 0);
            }, 0));
            row.push('', '');
            formulas.push({ row: rowNumber - 1, col: totalDaysColumn, formula: `=SUM(${dayCells.join(',')})`, value: days });
            formulas.push({ row: rowNumber - 1, col: totalAmountColumn, formula: `=SUM(${amountCells.join(',')})`, value: amount });
            monthlyTotals[totalDaysColumn] += days;
            monthlyTotals[totalAmountColumn] += amount;
            values.push(row);
        });
        const totalRow = values.length + 1, totalColumns = monthlyTotals.length;
        values.push(['Total', ...Array(totalColumns - 1).fill('')]);
        for (let col = 4; col < totalColumns; col++) formulas.push({ row: totalRow - 1, col, formula: `=SUM(${getExcelColumnName(col)}${paymentStartRow}:${getExcelColumnName(col)}${totalRow - 1})`, value: roundCurrency(monthlyTotals[col]) });
        farms.forEach((_, index) => merges.push({ row: titleRow + 1, startCol: 4 + index * 2, endCol: 5 + index * 2 }));
        merges.push({ row: titleRow + 1, startCol: 4 + farms.length * 2, endCol: 5 + farms.length * 2 });
        values.push([]);
    });
    return { values, monthRows, formulas, merges };
}

function buildSheet(data) {
    return XLSX.utils.json_to_sheet(Array.isArray(data) ? data.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, safeSpreadsheetValue(value)]))) : []);
}

function buildReportSheet(layout, type) {
    const ws = XLSX.utils.aoa_to_sheet(layout.values.map(row => row.map(safeSpreadsheetValue)));
    const width = type === 'attendance' ? 33 : Math.max(6, ...layout.values.map(row => row.length));
    ws['!cols'] = type === 'attendance' ? [{ wch: 20 }, ...Array.from({ length: 31 }, () => ({ wch: 5 })), { wch: 12 }] : [{ wch: 12 }, { wch: 20 }, { wch: 11 }, { wch: 11 }, ...Array.from({ length: width - 4 }, () => ({ wch: 12 }))];
    ws['!merges'] = (layout.monthRows || []).map(item => ({ s: { r: (typeof item === 'number' ? item : item.row) - 1, c: 0 }, e: { r: (typeof item === 'number' ? item : item.row) - 1, c: width - 1 } })).concat((layout.merges || []).map(item => ({ s: { r: item.row - 1, c: item.startCol }, e: { r: item.row - 1, c: item.endCol } })));
    (layout.formulas || []).forEach(item => {
        const address = XLSX.utils.encode_cell({ r: item.row, c: item.col });
        ws[address] = {
            t: item.type || 'n',
            f: String(item.formula).replace(/^=/, ''),
            v: item.type === 's' ? String(item.value || '') : (Number(item.value) || 0)
        };
    });
    const setStyle = (row, col, style) => {
        const address = XLSX.utils.encode_cell({ r: row, c: col });
        ws[address] = { ...(ws[address] || { t: 'z' }), s: style };
    };
    const titleStyle = { fill: { fgColor: { rgb: '2F5D3A' } }, font: { bold: true, color: { rgb: 'FFFFFF' } }, alignment: { horizontal: 'center' } };
    const headerStyle = { fill: { fgColor: { rgb: 'FFF200' } }, font: { bold: true }, alignment: { horizontal: 'center' } };
    (layout.monthRows || []).forEach(item => {
        const month = typeof item === 'number' ? { row: item } : item;
        const titleRow = month.row - 1;
        for (let col = 0; col < width; col++) setStyle(titleRow, col, titleStyle);
        if (type === 'attendance') {
            for (let col = 0; col < width; col++) setStyle(titleRow + 1, col, headerStyle);
            (month.displayDays || []).forEach((day, index) => {
                if (new Date(Date.UTC(month.year, month.month - 1, day)).getUTCDay() === 0) {
                    for (let row = titleRow + 1; row < month.endRow - 1; row++) setStyle(row, index + 1, { fill: { fgColor: { rgb: 'FF0000' } } });
                }
            });
        } else {
            for (let col = 0; col < width; col++) { setStyle(titleRow + 1, col, headerStyle); setStyle(titleRow + 2, col, headerStyle); }
            for (let col = 4; col < width - 2; col += 2) setStyle(titleRow + 1, col, { fill: { fgColor: { rgb: 'FFF200' } }, font: { bold: true, color: { rgb: 'FF0000' } }, alignment: { horizontal: 'center' } });
        }
    });
    (layout.farmRows || []).forEach(row => {
        for (let col = 0; col < width; col++) setStyle(row - 1, col, { fill: { fgColor: { rgb: 'FFF200' } }, font: { bold: true, color: { rgb: '000000' } } });
    });
    return ws;
}

function exportWorkbook({ fileName, farmsData = state.farms, workersData = state.workers, attendanceEntries = [], reportRange = null, isDateExport = false }) {
    if (typeof XLSX === 'undefined') {
        showToast(t('recovery.excelLibraryMissing', true));
        return false;
    }
    const wb = XLSX.utils.book_new();

    const formattedFarms = farmsData.map(f => ({
        'Farm ID': f.id,
        'Farm Name': f.name,
        'Location': f.location || 'N/A',
        'Capacity': f.capacity || 'N/A'
    }));

    const formattedWorkers = workersData.map(w => ({
        'Worker ID': w.id,
        'Worker Name': w.name,
        'Role': w.role || '',
        'Daily Wage': w.dailyWage || 0,
        'Overtime Charge': w.overtimeCharge || 0,
        'Phone': w.phone || 'N/A',
        'Bank Name': w.bankName || 'N/A',
        'Account No': w.accountNum || 'N/A',
        'IFSC': w.ifsc || 'N/A'
    }));

    const masterRows = getMasterSheetRows(farmsData, workersData);
    const attendanceReport = buildAttendanceCalendarReport(farmsData, workersData, attendanceEntries, reportRange, masterRows);
    const paymentReport = buildPaymentLedgerReport(farmsData, workersData, attendanceEntries, attendanceReport, masterRows);
    XLSX.utils.book_append_sheet(wb, buildReportSheet(attendanceReport, 'attendance'), "Attendance");
    XLSX.utils.book_append_sheet(wb, buildReportSheet(paymentReport, 'payment'), "Payment");
    XLSX.utils.book_append_sheet(wb, buildSheet(formattedFarms), "Farms");
    XLSX.utils.book_append_sheet(wb, buildSheet(formattedWorkers), "Workers");
    wb.Workbook = wb.Workbook || {};
    wb.Workbook.CalcPr = { calcMode: 'auto', fullCalcOnLoad: true, forceFullCalc: true };
    XLSX.writeFile(wb, fileName);
    return true;
}

function getCurrentMonthKey(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function getMonthLabel(monthKey) {
    if (!monthKey) return '';
    const [year, month] = String(monthKey).split('-').map(Number);
    if (!year || !month) return monthKey;
    return new Date(year, month - 1, 1).toLocaleString(window.getCurrentLocale?.() || undefined, { month: 'long', year: 'numeric' });
}

function getFormattedBackupName() {
    const now = new Date();
    const monthName = now.toLocaleString('en-US', { month: 'long' });
    const year = now.getFullYear();
    return `Chandragiri_Backup_${monthName}_${year}`;
}

function getLatestRecordedDateForWorker(workerId) {
    let latest = '';
    for (const date of Object.keys(state.attendance || {})) {
        const farmsForDate = state.attendance[date] || {};
        for (const farmId of Object.keys(farmsForDate)) {
            const value = farmsForDate[farmId]?.[workerId];
            if (hasAttendanceWork(value) && (!latest || date > latest)) latest = date;
        }
    }
    const worker = state.workers.find(x => x.id === workerId);
    (worker?.overtime || []).forEach(entry => {
        const overtimeDate = parseImportedDate(entry?.date);
        if (overtimeDate && (!latest || overtimeDate > latest)) latest = overtimeDate;
    });
    return latest || getTodayLocalISO();
}

function populateProfileForm() {
    if (!currentUser) return;
    const fields = {
        'profile-name': currentUser.fullName || '',
        'profile-phone': currentUser.phone || '',
        'profile-bank-name': currentUser.bankName || '',
        'profile-acc-no': currentUser.accountNum || '',
        'profile-ifsc': currentUser.ifsc || ''
    };
    Object.keys(fields).forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = fields[id];
    });
    const language = document.getElementById('profile-language');
    if (language) language.value = window.getCurrentLanguage?.() || currentUser.language || 'en';

    const themeSel = document.getElementById('profile-theme');
    if (themeSel) {
        renderThemeSelectOptions(themeSel, currentUser);
    }
}

// === BACKUP REMINDER SYSTEM ===
function updateBackupReminderStatus() {
    const status = document.getElementById('admin-backup-status');
    const backupBtn = document.querySelector('#admin-backup-panel .btn-primary');
    if (!status || !currentUser?.isAdmin) return;

    const currentMonthKey = getCurrentMonthKey();
    const backupMeta = state.backupMeta || {};
    const now = new Date();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const currentDay = now.getDate();

    // Calculate how urgent the reminder should be
    const urgencyLevel = Math.min(100, Math.round((currentDay / daysInMonth) * 100));

    if (backupMeta.monthKey === currentMonthKey && backupMeta.lastBackupAt) {
        // Current month is backed up
        const savedAt = new Date(backupMeta.lastBackupAt).toLocaleString(window.getCurrentLocale?.() || undefined, {
            dateStyle: 'medium',
            timeStyle: 'short'
        });
        status.innerHTML = '<strong>' + t('backup.completeTitle') + '</strong><br>' + t('dashboard.lastBackup') + ' ' + savedAt;
        status.style.color = 'var(--text-success)';
        if (backupBtn) {
            backupBtn.innerHTML = t('backup.doneButton');
            backupBtn.style.background = 'var(--neutral)';
            backupBtn.style.cursor = 'not-allowed';
            backupBtn.onclick = null;
        }
    } else if (backupMeta.lastBackupAt) {
        // Has previous backups but not current month
        const savedAt = new Date(backupMeta.lastBackupAt).toLocaleString(window.getCurrentLocale?.() || undefined, {
            dateStyle: 'medium',
            timeStyle: 'short'
        });
        const monthName = getMonthLabel(currentMonthKey);

        let urgencyMessage = '';
        if (urgencyLevel > 80) {
            urgencyMessage = '<strong>' + t('backup.urgentTitle') + '</strong>';
            status.style.color = 'var(--danger)';
        } else if (urgencyLevel > 50) {
            urgencyMessage = '<strong>' + t('backup.reminderTitle') + '</strong>';
            status.style.color = 'var(--text-warning)';
        } else {
            urgencyMessage = '<strong>' + t('backup.friendlyTitle') + '</strong>';
            status.style.color = 'var(--primary)';
        }

        status.innerHTML = urgencyMessage + '<br>' + t('backup.pendingStatus', { month: monthName, percent: urgencyLevel }) + '<br>' + t('backup.lastBackupAt', { savedAt });

        if (backupBtn) {
            backupBtn.innerHTML = urgencyLevel > 80 ? t('backup.buttonNow') : t('backup.buttonMonth', { month: monthName });
            backupBtn.style.background = urgencyLevel > 80 ?
                'var(--danger)' :
                'var(--primary)';
        }
    } else {
        // No backups at all
        status.innerHTML = '<strong>' + t('backup.firstNeededTitle') + '</strong><br>' + t('backup.firstNeededBody');
        status.style.color = 'var(--danger)';

        if (backupBtn) {
            backupBtn.innerHTML = t('backup.createFirstButton');
            backupBtn.style.background = 'var(--danger)';
        }
    }

    // Add auto-reminder for late month
    if (urgencyLevel > 85 && backupMeta.monthKey !== currentMonthKey) {
        showAutoBackupReminder(urgencyLevel);
    }
}

function showAutoBackupReminder(urgencyLevel) {
    // Don't spam reminders - show only once per day
    const lastReminder = localStorage.getItem('lastBackupReminder');
    const today = new Date().toDateString();

    if (lastReminder !== today) {
        const messages = {
            95: t('backup.auto95'),
            90: t('backup.auto90'),
            85: t('backup.auto85')
        };

        const message = messages[Math.floor(urgencyLevel / 5) * 5] || t('backup.autoDefault');
        showToast(message, urgencyLevel > 85);

        localStorage.setItem('lastBackupReminder', today);
    }
}

function refreshAdminPanels() {
    const isAdmin = !!currentUser?.isAdmin;
    const backupPanel = document.getElementById('admin-backup-panel');
    if (backupPanel) backupPanel.style.display = isAdmin ? 'flex' : 'none';
    const clearPaymentsPanel = document.getElementById('admin-clear-payments');
    if (clearPaymentsPanel) clearPaymentsPanel.style.display = isAdmin ? 'block' : 'none';
    const clearAttendanceButton = document.getElementById('admin-clear-attendance-btn');
    if (clearAttendanceButton) clearAttendanceButton.style.display = isAdmin ? '' : 'none';
    const restoreAttendanceButton = document.getElementById('admin-restore-attendance-btn');
    if (restoreAttendanceButton) restoreAttendanceButton.style.display = isAdmin ? '' : 'none';
    const sheetsUrlInput = document.getElementById('google-sheets-webhook-url');
    if (sheetsUrlInput) {
        if (!isAdmin) sheetsUrlInput.value = '';
        else {
            const savedWebhook = getGoogleSheetsConfig().webhookUrl;
            if (!sheetsUrlInput.matches(':focus') && sheetsUrlInput.value !== savedWebhook) {
                sheetsUrlInput.value = savedWebhook;
            }
        }
    }
    // ADMIN-ONLY: Enforce AI settings button visibility on every render cycle.
    const aiSettingsBtn = document.getElementById('ai-chat-settings-btn');
    if (aiSettingsBtn) aiSettingsBtn.style.display = isAdmin ? '' : 'none';

    updateGoogleSheetsSyncStatus();
    updateBackupReminderStatus();
}
// === END BACKUP REMINDER SYSTEM ===

function logActivity(m) {
    if (!currentUser) return;
    const entry = { time: Date.now(), user: currentUser.username, action: m };
    if (!state.auditLogs) state.auditLogs = [];
    state.auditLogs.unshift(entry);
    state.auditLogs = state.auditLogs.slice(0, 50);
    saveState();
}

// --- UI Rendering ---
function renderDashboard() {
    const visibleFarms = window.getVisibleFarms();
    const visibleWorkers = window.getVisibleWorkers();

    setText('dashboard-farms-count', visibleFarms.length);
    setText('dashboard-workers-count', visibleWorkers.length);
    const total = calculateVisiblePendingPayoutTotal();
    setText('dashboard-pending-payouts', formatCurrency(total));
    refreshAdminPanels();
    fetchWeather();
}

function setText(id, txt) { const el = document.getElementById(id); if (el) el.innerText = txt; }

function getAttendanceStatusLabel(value) {
    const normalized = normalizeAttendanceValue(value);
    if (normalized === '1') return t('attendance.fullDay');
    if (normalized === '0.5') return t('attendance.halfDay');
    if (normalized === 'ot') return t('attendance.overtime');
    return t('attendance.absent');
}

window.getVisibleFarms = function () {
    if (currentUser?.isGuest && !currentUser?.globalAccess) {
        return state.farms.filter(f => f.createdBy === currentUser.username);
    }
    return state.farms;
};

function renderFarmsList() {
    const list = document.getElementById('farms-list'); if (!list) return;
    const visibleFarms = window.getVisibleFarms();

    if (!visibleFarms.length) {
        list.innerHTML = `<div class="empty-state">No farms yet. Click "${escapeHtml(t('farms.add'))}" to get started.</div>`;
        return;
    }

    list.innerHTML = visibleFarms.map((f, i) => {
        const farmName = cleanText(f?.name) || t('common.farmLabel', { id: f?.id || i + 1 });
        const location = cleanText(f?.location) || t('common.noLocation');

        return `
            <div class="card stagger-anim" style="animation-delay: ${i * 0.05}s">
                <div class="flex-between" style="align-items: flex-start; gap: 12px;">
                    <div style="min-width: 0;">
                        <h3>${escapeHtml(farmName)}</h3>
                        <p class="card-subtitle">${t('farms.location')}: ${escapeHtml(location)}</p>
                    </div>
                    <button class="btn btn-secondary edit-gate farm-edit-btn" data-farm-id="${escapeHtml(f.id)}">${t('common.edit')}</button>
                </div>
                <div style="margin-top: 12px;">
                    <span class="status-badge status-active">${t('common.active')}</span>
                </div>
            </div>
        `;
    }).join('');

    list.querySelectorAll('.farm-edit-btn').forEach(btn => {
        btn.addEventListener('click', () => window.openFarmModal(btn.dataset.farmId));
    });
}

window.getVisibleWorkers = function () {
    if (currentUser?.isGuest && !currentUser?.globalAccess) {
        return state.workers.filter(w => w.createdBy === currentUser.username);
    }
    return state.workers;
};

function calculateVisiblePendingPayoutTotal() {
    return roundCurrency(window.getVisibleWorkers().reduce((sum, worker) => {
        const pendingAmount = Number(calculateWorkerStats(worker.id)?.pendingAmount || 0);
        return sum + pendingAmount;
    }, 0));
}

function renderWorkersList() {
    const list = document.getElementById('workers-list'); if (!list) return;
    list.innerHTML = window.getVisibleWorkers().map((w, i) => `
        <div class="card worker-card stagger-anim" style="animation-delay: ${i * 0.05}s">
            <div class="worker-avatar">${escapeHtml((w.name || '?').charAt(0).toUpperCase())}</div>
            <div class="worker-info">
                <h3 style="color: var(--text-strong);">${escapeHtml(w.name)}</h3>
                <p class="card-subtitle">${escapeHtml(w.role || t('workers.noRole'))} &bull; ${formatCurrency(w.dailyWage)}${t('common.perDay')}</p>
            </div>
            <button class="btn btn-secondary edit-gate worker-edit-btn" data-worker-id="${escapeHtml(w.id)}">${t('common.edit')}</button>
        </div>
    `).join('');

    list.querySelectorAll('.worker-edit-btn').forEach(btn => {
        btn.addEventListener('click', () => window.openWorkerModal(btn.dataset.workerId));
    });

    // Re-apply active search filter after re-render
    const searchInput = document.getElementById('workers-search-input');
    if (searchInput && searchInput.value.trim()) {
        window.filterWorkersList(searchInput.value);
    }
}

// Filter worker cards by name or role (non-destructive; hides cards only)
window.filterWorkersList = function (query) {
    const term = (query || '').trim().toLowerCase();
    const cards = document.querySelectorAll('#workers-list .worker-card');
    let visibleCount = 0;
    cards.forEach(card => {
        const name = (card.querySelector('h3')?.textContent || '').toLowerCase();
        const role = (card.querySelector('.card-subtitle')?.textContent || '').toLowerCase();
        const show = !term || name.includes(term) || role.includes(term);
        card.style.display = show ? '' : 'none';
        if (show) visibleCount++;
    });
    const noResults = document.getElementById('workers-no-results');
    if (noResults) noResults.style.display = (term && visibleCount === 0) ? 'block' : 'none';
};

function renderPaymentsTable() {
    const tbody = document.getElementById('payments-table-body');
    const headerRow = document.querySelector('#payments-table thead tr');
    if (!tbody || !headerRow) return;

    const searchWrapper = document.getElementById('payments-search-wrapper');
    const searchInput = document.getElementById('payments-search-input');

    const noResults = document.getElementById('payments-no-results');
    if (noResults) noResults.style.display = 'none';
    if (searchWrapper) searchWrapper.style.display = '';

    headerRow.innerHTML = `
        <th data-i18n="payments.workerName">${escapeHtml(t('payments.workerName'))}</th>
        <th data-i18n="payments.unpaidDays">${escapeHtml(t('payments.unpaidDays'))}</th>
        <th data-i18n="payments.earned">${escapeHtml(t('payments.earned'))}</th>
        <th data-i18n="payments.paid">${escapeHtml(t('payments.paid'))}</th>
        <th data-i18n="payments.loans">${escapeHtml(t('payments.loans'))}</th>
        <th data-i18n="payments.pending">${escapeHtml(t('payments.pending'))}</th>
        <th class="actions-col" data-i18n="payments.actions">${escapeHtml(t('payments.actions'))}</th>
    `;

    const filteredWorkers = window.getVisibleWorkers();

    if (!filteredWorkers.length) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; color:var(--text-muted); padding:24px;">${escapeHtml(t('payments.unpaidEmpty'))}</td></tr>`;
        return;
    }

    tbody.innerHTML = filteredWorkers.map(worker => {
        const stats = calculateWorkerStats(worker.id);
        stats.loanAmount = Math.max(0, Number(stats.loanAmount || 0));
        const pendingAmount = Number(stats.pendingAmount || 0);
        const displayDays = stats.unpaidDays;
        const displayEarned = stats.unpaidEarnings;

        return `
            <tr>
                <td data-label="${escapeHtml(t('payments.workerName'))}" class="payment-name-cell">
                    <strong style="color: var(--text-strong);">${escapeHtml(worker.name)}</strong>
                </td>
                <td data-label="${escapeHtml(t('payments.unpaidDays'))}">${window.formatCountValue ? window.formatCountValue(displayDays) : displayDays}</td>
                <td data-label="${escapeHtml(t('payments.earned'))}">${formatCurrency(displayEarned)}</td>
                <td data-label="${escapeHtml(t('payments.paid'))}">${formatCurrency(stats.paidAmount)}</td>
                <td data-label="${escapeHtml(t('payments.loans'))}">${formatCurrency(stats.loanAmount)}</td>
                <td data-label="${escapeHtml(t('payments.pending'))}" class="${pendingAmount > 0 ? 'text-warning' : 'text-success'}"><strong>${formatCurrency(pendingAmount)}</strong></td>
                <td data-label="${escapeHtml(t('payments.actions'))}" class="payment-actions-cell">
                    <button class="btn btn-secondary" onclick="window.openBreakdownModal('${worker.id}')">${escapeHtml(t('common.details'))}</button>
                    <button class="btn btn-primary edit-gate" onclick="window.openPaymentModal('${worker.id}')">${escapeHtml(t('common.pay'))}</button>
                </td>
            </tr>
        `;
    }).join('');

    if (searchInput && searchInput.value.trim()) {
        window.filterPaymentsTable(searchInput.value);
    }
}

// Filter payments table rows by worker name (non-destructive; hides rows only)
window.filterPaymentsTable = function (query) {
    const term = (query || '').trim().toLowerCase();
    const rows = document.querySelectorAll('#payments-table-body tr');
    let visibleCount = 0;
    rows.forEach(row => {
        const nameCell = row.querySelector('td');
        const name = nameCell ? nameCell.textContent.toLowerCase() : '';
        const show = !term || name.includes(term);
        row.style.display = show ? '' : 'none';
        if (show) visibleCount++;
    });
    const noResults = document.getElementById('payments-no-results');
    if (noResults) noResults.style.display = (term && visibleCount === 0) ? 'block' : 'none';
};

// --- Farm Management ---
window.openFarmModal = function (id) {
    const f = state.farms.find(x => x.id === id) || { id: '', name: '', location: '' };

    if (currentUser?.isGuest && !currentUser?.globalAccess && f.id && f.createdBy !== currentUser.username) {
        showToast(t('common.accessDenied') || "Access Denied", true);
        return;
    }

    document.getElementById('farm-id').value = f.id;
    document.getElementById('farm-name').value = f.name;
    document.getElementById('farm-location').value = f.location || '';
    const title = document.getElementById('farm-modal-title');
    if (title) title.innerText = f.id ? t('farmModal.editTitle') : t('farmModal.addTitle');
    const deleteBtn = document.getElementById('delete-farm-btn');
    if (deleteBtn) deleteBtn.style.display = f.id ? '' : 'none';
    window.toggleModal('farm-modal');
};

window.saveFarm = function () {
    const id = document.getElementById('farm-id').value;
    const name = document.getElementById('farm-name').value.trim();
    if (!name) return;
    const data = { name, location: document.getElementById('farm-location').value.trim() };
    if (id) {
        const existing = state.farms.find(x => x.id === id);
        if (currentUser?.isGuest && !currentUser?.globalAccess && existing && existing.createdBy !== currentUser.username) {
            showToast(t('common.accessDenied') || "Access Denied", true);
            return;
        }
        const idx = state.farms.findIndex(x => x.id === id);
        if (idx >= 0) state.farms[idx] = { ...state.farms[idx], ...data };
        else state.farms.push({ id, ...data, createdBy: currentUser?.username || 'unknown' });
    } else {
        state.farms.push({ id: 'f' + Date.now(), ...data, createdBy: currentUser?.username || 'unknown' });
    }
    saveState();
    window.toggleModal('farm-modal');
    renderFarmsList();
    updateFarmDropdown();
    renderDashboard();
    showToast(t(id ? 'farmModal.updateSuccess' : 'farmModal.addSuccess'));
};

// --- Modals & Actions ---
window.toggleModal = function (id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.classList.toggle('active');
    modal.setAttribute('aria-hidden', modal.classList.contains('active') ? 'false' : 'true');
    updateBodyScrollState();
};

window.openWorkerModal = function (id) {
    const w = state.workers.find(x => x.id === id) || { id: '', name: '', role: '', dailyWage: 0, overtimeCharge: 0, initialDebt: 0, phone: '', bankName: '', accountNum: '', ifsc: '' };

    // Security Guard: Prevent guests from opening workers they didn't create
    if (currentUser?.isGuest && w.id && w.createdBy !== currentUser.username) {
        showToast(t('common.accessDenied') || "Access Denied", true);
        return;
    }

    document.getElementById('worker-id').value = w.id;
    document.getElementById('worker-name').value = w.name;
    document.getElementById('worker-role').value = w.role || '';
    document.getElementById('worker-wage').value = w.dailyWage || 0;
    const overtimeCharge = document.getElementById('worker-overtime-charge');
    if (overtimeCharge) overtimeCharge.value = w.overtimeCharge || 0;
    const initialDebt = document.getElementById('worker-initial-debt');
    if (initialDebt) initialDebt.value = w.initialDebt || 0;
    // FIX 3: Populate the phone field when opening the worker modal.
    // Previously this was missing, so the phone input always showed blank when editing a worker.
    const phone = document.getElementById('worker-phone');
    if (phone) phone.value = w.phone || '';
    const bankName = document.getElementById('worker-bank-name');
    if (bankName) bankName.value = w.bankName || '';
    const accountNum = document.getElementById('worker-account-num');
    if (accountNum) accountNum.value = w.accountNum || '';
    const ifsc = document.getElementById('worker-ifsc');
    if (ifsc) ifsc.value = w.ifsc || '';
    const title = document.getElementById('worker-modal-title');
    if (title) title.innerText = w.id ? t('workerModal.editTitle') : t('workerModal.addTitle');
    const deleteBtn = document.getElementById('delete-worker-btn');
    if (deleteBtn) deleteBtn.style.display = w.id ? '' : 'none';
    window.toggleModal('worker-modal');
};

window.saveWorker = function () {
    const id = document.getElementById('worker-id').value;
    const name = document.getElementById('worker-name').value.trim();
    if (!name) return;
    let workerId = id;
    const data = {
        name,
        role: document.getElementById('worker-role').value.trim(),
        dailyWage: parseFloat(document.getElementById('worker-wage').value) || 0,
        overtimeCharge: parseFloat(document.getElementById('worker-overtime-charge')?.value) || 0,
        initialDebt: parseFloat(document.getElementById('worker-initial-debt')?.value) || 0,
        // FIX 4: Include phone field in saved worker data.
        // Previously saveWorker never read the phone input, so typing a phone number had no effect.
        phone: document.getElementById('worker-phone')?.value?.trim() || '',
        bankName: document.getElementById('worker-bank-name')?.value || '',
        accountNum: document.getElementById('worker-account-num')?.value || '',
        ifsc: document.getElementById('worker-ifsc')?.value || ''
    };
    if (id) {
        const existing = state.workers.find(x => x.id === id);
        if (currentUser?.isGuest && existing && existing.createdBy !== currentUser.username) {
            showToast(t('common.accessDenied') || "Access Denied", true);
            return;
        }
        const idx = state.workers.findIndex(x => x.id === id);
        if (idx >= 0) state.workers[idx] = { ...state.workers[idx], ...data };
        else state.workers.push({ id, ...data, paidAmount: 0, loanAmount: 0, settledPeriods: [], overtime: [], createdBy: currentUser?.username || 'unknown' });
        logActivity(t('activity.updatedWorker', { name }));
    } else {
        const newW = { id: 'w' + Date.now(), ...data, paidAmount: 0, loanAmount: 0, settledPeriods: [], overtime: [], createdBy: currentUser?.username || 'unknown' };
        workerId = newW.id;
        state.workers.push(newW);
        logActivity(t('activity.addedWorker', { name }));
    }
    saveState();
    window.toggleModal('worker-modal');
    renderWorkersList();
    if (workerId) workerStatsCache.delete(workerId);
    renderPaymentsTable();
    renderDashboard();
    showToast(t(id ? 'workerModal.updateSuccess' : 'workerModal.addSuccess'));
};

window.deleteWorker = function () {
    const id = document.getElementById('worker-id').value;
    const worker = state.workers.find(x => x.id === id);
    const workerName = worker?.name || t('common.workerLabel', { id });
    if (!id || !confirm(t('workerModal.deleteConfirm', { worker: workerName })) || !confirm(t('workerModal.deleteFinal'))) return;

    if (currentUser?.isGuest && worker && worker.createdBy !== currentUser.username) {
        showToast(t('common.accessDenied') || "Access Denied", true);
        return;
    }

    if (!state.deletedWorkers || typeof state.deletedWorkers !== 'object') {
        state.deletedWorkers = {};
    }
    state.deletedWorkers[id] = {
        id,
        name: worker?.name || '',
        deletedAt: new Date().toISOString(),
        deletedBy: currentUser?.username || 'unknown',
        workerCode: worker?.workerCode || `code_${id}`
    };

    state.workers = state.workers.filter(x => x.id !== id);
    
    // FIX: Deep Deletion - Completely scrub the deleted worker from all associated data maps
    if (state.attendance) {
        Object.keys(state.attendance).forEach(date => {
            Object.keys(state.attendance[date]).forEach(farm => {
                if (state.attendance[date][farm][id] !== undefined) {
                    delete state.attendance[date][farm][id];
                    if (Object.keys(state.attendance[date][farm]).length === 0) {
                        delete state.attendance[date][farm];
                    }
                }
            });
            if (Object.keys(state.attendance[date]).length === 0) {
                delete state.attendance[date];
            }
        });
    }

    if (state.paymentHistory) {
        state.paymentHistory = state.paymentHistory.filter(entry => entry.workerId !== id);
    }

    if (state.extraWages && state.extraWages[id]) {
        delete state.extraWages[id];
    }

    logActivity(t('activity.deletedWorker'));
    
    // Force immediate hard sync to Firestore to purge deleted data (bypassing merge:true)
    state = sanitizeStateForPersistence(state);
    if (isHydrated && currentUser && !currentUser.isDemo) {
        clearTimeout(firestoreSyncTimer);
        syncStateToFirestore(state, { merge: false }).catch(e => console.error("Sync Error", e));
    }
    
    saveState(); window.toggleModal('worker-modal'); renderWorkersList(); renderPaymentsTable(); renderDashboard();
};

window.renderAttendanceSummary = function () {
    if (currentUser?.permissions?.canEdit) return window.renderAttendanceView();
    const endGroup = document.getElementById('end-date-group');
    if (endGroup) endGroup.style.display = 'block';
    const dateLabel = document.getElementById('date-label');
    if (dateLabel) dateLabel.innerText = t('attendance.startDate');

    const range = getAttendanceRangeFromControls();
    const fId = document.getElementById('attendance-farm-select').value;
    const stateMsg = document.getElementById('attendance-state-msg');
    const summaryContainer = document.getElementById('attendance-summary-container');
    const listContainer = document.getElementById('attendance-list-container');
    const summaryList = document.getElementById('attendance-summary-list');
    const summaryTitle = document.getElementById('summary-title');
    if (!summaryList || !summaryTitle || !fId || !range) {
        if (stateMsg) stateMsg.style.display = 'block';
        if (summaryContainer) summaryContainer.style.display = 'none';
        if (listContainer) listContainer.style.display = 'none';
        return;
    }

    const isSingleDay = range.start === range.end;
    const farmName = fId === 'all'
        ? t('common.allFarms')
        : (state.farms.find(x => x.id === fId)?.name || t('common.deletedFarm', { id: fId }));
    const byWorker = {};
    getAttendanceEntries({ range, farmId: fId }).forEach(entry => {
        if (!byWorker[entry.workerId]) byWorker[entry.workerId] = { days: 0, lastValue: '0' };
        byWorker[entry.workerId].days = Math.round((byWorker[entry.workerId].days + attendanceValueToDays(entry.value)) * 100) / 100;
        byWorker[entry.workerId].lastValue = entry.value;
    });

    const dateLabelText = isSingleDay
        ? formatDateToDDMMYYYY(range.start)
        : `${formatDateToDDMMYYYY(range.start)} - ${formatDateToDDMMYYYY(range.end)}`;
    summaryTitle.innerText = t('attendance.summaryTitle', { date: dateLabelText, farm: farmName });
    summaryList.innerHTML = window.getVisibleWorkers().map(w => {
        const data = byWorker[w.id] || { days: 0, lastValue: '0' };
        let label = t('attendance.absent');
        if (isSingleDay) {
            const normalizedLastValue = normalizeAttendanceValue(data.lastValue);
            if (normalizedLastValue === '1') label = t('attendance.fullDay');
            else if (normalizedLastValue === '0.5') label = t('attendance.halfDay');
            else if (normalizedLastValue === 'ot') label = t('attendance.overtime');
        } else if (data.days > 0) {
            label = window.formatLocalizedDayCount ? window.formatLocalizedDayCount(data.days) : String(data.days);
        }
        return `
            <div class="attendance-item" style="border-bottom:1px solid var(--border); padding:12px 0; display:flex; justify-content:space-between;">
                <span style="font-weight: 600; color: var(--text-strong);">${escapeHtml(w.name)}</span>
                <span style="font-weight:700; color:${data.days <= 0 ? 'var(--text-body)' : 'var(--primary)'}">${escapeHtml(label)}</span>
            </div>
        `;
    }).join('');
    if (stateMsg) stateMsg.style.display = 'none';
    if (summaryContainer) summaryContainer.style.display = 'block';
    if (listContainer) listContainer.style.display = 'none';
};

function updateFarmDropdown() {
    const s = document.getElementById('attendance-farm-select'); if (!s) return;
    const currentValue = s.value;
    const visibleFarms = window.getVisibleFarms();
    s.innerHTML = `<option value="" disabled>${t('common.selectFarm')}</option>` +
        `<option value="all">${t('common.allFarms')}</option>` +
        visibleFarms.map(f => `<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('');
    if (visibleFarms.some(f => f.id === currentValue) || currentValue === 'all') s.value = currentValue;
    else if (visibleFarms.length > 0) s.value = visibleFarms[0].id;
    else s.value = '';
}

function setAttendanceFarmEntries(selectedDate, selectedFarm, farmEntries = {}) {
    const safeDate = isValidISODateKey(selectedDate) ? selectedDate : '';
    const safeFarm = cleanText(selectedFarm);
    if (!safeDate || !safeFarm) return;

    const nextAttendance = { ...(state.attendance || {}) };
    const nextDateEntries = { ...(nextAttendance[safeDate] || {}) };
    const nextFarmEntries = { ...farmEntries };

    if (Object.keys(nextFarmEntries).length > 0) {
        nextDateEntries[safeFarm] = nextFarmEntries;
        nextAttendance[safeDate] = nextDateEntries;
    } else {
        delete nextDateEntries[safeFarm];
        if (Object.keys(nextDateEntries).length > 0) nextAttendance[safeDate] = nextDateEntries;
        else delete nextAttendance[safeDate];
    }

    state.attendance = nextAttendance;
}

window.renderAttendanceView = function () {
    if (!currentUser?.permissions?.canEdit) return window.renderAttendanceSummary();
    const endGroup = document.getElementById('end-date-group');
    if (endGroup) endGroup.style.display = 'none';
    const dateLabel = document.getElementById('date-label');
    if (dateLabel) dateLabel.innerText = t('breakdown.date');

    const date = document.getElementById('attendance-date').value;
    const fId = document.getElementById('attendance-farm-select').value;
    const list = document.getElementById('attendance-list');
    if (fId === 'all') return window.renderAttendanceSummary();

    const stateMsg = document.getElementById('attendance-state-msg');
    const summaryContainer = document.getElementById('attendance-summary-container');
    const listContainer = document.getElementById('attendance-list-container');
    if (!list || !date || !fId) {
        if (stateMsg) stateMsg.style.display = 'block';
        if (summaryContainer) summaryContainer.style.display = 'none';
        if (listContainer) listContainer.style.display = 'none';
        if (list) list.innerHTML = `<div class="empty-state">${t('attendance.selectSpecificFarm')}</div>`;
        return;
    }

    list.innerHTML = window.getVisibleWorkers().map((w, i) => {
        const cur = (state.attendance[date] && state.attendance[date][fId]) ? state.attendance[date][fId][w.id] : '0';
        const isPresent = hasAttendanceWork(cur);
        const otherFarmStatus = getOtherFarmAttendanceStatus(date, fId, w.id);
        const atMaxCapacityElsewhere = otherFarmStatus === t('attendance.maxCapacity');
        return `
            <div class="card attendance-card stagger-anim" style="animation-delay: ${i * 0.03}s; padding: 12px 16px; margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between; border-left: 4px solid ${isPresent ? 'var(--primary)' : 'var(--border)'};">
                <div style="display: flex; align-items: center; gap: 12px;">
                    <div class="worker-avatar" style="width: 36px; height: 36px; font-size: 0.9rem; ${!isPresent ? 'background: var(--surface-hover); color: var(--text-body); box-shadow: none;' : ''}">${escapeHtml((w.name || '?').charAt(0).toUpperCase())}</div>
                    <div style="display: flex; flex-direction: column; gap: 2px;">
                        <span style="font-weight: 600; font-size: 1.05rem; color: var(--text-strong); transition: color 0.3s;">${escapeHtml(w.name)}</span>
                        ${otherFarmStatus ? `<small style="font-size: 0.76rem; color: ${atMaxCapacityElsewhere ? 'var(--text-warning)' : 'var(--text-body)'};">${escapeHtml(otherFarmStatus)}</small>` : ''}
                    </div>
                </div>
                <div class="custom-select-wrapper" style="width: 140px;">
                    <select class="premium-select att-select ${!isPresent ? 'select-absent' : 'select-present'}" data-date="${escapeHtml(date)}" data-farm-id="${escapeHtml(fId)}" data-worker-id="${escapeHtml(w.id)}">
                        <option value="0" ${cur === '0' || !cur ? 'selected' : ''}>${t('attendance.absent')}</option>
                        <option value="1" ${cur === '1' ? 'selected' : ''} ${!isAttendanceSelectionAllowed(date, fId, w.id, '1') && cur !== '1' ? 'disabled' : ''}>${t('attendance.fullDay')}</option>
                        <option value="0.5" ${cur === '0.5' ? 'selected' : ''} ${!isAttendanceSelectionAllowed(date, fId, w.id, '0.5') && cur !== '0.5' ? 'disabled' : ''}>${t('attendance.halfDay')}</option>
                        <option value="ot" ${cur === 'ot' ? 'selected' : ''} ${!isAttendanceSelectionAllowed(date, fId, w.id, 'ot') && cur !== 'ot' ? 'disabled' : ''}>${t('attendance.overtime')}</option>
                    </select>
                </div>
            </div>
        `;
    }).join('');

    list.querySelectorAll('.att-select').forEach(select => {
        select.addEventListener('change', (e) => {
            const { date, farmId, workerId } = e.target.dataset;
            window.handleAttChange(date, farmId, workerId, e.target.value);
        });
    });
    if (stateMsg) stateMsg.style.display = 'none';
    if (summaryContainer) summaryContainer.style.display = 'none';
    if (listContainer) listContainer.style.display = 'block';
};

window.handleAttChange = function (d, f, w, v) {
    const safeDate = isValidISODateKey(d) ? d : '';
    const safeValue = normalizeAttendanceValue(v);
    if (!safeDate || safeValue === null) return;
    if (!isAttendanceSelectionAllowed(safeDate, f, w, safeValue)) {
        showToast(t('attendance.maxCapacity'), true);
        window.renderAttendanceView();
        return;
    }

    const nextFarmEntries = { ...(state.attendance?.[safeDate]?.[f] || {}) };
    if (safeValue === '0') delete nextFarmEntries[w];
    else nextFarmEntries[w] = safeValue;
    setAttendanceFarmEntries(safeDate, f, nextFarmEntries);
    workerStatsCache.delete(w);

    saveState();
    persistAttendanceFarmToFirestore(safeDate, f)
        .catch(e => console.error('Attendance sync failed:', e));
    window.renderAttendanceView();
};

// --- Splash Screen ---
window.hideSplashScreen = function () {
    const splash = document.getElementById('splash-screen');
    if (splash) {
        splash.classList.add('fade-out');
        setTimeout(() => splash.style.display = 'none', SPLASH_FADE_DURATION_MS);
    }
};

// --- Export Logic ---
window.handleExportScopeChange = function () {
    const s = document.getElementById('export-scope').value;
    document.getElementById('export-date-group').style.display = s === 'date' ? 'block' : 'none';
    document.getElementById('export-daterange-group').style.display = s === 'daterange' ? 'block' : 'none';
    document.getElementById('export-farm-group').style.display = s === 'farm' ? 'block' : 'none';
    if (s === 'farm') document.getElementById('export-farm-select').innerHTML = document.getElementById('attendance-farm-select').innerHTML;
};

window.downloadExcelReport = function (opts = {}) {
    const scope = opts.scope || document.getElementById('export-scope').value;
    let range = null;
    let farmId = '';
    if (scope === 'date') {
        const date = document.getElementById('export-date').value;
        if (!date) return showToast(t('common.selectDateFirst', true));
        range = normalizeDateRange(date, date);
    } else if (scope === 'daterange') {
        const start = document.getElementById('export-date-start').value;
        const end = document.getElementById('export-date-end').value;
        range = normalizeDateRange(start, end);
        if (!range) return showToast(t('common.selectBothDatesFirst', true));
    } else if (scope === 'farm') {
        farmId = document.getElementById('export-farm-select').value;
        if (!farmId) return showToast(t('common.selectFarmFirst', true));
    }
    const attendanceEntries = getAttendanceEntries({ range, farmId });
    const visibleFarms = window.getVisibleFarms();
    const visibleWorkers = window.getVisibleWorkers();

    const farmRows = (farmId && farmId !== 'all') ? visibleFarms.filter(f => f.id === farmId) : visibleFarms;
    const workerIds = new Set(attendanceEntries.map(entry => entry.workerId));
    const workerRows = scope === 'all' || workerIds.size === 0 ? visibleWorkers : visibleWorkers.filter(w => workerIds.has(w.id));

    exportWorkbook({
        fileName: opts.fileName || `FarmReport_${Date.now()}.xlsx`,
        farmsData: farmRows,
        workersData: workerRows,
        attendanceEntries,
        reportRange: range,
        isDateExport: scope !== 'all'
    });
};

window.exportAttendanceExcel = function () {
    const range = getAttendanceRangeFromControls();
    const farmId = document.getElementById('attendance-farm-select')?.value || '';
    const attendanceEntries = getAttendanceEntries({ range, farmId });
    if (!attendanceEntries.length) return showToast(t('attendance.noRecordsForFilters', true));

    const visibleFarms = window.getVisibleFarms();
    const visibleWorkers = window.getVisibleWorkers();

    exportWorkbook({
        fileName: `Attendance_${Date.now()}.xlsx`,
        farmsData: (farmId && farmId !== 'all') ? visibleFarms.filter(f => f.id === farmId) : visibleFarms,
        workersData: visibleWorkers.filter(w => attendanceEntries.some(entry => entry.workerId === w.id)),
        attendanceEntries,
        reportRange: range,
        isDateExport: true
    });
};

window.backupNow = function () {
    if (!currentUser?.isAdmin) return;
    const monthKey = getCurrentMonthKey();
    const fileName = `${getFormattedBackupName()}.xlsx`;
    const success = exportWorkbook({
        fileName: fileName,
        farmsData: window.getVisibleFarms(),
        workersData: window.getVisibleWorkers(),
        attendanceEntries: getAttendanceEntries()
    });
    if (!success) return;

    // CRITICAL: Update backup metadata
    state.backupMeta = {
        lastBackupAt: Date.now(),
        type: 'monthly-backup',
        monthKey: monthKey
    };
    saveState();

    // Update the UI immediately
    updateBackupReminderStatus();
    showToast(t('backup.savedSuccess', { month: getMonthLabel(monthKey) }));

    // Log the activity
    logActivity(t('activity.createdBackup', { month: monthKey }));
};

function buildGoogleSheetsPayload() {
    state = sanitizeStateForPersistence(state);
    const attendanceEntries = getAttendanceEntries();
    const exportedAt = new Date().toISOString();
    const uploadId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const formattedFarms = state.farms.map(f => ({
        'Farm ID': f.id,
        'Farm Name': f.name,
        'Location': f.location || 'N/A',
        'Capacity': f.capacity || 'N/A'
    }));

    const formattedWorkers = state.workers.map(w => ({
        'Worker ID': w.id,
        'Worker Name': w.name,
        'Role': w.role || '',
        'Daily Wage': w.dailyWage || 0,
        'Overtime Charge': w.overtimeCharge || 0,
        'Phone': w.phone || 'N/A',
        'Bank Name': w.bankName || 'N/A',
        'Account No': w.accountNum || 'N/A',
        'IFSC': w.ifsc || 'N/A'
    }));

    const formattedPayments = state.workers.map(w => {
        const stats = typeof calculateWorkerStats === 'function' ? calculateWorkerStats(w.id) : { totalEarned: 0, pendingAmount: 0, totalDays: 0, paidAmount: 0, loanAmount: 0 };
        return {
            'Worker Name': w.name,
            'Daily Wage': w.dailyWage || 0,
            'Total Days Worked': stats.totalDays || 0,
            'Total Earned': stats.totalEarned || 0,
            'Paid Amount': stats.paidAmount || 0,
            'Loan Balance': stats.loanAmount || 0,
            'Pending Payout': stats.pendingAmount || 0
        };
    });

    const formattedAttendance = typeof buildAttendanceSheetRows === 'function' ? buildAttendanceSheetRows(attendanceEntries) : attendanceEntries;

    const exportDateObj = new Date();
    const ds = typeof formatDateToDDMMYYYY === 'function' ? formatDateToDDMMYYYY(exportDateObj.toISOString().split('T')[0]) : exportDateObj.toISOString().split('T')[0];
    const ts = exportDateObj.toLocaleTimeString('en-US', { hour12: true });

    const formattedUploadInfo = [{
        'Upload Date': ds,
        'Upload Time': ts,
        'Triggered By': currentUser?.username || 'unknown',
        'Upload ID': uploadId,
        'Farms Count': formattedFarms.length,
        'Workers Count': formattedWorkers.length,
        'Attendance Rows': attendanceEntries.length
    }];

    return {
        source: 'chandragiri-web-app',
        uploadId,
        exportedAt,
        triggeredBy: currentUser?.username || 'unknown',
        summary: {
            farms: state.farms.length,
            workers: state.workers.length,
            attendanceRows: attendanceEntries.length
        },
        sheets: {
            'Farms': formattedFarms,
            'Workers': formattedWorkers,
            'Payment': formattedPayments,
            'Attendance': formattedAttendance,
            'Upload Date and Time': formattedUploadInfo
        }
    };
}

window.saveGoogleSheetsConfig = function () {
    if (!currentUser?.isAdmin) return showToast(t('common.adminAccessRequired', true));
    const input = document.getElementById('google-sheets-webhook-url');
    if (!input) return;
    const url = cleanText(input.value);
    if (!url) {
        state.googleSheetsConfig = {
            ...getGoogleSheetsConfig(),
            webhookUrl: '',
            updatedAt: Date.now()
        };
        saveState();
        updateGoogleSheetsSyncStatus();
        showToast(t('sheets.urlCleared'));
        return;
    }
    if (!isValidGoogleSheetsWebhookUrl(url)) {
        return showToast(t('sheets.invalidWebhook', true));
    }
    state.googleSheetsConfig = {
        ...getGoogleSheetsConfig(),
        webhookUrl: url,
        updatedAt: Date.now()
    };
    saveState();
    updateGoogleSheetsSyncStatus();
    showToast(t('sheets.urlSaved'));
};

window.syncToGoogleSheets = async function () {
    if (!currentUser?.isAdmin && !currentUser?.permissions?.canManageBackup) {
        return showToast(t('sheets.uploadPermissionError', true));
    }

    const webhookUrl = getGoogleSheetsConfig().webhookUrl;
    if (!webhookUrl) return showToast(t('sheets.saveUrlFirst', true));
    if (!isValidGoogleSheetsWebhookUrl(webhookUrl)) return showToast(t('sheets.savedUrlInvalid', true));

    const syncBtn = document.getElementById('sync-google-sheets-btn');
    const prevLabel = syncBtn?.innerText || '';
    try {
        if (syncBtn) {
            syncBtn.disabled = true;
            syncBtn.innerText = t('common.uploading');
        }
        const payload = buildGoogleSheetsPayload();
        let uploaded = false;
        try {
            const response = await fetch(webhookUrl, {
                method: 'POST',
                mode: 'cors',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify(payload)
            });
            if (!response.ok) throw new Error(`Upload failed with status ${response.status}`);
            uploaded = true;
        } catch (corsError) {
            // Fallback for Apps Script endpoints where CORS preflight/headers can be strict.
            await fetch(webhookUrl, {
                method: 'POST',
                mode: 'no-cors',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify(payload)
            });
            uploaded = true;
        }
        if (!uploaded) throw new Error(t('sheets.requestNotSent'));

        state.googleSheetsConfig = {
            ...getGoogleSheetsConfig(),
            lastSyncAt: Date.now(),
            updatedAt: Date.now()
        };
        saveState();
        updateGoogleSheetsSyncStatus();
        showToast(t('sheets.uploadSuccess'));
        if (typeof logActivity === 'function') {
            logActivity(t('activity.uploadedSheets', { uploadId: payload.uploadId, rows: payload.summary.attendanceRows }));
        }
    } catch (error) {
        console.error(error);
        showToast(t('sheets.uploadFailed', { message: error.message || error }), true);
    } finally {
        if (syncBtn) {
            syncBtn.disabled = false;
            syncBtn.innerText = prevLabel || t('common.uploadToGoogleSheets');
        }
    }
};

window.handleExcelImport = function (event) {
    if (!currentUser?.isAdmin && !currentUser?.permissions?.canManageBackup) {
        return showToast(t('sheets.restorePermissionError', true));
    }

    const file = event.target.files[0];
    if (!file) return;

    if (typeof XLSX === 'undefined') {
        showToast(t('recovery.excelLibraryMissing', true));
        event.target.value = '';
        return;
    }

    const fileReader = new FileReader();
    fileReader.onload = function (e) {
        try {
            const data = new Uint8Array(e.target.result);
            const workbook = XLSX.read(data, { type: 'array' });
            // Bug 6 fix: use a monotonically-incrementing counter for generated IDs.
            // Date.now() returns the same millisecond value for all iterations in a
            // synchronous forEach, making collisions possible during bulk imports.
            let importIdCounter = Date.now();
            const generateImportId = (prefix) => prefix + (importIdCounter++) + '_' + Math.random().toString(36).substr(2, 4);
            let importedFarms = 0;
            let importedWorkers = 0;
            let importedAttendance = 0;
            let skippedAttendance = 0;

            // Read Farms
            if (workbook.SheetNames.includes('Farms')) {
                if (!Array.isArray(state.farms)) state.farms = [];
                const farmsSheet = XLSX.utils.sheet_to_json(workbook.Sheets['Farms']);
                farmsSheet.forEach(row => {
                    const farmId = cleanText(row['id'] || row['Farm ID'] || row['farmId']) || generateImportId('f');
                    const rawName = row['Farm Name'] || row['name'];
                    if (isCorruptedLabel(rawName)) return;
                    const safeName = sanitizeFarmName(rawName, farmId);
                    if (!safeName) return;

                    const existingById = state.farms.find(f => f.id === farmId);
                    const existingByName = state.farms.find(f => cleanText(f.name).toLowerCase() === safeName.toLowerCase());
                    if (existingById) {
                        existingById.name = safeName;
                        existingById.location = cleanText(row['Location'] || row['location'] || existingById.location);
                        existingById.capacity = cleanText(row['Capacity'] || existingById.capacity);
                        return;
                    }
                    if (!existingByName) {
                        state.farms.push({
                            id: farmId,
                            name: safeName,
                            location: cleanText(row['Location'] || row['location']),
                            capacity: cleanText(row['Capacity'])
                        });
                        importedFarms++;
                    }
                });
            }

            // Read Workers
            if (workbook.SheetNames.includes('Workers')) {
                if (!Array.isArray(state.workers)) state.workers = [];
                const workersSheet = XLSX.utils.sheet_to_json(workbook.Sheets['Workers']);
                workersSheet.forEach(row => {
                    const workerId = cleanText(row['id'] || row['Worker ID'] || row['workerId']) || generateImportId('w');
                    const rawName = row['Worker Name'] || row['name'] || row['Name'];
                    if (isCorruptedLabel(rawName)) return;
                    const safeName = sanitizeWorkerName(rawName, workerId);
                    if (!safeName) return;

                    const dailyWage = Number(row['Daily Wage'] ?? row['dailyWage'] ?? row['Daily Wage (INR)']) || 0;
                    const overtimeCharge = Number(row['Overtime Charge'] ?? row['overtimeCharge'] ?? row['Overtime Charge (INR)']) || 0;
                    const initialDebt = Number(row['Initial Debt'] ?? row['initialDebt'] ?? row['Opening Balance'] ?? row['openingBalance']) || 0;
                    const paidAmount = Number(row['Paid Amount'] ?? row['paidAmount'] ?? row['Amount Paid (INR)']) || 0;
                    const loanAmount = Number(row['Loan Balance'] ?? row['loanAmount'] ?? row['Loans (INR)']) || 0;
                    const loanResetBaseline = Number(row['Loan Reset Baseline'] ?? row['loanResetBaseline']) || 0;
                    const lastSettledDate = parseImportedDate(row['Last Settled Date'] ?? row['lastSettledDate']);
                    const dailyWageProvided = row['Daily Wage'] !== undefined || row['dailyWage'] !== undefined || row['Daily Wage (INR)'] !== undefined;
                    const overtimeChargeProvided = row['Overtime Charge'] !== undefined || row['overtimeCharge'] !== undefined || row['Overtime Charge (INR)'] !== undefined;
                    const initialDebtProvided = row['Initial Debt'] !== undefined || row['initialDebt'] !== undefined || row['Opening Balance'] !== undefined || row['openingBalance'] !== undefined;
                    const paidAmountProvided = row['Paid Amount'] !== undefined || row['paidAmount'] !== undefined || row['Amount Paid (INR)'] !== undefined;
                    const loanAmountProvided = row['Loan Balance'] !== undefined || row['loanAmount'] !== undefined || row['Loans (INR)'] !== undefined;
                    const loanResetBaselineProvided = row['Loan Reset Baseline'] !== undefined || row['loanResetBaseline'] !== undefined;
                    const lastSettledDateProvided = row['Last Settled Date'] !== undefined || row['lastSettledDate'] !== undefined;
                    const phoneProvided = row['Phone'] !== undefined || row['phone'] !== undefined;
                    const bankNameProvided = row['Bank Name'] !== undefined || row['bankName'] !== undefined;
                    const accountNumProvided = row['Account No'] !== undefined || row['accountNum'] !== undefined;
                    const ifscProvided = row['IFSC'] !== undefined || row['ifsc'] !== undefined;
                    const settledPeriodsRaw = row['Settled Periods'] ?? row['settledPeriods'];
                    const settledPeriodsProvided = settledPeriodsRaw !== undefined;
                    const settledPeriods = normalizeSettledPeriods(parseImportedJsonArray(settledPeriodsRaw));
                    const overtimeRaw = row['Extra Wage Entries'] ?? row['Extra Wages'] ?? row['overtime'];
                    const overtimeProvided = overtimeRaw !== undefined;
                    const overtimeEntries = sanitizeOvertimeEntries(overtimeRaw);
                    const existing = state.workers.find(w => w.id === workerId) ||
                        state.workers.find(w => cleanText(w.name).toLowerCase() === safeName.toLowerCase());

                    if (existing) {
                        existing.name = safeName;
                        existing.role = cleanText(row['Role'] || row['role'] || existing.role) || 'Daily Worker';
                        if (dailyWageProvided) existing.dailyWage = dailyWage;
                        if (overtimeChargeProvided) existing.overtimeCharge = overtimeCharge;
                        if (initialDebtProvided) existing.initialDebt = initialDebt;
                        if (paidAmountProvided) existing.paidAmount = paidAmount;
                        if (loanAmountProvided) existing.loanAmount = loanAmount;
                        if (loanResetBaselineProvided) existing.loanResetBaseline = loanResetBaseline;
                        if (lastSettledDateProvided) existing.lastSettledDate = lastSettledDate;
                        if (phoneProvided) existing.phone = cleanText(row['Phone'] ?? row['phone']);
                        if (bankNameProvided) existing.bankName = cleanText(row['Bank Name'] ?? row['bankName']);
                        if (accountNumProvided) existing.accountNum = cleanText(row['Account No'] ?? row['accountNum']);
                        if (ifscProvided) existing.ifsc = cleanText(row['IFSC'] ?? row['ifsc']);
                        if (settledPeriodsProvided) existing.settledPeriods = settledPeriods;
                        else if (!Array.isArray(existing.settledPeriods)) existing.settledPeriods = [];
                        if (overtimeProvided) existing.overtime = overtimeEntries;
                        else if (!Array.isArray(existing.overtime)) existing.overtime = [];
                        return;
                    }

                    state.workers.push({
                        id: workerId,
                        name: safeName,
                        role: cleanText(row['Role'] || row['role']) || 'Daily Worker',
                        dailyWage,
                        overtimeCharge,
                        initialDebt,
                        paidAmount,
                        loanAmount,
                        loanResetBaseline,
                        lastSettledDate,
                        phone: cleanText(row['Phone'] || row['phone']),
                        bankName: cleanText(row['Bank Name']),
                        accountNum: cleanText(row['Account No']),
                        ifsc: cleanText(row['IFSC']),
                        settledPeriods,
                        overtime: overtimeEntries
                    });
                    importedWorkers++;
                });
            }

            // Read Attendance
            if (workbook.SheetNames.includes('Attendance')) {
                if (!state.attendance) state.attendance = {};
                const attSheet = XLSX.utils.sheet_to_json(workbook.Sheets['Attendance']);

                attSheet.forEach(row => {
                    const dateStr = parseImportedDate(row['Date'] ?? row['Date Range'] ?? row['date']);
                    if (!dateStr || String(dateStr).includes('No Records')) {
                        skippedAttendance++;
                        return;
                    }

                    const parsedValue = normalizeAttendanceValue(row['Value'] ?? row['Total Days'] ?? row['value']);
                    if (parsedValue === null) {
                        skippedAttendance++;
                        return;
                    }

                    const farmIdRaw = cleanText(row['Farm ID'] || row['farmId']);
                    const workerIdRaw = cleanText(row['Worker ID'] || row['workerId']);
                    const farmName = sanitizeFarmName(row['Farm'] || row['Farm Name'] || row['farmName'], farmIdRaw);
                    const workerName = sanitizeWorkerName(row['Worker'] || row['Worker Name'] || row['Name'] || row['workerName'], workerIdRaw);

                    const farm = (farmIdRaw ? state.farms.find(f => f.id === farmIdRaw) : null) ||
                        state.farms.find(f => cleanText(f.name).toLowerCase() === cleanText(farmName).toLowerCase());
                    const worker = (workerIdRaw ? state.workers.find(w => w.id === workerIdRaw) : null) ||
                        state.workers.find(w => cleanText(w.name).toLowerCase() === cleanText(workerName).toLowerCase());

                    if (!farm || !worker) {
                        skippedAttendance++;
                        return;
                    }

                    if (!state.attendance[dateStr]) state.attendance[dateStr] = {};
                    if (!state.attendance[dateStr][farm.id]) state.attendance[dateStr][farm.id] = {};
                    state.attendance[dateStr][farm.id][worker.id] = parsedValue;
                    importedAttendance++;
                });
            }

            state = sanitizeStateForPersistence(state);
            saveState();
            renderAll();
            showToast(t('recovery.restoreCounts', { farms: importedFarms, workers: importedWorkers, attendance: importedAttendance }));
            if (skippedAttendance > 0) showToast(t('recovery.invalidRowsSkipped', { count: skippedAttendance }), true);
            if (typeof logActivity === 'function') {
                logActivity(t('activity.restoredExcel', { attendance: importedAttendance, skipped: skippedAttendance }));
            }

        } catch (err) {
            console.error(err);
            showToast(t('recovery.readExcelError', { message: err.message || err.toString() }), true);
        } finally {
            event.target.value = '';
        }
    };
    fileReader.readAsArrayBuffer(file);
};

window.openAttendanceClearModal = function () {
    if (!currentUser?.isAdmin) return;
    const selectedDate = document.getElementById('attendance-date')?.value;
    const selectedFarm = document.getElementById('attendance-farm-select')?.value;
    if (!selectedDate) {
        showToast(t('attendance.selectDateFirst'), true);
        return;
    }

    // Populate the modal's farm dropdown with "All Farms" + each individual farm
    const farmSelect = document.getElementById('clear-attendance-farm');
    if (farmSelect) {
        farmSelect.innerHTML = '<option value="all">\uD83C\uDF3E All Farms</option>' +
            (state.farms || []).map(f =>
                `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)}</option>`
            ).join('');
        // Pre-select the farm currently open in the attendance view (if any)
        if (selectedFarm && selectedFarm !== 'all') {
            farmSelect.value = selectedFarm;
        } else {
            farmSelect.value = 'all';
        }
    }

    const scopeSelect = document.getElementById('clear-attendance-scope');
    const start = document.getElementById('clear-attendance-start');
    const end = document.getElementById('clear-attendance-end');
    if (start) start.value = selectedDate;
    if (end) end.value = selectedDate;
    if (scopeSelect) scopeSelect.value = 'range';
    window.handleAttendanceClearScopeChange();
    window.toggleModal('clear-attendance-modal');
};

window.handleAttendanceClearScopeChange = function () {
    const scope = document.getElementById('clear-attendance-scope')?.value || 'all';
    const rangeGroup = document.getElementById('clear-attendance-range-group');
    if (rangeGroup) rangeGroup.style.display = scope === 'range' ? 'block' : 'none';
    if (scope === 'range') {
        const selectedDate = document.getElementById('attendance-date')?.value || '';
        const start = document.getElementById('clear-attendance-start');
        const end = document.getElementById('clear-attendance-end');
        if (start && !start.value) start.value = selectedDate;
        if (end && !end.value) end.value = start?.value || selectedDate;
    }
};

function buildAttendanceClearPlan() {
    // Read farm from the modal's own dropdown (supports 'all' or a specific farm)
    const selectedFarm = document.getElementById('clear-attendance-farm')?.value || 'all';
    const isAllFarms = selectedFarm === 'all';

    const scope = document.getElementById('clear-attendance-scope')?.value || 'range';
    let range = null;
    if (scope === 'range') {
        const start = document.getElementById('clear-attendance-start')?.value || '';
        const end   = document.getElementById('clear-attendance-end')?.value   || '';
        if (!start || !end) {
            showToast(t('common.selectBothDatesFirst'), true);
            return null;
        }
        range = normalizeDateRange(start, end);
    }

    // Find all dates that have attendance for the chosen farm(s)
    const datesToDelete = Object.keys(state.attendance || {})
        .sort()
        .filter(date => {
            const dayData = state.attendance?.[date] || {};
            if (isAllFarms) {
                // Include the date if ANY farm has a non-empty entry
                return Object.keys(dayData).some(fId =>
                    Object.keys(dayData[fId] || {}).length > 0
                ) && (scope === 'all' || isDateWithinRange(date, range));
            } else {
                const farmEntries = dayData[selectedFarm];
                return farmEntries && Object.keys(farmEntries).length > 0 &&
                    (scope === 'all' || isDateWithinRange(date, range));
            }
        });

    if (!datesToDelete.length) {
        showToast(t('attendance.noRecordsForScope'), true);
        return null;
    }

    // Build snapshot (for undo / localStorage backup)
    const deletedSnapshot = {};
    datesToDelete.forEach(date => {
        if (isAllFarms) {
            deletedSnapshot[date] = JSON.parse(JSON.stringify(state.attendance[date] || {}));
        } else {
            deletedSnapshot[date] = {
                [selectedFarm]: JSON.parse(JSON.stringify(state.attendance[date][selectedFarm] || {}))
            };
        }
    });

    const effectiveRange = scope === 'all'
        ? normalizeDateRange(datesToDelete[0], datesToDelete[datesToDelete.length - 1])
        : range;

    // Build attendance entries for the Excel export
    const attendanceEntries = getAttendanceEntries({
        range: effectiveRange,
        farmId: isAllFarms ? 'all' : selectedFarm
    });
    if (!attendanceEntries.length) {
        showToast(t('attendance.noRecordsForScope'), true);
        return null;
    }

    const farmName = isAllFarms
        ? 'All Farms'
        : (state.farms.find(f => f.id === selectedFarm)?.name || selectedFarm);
    const rangeLabel = effectiveRange?.start === effectiveRange?.end
        ? formatDateToDDMMYYYY(effectiveRange.start)
        : `${formatDateToDDMMYYYY(effectiveRange.start)} - ${formatDateToDDMMYYYY(effectiveRange.end)}`;
    const confirmLabel = scope === 'all'
        ? `${t('clearAttendance.scopeAll')} (${farmName})`
        : `${farmName} / ${rangeLabel}`;

    return {
        selectedFarm,
        isAllFarms,
        farmName,
        scope,
        range: effectiveRange,
        datesToDelete,
        attendanceEntries,
        deletedSnapshot,
        confirmLabel,
        activityScope: scope === 'all'
            ? `${farmName} / ${t('clearAttendance.scopeAll')}`
            : `${farmName} / ${rangeLabel}`
    };
}

window.confirmAttendanceClear = function () {
    if (!currentUser?.isAdmin) return;
    const clearPlan = buildAttendanceClearPlan();
    if (!clearPlan) return;
    if (!confirm(t('attendance.clearConfirm', { date: clearPlan.confirmLabel }) || `Clear attendance for ${clearPlan.confirmLabel}? This cannot be undone.`)) return;

    const exported = exportWorkbook({
        fileName: `Attendance_Backup_${Date.now()}.xlsx`,
        farmsData: state.farms,
        workersData: state.workers,
        attendanceEntries: clearPlan.attendanceEntries
    });
    if (!exported) return;

    try {
        // Clear any previous snapshot so it can never be used to re-insert deleted records
        localStorage.removeItem('farmWorkerDeletedAttendanceSnapshot');
    } catch (_error) {
        console.warn('Could not clear deleted attendance snapshot.', _error);
    }

    // Delete attendance records for the selected farm(s) across the date range
    const nextAttendance = { ...(state.attendance || {}) };
    clearPlan.datesToDelete.forEach(date => {
        if (clearPlan.isAllFarms) {
            // Remove the entire day's attendance (all farms)
            delete nextAttendance[date];
        } else {
            const nextDateEntries = { ...(nextAttendance[date] || {}) };
            delete nextDateEntries[clearPlan.selectedFarm];
            if (Object.keys(nextDateEntries).length > 0) nextAttendance[date] = nextDateEntries;
            else delete nextAttendance[date];
        }
    });
    state.attendance = nextAttendance;

    // === PAYMENT DELETION FOR DATE RANGE ===
    // If checkbox is checked, also delete payment history entries in the range
    // and roll back each worker's paidAmount / loanAmount accordingly.
    const alsoDeletePayments = document.getElementById('clear-attendance-also-payments')?.checked !== false;
    if (alsoDeletePayments && clearPlan.range) {
        const rangeStart = clearPlan.range.start; // 'YYYY-MM-DD'
        const rangeEnd   = clearPlan.range.end;   // 'YYYY-MM-DD'

        if (Array.isArray(state.paymentHistory) && state.paymentHistory.length > 0) {
            const toDelete = state.paymentHistory.filter(entry => {
                const eDate = (entry.entryDate || '').slice(0, 10);
                return eDate >= rangeStart && eDate <= rangeEnd;
            });
            if (toDelete.length > 0) {
                // Rollback worker balances
                toDelete.forEach(entry => {
                    const w = state.workers.find(x => x.id === entry.workerId);
                    if (!w) return;
                    if (Number(entry.paidAmount) > 0) {
                        w.paidAmount = roundCurrency(Math.max(0, (w.paidAmount || 0) - entry.paidAmount));
                    }
                    if (Number(entry.addedLoanAmount) > 0) {
                        w.loanAmount = roundCurrency(Math.max(0, (w.loanAmount || 0) - entry.addedLoanAmount));
                    }
                });
                // Remove entries from paymentHistory
                const deletedIds = new Set(toDelete.map(e => e.id));
                state.paymentHistory = state.paymentHistory.filter(e => !deletedIds.has(e.id));
            }
        }

        // Remove settled periods overlapping the deleted date range
        state.workers = state.workers.map(w => {
            if (!Array.isArray(w.settledPeriods) || w.settledPeriods.length === 0) return w;
            const filtered = w.settledPeriods.filter(period => {
                const pStart = (period.start || period.from || '').slice(0, 10);
                const pEnd   = (period.end   || period.to   || '').slice(0, 10);
                return pEnd < rangeStart || pStart > rangeEnd;
            });
            return { ...w, settledPeriods: filtered };
        });
    }

    workerStatsCache.clear();
    logActivity(t('activity.clearedAttendance', { scope: clearPlan.activityScope }));

    // Persist to localStorage with updated timestamp to prevent other sessions from restoring older data
    state.syncMeta = {
        ...sanitizeSyncMeta(state.syncMeta),
        updatedAt: Date.now(),
        updatedBy: cleanText(currentUser?.username || state.syncMeta?.updatedBy),
        appVersion: APP_VERSION
    };
    state = sanitizeStateForPersistence(state);
    // Business data is not cached in localStorage — Firestore write below is the only persistence.

    // Immediate Firestore write; bypass the saveState debounce so the
    // deletion reaches the Firestore database right now, not after a delay.
    if (isHydrated && currentUser && !currentUser.isDemo) {
        clearTimeout(firestoreSyncTimer);
        syncStateToFirestore(state, { merge: false })
            .then(() => console.log('Attendance/payments deletion synced to Firestore.'))
            .catch(e => {
                console.error('Firestore deletion sync failed, queuing via saveState():', e);
                saveState(); // fallback
            });
    }

    window.toggleModal('clear-attendance-modal');
    renderAll();
    showToast(t('recovery.attendanceClearedSnapshot'));
};

// The restoreLastAttendanceSnapshot feature was permanently removed because it relied on
// caching deleted data in localStorage, which inherently caused resurrected "ghost" records.

window.openPaymentDeleteModal = function () {
    if (!currentUser?.isAdmin) return showToast(t('common.adminAccessRequired', true));
    const today = getTodayLocalISO();
    const startInput = document.getElementById('delete-payments-start');
    const endInput = document.getElementById('delete-payments-end');
    if (startInput) startInput.value = today;
    if (endInput) endInput.value = today;
    window.toggleModal('delete-payments-modal');
};

window.confirmPaymentDelete = function () {
    if (!currentUser?.isAdmin) return;
    const start = document.getElementById('delete-payments-start')?.value;
    const end = document.getElementById('delete-payments-end')?.value;
    
    if (!start || !end) return showToast('Please select valid dates.', true);
    if (start > end) return showToast('Start date must be before end date.', true);
    
    if (!confirm(`Are you sure you want to permanently delete all payments from ${start} to ${end}? This will roll back worker balances.`)) return;
    
    let deletedCount = 0;
    
    if (Array.isArray(state.paymentHistory) && state.paymentHistory.length > 0) {
        const toDelete = state.paymentHistory.filter(entry => {
            const eDate = (entry.entryDate || '').slice(0, 10);
            return eDate >= start && eDate <= end;
        });
        
        if (toDelete.length > 0) {
            toDelete.forEach(entry => {
                const w = state.workers.find(x => x.id === entry.workerId);
                if (!w) return;
                if (Number(entry.paidAmount) > 0) {
                    w.paidAmount = roundCurrency(Math.max(0, (w.paidAmount || 0) - entry.paidAmount));
                }
                if (Number(entry.addedLoanAmount) > 0) {
                    w.loanAmount = roundCurrency(Math.max(0, (w.loanAmount || 0) - entry.addedLoanAmount));
                }
            });
            const deletedIds = new Set(toDelete.map(e => e.id));
            state.paymentHistory = state.paymentHistory.filter(e => !deletedIds.has(e.id));
            deletedCount = toDelete.length;
        }
    }
    
    if (deletedCount > 0) {
        logActivity(`Deleted ${deletedCount} payments between ${start} and ${end}`);
        state = sanitizeStateForPersistence(state);
        // Force sync without merge to purge deleted data from cloud
        if (isHydrated && currentUser && !currentUser.isDemo) {
            clearTimeout(firestoreSyncTimer);
            syncStateToFirestore(state, { merge: false }).catch(e => console.error("Sync Error", e));
        }
        saveState();
        workerStatsCache.clear();
        renderPaymentsTable();
        renderDashboard();
        showToast(`Successfully deleted ${deletedCount} payment records.`);
    } else {
        showToast('No payments found in this date range.');
    }
    window.toggleModal('delete-payments-modal');
};



// --- Payment & Extra Wages ---
function recordPaymentHistoryEntry(worker, details = {}) {
    if (!worker?.id) return;
    if (!Array.isArray(state.paymentHistory)) state.paymentHistory = [];
    const loggedAt = new Date().toISOString();
    state.paymentHistory.push({
        id: `pay_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        loggedAt,
        entryDate: getTodayLocalISO(),
        workerId: worker.id,
        workerName: worker.name || t('common.workerLabel', { id: worker.id }),
        type: cleanText(details.type || 'payment'),
        paidAmount: Number(details.paidAmount || 0) || 0,
        addedLoanAmount: Number(details.addedLoanAmount || 0) || 0,
        setLoanAmount: Number(details.setLoanAmount || 0) || 0,
        amount: Number(details.amount || details.paidAmount || details.addedLoanAmount || 0) || 0,
        previousPaidAmount: Number(details.previousPaidAmount ?? 0) || 0,
        newPaidAmount: Number(details.newPaidAmount ?? worker.paidAmount ?? 0) || 0,
        previousLoanAmount: Number(details.previousLoanAmount ?? 0) || 0,
        newLoanAmount: Number(details.newLoanAmount ?? worker.loanAmount ?? 0) || 0,
        settledRangeStart: cleanText(details.settledRangeStart),
        settledRangeEnd: cleanText(details.settledRangeEnd),
        note: cleanText(details.note)
    });
}

window.updateFarmPaymentTotal = function () {
    const inputs = document.querySelectorAll('.farm-payment-input');
    let total = 0;
    inputs.forEach(inp => { total += parseFloat(inp.value) || 0; });
    const totalEl = document.getElementById('payment-farm-total');
    if (totalEl) totalEl.textContent = '\u20B9' + total.toFixed(2);
    const paidInput = document.getElementById('payment-add-paid');
    if (paidInput) paidInput.value = total > 0 ? total : '';
};

window.validatePaymentForm = function () {
    const id = document.getElementById('payment-worker-id').value;
    const w = state.workers.find(x => x.id === id);
    if (!w) return;

    const baseRemainingLoan = getWorkerLoanBalance(w);

    const deductLoanInput = document.getElementById('payment-deduct-loan');
    const addLoanInput = document.getElementById('payment-add-loan');
    const confirmBtn = document.querySelector('#payment-modal button[type="submit"]');

    const deductAmount = parseFloat(deductLoanInput?.value) || 0;
    const addAmount = parseFloat(addLoanInput?.value) || 0;

    let isValid = true;
    if (deductAmount > baseRemainingLoan || (baseRemainingLoan <= 0 && deductAmount > 0)) {
        if (deductLoanInput) {
            deductLoanInput.style.borderColor = 'var(--danger)';
            deductLoanInput.style.boxShadow = '0 0 0 3px var(--danger-light)';
        }
        isValid = false;
    } else {
        if (deductLoanInput) {
            deductLoanInput.style.borderColor = '';
            deductLoanInput.style.boxShadow = '';
        }
    }

    const loanDisplay = document.getElementById('current-loan-display');
    if (loanDisplay) {
        // Dynamically update the displayed loan amount based on user input
        const dynamicRemainingLoan = Math.max(0, baseRemainingLoan + addAmount - deductAmount);
        loanDisplay.innerText = formatCurrency(dynamicRemainingLoan);
    }

    if (confirmBtn) confirmBtn.disabled = !isValid;
};

window.openPaymentModal = function (id) {
    const w = state.workers.find(x => x.id === id);
    if (!w) return;
    if (currentUser?.isGuest && w.createdBy !== currentUser.username) {
        showToast(t('common.accessDenied') || "Access Denied", true);
        return;
    }
    document.getElementById('payment-worker-id').value = id;
    const title = document.getElementById('payment-modal-title');
    if (title) title.innerText = `${t('paymentModal.logPaymentFor')}: ${w.name}`;
    const paidDisplay = document.getElementById('current-paid-display');
    if (paidDisplay) paidDisplay.innerText = formatCurrency(w.paidAmount || 0);
    const stats = calculateWorkerStats(id);
    const remainingLoan = getWorkerLoanBalance(w);

    const loanDisplay = document.getElementById('current-loan-display');
    if (loanDisplay) {
        loanDisplay.innerText = formatCurrency(remainingLoan);
    }

    const paidInput = document.getElementById('payment-add-paid');
    const loanInput = document.getElementById('payment-add-loan');
    const deductLoanInput = document.getElementById('payment-deduct-loan');
    const paidInputGroup = paidInput?.closest('.form-group');

    if (paidInput) paidInput.value = '';
    if (loanInput) loanInput.value = '';
    if (deductLoanInput) deductLoanInput.value = '';

    const deductLoanWrapper = document.getElementById('payment-deduct-loan-wrapper');
    if (deductLoanWrapper) {
        if (remainingLoan > 0) {
            deductLoanWrapper.style.display = 'flex';
            if (deductLoanInput) deductLoanInput.disabled = false;
        } else {
            deductLoanWrapper.style.display = 'none';
            if (deductLoanInput) deductLoanInput.disabled = true;
        }
    }

    if (deductLoanInput && !deductLoanInput.dataset.listenerAdded) {
        deductLoanInput.addEventListener('input', window.validatePaymentForm);
        deductLoanInput.dataset.listenerAdded = 'true';
    }
    if (loanInput && !loanInput.dataset.listenerAdded) {
        loanInput.addEventListener('input', window.validatePaymentForm);
        loanInput.dataset.listenerAdded = 'true';
    }
    setTimeout(window.validatePaymentForm, PAYMENT_VALIDATION_DELAY_MS);

    if (paidInputGroup) paidInputGroup.style.display = '';

    window.toggleModal('payment-modal');
};

window.settleWorkerPayment = function () {
    const id = document.getElementById('payment-worker-id').value;
    const w = state.workers.find(x => x.id === id);
    if (!w) return;
    if (currentUser?.isGuest && w.createdBy !== currentUser.username) {
        showToast(t('common.accessDenied') || "Access Denied", true);
        return;
    }

    const paid = parseFloat(document.getElementById('payment-add-paid').value) || 0;
    const addedLoan = parseFloat(document.getElementById('payment-add-loan').value) || 0;
    const deductLoan = parseFloat(document.getElementById('payment-deduct-loan').value) || 0;
    if (paid <= 0 && addedLoan <= 0 && deductLoan <= 0) return;

    const remainingLoan = getWorkerLoanBalance(w);

    if (deductLoan > remainingLoan || (remainingLoan <= 0 && deductLoan > 0)) {
        showToast(t('paymentModal.invalidDeduction') || "Invalid deduction: exceeds loan balance", true);
        return;
    }

    const previousPaidAmount = Number(w.paidAmount || 0) || 0;
    const previousLoanAmount = Number(w.loanAmount || 0) || 0;

    w.paidAmount = roundCurrency((w.paidAmount || 0) + paid + deductLoan);
    // addedLoan adds to loan, deductLoan reduces loan. Ensure loan doesn't go below 0
    w.loanAmount = Math.max(0, roundCurrency((w.loanAmount || 0) + addedLoan - deductLoan));

    if (paid > 0) {
        recordPaymentHistoryEntry(w, {
            type: 'payment',
            paidAmount: paid,
            previousPaidAmount,
            newPaidAmount: Number(w.paidAmount || 0) || 0,
            previousLoanAmount,
            newLoanAmount: Number(w.loanAmount || 0) || 0,
            note: 'Paid to worker'
        });
    }
    if (addedLoan > 0) {
        recordPaymentHistoryEntry(w, {
            type: 'loan_given',
            amount: addedLoan,
            previousLoanAmount,
            newLoanAmount: Number(w.loanAmount || 0) || 0
        });
    }
    if (deductLoan > 0) {
        recordPaymentHistoryEntry(w, {
            type: 'loan_deduction',
            amount: deductLoan,
            previousLoanAmount,
            newLoanAmount: Number(w.loanAmount || 0) || 0,
            note: 'Deducted from Loan using earnings'
        });
    }

    logActivity(t('activity.loggedPayment', { name: w.name, pay: paid, loan: addedLoan }));
    saveState();
    window.toggleModal('payment-modal');
    workerStatsCache.delete(id);
    renderPaymentsTable();
    renderDashboard();
    showToast(t('payments.paymentUpdated'));
};

window.openBreakdownModal = function (id) {
    const w = state.workers.find(x => x.id === id);
    if (!w) return;
    if (currentUser?.isGuest && w.createdBy !== currentUser.username) {
        showToast(t('common.accessDenied') || "Access Denied", true);
        return;
    }
    const s = calculateWorkerStats(id);
    document.getElementById('breakdown-modal-title').innerText = t('breakdown.titleWithWorker', { worker: w.name });

    const renderAttendancePreviewRow = item => {
        const previewLabel = item.label;
        return `
            <div style="display:flex; justify-content:space-between; gap:12px; padding:8px 0; border-bottom:1px solid var(--border);">
                <div>
                    <div style="font-weight:600; color:var(--text-strong);">${escapeHtml(formatDateToDDMMYYYY(item.date))}</div>
                    <div style="font-size:0.8rem; color:var(--text-muted);">${escapeHtml(previewLabel)}</div>
                </div>
                <div style="text-align:right;">
                    <div style="font-weight:700; color:var(--primary);">${formatCurrency(item.amount)}</div>
                    <div style="font-size:0.8rem; color:var(--text-muted);">${escapeHtml(window.formatLocalizedDayCount ? window.formatLocalizedDayCount(item.days) : String(item.days))}</div>
                </div>
            </div>
        `;
    };

    const worker = state.workers.find(x => x.id === id);
    const settlementMeta = getWorkerSettlementMeta(worker);
    const extraWagesTotal = roundCurrency(
        (worker.overtime || [])
            .filter(entry => {
                const d = parseImportedDate(entry?.date);
                return !d || !isWorkerDateSettled(worker, d, settlementMeta);
            })
            .reduce((sum, entry) => sum + (Number(entry?.amount) || 0), 0)
    );

    let breakdownHtml = '<div style="margin-top:20px; border-top:1px solid var(--border); padding-top:16px;">';
    breakdownHtml += `<h4 style="margin-bottom:12px; color:var(--text-strong);">${t('breakdown.sectionTitle')}</h4>`;
    breakdownHtml += '<div style="display:grid; gap:12px;">';

    const farmBreakdown = Array.isArray(s.farmBreakdown) ? s.farmBreakdown : [];
    if (farmBreakdown.length) {
        breakdownHtml += farmBreakdown.map((farmSummary, index) => {
            const previewEntries = farmSummary.entries.slice(0, 3);
            const hiddenEntries = farmSummary.entries.slice(3);
            const domKey = toBreakdownDomKey(`${id}_${farmSummary.farmId || 'farm'}_${index}`);
            return `
                <div style="border:1px solid var(--border); border-radius:14px; background:var(--bg-1); padding:16px;">
                    <div style="display:flex; justify-content:space-between; gap:16px; align-items:flex-start; margin-bottom:12px;">
                        <div>
                            <h5 style="margin:0 0 4px 0; color:var(--text-strong); font-size:1rem;">${escapeHtml(farmSummary.farmName)}</h5>
                            <div style="font-size:0.85rem; color:var(--text-muted);">
                                ${escapeHtml(t('payments.unpaidDays'))}: <strong>${escapeHtml(window.formatLocalizedDayCount ? window.formatLocalizedDayCount(farmSummary.displayDays) : String(farmSummary.displayDays))}</strong>
                            </div>
                        </div>
                        <div style="text-align:right;">
                            <div style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(t('payments.pending'))}</div>
                            <div style="font-size:1rem; font-weight:700; color:var(--primary);">${formatCurrency(farmSummary.displayAmount)}</div>
                        </div>
                    </div>
                    <div style="font-size:0.9rem;">${previewEntries.map(renderAttendancePreviewRow).join('')}</div>
                    ${hiddenEntries.length ? `
                        <div id="breakdown-extra-${domKey}" style="display:none; font-size:0.9rem;">${hiddenEntries.map(renderAttendancePreviewRow).join('')}</div>
                        <button
                            type="button"
                            id="breakdown-toggle-${domKey}"
                            class="btn btn-secondary"
                            data-expanded="false"
                            style="margin-top:12px; width:100%;"
                            onclick="window.toggleBreakdownAttendance('${domKey}')"
                        >${escapeHtml(t('common.showMore'))}</button>
                    ` : ''}
                </div>
            `;
        }).join('');
    } else {
        breakdownHtml += `<p style="color:var(--text-muted); padding:10px 0;">${t('breakdown.noAttendance')}</p>`;
    }

    if (extraWagesTotal > 0) {
        breakdownHtml += `
            <div style="border:1px dashed var(--border); border-radius:14px; background:var(--bg-1); padding:16px;">
                <div style="display:flex; justify-content:space-between; gap:16px; align-items:center;">
                    <div>
                        <h5 style="margin:0 0 4px 0; color:var(--text-strong); font-size:1rem;">${escapeHtml(t('breakdown.extraWages'))}</h5>
                        <div style="font-size:0.85rem; color:var(--text-muted);">${escapeHtml(t('payments.pending'))}</div>
                    </div>
                    <div style="font-size:1rem; font-weight:700; color:var(--primary);">${formatCurrency(extraWagesTotal)}</div>
                </div>
            </div>
        `;
    }

    breakdownHtml += '</div></div>';

    document.getElementById('breakdown-content').innerHTML = `
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:16px;">
            <p>${t('payments.unpaidDays')}: <strong>${window.formatCountValue ? window.formatCountValue(s.unpaidDays) : s.unpaidDays}</strong></p>
            <p>${t('payments.earned')}: <strong>${formatCurrency(s.unpaidEarnings)}</strong></p>
            <p>${t('workerModal.initialDebt')}: <strong>${formatCurrency(s.initialDebt)}</strong></p>
            <p>${t('payments.paid')}: <strong>${formatCurrency(s.paidAmount)}</strong></p>
            <p>${t('payments.loans')}: <strong>${formatCurrency(Math.max(0, s.loanAmount || 0))}</strong></p>
        </div>
        <p style="margin-top:12px; font-size:1.1rem; color:var(--primary); border-top:1px solid var(--border); padding-top:12px;">${t('payments.unpaidBalance')}: <strong>${formatCurrency(s.pendingAmount)}</strong></p>
        ${breakdownHtml}
    `;
    window.toggleModal('breakdown-modal');
};

window.toggleBreakdownAttendance = function (domKey) {
    const extraRows = document.getElementById(`breakdown-extra-${domKey}`);
    const toggleButton = document.getElementById(`breakdown-toggle-${domKey}`);
    if (!extraRows || !toggleButton) return;
    const expanded = toggleButton.getAttribute('data-expanded') === 'true';
    extraRows.style.display = expanded ? 'none' : 'block';
    toggleButton.setAttribute('data-expanded', expanded ? 'false' : 'true');
    toggleButton.textContent = expanded ? t('common.showMore') : t('common.showLess');
};

window.deleteExtraWage = function (wId, eId) {
    if (!confirm(t('breakdown.deleteConfirm'))) return;
    const w = state.workers.find(x => x.id === wId);
    if (w && w.overtime) {
        w.overtime = w.overtime.filter(x => x.id !== eId);
        saveState();
        window.openBreakdownModal(wId); // Refresh
    }
};

window.deleteFarm = function () {
    const id = document.getElementById('farm-id').value;
    if (!id || !confirm(t('farmModal.deleteConfirm'))) return;
    
    // Remove the farm from the list
    state.farms = state.farms.filter(x => x.id !== id);
    
    // FIX: Deep Deletion - Completely scrub the deleted farm from all attendance data
    if (state.attendance) {
        Object.keys(state.attendance).forEach(date => {
            if (state.attendance[date][id] !== undefined) {
                delete state.attendance[date][id];
                // Clean up empty date nodes
                if (Object.keys(state.attendance[date]).length === 0) {
                    delete state.attendance[date];
                }
            }
        });
    }

    const farmSelect = document.getElementById('attendance-farm-select');
    if (farmSelect && farmSelect.value === id) farmSelect.value = '';
    
    logActivity(t('activity.deletedFarm'));
    
    // Force immediate hard sync to Firestore to purge deleted data (bypassing merge:true)
    state = sanitizeStateForPersistence(state);
    if (isHydrated && currentUser && !currentUser.isDemo) {
        clearTimeout(firestoreSyncTimer);
        syncStateToFirestore(state, { merge: false }).catch(e => console.error("Sync Error", e));
    }
    
    saveState();
    window.toggleModal('farm-modal');
    renderAll();
};

window.saveProfile = async function () {
    if (!currentUser) return;
    const profileStatus = document.getElementById('profile-status');
    const previousLanguage = currentUser.language || window.appLanguage || 'en';
    const allowedThemes = getAllowedThemes(currentUser);
    const selectedTheme = normalizeTheme(document.getElementById('profile-theme')?.value || localStorage.getItem('appTheme') || allowedThemes[0] || DEFAULT_THEME);
    const data = {
        fullName: document.getElementById('profile-name')?.value.trim() || '',
        phone: document.getElementById('profile-phone')?.value.trim() || '',
        language: document.getElementById('profile-language')?.value || currentUser.language || 'en',
        theme: allowedThemes.includes(selectedTheme) ? selectedTheme : (allowedThemes[0] || DEFAULT_THEME),
        bankName: document.getElementById('profile-bank-name')?.value.trim() || '',
        accountNum: document.getElementById('profile-acc-no')?.value.trim() || '',
        ifsc: document.getElementById('profile-ifsc')?.value.trim() || ''
    };
    try {
        if (!currentUser.isDemo) {
            await db.collection('users').doc(currentUser.username).set(data, { merge: true });
        }
        currentUser = { ...currentUser, ...data };
        setSession(currentUser);
        applyTheme(data.theme); // Update theme immediately
        if (data.language !== previousLanguage) setLanguage(data.language, { rerender: true });
        const successMessage = t('profile.saved');
        if (profileStatus) {
            profileStatus.innerText = successMessage;
            profileStatus.style.display = 'none';
            profileStatus.style.color = 'var(--text-success)';
        }
        window.activateSection('dashboard');
        updateGreetings();
        showToast(successMessage);
    } catch (e) {
        if (profileStatus) {
            profileStatus.innerText = t('profile.error');
            profileStatus.style.display = 'block';
            profileStatus.style.color = 'var(--danger)';
        }
        showToast(t('profile.error'), true);
    }
};

window.clearAllPayments = function () {
    if (!currentUser?.isAdmin) return showToast(t('admin.onlyAdminsClearPayments', true));
    if (!confirm(t('admin.clearPaymentsConfirm'))) return;
    if (!confirm(t('admin.clearPaymentsFinal'))) return;
    state.workers = state.workers.map(worker => ({
        ...worker,
        paidAmount: 0,
        loanAmount: worker.initialDebt || 0,
        settledPeriods: []
    }));
    state.paymentHistory = [];
    workerStatsCache.clear();
    logActivity(t('activity.clearedAllPayments'));
    
    // Force immediate hard sync to Firestore to purge cleared lists
    state = sanitizeStateForPersistence(state);
    if (isHydrated && currentUser && !currentUser.isDemo) {
        clearTimeout(firestoreSyncTimer);
        syncStateToFirestore(state, { merge: false }).catch(e => console.error("Sync Error", e));
    }
    
    saveState();
    renderAll();
    showToast(t('admin.paymentsCleared'));
};

window.onLanguageChanged = function (_language, options) {
    populateProfileForm();
    refreshAdminPanels();
    refreshAdminUserFormText();
    if (options?.rerender === false) return;
    renderAll();
};

// === RECOVERY SYSTEM ===
window.showRecoveryPanel = function () {
    const panel = document.getElementById('recovery-panel');
    if (panel) {
        panel.style.display = 'block';
        panel.setAttribute('aria-hidden', 'false');
    }
};

window.hideRecoveryPanel = function () {
    const panel = document.getElementById('recovery-panel');
    if (panel) {
        panel.style.display = 'none';
        panel.setAttribute('aria-hidden', 'true');
    }
};

window.downloadFullBackup = function () {
    try {
        // Download live state directly — not from stale localStorage cache
        const mainData = sanitizeStateForPersistence(state);
        const googleSheetsConfig = sanitizeGoogleSheetsConfig(
            mainData.googleSheetsConfig,
            getLegacyGoogleSheetsConfig()
        );
        const backupData = {
            timestamp: new Date().toISOString(),
            mainData,
            googleSheetsConfig,
            webhookUrl: googleSheetsConfig.webhookUrl,
            lastSync: googleSheetsConfig.lastSyncAt,
            version: APP_VERSION
        };

        const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `chandragiri_complete_backup_${Date.now()}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        showToast(t('recovery.fullBackupDownloaded'));
    } catch (error) {
        showToast(t('recovery.backupFailed', { message: error.message }), true);
    }
};

window.restoreFromBackup = function (event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function (e) {
        try {
            const backup = JSON.parse(e.target.result);
            if (confirm(t('recovery.overwriteConfirm'))) {
                const restoredGoogleSheetsConfig = sanitizeGoogleSheetsConfig(
                    backup.googleSheetsConfig,
                    {
                        webhookUrl: backup.webhookUrl,
                        lastSyncAt: backup.lastSync
                    }
                );
                const restoredData = backup.mainData || backup;
                const restoredState = sanitizeStateForPersistence({
                    ...restoredData,
                    googleSheetsConfig: restoredGoogleSheetsConfig
                });
                // Push directly to Firestore — not to localStorage
                syncStateToFirestore(restoredState, { merge: false })
                    .then(() => {
                        showToast(t('recovery.restoredReloading'));
                        setTimeout(() => window.location.reload(), 2000);
                    })
                    .catch(err => showToast(t('recovery.backupFailed', { message: err.message }), true));
            }
        } catch (error) {
            showToast(t('recovery.invalidBackupFile'), true);
        }
    };
    reader.readAsText(file);
    event.target.value = '';
};

// checkDataOnLoad is no longer needed — business data is not stored in localStorage.
window.checkDataOnLoad = function () { return true; };
// === END RECOVERY SYSTEM ===

// --- Initialization ---
function showLoginScreen() {
    const loginScreen = document.getElementById('login-screen');
    const mainContainer = document.getElementById('main-container');
    if (loginScreen) loginScreen.style.display = 'flex';
    if (mainContainer) mainContainer.style.display = 'none';
    showLoading(false);
}

document.addEventListener('DOMContentLoaded', () => {
    initializeLoginPasswordToggle();
    normalizeEnglishUiCopies();
    sanitizeStaticUiText();
    let savedTheme = document.documentElement.getAttribute('data-theme') || DEFAULT_THEME;
    try { savedTheme = localStorage.getItem('appTheme') || savedTheme; } catch (_error) {
        console.warn('Unable to read saved theme; using default.', _error);
    }
    applyTheme(savedTheme);

    showLoading(true);

    if (typeof firebase !== 'undefined' && firebase.auth) {
        firebase.auth().onAuthStateChanged(async (authUser) => {
            if (authUser) {
                const username = authUser.email.split('@')[0];
                try {
                    const snap = await db.collection('users').doc(username).get();
                    if (snap.exists) {
                        const d = snap.data();
                        
                        if (d.accessExpiry && Date.now() > d.accessExpiry) {
                            showToast('Access expired', true);
                            firebase.auth().signOut().catch(err => console.warn(err));
                            clearSession();
                            showLoginScreen();
                            return;
                        }
                        
                        currentUser = sanitizeUserForSession({ ...d, username });
                        setSession(currentUser);

                        const allowedT = getAllowedThemes(currentUser);
                        let activeTheme = normalizeTheme(currentUser.theme || localStorage.getItem('appTheme') || DEFAULT_THEME);
                        if (!allowedT.includes(activeTheme)) activeTheme = allowedT[0] || DEFAULT_THEME;
                        applyTheme(activeTheme);

                        setLanguage(currentUser.language || 'en', { rerender: false });
                        document.getElementById('login-screen').style.display = 'none';
                        document.getElementById('main-container').style.display = 'block';
                        applyPermissions(currentUser.permissions || {});
                        loadState();
                    } else {
                        firebase.auth().signOut().catch(err => console.warn(err));
                        clearSession();
                        showLoginScreen();
                    }
                } catch (e) {
                    console.error("Auto login failed:", e);
                    const session = getValidSession();
                    if (session && session.username === username) {
                        currentUser = session;
                        document.getElementById('login-screen').style.display = 'none';
                        document.getElementById('main-container').style.display = 'block';
                        applyPermissions(currentUser.permissions || {});
                        loadState();
                    } else {
                        showLoginScreen();
                    }
                }
            } else {
                const session = getValidSession();
                if (session) {
                    currentUser = session;
                    document.getElementById('login-screen').style.display = 'none';
                    document.getElementById('main-container').style.display = 'block';
                    applyPermissions(currentUser.permissions || {});
                    loadState();
                } else {
                    clearSession();
                    showLoginScreen();
                }
            }
        });
    } else {
        const session = getValidSession();
        if (session && session.isDemo) {
            currentUser = session;
            document.getElementById('login-screen').style.display = 'none';
            document.getElementById('main-container').style.display = 'block';
            applyPermissions(currentUser.permissions || {});
            loadState();
        } else {
            showLoginScreen();
        }
    }

    // Bind Navigation Listeners
    document.querySelectorAll('.nav-btn[data-target]').forEach(btn => {
        btn.addEventListener('click', () => {
            window.activateSection(btn.getAttribute('data-target'));
            window.closeMobileSidebar();
        });
    });

    // Set default attendance date if not set
    const attDate = document.getElementById('attendance-date');
    if (attDate && !attDate.value) attDate.value = getTodayLocalISO();
    const attDateEnd = document.getElementById('attendance-date-end');
    if (attDateEnd && !attDateEnd.value) attDateEnd.value = getTodayLocalISO();
    if (attDateEnd) {
        attDateEnd.addEventListener('change', () => {
            renderAttendanceSummary();
        });
    }
    const farmSelect = document.getElementById('attendance-farm-select');
    if (farmSelect) {
        farmSelect.addEventListener('change', () => {
            if (currentUser?.permissions?.canEdit) renderAttendanceView();
            else renderAttendanceSummary();
        });
    }
    const profileLanguage = document.getElementById('profile-language');
    if (profileLanguage) {
        profileLanguage.addEventListener('change', () => {
            setLanguage(profileLanguage.value, { rerender: true });
        });
    }
    const farmForm = document.getElementById('add-farm-form');
    if (farmForm) farmForm.addEventListener('submit', event => { event.preventDefault(); window.saveFarm(); });
    const workerForm = document.getElementById('add-worker-form');
    if (workerForm) workerForm.addEventListener('submit', event => { event.preventDefault(); window.saveWorker(); });
    const paymentForm = document.getElementById('add-payment-form');
    if (paymentForm) paymentForm.addEventListener('submit', event => { event.preventDefault(); window.settleWorkerPayment(); });

    // Bug 5 fix: The payment-settle-attendance checkbox and payment-settle-date-container
    // were non-functional (empty container, no settlement logic in settleWorkerPayment).
    // The event listener and the empty shell div have been removed to avoid confusing users.

    // Initialize recovery file input
    const restoreInput = document.getElementById('restore-file-input');
    if (restoreInput) restoreInput.addEventListener('change', window.restoreFromBackup);

    // Check data integrity on page load
    setTimeout(() => {
        if (!window.checkDataOnLoad()) {

        }
    }, 1000);

    // Absolute last-resort: hide splash after 5 seconds no matter what
    setTimeout(() => {
        const splash = document.getElementById('splash-screen');
        if (splash && splash.style.display !== 'none') {
            showLoading(false);
            if (!isHydrated) {
                isHydrated = true;
                renderAll();
            }
        }
    }, 5000);
});

function showToast(message, isError = false) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast' + (isError ? ' error' : '');
    toast.innerHTML =
        '<span class="toast-icon">' + (isError ? '&#9888;' : '&#10003;') + '</span>' +
        '<span>' + escapeHtml(message) + '</span>';
    container.appendChild(toast);
    requestAnimationFrame(() => {
        requestAnimationFrame(() => { toast.classList.add('active'); });
    });
    setTimeout(() => {
        toast.classList.remove('active');
        setTimeout(() => toast.remove(), 400);
    }, 3500);
}

window.showToast = showToast;

function updateGreetings() {
    const greetEl = document.querySelector('.greeting-text');
    if (!greetEl || !currentUser) return;
    const name = currentUser.fullName || currentUser.username || '';
    greetEl.innerText = name
        ? t('dashboard.greeting', { name })
        : t('dashboard.overview');
}

// --- AI Chat Logic ---

/**
 * Load AI config (Gemini API keys) from Firestore into memory.
 * Called after login/hydration so all users share admin-saved keys.
 */
function parseGeminiApiKeys(value) {
    const rawValues = (Array.isArray(value) ? value : [value])
        .flatMap(item => String(item || '').split(/[\n,;]+/g));
    const seen = new Set();
    return rawValues
        .map(cleanText)
        .filter(Boolean)
        .filter(key => {
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
}

async function loadAiConfig() {
    if (!currentUser) return _cachedAiKeys;
    if (_aiConfigLoadPromise) return _aiConfigLoadPromise;

    _aiConfigLoadPromise = (async () => {
        try {
            const snap = await db.collection('appSettings').doc('aiConfig').get();
            if (snap.exists) {
                const data = snap.data();
                const keys = parseGeminiApiKeys(data.geminiKeys || []);
                _cachedAiKeys = keys;
                console.log('[AI] Loaded', keys.length, 'API key(s) from Firestore.');
            } else {
                _cachedAiKeys = [];
                console.log('[AI] No AI config found in Firestore yet.');
            }
        } catch (e) {
            console.warn('[AI] Could not load AI config from Firestore.', e.message);
            recordSystemProblem('AI configuration', e?.message || 'Could not load Gemini API keys from Firestore.', { severity: 'warning' });
            try {
                localStorage.removeItem('chandragiri_gemini_keys');
            } catch (_error) {
                // Best effort cleanup only.
            }
        }
        return _cachedAiKeys;
    })();

    try {
        return await _aiConfigLoadPromise;
    } finally {
        _aiConfigLoadPromise = null;
    }
}

async function getAiKeysForRequest() {
    if (_cachedAiKeys.length > 0) return _cachedAiKeys;
    return loadAiConfig();
}

/**
 * Auto-save current in-memory keys to Firestore when AI goes offline.
 * Only runs once per session and only if admin is logged in.
 * This preserves unsaved key changes if the AI service becomes unavailable.
 */
async function _autoSaveAiKeysOnOffline() {
    if (_aiOfflineDetected) return; // Already ran once this session.
    if (!currentUser?.isAdmin) return; // Only admin can save keys.
    if (_cachedAiKeys.length === 0) return; // Nothing to save.
    _aiOfflineDetected = true; // Set flag immediately to prevent re-entry.
    try {
        await db.collection('appSettings').doc('aiConfig').set(
            { geminiKeys: _cachedAiKeys, updatedAt: Date.now(), updatedBy: currentUser.username },
            { merge: true }
        );
        console.log('[AI] Auto-saved keys to Firestore on AI offline detection.');
    } catch (e) {
        console.warn('[AI] Auto-save on offline failed:', e.message);
    }
}

window.toggleAiSettings = function(force) {
    // ADMIN-ONLY: Non-admin users cannot open the AI settings drawer.
    if (!currentUser?.isAdmin) return;

    const settings = document.getElementById('ai-chat-settings');
    if (settings) {
        if (typeof force === 'boolean') {
            settings.classList.toggle('open', force);
        } else {
            settings.classList.toggle('open');
        }
    }

    // Load existing keys into the textarea if opening (from in-memory cache).
    const input = document.getElementById('ai-chat-api-key');
    if (input && settings && settings.classList.contains('open')) {
        input.value = _cachedAiKeys.join('\n');
    }
};

// Supports the chat header's minimize control and the floating-chat layout.
window.toggleAiChat = function(force) {
    const chatWindow = document.getElementById('ai-chat-window');
    if (!chatWindow) return;
    const isOpen = typeof force === 'boolean' ? force : !chatWindow.classList.contains('open');
    chatWindow.classList.toggle('open', isOpen);
};

window.saveAiApiKey = async function() {
    // ADMIN-ONLY: Only admin can save API keys.
    if (!currentUser?.isAdmin) {
        showToast('Only the admin can save API keys.', true);
        return;
    }
    const input = document.getElementById('ai-chat-api-key');
    if (!input) return;
    const keys = parseGeminiApiKeys(input.value);
    // Update in-memory cache immediately.
    _cachedAiKeys = keys;
    // Ensure old unsafe local storage keys are removed
    localStorage.removeItem('chandragiri_gemini_keys');
    // Reset offline detection flag so auto-save can re-arm if needed after a key change.
    _aiOfflineDetected = false;
    try {
        // Persist to Firestore so all users get the new keys.
        await db.collection('appSettings').doc('aiConfig').set(
            { geminiKeys: keys, updatedAt: Date.now(), updatedBy: currentUser.username },
            { merge: true }
        );
        showToast('API Keys saved and synced to all accounts!');
    } catch (e) {
        console.warn('[AI] Failed to save API keys to Firestore:', e.message);
        showToast('Keys saved locally but cloud sync failed. Check Firestore rules.', true);
    }
    window.toggleAiSettings(false);
};

let aiChatHistory = [];
let pendingAiAction = null;

const AI_CONFIRMATION_APPROVALS = new Set(['yes', 'y', 'confirm', 'ok', 'okay', 'sure', 'do it', 'proceed']);
const AI_CONFIRMATION_REJECTIONS = new Set(['no', 'n', 'cancel', 'stop', 'dont', "don't", 'do not']);
const AI_MUTATING_TOOL_NAMES = new Set([
    'markAttendance',
    'addWorker',
    'updateWorker',
    'deleteWorker',
    'addFarm',
    'deleteFarm',
    'recordPayment',
    'giveLoan',
    'repayLoan',
    'clearAttendance',
    'triggerBackup',
    'syncGoogleSheets',
    'setTheme',
    'setLanguage'
]);

function formatAiToolArgs(args = {}) {
    return Object.entries(args || {})
        .filter(([, value]) => value !== undefined && value !== null && cleanText(value) !== '')
        .map(([key, value]) => `${key}: ${value}`)
        .join(', ');
}

function getAiActionLabel(name, args = {}) {
    switch (name) {
        case 'markAttendance':
            return `mark ${args.workerName || 'worker'} as ${args.value || 'attendance'} at ${args.farmName || 'farm'} on ${args.dateStr || getTodayLocalISO()}`;
        case 'addWorker':
            return `create worker ${args.name || '(name missing)'}`;
        case 'updateWorker':
            return `update worker ${args.workerName || '(worker missing)'}`;
        case 'deleteWorker':
            return `delete worker ${args.workerName || '(worker missing)'}`;
        case 'addFarm':
            return `create farm ${args.name || '(name missing)'}`;
        case 'deleteFarm':
            return `delete farm ${args.farmName || '(farm missing)'}`;
        case 'recordPayment':
            return `record payment of ${formatCurrency(Number(args.amount) || 0)} for ${args.workerName || 'worker'}`;
        case 'giveLoan':
            return `give loan of ${formatCurrency(Number(args.amount) || 0)} to ${args.workerName || 'worker'}`;
        case 'repayLoan':
            return `record loan repayment of ${formatCurrency(Number(args.amount) || 0)} for ${args.workerName || 'worker'}`;
        case 'clearAttendance':
            return `clear attendance for ${args.farmName || 'farm'} on ${args.dateStr || '(date missing)'}`;
        case 'triggerBackup':
            return 'create/download a full Excel backup';
        case 'syncGoogleSheets':
            return 'sync data to Google Sheets';
        case 'setTheme':
            return `change theme to ${args.theme || '(theme missing)'}`;
        case 'setLanguage':
            return `change language to ${args.language || '(language missing)'}`;
        default:
            return `${name}${formatAiToolArgs(args) ? ` (${formatAiToolArgs(args)})` : ''}`;
    }
}

function appendAiAssistantMessage(message, options = {}) {
    const msgContainer = document.getElementById('ai-chat-messages');
    if (!msgContainer) return;
    const formattedHtml = escapeHtml(message)
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.*?)\*/g, '<em>$1</em>')
        .replace(/\n/g, '<br/>');

    const aiRow = document.createElement('div');
    aiRow.className = 'ai-chat-row assistant';
    aiRow.innerHTML = `
        <div class="ai-chat-row-avatar"${options.error ? ' style="color:red;border-color:red;"' : ''}>${options.error ? '!' : '<img src="logo-clean.png" alt="AI">'}</div>
        <div class="ai-chat-row-content ai-chat-bubble assistant">
            ${formattedHtml}
        </div>
    `;
    msgContainer.appendChild(aiRow);
    msgContainer.scrollTop = msgContainer.scrollHeight;
}

function isAiConfirmationApproval(text) {
    const answer = cleanText(text).toLowerCase().replace(/[.!?]+$/g, '');
    return AI_CONFIRMATION_APPROVALS.has(answer) ||
        Array.from(AI_CONFIRMATION_APPROVALS).some(token => answer.startsWith(`${token} `));
}

function isAiConfirmationRejection(text) {
    const answer = cleanText(text).toLowerCase().replace(/[.!?]+$/g, '');
    return AI_CONFIRMATION_REJECTIONS.has(answer) ||
        Array.from(AI_CONFIRMATION_REJECTIONS).some(token => answer.startsWith(`${token} `));
}

async function callGeminiApi(prompt, contextStr, toolsConfig) {
    // Keys come from the Firestore-synced in-memory cache, NOT from localStorage.
    // This ensures all accounts always use the same admin-saved keys.
    const keys = await getAiKeysForRequest();

    if (keys.length === 0) {
        return { error: true, message: "No API keys configured. Please ask an admin to add them in Settings." };
    }

    // Prepare messages payload
    const contents = [...aiChatHistory];
    contents.push({ role: "user", parts: [{ text: prompt }] });

    const payload = {
        systemInstruction: {
            parts: [{ text: contextStr }]
        },
        contents: contents,
        tools: toolsConfig ? [toolsConfig] : []
    };

    let lastError = null;

    // Try each key sequentially
    for (const key of keys) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${key}`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            if (res.ok) {
                const data = await res.json();
                // AI is back online — reset the offline detection flag so auto-save
                // can re-arm itself if the connection drops again later.
                _aiOfflineDetected = false;
                return { success: true, data };
            }

            const errData = await res.json().catch(() => ({}));
            console.warn(`API Key failed (status ${res.status}):`, errData);
            lastError = `Status ${res.status}`;

            // If it's a 400 it might be a payload error, but we try the next key just in case.
        } catch (e) {
            console.warn('Network error trying key:', e);
            lastError = e.message;
        }
    }

    // All keys failed — AI is offline or unavailable.
    // Auto-save keys to Firestore once per session (admin only) so no key
    // changes are lost if the AI became unavailable mid-session.
    _autoSaveAiKeysOnOffline();
    recordSystemProblem('AI assistant', `Gemini request failed for all configured keys. Last error: ${lastError || 'Unknown error'}`, { severity: 'error' });

    return { error: true, message: "Try again later" };
}

function generateId() {
    return Math.random().toString(36).slice(2, 9) + Date.now();
}

function collectDataIntegrityIssues(sourceState = state) {
    const issues = [];
    const addIssue = message => {
        if (issues.length < 8) issues.push(message);
    };

    if (!sourceState || typeof sourceState !== 'object') {
        addIssue('App state is not available.');
        return issues;
    }

    const workers = Array.isArray(sourceState.workers) ? sourceState.workers : [];
    const farms = Array.isArray(sourceState.farms) ? sourceState.farms : [];
    const attendance = sourceState.attendance && typeof sourceState.attendance === 'object' ? sourceState.attendance : {};

    if (!Array.isArray(sourceState.workers)) addIssue('Workers list is not loaded correctly.');
    if (!Array.isArray(sourceState.farms)) addIssue('Farms list is not loaded correctly.');
    if (!sourceState.attendance || typeof sourceState.attendance !== 'object') addIssue('Attendance records are not loaded correctly.');

    const workerIds = new Set(workers.map(w => cleanText(w?.id)).filter(Boolean));
    const farmIds = new Set(farms.map(f => cleanText(f?.id)).filter(Boolean));
    const deletedWorkerIds = new Set(Object.keys(sourceState.deletedWorkers || {}));

    workers.forEach((worker, index) => {
        if (!worker?.id) addIssue(`Worker row ${index + 1} is missing an ID.`);
        if (!cleanText(worker?.name)) addIssue(`Worker ${worker?.id || index + 1} is missing a name.`);
        if (Number(worker?.dailyWage) < 0) addIssue(`Worker ${worker?.name || worker?.id || index + 1} has a negative daily wage.`);
        if (Number(worker?.initialDebt) < 0) addIssue(`Worker ${worker?.name || worker?.id || index + 1} has negative initial debt.`);
    });

    Object.keys(attendance).forEach(date => {
        if (!isValidISODateKey(date)) addIssue(`Attendance has an invalid date key: ${date}.`);
        const farmMap = attendance[date];
        if (!farmMap || typeof farmMap !== 'object') {
            addIssue(`Attendance for ${date} is not structured correctly.`);
            return;
        }
        Object.keys(farmMap).forEach(farmId => {
            if (farmIds.size && !farmIds.has(farmId)) addIssue(`Attendance references missing farm ID ${farmId} on ${date}.`);
            const workerMap = farmMap[farmId];
            if (!workerMap || typeof workerMap !== 'object') {
                addIssue(`Attendance for farm ${farmId} on ${date} is not structured correctly.`);
                return;
            }
            Object.keys(workerMap).forEach(workerId => {
                if (deletedWorkerIds.has(workerId)) addIssue(`Attendance still references deleted worker ID ${workerId} on ${date}.`);
                else if (workerIds.size && !workerIds.has(workerId)) addIssue(`Attendance references missing worker ID ${workerId} on ${date}.`);
            });
        });
    });

    return issues;
}

function collectSystemHealthDiagnostics() {
    const diagnostics = [];
    const addDiagnostic = (severity, area, message) => {
        diagnostics.push({ severity, area, message: maskSensitiveText(message) });
    };

    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    const sheetsConfig = getGoogleSheetsConfig();

    if (!currentUser) addDiagnostic('warning', 'Session', 'No active user session is available.');
    if (!online) addDiagnostic('error', 'Network', 'The browser reports that it is offline.');
    if (!isHydrated) addDiagnostic('warning', 'Data loading', 'App data has not finished loading yet, so answers may be incomplete.');
    if (isUsingLocalFallback) addDiagnostic('warning', 'Cloud sync', 'The app is using fallback data because fresh cloud data was not available.');
    if (hasPendingLocalChanges) addDiagnostic('warning', 'Cloud sync', 'There are local changes waiting to be confirmed by Firestore.');
    if (currentUser?.isDemo) addDiagnostic('info', 'Demo account', 'This is a sandbox demo session; changes do not write to live business data.');
    if (_cachedAiKeys.length === 0) addDiagnostic('warning', 'AI configuration', 'No Gemini API keys are currently loaded in this session.');
    if (_aiOfflineDetected) addDiagnostic('warning', 'AI service', 'A recent AI request failed or the AI service appeared unavailable.');
    if (!state.weatherConfig?.lat || !state.weatherConfig?.lon) {
        addDiagnostic('warning', 'Weather', 'Weather location coordinates are not configured.');
    } else if (!state.lastWeather) {
        addDiagnostic('info', 'Weather', 'Current weather has not loaded yet.');
    }
    if (!sheetsConfig.webhookUrl) addDiagnostic('info', 'Google Sheets', 'Google Sheets sync is not configured.');

    collectDataIntegrityIssues().forEach(issue => addDiagnostic('error', 'Data integrity', issue));
    getRecentSystemProblems(5).forEach(problem => {
        const countText = problem.count > 1 ? ` (${problem.count} times)` : '';
        addDiagnostic(problem.severity, problem.source, `${problem.message}${countText}`);
    });

    if (diagnostics.length === 0) {
        addDiagnostic('ok', 'System', 'No active system problems are detected right now.');
    }

    return diagnostics.slice(0, 14);
}

function buildSystemHealthContext() {
    const diagnostics = collectSystemHealthDiagnostics();
    let ctx = "=== SYSTEM HEALTH AND PROBLEMS ===\n";
    ctx += `Logged in user: ${currentUser?.username || 'none'}${currentUser?.isAdmin ? ' (admin)' : ''}${currentUser?.isDemo ? ' (demo)' : ''}\n`;
    ctx += `Cloud data loaded: ${isHydrated ? 'yes' : 'no'}; fallback mode: ${isUsingLocalFallback ? 'yes' : 'no'}; pending cloud changes: ${hasPendingLocalChanges ? 'yes' : 'no'}\n`;
    ctx += `AI keys loaded in this session: ${_cachedAiKeys.length}; browser online: ${(typeof navigator === 'undefined' || navigator.onLine !== false) ? 'yes' : 'no'}\n`;
    ctx += "Current diagnostics:\n";
    diagnostics.forEach(item => {
        ctx += `- [${item.severity}] ${item.area}: ${item.message}\n`;
    });
    ctx += "\n";
    return ctx;
}

function getVisibleAttendanceSnapshot() {
    const visibleWorkers = window.getVisibleWorkers ? window.getVisibleWorkers() : (state.workers || []);
    const visibleFarms = window.getVisibleFarms ? window.getVisibleFarms() : (state.farms || []);
    const workerIds = new Set(visibleWorkers.map(worker => cleanText(worker?.id)).filter(Boolean));
    const farmIds = new Set(visibleFarms.map(farm => cleanText(farm?.id)).filter(Boolean));
    const workerNamesById = new Map(visibleWorkers.map(worker => [cleanText(worker?.id), cleanText(worker?.name) || cleanText(worker?.id)]));
    const farmNamesById = new Map(visibleFarms.map(farm => [cleanText(farm?.id), cleanText(farm?.name) || cleanText(farm?.id)]));
    const dates = Object.keys(state.attendance || {}).filter(isValidISODateKey).sort();
    const byDate = new Map();

    dates.forEach(date => {
        const farmMap = state.attendance?.[date] || {};
        Object.keys(farmMap).forEach(farmId => {
            if (farmIds.size && !farmIds.has(farmId)) return;
            const workerMap = farmMap[farmId] || {};
            Object.keys(workerMap).forEach(workerId => {
                if (workerIds.size && !workerIds.has(workerId)) return;
                const value = normalizeAttendanceValue(workerMap[workerId]);
                if (!hasAttendanceWork(value)) return;
                if (!byDate.has(date)) byDate.set(date, []);
                byDate.get(date).push({
                    date,
                    farmId,
                    farmName: farmNamesById.get(farmId) || t('common.deletedFarm', { id: farmId }),
                    workerId,
                    workerName: workerNamesById.get(workerId) || t('common.deletedWorker', { id: workerId }),
                    value,
                    days: attendanceValueToDays(value)
                });
            });
        });
    });

    return {
        visibleWorkers,
        visibleFarms,
        workerIds,
        dates,
        byDate
    };
}

function getAttendanceCoverageForDate(snapshot, date) {
    const entries = snapshot.byDate.get(date) || [];
    const presentWorkerIds = new Set(entries.map(entry => entry.workerId));
    const totalWorkers = snapshot.workerIds.size;
    return {
        date,
        entries,
        presentWorkerIds,
        presentCount: presentWorkerIds.size,
        totalWorkers,
        allPresent: totalWorkers > 0 && presentWorkerIds.size === totalWorkers
    };
}

function buildAttendanceHistoryAnswer(query = 'summary') {
    const snapshot = getVisibleAttendanceSnapshot();
    const workedDates = Array.from(snapshot.byDate.keys()).sort();
    if (!workedDates.length) {
        return 'No attendance records are currently available for the workers and farms you can see.';
    }

    const lastDate = workedDates[workedDates.length - 1];
    const lastCoverage = getAttendanceCoverageForDate(snapshot, lastDate);
    const allPresentDates = workedDates
        .map(date => getAttendanceCoverageForDate(snapshot, date))
        .filter(coverage => coverage.allPresent)
        .map(coverage => coverage.date);
    const lastAllPresentDate = allPresentDates[allPresentDates.length - 1] || '';
    const recentDates = workedDates.slice(-5).reverse().map(date => {
        const coverage = getAttendanceCoverageForDate(snapshot, date);
        return `- ${formatDateToDDMMYYYY(date)}: ${coverage.presentCount}/${coverage.totalWorkers} workers present`;
    }).join('\n');

    const normalizedQuery = cleanText(query).toLowerCase();
    const isAllPresentQuestion = (
        (normalizedQuery.includes('all') && normalizedQuery.includes('present')) ||
        normalizedQuery.includes('everyone present') ||
        normalizedQuery.includes('every worker present') ||
        normalizedQuery.includes('full attendance')
    );

    if (isAllPresentQuestion) {
        if (!lastAllPresentDate) {
            return `There is no recorded date where all ${lastCoverage.totalWorkers} visible workers were present.\n\nLast attendance date: ${formatDateToDDMMYYYY(lastDate)} (${lastCoverage.presentCount}/${lastCoverage.totalWorkers} workers present).`;
        }
        const coverage = getAttendanceCoverageForDate(snapshot, lastAllPresentDate);
        return `The last day when all visible workers were present was ${formatDateToDDMMYYYY(lastAllPresentDate)}.\n\nWorkers present: ${coverage.presentCount}/${coverage.totalWorkers}.`;
    }

    return `The last date attendance was recorded was ${formatDateToDDMMYYYY(lastDate)}.\n\nWorkers present that day: ${lastCoverage.presentCount}/${lastCoverage.totalWorkers}.\n\nRecent attendance dates:\n${recentDates}`;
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

function buildAiContext() {
    let ctx = "You are Chandragiri Assistant, an AI manager for a farm management app.\n";
    ctx += "Today's date is: " + new Date().toISOString().split('T')[0] + "\n";
    ctx += "Current local time is: " + new Date().toLocaleTimeString(window.getCurrentLocale?.() || undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + "\n\n";
    ctx += buildSystemHealthContext();
    
    if (state.lastWeather) {
        ctx += "=== CURRENT WEATHER ===\n";
        ctx += `Location: ${state.weatherConfig?.locationName || 'Chandragiri Estate'}\n`;
        ctx += `Temperature: ${state.lastWeather.temperature}°C\n`;
        ctx += `Condition: ${state.lastWeather.condition}\n`;
        ctx += `Wind Speed: ${state.lastWeather.windspeed} km/h\n`;
        ctx += `Observation Time: ${state.lastWeather.time}\n\n`;
    }
    
    const workers = state?.workers || [];
    const farms = state?.farms || [];
    const attendance = state?.attendance || {};
    
    ctx += "=== FARMS ===\n";
    farms.forEach(f => {
        ctx += `- ${f.name} (ID: ${f.id}, Location: ${f.location || 'N/A'})\n`;
    });
    
    ctx += "\n=== WORKERS ===\n";
    workers.forEach(w => {
        ctx += `- ${w.name} (ID: ${w.id}, Role: ${w.role || 'N/A'}, Wage: ₹${w.dailyWage || 0}, Paid: ₹${w.paidAmount || 0}, Loan Balance: ₹${w.loanAmount || 0}, Initial Debt: ₹${w.initialDebt || 0}, Phone: ${w.phone || 'N/A'}, Bank: ${w.bankName || 'N/A'}, A/C: ${w.accountNum || 'N/A'}, IFSC: ${w.ifsc || 'N/A'})\n`;
    });
    
    // Only pass recent attendance to save tokens (last 7 days)
    ctx += "\n=== RECENT ATTENDANCE ===\n";
    const dates = Object.keys(attendance).sort().slice(-7);
    dates.forEach(d => {
        ctx += `Date: ${d}\n`;
        const farmMap = attendance[d];
        for (const fId in farmMap) {
            const wMap = farmMap[fId];
            for (const wId in wMap) {
                const val = wMap[wId];
                if (val !== '0' && val !== 0 && val !== '') {
                    const w = workers.find(x => x.id === wId);
                    const f = farms.find(x => x.id === fId);
                    if (w && f) {
                        ctx += `  - ${w.name} worked at ${f.name} (Value: ${val})\n`;
                    }
                }
            }
        }
    });
    
    ctx += "\nRULES:\n";
    ctx += "1. Primarily answer the user's questions about workers, attendance, loans, details, and wages using the data above.\n";
    ctx += "2. You are also a helpful, general-purpose AI assistant (like ChatGPT). If the user asks general knowledge questions, chat, translations, coding, math, recipes, or advice unrelated to the farm, answer them friendly, accurately, and fully.\n";
    ctx += "3. You have multiple tools. USE THEM when the user asks to perform an action (e.g. add worker, update worker, delete worker, delete farm, mark attendance, record payment, give loan, repay loan, backup, sync, change theme, set language, get weather).\n";
    ctx += "4. For 'markAttendance', use the exact worker name and farm name. Value can be '1' (full), '0.5' (half), '0' (absent) or 'ot' (overtime).\n";
    ctx += "5. If asked to summarize monthly pending payouts, use the 'getPendingPayouts' tool.\n";
    ctx += "6. Use the SYSTEM HEALTH AND PROBLEMS section when the user asks about app problems, errors, sync status, AI availability, demo limitations, weather, Google Sheets, or data quality. Also mention a listed problem when it directly affects your answer or an action the user asked you to perform.\n";
    ctx += "7. Do not invent system problems. If diagnostics say there are no active problems, say that plainly. If the question is unrelated to system health and no listed problem affects the answer, answer normally without adding unnecessary warnings.\n";
    ctx += "8. When a user asks to create, update, delete, mark attendance, record payments, change settings, sync, or back up data, call the correct tool once with exact arguments. The app will ask the user for confirmation before any data-changing tool is executed.\n";
    ctx += "9. For attendance-history questions such as last attendance date, last date everyone was present, attendance coverage, or recent attendance dates, use the 'getAttendanceHistoryInsight' tool because RECENT ATTENDANCE only includes a small recent sample.\n";
    
    return ctx;
}

const aiToolsConfig = {
    functionDeclarations: [
        {
            name: "getWeather",
            description: "Get the current weather or refresh the weather for the configured location (Chandragiri Estate).",
            parameters: {
                type: "OBJECT",
                properties: {}
            }
        },
        {
            name: "markAttendance",
            description: "Mark attendance for a worker on a specific date at a specific farm.",
            parameters: {
                type: "OBJECT",
                properties: {
                    workerName: { type: "STRING", description: "Exact name of the worker." },
                    farmName: { type: "STRING", description: "Exact name of the farm." },
                    dateStr: { type: "STRING", description: "Date in YYYY-MM-DD format. Default to today if not specified." },
                    value: { type: "STRING", description: "Attendance value: '1' (Full), '0.5' (Half), '0' (Absent), 'ot' (Overtime)." }
                },
                required: ["workerName", "farmName", "dateStr", "value"]
            }
        },
        {
            name: "addWorker",
            description: "Add a new worker with all optional profile details.",
            parameters: {
                type: "OBJECT",
                properties: {
                    name: { type: "STRING", description: "Name of the new worker." },
                    dailyWage: { type: "NUMBER", description: "Daily wage in numeric format." },
                    role: { type: "STRING", description: "Role / job title of the worker (optional)." },
                    overtimeCharge: { type: "NUMBER", description: "Overtime charge rate (optional)." },
                    initialDebt: { type: "NUMBER", description: "Initial debt/balance (optional)." },
                    phone: { type: "STRING", description: "Phone number (optional)." },
                    bankName: { type: "STRING", description: "Bank name (optional)." },
                    accountNum: { type: "STRING", description: "Bank account number (optional)." },
                    ifsc: { type: "STRING", description: "Bank IFSC code (optional)." }
                },
                required: ["name", "dailyWage"]
            }
        },
        {
            name: "updateWorker",
            description: "Update details of an existing worker.",
            parameters: {
                type: "OBJECT",
                properties: {
                    workerName: { type: "STRING", description: "Exact name of the worker to update." },
                    newName: { type: "STRING", description: "New name of the worker (optional)." },
                    role: { type: "STRING", description: "Job/role of the worker (optional)." },
                    dailyWage: { type: "NUMBER", description: "Daily wage in numeric format (optional)." },
                    overtimeCharge: { type: "NUMBER", description: "Overtime charge rate (optional)." },
                    initialDebt: { type: "NUMBER", description: "Initial debt/balance (optional)." },
                    phone: { type: "STRING", description: "Phone number (optional)." },
                    bankName: { type: "STRING", description: "Bank name (optional)." },
                    accountNum: { type: "STRING", description: "Bank account number (optional)." },
                    ifsc: { type: "STRING", description: "Bank IFSC code (optional)." }
                },
                required: ["workerName"]
            }
        },
        {
            name: "deleteWorker",
            description: "Delete a worker permanently from the system.",
            parameters: {
                type: "OBJECT",
                properties: {
                    workerName: { type: "STRING", description: "Exact name of the worker to delete." }
                },
                required: ["workerName"]
            }
        },
        {
            name: "addFarm",
            description: "Add a new farm.",
            parameters: {
                type: "OBJECT",
                properties: {
                    name: { type: "STRING", description: "Name of the new farm." }
                },
                required: ["name"]
            }
        },
        {
            name: "deleteFarm",
            description: "Delete an existing farm permanently.",
            parameters: {
                type: "OBJECT",
                properties: {
                    farmName: { type: "STRING", description: "Exact name of the farm to delete." }
                },
                required: ["farmName"]
            }
        },
        {
            name: "recordPayment",
            description: "Record a payment made to a worker.",
            parameters: {
                type: "OBJECT",
                properties: {
                    workerName: { type: "STRING", description: "Exact name of the worker." },
                    amount: { type: "NUMBER", description: "Amount paid." }
                },
                required: ["workerName", "amount"]
            }
        },
        {
            name: "giveLoan",
            description: "Record a loan given to a worker.",
            parameters: {
                type: "OBJECT",
                properties: {
                    workerName: { type: "STRING", description: "Exact name of the worker." },
                    amount: { type: "NUMBER", description: "Amount of loan given." }
                },
                required: ["workerName", "amount"]
            }
        },
        {
            name: "repayLoan",
            description: "Record a loan repayment/deduction from a worker's pending wage balance.",
            parameters: {
                type: "OBJECT",
                properties: {
                    workerName: { type: "STRING", description: "Exact name of the worker." },
                    amount: { type: "NUMBER", description: "Amount of loan to repay/deduct." }
                },
                required: ["workerName", "amount"]
            }
        },
        {
            name: "clearAttendance",
            description: "Clear attendance for a specific farm on a specific date.",
            parameters: {
                type: "OBJECT",
                properties: {
                    farmName: { type: "STRING", description: "Exact name of the farm." },
                    dateStr: { type: "STRING", description: "Date in YYYY-MM-DD format." }
                },
                required: ["farmName", "dateStr"]
            }
        },
        {
            name: "getPendingPayouts",
            description: "Calculate and return the total pending payouts for all workers.",
            parameters: { type: "OBJECT", properties: {} }
        },
        {
            name: "getAttendanceHistoryInsight",
            description: "Answer read-only attendance history questions by scanning all visible attendance data, including last attendance date, last date all visible workers were present, and recent attendance coverage.",
            parameters: {
                type: "OBJECT",
                properties: {
                    query: { type: "STRING", description: "The user's attendance-history question." }
                }
            }
        },
        {
            name: "getPaymentHistory",
            description: "Retrieve transaction logs (payments, loans given, repayments) for a worker.",
            parameters: {
                type: "OBJECT",
                properties: {
                    workerName: { type: "STRING", description: "Exact name of the worker." }
                },
                required: ["workerName"]
            }
        },
        {
            name: "triggerBackup",
            description: "Trigger an Excel backup of the entire database.",
            parameters: { type: "OBJECT", properties: {} }
        },
        {
            name: "syncGoogleSheets",
            description: "Trigger a sync to Google Sheets.",
            parameters: { type: "OBJECT", properties: {} }
        },
        {
            name: "setTheme",
            description: "Change the app's visual theme.",
            parameters: {
                type: "OBJECT",
                properties: {
                    theme: { type: "STRING", description: "Theme name: 'estate-green', 'forest-sand', 'olive-cream', 'charcoal-green', 'light', or 'dark'." }
                },
                required: ["theme"]
            }
        },
        {
            name: "setLanguage",
            description: "Set the language for the user interface.",
            parameters: {
                type: "OBJECT",
                properties: {
                    language: { type: "STRING", description: "Language code: 'en' (English), 'kn' (Kannada), or 'hi' (Hindi)." }
                },
                required: ["language"]
            }
        }
    ]
};

async function executeMarkAttendance(args) {
    const { workerName, farmName, dateStr, value } = args;
    const safeDate = isValidISODateKey(dateStr) ? dateStr : getTodayLocalISO();
    const visibleWorkers = window.getVisibleWorkers ? window.getVisibleWorkers() : state.workers;
    const visibleFarms = window.getVisibleFarms ? window.getVisibleFarms() : state.farms;
    const worker = visibleWorkers.find(w => cleanText(w.name).toLowerCase() === cleanText(workerName).toLowerCase());
    const farm = visibleFarms.find(f => cleanText(f.name).toLowerCase() === cleanText(farmName).toLowerCase());
    
    if (!worker) return `Error: Worker '${workerName}' not found.`;
    if (!farm) return `Error: Farm '${farmName}' not found.`;
    
    // Check permissions
    if (typeof currentUser !== 'undefined' && currentUser && currentUser.permissions && !currentUser.permissions.canEdit) {
        return "Error: The user does not have permission to edit attendance.";
    }

    const normalizedValue = normalizeAttendanceValue(value);
    if (normalizedValue === null) {
        return `Error: Invalid attendance value '${value}'.`;
    }

    if (!isAttendanceSelectionAllowed(safeDate, farm.id, worker.id, normalizedValue)) {
        return `Error: ${worker.name} already has attendance on another farm for ${safeDate}, so this would exceed the daily limit.`;
    }

    const nextFarmEntries = { ...(state.attendance?.[safeDate]?.[farm.id] || {}) };
    if (normalizedValue === '0') delete nextFarmEntries[worker.id];
    else nextFarmEntries[worker.id] = normalizedValue;
    setAttendanceFarmEntries(safeDate, farm.id, nextFarmEntries);
    workerStatsCache.delete(worker.id);
    
    // Save to local state (which handles firestore sync if online)
    if (typeof saveState === 'function') {
        saveState();
    }
    persistAttendanceFarmToFirestore(safeDate, farm.id)
        .catch(e => console.error('AI attendance sync failed:', e));
    
    return `Successfully marked ${worker.name} as ${getAttendanceStatusLabel(normalizedValue)} at ${farm.name} on ${safeDate}.`;
}

async function executeAddWorker(args) {
    if (!currentUser?.permissions?.canEdit) return "Error: No permission to edit data.";
    const { name, dailyWage } = args;
    if (!name) return "Error: Worker name is required.";
    const newWorker = {
        id: generateId(),
        name: cleanText(name),
        role: args.role ? cleanText(args.role) : '',
        dailyWage: Number(dailyWage) || 0,
        overtimeCharge: Number(args.overtimeCharge) || 0,
        initialDebt: Number(args.initialDebt) || 0,
        phone: args.phone ? cleanText(args.phone) : '',
        bankName: args.bankName ? cleanText(args.bankName) : '',
        accountNum: args.accountNum ? cleanText(args.accountNum) : '',
        ifsc: args.ifsc ? cleanText(args.ifsc) : '',
        paidAmount: 0,
        loanAmount: 0,
        settledPeriods: [],
        overtime: [],
        createdBy: currentUser?.username || 'system',
        createdAt: Date.now()
    };
    state.workers.push(newWorker);
    if (typeof saveState === 'function') saveState();
    return `Successfully added worker ${newWorker.name} with a daily wage of ₹${newWorker.dailyWage}.`;
}

async function executeAddFarm(args) {
    if (!currentUser?.permissions?.canEdit) return "Error: No permission to edit data.";
    const { name } = args;
    if (!name) return "Error: Farm name is required.";
    const newFarm = {
        id: generateId(),
        name: cleanText(name),
        createdBy: currentUser?.username || 'system',
        createdAt: Date.now()
    };
    state.farms.push(newFarm);
    if (typeof saveState === 'function') saveState();
    return `Successfully added farm ${newFarm.name}.`;
}

async function executeRecordPayment(args) {
    if (!currentUser?.permissions?.canEdit) return "Error: No permission to edit data.";
    const { workerName, amount } = args;
    const visibleWorkers = window.getVisibleWorkers ? window.getVisibleWorkers() : state.workers;
    const worker = visibleWorkers.find(w => cleanText(w.name).toLowerCase() === cleanText(workerName).toLowerCase());
    if (!worker) return `Error: Worker '${workerName}' not found.`;
    const numAmount = Number(amount) || 0;
    if (numAmount <= 0) return "Error: Payment amount must be greater than zero.";
    
    const previousPaidAmount = Number(worker.paidAmount || 0) || 0;
    const previousLoanAmount = Number(worker.loanAmount || 0) || 0;
    
    worker.paidAmount = roundCurrency((worker.paidAmount || 0) + numAmount);
    
    if (typeof recordPaymentHistoryEntry === 'function') {
        recordPaymentHistoryEntry(worker, {
            type: 'payment',
            paidAmount: numAmount,
            previousPaidAmount,
            newPaidAmount: worker.paidAmount,
            previousLoanAmount,
            newLoanAmount: Number(worker.loanAmount || 0) || 0,
            note: 'Paid via AI assistant'
        });
    }
    
    if (typeof saveState === 'function') saveState();
    return `Successfully recorded a payment of ₹${numAmount} to ${worker.name}. Total paid is now ₹${worker.paidAmount}.`;
}

async function executeClearAttendance(args) {
    if (!currentUser?.isAdmin) return "Error: Only admins can clear attendance.";
    const { farmName, dateStr } = args;
    const farm = state.farms.find(f => f.name.toLowerCase() === farmName.toLowerCase());
    if (!farm) return `Error: Farm '${farmName}' not found.`;
    if (state.attendance[dateStr] && state.attendance[dateStr][farm.id]) {
        delete state.attendance[dateStr][farm.id];
        if (Object.keys(state.attendance[dateStr]).length === 0) {
            delete state.attendance[dateStr];
        }
        if (typeof saveState === 'function') saveState();
        return `Successfully cleared attendance for ${farm.name} on ${dateStr}.`;
    }
    return `No attendance records found for ${farm.name} on ${dateStr}.`;
}

async function executeGetPendingPayouts() {
    let summary = "Pending Payouts Summary:\n";
    const visibleWorkers = window.getVisibleWorkers ? window.getVisibleWorkers() : state.workers;
    let totalPending = 0;
    
    visibleWorkers.forEach(worker => {
        const stats = calculateWorkerStats(worker.id);
        const pending = stats.pendingAmount;
        if (pending > 0) {
            summary += `- ${worker.name}: ₹${pending} (Earned: ₹${stats.totalEarned}, Paid: ₹${stats.paidAmount}, Loan Balance: ₹${stats.loanAmount})\n`;
            totalPending += pending;
        }
    });
    summary += `\nTotal Pending: ₹${totalPending}`;
    return summary;
}

async function executeGetAttendanceHistoryInsight(args = {}) {
    return buildAttendanceHistoryAnswer(args.query || '');
}

async function executeTriggerBackup() {
    if (!currentUser?.isAdmin) return "Error: Only admins can take backups.";
    if (typeof window.backupNow === 'function') {
        window.backupNow();
        return "Backup has been successfully triggered and downloaded as an Excel file.";
    }
    return "Error: Backup function not available.";
}

async function executeSyncGoogleSheets() {
    if (!currentUser?.isAdmin && !currentUser?.permissions?.canManageBackup) {
        return "Error: No permission to sync to Google Sheets.";
    }
    if (typeof window.syncToGoogleSheets === 'function') {
        window.syncToGoogleSheets();
        return "Google Sheets sync has been initiated.";
    }
    return "Error: Google Sheets sync function not available.";
}

async function executeSetTheme(args) {
    const theme = normalizeTheme(args.theme);
    if (DEFAULT_THEME_MODES.includes(theme)) {
        if (typeof window.setTheme === 'function') {
            window.setTheme(theme);
            return `Theme successfully changed to ${theme} mode.`;
        }
    }
    return `Error: Invalid theme '${args.theme}'.`;
}

async function executeUpdateWorker(args) {
    if (!currentUser?.permissions?.canEdit) return "Error: No permission to edit data.";
    const { workerName } = args;
    const visibleWorkers = window.getVisibleWorkers ? window.getVisibleWorkers() : state.workers;
    const worker = visibleWorkers.find(w => w.name.toLowerCase() === workerName.toLowerCase());
    if (!worker) return `Error: Worker '${workerName}' not found.`;

    if (args.newName) worker.name = cleanText(args.newName);
    if (args.role !== undefined) worker.role = cleanText(args.role);
    if (args.dailyWage !== undefined) worker.dailyWage = Number(args.dailyWage) || 0;
    if (args.overtimeCharge !== undefined) worker.overtimeCharge = Number(args.overtimeCharge) || 0;
    if (args.initialDebt !== undefined) worker.initialDebt = Number(args.initialDebt) || 0;
    if (args.phone !== undefined) worker.phone = cleanText(args.phone);
    if (args.bankName !== undefined) worker.bankName = cleanText(args.bankName);
    if (args.accountNum !== undefined) worker.accountNum = cleanText(args.accountNum);
    if (args.ifsc !== undefined) worker.ifsc = cleanText(args.ifsc);

    if (typeof saveState === 'function') saveState();
    return `Successfully updated worker ${worker.name}.`;
}

async function executeDeleteWorker(args) {
    if (!currentUser?.permissions?.canEdit) return "Error: No permission to edit data.";
    const { workerName } = args;
    const visibleWorkers = window.getVisibleWorkers ? window.getVisibleWorkers() : state.workers;
    const worker = visibleWorkers.find(w => w.name.toLowerCase() === workerName.toLowerCase());
    if (!worker) return `Error: Worker '${workerName}' not found.`;
    
    const id = worker.id;
    if (!state.deletedWorkers || typeof state.deletedWorkers !== 'object') {
        state.deletedWorkers = {};
    }
    state.deletedWorkers[id] = {
        id,
        name: worker.name || '',
        deletedAt: new Date().toISOString(),
        deletedBy: currentUser?.username || 'unknown',
        workerCode: worker.workerCode || `code_${id}`
    };

    state.workers = state.workers.filter(x => x.id !== id);
    
    // Deep deletion scrubbing
    if (state.attendance) {
        Object.keys(state.attendance).forEach(date => {
            Object.keys(state.attendance[date]).forEach(farm => {
                if (state.attendance[date][farm][id] !== undefined) {
                    delete state.attendance[date][farm][id];
                    if (Object.keys(state.attendance[date][farm]).length === 0) {
                        delete state.attendance[date][farm];
                    }
                }
            });
            if (Object.keys(state.attendance[date]).length === 0) {
                delete state.attendance[date];
            }
        });
    }

    if (state.paymentHistory) {
        state.paymentHistory = state.paymentHistory.filter(entry => entry.workerId !== id);
    }

    if (state.extraWages && state.extraWages[id]) {
        delete state.extraWages[id];
    }

    logActivity(`Deleted worker ${worker.name} via AI assistant`);
    
    // Force immediate hard sync to Firestore to purge deleted data (bypassing merge:true)
    state = sanitizeStateForPersistence(state);
    if (isHydrated && currentUser && !currentUser.isDemo) {
        clearTimeout(firestoreSyncTimer);
        syncStateToFirestore(state, { merge: false }).catch(e => console.error("Sync Error", e));
    }
    
    if (typeof saveState === 'function') saveState();
    return `Successfully deleted worker ${worker.name}.`;
}

async function executeDeleteFarm(args) {
    if (!currentUser?.permissions?.canEdit) return "Error: No permission to edit data.";
    const { farmName } = args;
    const visibleFarms = window.getVisibleFarms ? window.getVisibleFarms() : state.farms;
    const farm = visibleFarms.find(f => f.name.toLowerCase() === farmName.toLowerCase());
    if (!farm) return `Error: Farm '${farmName}' not found.`;
    
    const id = farm.id;
    state.farms = state.farms.filter(x => x.id !== id);
    
    // Deep Deletion - Completely scrub the deleted farm from all attendance data
    if (state.attendance) {
        Object.keys(state.attendance).forEach(date => {
            if (state.attendance[date][id] !== undefined) {
                delete state.attendance[date][id];
                if (Object.keys(state.attendance[date]).length === 0) {
                    delete state.attendance[date];
                }
            }
        });
    }

    logActivity(`Deleted farm ${farm.name} via AI assistant`);
    if (typeof saveState === 'function') saveState();
    return `Successfully deleted farm ${farm.name}.`;
}

async function executeGiveLoan(args) {
    if (!currentUser?.permissions?.canEdit) return "Error: No permission to edit data.";
    const { workerName, amount } = args;
    const visibleWorkers = window.getVisibleWorkers ? window.getVisibleWorkers() : state.workers;
    const worker = visibleWorkers.find(w => w.name.toLowerCase() === workerName.toLowerCase());
    if (!worker) return `Error: Worker '${workerName}' not found.`;
    const numAmount = Number(amount) || 0;
    if (numAmount <= 0) return "Error: Loan amount must be greater than zero.";

    const previousLoanAmount = Number(worker.loanAmount || 0) || 0;
    worker.loanAmount = roundCurrency(previousLoanAmount + numAmount);

    if (typeof recordPaymentHistoryEntry === 'function') {
        recordPaymentHistoryEntry(worker, {
            type: 'loan_given',
            addedLoanAmount: numAmount,
            amount: numAmount,
            previousLoanAmount,
            newLoanAmount: worker.loanAmount,
            note: 'Loan given via AI assistant'
        });
    }

    if (typeof saveState === 'function') saveState();
    return `Successfully recorded a loan of ₹${numAmount} to ${worker.name}. New loan balance is ₹${worker.loanAmount}.`;
}

async function executeRepayLoan(args) {
    if (!currentUser?.permissions?.canEdit) return "Error: No permission to edit data.";
    const { workerName, amount } = args;
    const visibleWorkers = window.getVisibleWorkers ? window.getVisibleWorkers() : state.workers;
    const worker = visibleWorkers.find(w => w.name.toLowerCase() === workerName.toLowerCase());
    if (!worker) return `Error: Worker '${workerName}' not found.`;
    const numAmount = Number(amount) || 0;
    if (numAmount <= 0) return "Error: Repayment amount must be greater than zero.";

    const previousLoanAmount = Number(worker.loanAmount || 0) || 0;
    if (numAmount > previousLoanAmount) {
        return `Error: Repayment amount ₹${numAmount} exceeds worker's loan balance of ₹${previousLoanAmount}.`;
    }

    const previousPaidAmount = Number(worker.paidAmount || 0) || 0;
    worker.loanAmount = roundCurrency(Math.max(0, previousLoanAmount - numAmount));
    worker.paidAmount = roundCurrency(previousPaidAmount + numAmount);

    if (typeof recordPaymentHistoryEntry === 'function') {
        recordPaymentHistoryEntry(worker, {
            type: 'loan_deduction',
            amount: numAmount,
            previousPaidAmount,
            newPaidAmount: worker.paidAmount,
            previousLoanAmount,
            newLoanAmount: worker.loanAmount,
            note: 'Loan deduction/repayment via AI assistant'
        });
    }

    if (typeof saveState === 'function') saveState();
    return `Successfully recorded a loan repayment of ₹${numAmount} for ${worker.name}. Remaining loan balance is ₹${worker.loanAmount}.`;
}

async function executeGetPaymentHistory(args) {
    const { workerName } = args;
    const visibleWorkers = window.getVisibleWorkers ? window.getVisibleWorkers() : state.workers;
    const worker = visibleWorkers.find(w => w.name.toLowerCase() === workerName.toLowerCase());
    if (!worker) return `Error: Worker '${workerName}' not found.`;
    
    const history = (state.paymentHistory || []).filter(h => h.workerId === worker.id);
    if (history.length === 0) {
        return `No payment or loan history recorded for ${worker.name}.`;
    }
    
    let result = `Payment History for ${worker.name}:\n`;
    history.forEach(h => {
        const dateStr = h.entryDate || h.loggedAt?.slice(0, 10) || 'N/A';
        const typeStr = h.type === 'payment' ? 'Payment' : h.type === 'loan_given' ? 'Loan Given' : h.type === 'loan_deduction' ? 'Loan Deduction' : h.type;
        let details = '';
        if (h.paidAmount > 0) details += `Paid: ₹${h.paidAmount} `;
        if (h.addedLoanAmount > 0) details += `Added Loan: ₹${h.addedLoanAmount} `;
        if (h.setLoanAmount > 0) details += `Set Loan: ₹${h.setLoanAmount} `;
        if (h.amount > 0) details += `Amount: ₹${h.amount} `;
        if (h.note) details += `(${h.note})`;
        result += `- ${dateStr} - ${typeStr}: ${details.trim() || 'No detail'}\n`;
    });
    return result;
}

async function executeSetLanguage(args) {
    const { language } = args;
    if (['en', 'kn', 'hi'].includes(language)) {
        if (typeof window.setLanguage === 'function') {
            window.setLanguage(language, { rerender: true });
            return `Language successfully changed to ${language}.`;
        }
    }
    return `Error: Invalid language '${language}'. Supported languages are 'en' (English), 'kn' (Kannada), or 'hi' (Hindi).`;
}

async function executeGetWeather() {
    try {
        const weather = await fetchWeather({ force: true, reason: 'ai-request' });
        if (weather && !weather.error) {
            return `Current Weather at ${state.weatherConfig?.locationName || 'Chandragiri Estate'}:\n- Temperature: ${weather.temperature}°C\n- Condition: ${weather.condition}\n- Wind Speed: ${weather.windspeed} km/h\n- Time of Observation: ${weather.time}`;
        } else {
            return `Failed to fetch weather: ${weather?.message || 'Unknown error'}`;
        }
    } catch (e) {
        return `Error while fetching weather: ${e.message}`;
    }
}

async function executeAiToolCall(name, args = {}) {
    switch (name) {
        case 'getWeather': return executeGetWeather();
        case 'markAttendance': return executeMarkAttendance(args);
        case 'addWorker': return executeAddWorker(args);
        case 'updateWorker': return executeUpdateWorker(args);
        case 'deleteWorker': return executeDeleteWorker(args);
        case 'addFarm': return executeAddFarm(args);
        case 'deleteFarm': return executeDeleteFarm(args);
        case 'recordPayment': return executeRecordPayment(args);
        case 'giveLoan': return executeGiveLoan(args);
        case 'repayLoan': return executeRepayLoan(args);
        case 'clearAttendance': return executeClearAttendance(args);
        case 'getPendingPayouts': return executeGetPendingPayouts();
        case 'getAttendanceHistoryInsight': return executeGetAttendanceHistoryInsight(args);
        case 'getPaymentHistory': return executeGetPaymentHistory(args);
        case 'triggerBackup': return executeTriggerBackup();
        case 'syncGoogleSheets': return executeSyncGoogleSheets();
        case 'setTheme': return executeSetTheme(args);
        case 'setLanguage': return executeSetLanguage(args);
        default: return `Error: Tool '${name}' is not recognized.`;
    }
}

async function runPendingAiAction(userText) {
    if (!pendingAiAction) return false;

    if (isAiConfirmationRejection(userText)) {
        const cancelledLabel = getAiActionLabel(pendingAiAction.name, pendingAiAction.args);
        pendingAiAction = null;
        appendAiAssistantMessage(`Cancelled. I did not ${cancelledLabel}.`);
        return true;
    }

    if (!isAiConfirmationApproval(userText)) {
        appendAiAssistantMessage(`Please confirm the pending action with "yes" or cancel it with "no".\n\nPending action: ${getAiActionLabel(pendingAiAction.name, pendingAiAction.args)}`);
        return true;
    }

    const action = pendingAiAction;
    pendingAiAction = null;
    const funcResult = await executeAiToolCall(action.name, action.args);
    appendAiAssistantMessage(`*Action completed:*\n\n${funcResult}`);

    aiChatHistory.push({ role: "user", parts: [{ text: userText }] });
    aiChatHistory.push({ role: "model", parts: [{ text: `Action completed: ${funcResult}` }] });

    if (typeof renderAll === 'function') {
        setTimeout(() => renderAll(), 100);
    }
    return true;
}

window.sendAiMessage = async function() {
    const inputEl = document.getElementById('ai-chat-input');
    const msgContainer = document.getElementById('ai-chat-messages');
    if (!inputEl || !msgContainer) return;
    
    const text = inputEl.value.trim();
    if (!text) return;
    
    // Add user message to UI
    const userRow = document.createElement('div');
    userRow.className = 'ai-chat-row user';
    userRow.innerHTML = `
        <div class="ai-chat-row-content ai-chat-bubble user">
            ${escapeHtml(text)}
        </div>
    `;
    msgContainer.appendChild(userRow);
    
    inputEl.value = '';
    msgContainer.scrollTop = msgContainer.scrollHeight;

    if (await runPendingAiAction(text)) {
        return;
    }

    if (isAttendanceHistoryQuestion(text)) {
        const attendanceAnswer = buildAttendanceHistoryAnswer(text);
        appendAiAssistantMessage(`*Result:*\n\n${attendanceAnswer}`);
        aiChatHistory.push({ role: "user", parts: [{ text }] });
        aiChatHistory.push({ role: "model", parts: [{ text: attendanceAnswer }] });
        return;
    }
    
    // Show typing indicator
    const typingRow = document.createElement('div');
    typingRow.className = 'ai-chat-row assistant typing-indicator';
    typingRow.innerHTML = `
        <div class="ai-chat-row-avatar"><img src="logo-clean.png" alt="AI"></div>
        <div class="ai-chat-row-content">
            <div class="ai-chat-typing-container">
                <div class="ai-chat-typing-dot"></div>
                <div class="ai-chat-typing-dot"></div>
                <div class="ai-chat-typing-dot"></div>
            </div>
        </div>
    `;
    msgContainer.appendChild(typingRow);
    msgContainer.scrollTop = msgContainer.scrollHeight;
    
    // Refresh shared AI config before building context, so diagnostics reflect
    // the admin-saved keys available to demo and non-demo users.
    await getAiKeysForRequest();

    // Call API
    const context = buildAiContext();
    const result = await callGeminiApi(text, context, aiToolsConfig);
    
    typingRow.remove();
    
    if (result.error) {
        const errRow = document.createElement('div');
        errRow.className = 'ai-chat-row assistant';
        errRow.innerHTML = `
            <div class="ai-chat-row-avatar" style="color:red;border-color:red;">⚠️</div>
            <div class="ai-chat-row-content ai-chat-bubble assistant">
                <p style="color:red;">${escapeHtml(result.message)}</p>
            </div>
        `;
        msgContainer.appendChild(errRow);
        msgContainer.scrollTop = msgContainer.scrollHeight;
        return;
    }
    
    const candidate = result.data.candidates?.[0];
    const part = candidate?.content?.parts?.[0];
    
    let assistantText = '';
    
    // Handle function call if present
    if (part?.functionCall) {
        const fc = part.functionCall;
        const args = fc.args || {};

        if (AI_MUTATING_TOOL_NAMES.has(fc.name)) {
            pendingAiAction = {
                name: fc.name,
                args,
                functionCall: fc,
                userText: text,
                createdAt: Date.now()
            };
            assistantText = `Please confirm before I make this change:\n\n${getAiActionLabel(fc.name, args)}\n\nReply "yes" to continue or "no" to cancel.`;

            aiChatHistory.push({ role: "user", parts: [{ text }] });
            aiChatHistory.push({ role: "model", parts: [{ text: assistantText }] });
        } else {
            const funcResult = await executeAiToolCall(fc.name, args);
            assistantText = `*Result:*\n\n${funcResult}`;

            // Append the function call round to history
            aiChatHistory.push({ role: "user", parts: [{ text }] });
            aiChatHistory.push({ role: "model", parts: [{ functionCall: fc }] });
            aiChatHistory.push({
                role: "function",
                parts: [{
                    functionResponse: {
                        name: fc.name,
                        response: { result: funcResult }
                    }
                }]
            });
        }
        // Note: In a robust setup, we would call Gemini again with the function response,
        // but for simplicity and saving quota, we'll just output the success message directly.
    } else if (part?.text) {
        assistantText = part.text;
        aiChatHistory.push({ role: "user", parts: [{ text }] });
        aiChatHistory.push({ role: "model", parts: [{ text: assistantText }] });
    } else {
        assistantText = "I encountered an unexpected response format.";
    }
    
    if (assistantText) {
        // Convert some basic markdown to HTML for display
        let formattedHtml = escapeHtml(assistantText)
            .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.*?)\*/g, '<em>$1</em>')
            .replace(/\n/g, '<br/>');
            
        const aiRow = document.createElement('div');
        aiRow.className = 'ai-chat-row assistant';
        aiRow.innerHTML = `
            <div class="ai-chat-row-avatar"><img src="logo-clean.png" alt="AI"></div>
            <div class="ai-chat-row-content ai-chat-bubble assistant">
                ${formattedHtml}
            </div>
        `;
        msgContainer.appendChild(aiRow);
        msgContainer.scrollTop = msgContainer.scrollHeight;
    }
    
    // If data was changed, re-render the views
    if (part?.functionCall && !pendingAiAction) {
        if (typeof renderAll === 'function') {
            // Delay rendering slightly so the user sees the chat message clearly while UI updates
            setTimeout(() => renderAll(), 100);
        }
    }
};

window.resetAiChat = function() {
    const msgContainer = document.getElementById('ai-chat-messages');
    if (msgContainer) msgContainer.innerHTML = '';
    aiChatHistory = [];
    pendingAiAction = null;
    window.initAiChat();
};

window.initAiChat = function() {
    const msgContainer = document.getElementById('ai-chat-messages');
    if (msgContainer && msgContainer.children.length === 0) {
        const aiRow = document.createElement('div');
        aiRow.className = 'ai-chat-row assistant';
        aiRow.innerHTML = `
            <div class="ai-chat-row-avatar"><img src="logo-clean.png" alt="AI"></div>
            <div class="ai-chat-row-content ai-chat-bubble assistant">
                <p>Hello! I am the Chandragiri Assistant.</p>
                <p>I can help you analyze your farm data. Try asking me about your workers or payments, or ask me to mark someone's attendance!</p>
            </div>
        `;
        msgContainer.appendChild(aiRow);
    }
};

setTimeout(() => {
    if (document.getElementById('ask-ai')) {
        window.initAiChat();
    }
}, 500);

const originalActivateSection = window.activateSection;
if (originalActivateSection && !window.activateSection.aiHooked) {
    window.activateSection = function(id) {
        originalActivateSection(id);
        if (id === 'ask-ai') {
            setTimeout(window.initAiChat, 100);
        }
    };
    window.activateSection.aiHooked = true;
}

// --- Voice Typing/Speech Recognition Implementation ---
let speechRecognition = null;
let isListening = false;

window.toggleAiSpeech = function () {
    const micBtn = document.getElementById('ai-chat-mic-btn');
    const inputEl = document.getElementById('ai-chat-input');
    if (!micBtn || !inputEl) return;

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
        showToast('Speech Recognition is not supported by your browser.', true);
        return;
    }

    if (isListening) {
        if (speechRecognition) {
            speechRecognition.stop();
        }
        return;
    }

    if (!speechRecognition) {
        speechRecognition = new SpeechRecognition();
        speechRecognition.continuous = false;
        speechRecognition.interimResults = false;
        
        speechRecognition.onstart = function () {
            isListening = true;
            micBtn.classList.add('listening');
            micBtn.innerHTML = '🎙️🔴';
            showToast('Listening...');
        };

        speechRecognition.onresult = function (event) {
            const resultText = event.results[0][0].transcript;
            if (resultText) {
                const currentText = inputEl.value;
                inputEl.value = currentText ? (currentText + ' ' + resultText) : resultText;
            }
        };

        speechRecognition.onerror = function (event) {
            console.error('Speech recognition error:', event.error);
            showToast('Voice typing error: ' + event.error, true);
        };

        speechRecognition.onend = function () {
            isListening = false;
            micBtn.classList.remove('listening');
            micBtn.innerHTML = '🎙️';
        };
    }
    
    speechRecognition.lang = window.appLanguage === 'kn' ? 'kn-IN' : (window.appLanguage === 'hi' ? 'hi-IN' : 'en-US');
    speechRecognition.start();
};
