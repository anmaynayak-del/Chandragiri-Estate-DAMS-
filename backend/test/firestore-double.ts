// In-memory REST test double for checking API behavior without a running emulator.
type Value = Record<string, string | number | boolean | null>;
type Doc = { name: string; fields: Record<string, Value> };
type Write = {
  update?: Doc;
  delete?: string;
  currentDocument?: { exists: boolean };
  updateMask?: { fieldPaths: string[] };
};
type Filter = {
  fieldFilter?: { field: { fieldPath: string }; op: string; value: Value };
  compositeFilter?: { filters: Filter[] };
};
type Query = {
  from: { collectionId: string }[];
  where?: Filter;
  orderBy?: { field: { fieldPath: string }; direction: string }[];
  offset?: number;
  limit?: number;
};

function scalar(value: Value) {
  return 'integerValue' in value ? Number(value.integerValue) : Object.values(value)[0];
}

function matches(doc: Doc, filter?: Filter): boolean {
  if (!filter) return true;
  if (filter.compositeFilter) return filter.compositeFilter.filters.every((part) => matches(doc, part));
  const { field, op, value } = filter.fieldFilter!;
  const actual = doc.fields[field.fieldPath] ? scalar(doc.fields[field.fieldPath]) : null;
  const expected = scalar(value);
  if (op === 'EQUAL') return actual === expected;
  if (actual === null || expected === null) return false;
  if (op === 'GREATER_THAN_OR_EQUAL') return actual >= expected;
  if (op === 'LESS_THAN_OR_EQUAL') return actual <= expected;
  if (op === 'LESS_THAN') return actual < expected;
  throw new Error(`Unsupported REST filter ${op}`);
}

export function installFirestoreDouble() {
  const documents = new Map<string, Doc>();
  let version = 0;
  let nextTransaction = 0;
  const transactions = new Map<string, number>();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input));
    if (url.hostname === 'generativelanguage.googleapis.com') {
      if (new Headers(options?.headers).get('x-goog-api-key') === 'rate-limited-test') {
        return Response.json({ error: { status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
      }
      return Response.json({ candidates: [{ content: { parts: [{ text: 'Test assistant response' }] } }] });
    }
    if (url.host !== process.env.FIRESTORE_EMULATOR_HOST) return originalFetch(input, options);
    const { pathname } = url;
    const operation = pathname.split(':')[1];
    const body = JSON.parse(String(options?.body || '{}'));
    switch (operation) {
      case 'runAggregationQuery': {
        const query: Query = body.structuredAggregationQuery.structuredQuery;
        const prefix = pathname.slice(4, pathname.indexOf(':')) + '/' + query.from[0].collectionId + '/';
        const total = [...documents.values()].filter(doc => doc.name.startsWith(prefix) && matches(doc, query.where)).length;
        return Response.json([{ result: { aggregateFields: { total: { integerValue: String(total) } } } }]);
      }
      case 'batchGet':
        return Response.json((body.documents as string[]).map((name) =>
          documents.has(name) ? { found: documents.get(name) } : { missing: name }));
      case 'runQuery': {
        const query: Query = body.structuredQuery;
        const prefix = pathname.slice(4, pathname.indexOf(':')) + '/' + query.from[0].collectionId + '/';
        const result = [...documents.values()].filter((doc) => doc.name.startsWith(prefix) && matches(doc, query.where));
        for (const { field, direction } of query.orderBy || []) {
          result.sort((a, b) => {
            const av = scalar(a.fields[field.fieldPath]);
            const bv = scalar(b.fields[field.fieldPath]);
            if (av === null || bv === null || av === bv) return 0;
            return (av < bv ? -1 : 1) * (direction === 'ASCENDING' ? 1 : -1);
          });
        }
        const start = query.offset ?? 0;
        return Response.json(result.slice(start, query.limit === undefined ? undefined : start + query.limit).map((document) => ({ document })));
      }
      case 'beginTransaction': {
        const transaction = String(++nextTransaction);
        transactions.set(transaction, version);
        return Response.json({ transaction });
      }
      case 'rollback':
        transactions.delete(body.transaction);
        return Response.json({});
      case 'commit': {
        if (body.transaction && transactions.get(body.transaction) !== version) {
          return Response.json({ error: { status: 'ABORTED' } }, { status: 409 });
        }
        const writes: Write[] = body.writes;
        const updated = new Map(documents);
        for (const write of writes) {
          if (write.delete) {
            updated.delete(write.delete);
            continue;
          }
          const doc = write.update!;
          const existing = updated.get(doc.name);
          if (write.currentDocument?.exists === false && existing) {
            return Response.json({ error: { status: 'ALREADY_EXISTS' } }, { status: 409 });
          }
          if (write.currentDocument?.exists && !existing) {
            return Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 });
          }
          updated.set(doc.name, write.updateMask ? { name: doc.name, fields: { ...existing?.fields, ...doc.fields } } : doc);
        }
        for (const write of writes) {
          if (write.delete) documents.delete(write.delete);
          else documents.set(write.update!.name, updated.get(write.update!.name)!);
        }
        if (writes.length) version++;
        transactions.delete(body.transaction);
        return Response.json({ writeResults: writes.map(() => ({})) });
      }
      default:
        throw new Error(`Unsupported Firestore REST operation ${operation}`);
    }
  };
  return () => { globalThis.fetch = originalFetch; };
}
