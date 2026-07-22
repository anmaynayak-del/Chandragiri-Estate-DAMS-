const PROJECT_ID = 'changragiri-estate';
const FIRESTORE_ROOT = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const FCM_ROOT = `https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`;
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const TIME_ZONE = 'Asia/Kolkata';
const MAX_TITLE_LENGTH = 80;
const MAX_BODY_LENGTH = 240;

let tokenCache = { value: '', expiresAt: 0 };
let jwksCache = { keys: [], expiresAt: 0 };

function text(value, max = 1000) {
  return String(value || '').trim().slice(0, max);
}

function base64UrlEncode(value) {
  const bytes = value instanceof Uint8Array ? value : new TextEncoder().encode(value);
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(value) {
  const padded = String(value).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(value).length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function pemToBytes(pem) {
  const body = String(pem || '').replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '');
  const binary = atob(body);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function firestoreValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (Number.isFinite(value)) return { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(firestoreValue) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, firestoreValue(item)])) } };
}

function fromFirestoreValue(value) {
  if (!value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value || 'doubleValue' in value) return Number(value.integerValue ?? value.doubleValue);
  if ('nullValue' in value) return null;
  if (value.mapValue) return Object.fromEntries(Object.entries(value.mapValue.fields || {}).map(([key, item]) => [key, fromFirestoreValue(item)]));
  if (value.arrayValue) return (value.arrayValue.values || []).map(fromFirestoreValue);
  return null;
}

function localDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function googleAccessToken(env) {
  if (tokenCache.value && Date.now() < tokenCache.expiresAt) return tokenCache.value;
  const serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (!serviceAccount.client_email || !serviceAccount.private_key) throw new Error('FIREBASE_SERVICE_ACCOUNT secret is not configured.');
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64UrlEncode(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
    aud: GOOGLE_TOKEN_URL,
    iat: now,
    exp: now + 3600
  }));
  const unsignedToken = `${header}.${claims}`;
  const key = await crypto.subtle.importKey('pkcs8', pemToBytes(serviceAccount.private_key), {
    name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'
  }, false, ['sign']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsignedToken));
  const assertion = `${unsignedToken}.${base64UrlEncode(new Uint8Array(signature))}`;
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
  });
  const payload = await response.json();
  if (!response.ok || !payload.access_token) throw new Error(payload.error_description || 'Unable to obtain Firebase access token.');
  tokenCache = { value: payload.access_token, expiresAt: Date.now() + Math.max(60, Number(payload.expires_in || 3600) - 120) * 1000 };
  return tokenCache.value;
}

async function firestore(env, path, options = {}) {
  const accessToken = await googleAccessToken(env);
  const response = await fetch(`${FIRESTORE_ROOT}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

async function hasAttendance(env, date) {
  const { response, payload } = await firestore(env, '/appData/masterState');
  if (!response.ok) throw new Error('Unable to read attendance data.');
  const attendance = fromFirestoreValue(payload.fields?.attendance) || {};
  const farms = attendance?.[date] || {};
  return Object.values(farms).some(workerEntries => workerEntries && typeof workerEntries === 'object' && Object.keys(workerEntries).length > 0);
}

async function reserveReminder(env, date, slot) {
  const { response } = await firestore(env, `/notificationMeta?documentId=${encodeURIComponent(`attendance-reminder-${date}-${slot}`)}`, {
    method: 'POST', body: JSON.stringify({ fields: { date: firestoreValue(date), slot: firestoreValue(slot), status: firestoreValue('sending') } })
  });
  if (response.status === 409) return false;
  if (!response.ok) throw new Error('Unable to reserve automatic notification slot.');
  return true;
}

async function registeredDevices(env) {
  const { response, payload } = await firestore(env, ':runQuery', {
    method: 'POST',
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: 'devices', allDescendants: true }],
      where: { fieldFilter: { field: { fieldPath: 'enabled' }, op: 'EQUAL', value: { booleanValue: true } } }
    } })
  });
  if (!response.ok) throw new Error('Unable to read registered devices.');
  return (Array.isArray(payload) ? payload : []).map(item => item.document).filter(Boolean).map(document => ({
    name: document.name,
    token: text(fromFirestoreValue(document.fields?.token), 4096)
  })).filter(device => device.token);
}

async function sendFcmMessage(env, token, data) {
  const accessToken = await googleAccessToken(env);
  const response = await fetch(FCM_ROOT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: {
      token,
      data,
      webpush: { headers: { TTL: data.kind === 'admin-message' ? '604800' : '86400', Urgency: 'high' } }
    } })
  });
  return response.ok;
}

async function deliver(env, { title, body, kind }) {
  const devices = await registeredDevices(env);
  const notificationId = crypto.randomUUID();
  let sent = 0;
  for (const device of devices) {
    if (await sendFcmMessage(env, device.token, { title, body, kind, notificationId, url: './?open=attendance' })) sent += 1;
  }
  return { sent, deviceCount: devices.length, notificationId };
}

async function isAdminRequest(request, env) {
  const authorization = request.headers.get('Authorization') || '';
  const token = text(authorization.replace(/^Bearer\s+/i, ''), 10000);
  if (!token) return false;
  const [headerText, claimsText, signatureText] = token.split('.');
  if (!headerText || !claimsText || !signatureText) return false;
  const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerText)));
  const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(claimsText)));
  if (claims.aud !== PROJECT_ID || claims.iss !== `https://securetoken.google.com/${PROJECT_ID}` || Number(claims.exp || 0) <= Math.floor(Date.now() / 1000)) return false;
  if (!jwksCache.keys.length || Date.now() > jwksCache.expiresAt) {
    const response = await fetch(GOOGLE_JWKS_URL);
    const payload = await response.json();
    jwksCache = { keys: payload.keys || [], expiresAt: Date.now() + 60 * 60 * 1000 };
  }
  const jwk = jwksCache.keys.find(key => key.kid === header.kid);
  if (!jwk) return false;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const verified = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, base64UrlDecode(signatureText), new TextEncoder().encode(`${headerText}.${claimsText}`));
  if (!verified) return false;
  const username = text(claims.email).split('@')[0].toLowerCase();
  if (['admin', 'anmay', 'anmaynayak'].includes(username)) return true;
  const { response, payload } = await firestore(env, `/users/${encodeURIComponent(username)}`);
  return response.ok && fromFirestoreValue(payload.fields?.isAdmin) === true;
}

