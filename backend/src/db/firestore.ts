import { createSign } from 'node:crypto';
import { runtimeValue } from '../config/runtime';

type Scalar = string | number | boolean | null;
export type Fields = Record<string, Scalar>;
type Value =
  | { stringValue: string }
  | { doubleValue: number }
  | { integerValue: string }
  | { booleanValue: boolean }
  | { nullValue: null };

type Document = { name: string; fields: Record<string, Value> };
export type Write =
  | { update: Document; updateMask?: { fieldPaths: string[] }; currentDocument?: { exists: boolean } }
  | { delete: string };
export type Filter = {
  fieldFilter: {
    field: { fieldPath: string };
    op: 'EQUAL' | 'GREATER_THAN_OR_EQUAL' | 'LESS_THAN_OR_EQUAL' | 'LESS_THAN';
    value: Value;
  };
};

export function encode(value: Scalar): Value {
  if (value === null) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (Number.isSafeInteger(value)) return { integerValue: String(value) };
  if (typeof value === 'number' && Number.isFinite(value)) return { doubleValue: value };
  throw new Error('Invalid Firestore field value');
}

function decode(document: Document): Fields {
  const fields = Object.fromEntries(Object.entries(document.fields).map(([key, value]) => [
    key, 'integerValue' in value ? Number(value.integerValue) : Object.values(value)[0],
  ]));
  // Firestore document IDs belong to the document path rather than its fields.
  // Persisted rows usually include an `id` field, but deriving it here also makes
  // records created in the Firebase console readable by the application.
  return { ...fields, id: document.name.split('/').at(-1)! };
}

export class FirestoreError extends Error {
  constructor(readonly code: string) {
    super('Firestore request failed');
  }
}

const tokenUrl = 'https://oauth2.googleapis.com/token';
let cachedToken: { credentials: string; value: string; expiresAt: number } | undefined;
let pendingToken: { credentials: string; promise: Promise<string> } | undefined;

export async function accessToken(credentials: string, scope = 'https://www.googleapis.com/auth/datastore') {
  const key = credentials + scope;
  if (cachedToken?.credentials === key && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  if (pendingToken?.credentials === key) return pendingToken.promise;
  const promise = requestAccessToken(credentials, scope);
  pendingToken = { credentials: key, promise };
  try { return await promise; } finally { if (pendingToken?.promise === promise) pendingToken = undefined; }
}

async function requestAccessToken(credentials: string, scope: string) {
  const account = JSON.parse(credentials) as { client_email?: string; private_key?: string };
  if (!account.client_email || !account.private_key) throw new Error('Invalid Firestore service account configuration');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    iss: account.client_email,
    scope,
    aud: tokenUrl,
    iat: now,
    exp: now + 3600,
  })).toString('base64url');
  const unsigned = `eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.${payload}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(account.private_key, 'base64url');
  const response = await fetch(tokenUrl, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Firestore service account authentication failed');
  const token = await response.json() as { access_token: string; expires_in: number };
  cachedToken = { credentials: credentials + scope, value: token.access_token, expiresAt: Date.now() + (token.expires_in - 60) * 1000 };
  return token.access_token;
}

export class Firestore {
  private readonly project: string;
  private readonly emulator = runtimeValue('FIRESTORE_EMULATOR_HOST');
  private readonly credentials = runtimeValue('FIRESTORE_SERVICE_ACCOUNT');
  private readonly root: string;

  constructor() {
    const project = runtimeValue('FIRESTORE_PROJECT_ID');
    const database = runtimeValue('FIRESTORE_DATABASE_ID') || '(default)';
    if (!project || !/^[\w-]+$/.test(project) || !/^(?:\(default\)|[\w-]+)$/.test(database)) {
      throw new Error('Configure FIRESTORE_PROJECT_ID and a valid database ID');
    }
    if (!this.emulator && !this.credentials) throw new Error('Configure FIRESTORE_SERVICE_ACCOUNT');
    this.project = project;
    this.root = `projects/${project}/databases/${database}/documents`;
  }

  name(collection: string, id: string) {
    return `${this.root}/${collection}/${id}`;
  }

  private async request<T>(method: string, path: string, body?: object): Promise<T> {
    const host = this.emulator ? `http://${this.emulator}` : 'https://firestore.googleapis.com';
    const token = this.emulator ? 'owner' : await accessToken(this.credentials!);
    const response = await fetch(`${host}/v1/${this.root}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null) as { error?: { status?: string; message?: string } } | null;
      const code = data?.error?.status || String(response.status);
      if (!['NOT_FOUND', 'ALREADY_EXISTS', 'ABORTED'].includes(code)) {
        console.error('Firestore request failed', { project: this.project, code, message: data?.error?.message });
      }
      throw new FirestoreError(code);
    }
    return await response.json() as T;
  }

  async get(collection: string, ids: string[], transaction?: string) {
    if (ids.length === 0) return new Map<string, Fields>();
    const rows = await this.request<Array<{ found?: Document }>>('POST', ':batchGet', {
      documents: ids.map((id) => this.name(collection, id)),
      transaction,
    });
    const result = new Map<string, Fields>();
    for (const row of rows) {
      if (row.found) result.set(row.found.name.split('/').at(-1)!, decode(row.found));
    }
    return result;
  }

  async query(collection: string, filters: Filter[], options: {
    transaction?: string;
    orderBy?: Array<{ field: { fieldPath: string }; direction: string }>;
    limit?: number;
    offset?: number;
  }) {
    const where = filters.length <= 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } };
    const { transaction, ...query } = options;
    const rows = await this.request<Array<{ document?: Document }>>('POST', ':runQuery', {
      transaction, structuredQuery: { from: [{ collectionId: collection }], where, ...query },
    });
    return rows.flatMap(({ document }) => document ? [decode(document)] : []);
  }

  write(collection: string, id: string, data: Fields, mode: 'create' | 'patch'): Write {
    const fields = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, encode(value)]));
    return {
      update: { name: this.name(collection, id), fields },
      updateMask: mode === 'patch' ? { fieldPaths: Object.keys(fields) } : undefined,
      currentDocument: { exists: mode === 'patch' },
    };
  }

  async count(collection: string, filters: Filter[]) {
    const where = filters.length <= 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } };
    const rows = await this.request<Array<{ result?: { aggregateFields?: { total?: { integerValue?: string } } } }>>('POST', ':runAggregationQuery', {
      structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: collection }], where }, aggregations: [{ alias: 'total', count: {} }] },
    });
    return Number(rows.find(row => row.result?.aggregateFields?.total)?.result?.aggregateFields?.total?.integerValue || 0);
  }

  async commit(writes: Write[], transaction?: string) {
    if (writes.length > 500) throw new Error('This operation exceeds the Firestore limit of 500 changes. Use a smaller range.');
    if (writes.length || transaction) await this.request('POST', ':commit', { writes, transaction });
  }

  async transaction<T>(callback: (transaction: string, writes: Write[]) => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
      const { transaction } = await this.request<{ transaction: string }>('POST', ':beginTransaction', { options: { readWrite: {} } });
      const writes: Write[] = [];
      try {
        const result = await callback(transaction, writes);
        await this.commit(writes, transaction);
        return result;
      } catch (error) {
        await this.request('POST', ':rollback', { transaction }).catch(() => {});
        if (!(error instanceof FirestoreError) || error.code !== 'ABORTED' || attempt === 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, (25 + Math.random() * 25) * 2 ** attempt));
      }
    }
  }
}