function permittedOrigin(request, env) {
  const requestOrigin = request.headers.get('Origin') || '';
  const allowedOrigin = text(env.ALLOWED_ORIGIN, 2048).replace(/\/$/, '');
  return requestOrigin && allowedOrigin && requestOrigin === allowedOrigin ? requestOrigin : '';
}

function json(data, status = 200, origin = '') {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin'
  };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return new Response(JSON.stringify(data), { status, headers: {
    ...headers
  } });
}

async function sendCustomNotification(request, env) {
  const origin = permittedOrigin(request, env);
  if (!origin) return json({ error: 'This notification Worker only accepts requests from the configured app origin.' }, 403);
  if (!(await isAdminRequest(request, env))) return json({ error: 'Only authenticated administrators can send notifications.' }, 403, origin);
  const payload = await request.json().catch(() => ({}));
  const title = text(payload.title || 'Chandragiri Estate', MAX_TITLE_LENGTH);
  const body = text(payload.body, MAX_BODY_LENGTH);
  if (!body) return json({ error: 'Type a notification message before sending.' }, 400, origin);
  const result = await deliver(env, { title, body, kind: 'admin-message' });
  return json(result, 200, origin);
}

async function runReminder(env, slot) {
  const config = await firestore(env, '/appSettings/notificationConfig');
  if (!config.response.ok || fromFirestoreValue(config.payload.fields?.automaticReminderEnabled) === false) return;
  const date = localDate();
  if (await hasAttendance(env, date)) return;
  if (!(await reserveReminder(env, date, slot))) return;
  const isNoon = slot === 'noon';
  await deliver(env, {
    title: 'Attendance pending',
    body: isNoon ? 'Please update attendance for today.' : 'Attendance is still pending. Please update it now.',
    kind: 'automatic-attendance-reminder'
  });
}

export default {
  async fetch(request, env) {
    const origin = permittedOrigin(request, env);
    if (request.method === 'OPTIONS') {
      return origin ? json({}, 200, origin) : json({ error: 'Origin not allowed.' }, 403);
    }
    if (new URL(request.url).pathname === '/send-admin-notification' && request.method === 'POST') {
      try { return await sendCustomNotification(request, env); }
      catch (error) { return json({ error: text(error?.message || 'Unable to send notification.') }, 500, origin); }
    }
    return json({ error: 'Not found' }, 404, origin);
  },
  async scheduled(event, env) {
    const slot = event.cron === '30 6 * * *' ? 'noon' : event.cron === '30 12 * * *' ? 'evening' : '';
    if (slot) event.waitUntil(runReminder(env, slot));
  }
};
