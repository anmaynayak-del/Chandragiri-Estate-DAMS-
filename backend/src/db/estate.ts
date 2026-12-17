import { createHash, randomUUID } from 'node:crypto';
import type { AttendanceRecord, AuditLog, Farm, Payment, User, Worker } from '@prisma/client';
import { Fields, Filter, Firestore, FirestoreError, Write, encode } from './firestore';
import { rateAt, validHoursStatus, hoursFromStatus, attendanceStatusLabel, WorkerInputError } from '../services/wages';
import { formatDateDDMMYYYY } from '../services/dates';

type Row = Fields & { id: string };
type Condition = { equals?: string; startsWith?: string; gte?: string | number; lte?: string | number; lt?: string | number };
type Where = Record<string, string | number | boolean | Condition>;
type Order = Record<string, 'asc' | 'desc'>;
type Query = { where?: Where; orderBy?: Order | Order[]; take?: number; skip?: number };
type Scope = { transaction: string; writes: Write[] };

const defaults = {
  users: { role: 'user', account_type: 'normal', expires_at: null, permissions: null, language: 'en', theme: 'estate-green' },
  farms: { location: null, created_by: null, archived_at: null },
  workers: { gender: null, role: 'Field Worker', employment_type: 'daily', hourly_rate: 0, wage_history: null, daily_wage: 500, overtime_charge: 80, phone: null, loan_amount: 0, paid_amount: 0, is_active: true, archived_at: null, created_by: null },
  attendance: { notes: null, recorded_by: null },
  payments: { notes: null, recorded_by: null },
  paymentRequests: {},
  auditLogs: { user_id: null, details: null, ip_address: null, user_agent: null },
  settings: {},
  pushSubscriptions: {},
  workerChanges: {},
  notificationEvents: {},
  notifications: {},
  chatThreads: {},
  chatTurns: {},
  chatArchives: {},
} satisfies Record<string, Fields>;

type Collection = keyof typeof defaults;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const attendanceKey = (date: string, farm: string, worker: string) => hash(JSON.stringify([date, farm, worker]));

export type AttendanceEdit = { workerId: string; action: 'set' | 'remove'; status?: string; before: string | null; beforeVersion: string | null };
export class AttendanceChangedError extends Error {
  constructor() { super('Someone updated this attendance. Reload the latest records before saving.'); }
}
export const attendanceVersion = (record?: AttendanceRecord) => record ? `${record.revision || record.id}:${record.updated_at}:${record.status}` : null;

function documentKey(collection: Collection, row: Row) {
  return collection === 'attendance' ? attendanceKey(String(row.date), String(row.farm_id), String(row.worker_id)) : row.id;
}

function filter(field: string, op: Filter['fieldFilter']['op'], value: string | number | boolean): Filter {
  return { fieldFilter: { field: { fieldPath: field }, op, value: encode(value) } };
}

function compare(a: Fields[string], b: Fields[string]) {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
}

function matches(row: Row, where: Where) {
  return Object.entries(where).every(([key, condition]) => {
    const value = row[key];
    if (typeof condition !== 'object') return value === condition;
    return (condition.equals === undefined || value === condition.equals)
      && (condition.startsWith === undefined || (typeof value === 'string' && value.startsWith(condition.startsWith)))
      && (condition.gte === undefined || compare(value, condition.gte) >= 0)
      && (condition.lte === undefined || compare(value, condition.lte) <= 0)
      && (condition.lt === undefined || compare(value, condition.lt) < 0);
  });
}

function indexedFilters(where: Where) {
  // Use a single field so normal app queries work with Firestore's automatic indexes.
  for (const [key, value] of Object.entries(where)) {
    if (typeof value !== 'object') return [filter(key, 'EQUAL', value)];
    if (value.equals !== undefined) return [filter(key, 'EQUAL', value.equals)];
  }
  for (const [key, value] of Object.entries(where)) {
    if (typeof value !== 'object') continue;
    if (value.startsWith) return [
      filter(key, 'GREATER_THAN_OR_EQUAL', value.startsWith),
      filter(key, 'LESS_THAN', value.startsWith + '\uf8ff'),
    ];
    const range: Filter[] = [];
    if (value.gte !== undefined) range.push(filter(key, 'GREATER_THAN_OR_EQUAL', value.gte));
    if (value.lte !== undefined) range.push(filter(key, 'LESS_THAN_OR_EQUAL', value.lte));
    if (value.lt !== undefined) range.push(filter(key, 'LESS_THAN', value.lt));
    if (range.length) return range;
  }
  return [];
}

class Records<T extends Row> {
  constructor(private readonly collection: Collection, private readonly firestore: () => Firestore, private readonly scope?: Scope) {}

  async findMany({ where = {}, orderBy, take, skip = 0 }: Query = {}): Promise<T[]> {
    const filters = indexedFilters(where);
    const order = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap(Object.entries);
    // Firestore excludes documents that lack an ordered field. Sorting created_at
    // locally keeps console-created legacy records visible while preserving the
    // usual indexed ordering for complete application records.
    const mailboxSort = ['notifications', 'chatThreads', 'chatTurns'].includes(this.collection) && Object.keys(where).length === 1 &&
      Object.keys(where)[0] === 'sort_key' && order.length === 1 && order[0][0] === 'sort_key';
    const boundedEquality = order.length === 0 && Object.keys(where).length === 1 && typeof Object.values(where)[0] !== 'object';
    const serverSort = mailboxSort || boundedEquality || (Object.keys(where).length === 0 && order.length <= 1 &&
      (order[0]?.[0] !== 'created_at' || this.collection === 'auditLogs'));
    const rows = await this.firestore().query(this.collection, filters, {
      transaction: this.scope?.transaction,
      orderBy: serverSort && order.length ? order.map(([fieldPath, direction]) => ({
        field: { fieldPath }, direction: direction === 'asc' ? 'ASCENDING' : 'DESCENDING',
      })) : undefined,
      limit: serverSort ? take : undefined,
      offset: serverSort && skip ? skip : undefined,
    }) as T[];
    if (serverSort) return rows;
    return rows.filter((row) => matches(row, where)).sort((a, b) => {
      for (const [key, direction] of order) {
        const result = compare(a[key], b[key]);
        if (result !== 0) return direction === 'asc' ? result : -result;
      }
      return compare(a.id, b.id);
    }).slice(skip, take === undefined ? undefined : skip + take);
  }

  async findFirst({ where }: { where: Where }) {
    return (await this.findMany({ where, take: 1 }))[0] ?? null;
  }

  countBy(field: string, value: string) { return this.firestore().count(this.collection, [filter(field, 'EQUAL', value)]); }

  countAll() { return this.firestore().count(this.collection, []); }

  // AI uses equality-only filters so permissions/date/worker are applied before
  // the limit, using automatic single-field index merging without new indexes.
  async findMatching(where: Record<string, string>, take: number): Promise<T[]> {
    return await this.firestore().query(this.collection,
      Object.entries(where).map(([key, value]) => filter(key, 'EQUAL', value)),
      { transaction: this.scope?.transaction, limit: take }) as T[];
  }

  // A single date field supports both bounds through Firestore's automatic index.
  async findDateRange(start: string, end: string, take: number): Promise<T[]> {
    return await this.firestore().query(this.collection, [
      filter('date', 'GREATER_THAN_OR_EQUAL', start),
      filter('date', 'LESS_THAN_OR_EQUAL', end),
    ], { transaction: this.scope?.transaction, limit: take }) as T[];
  }

  async findByIds(ids: string[]) {
    const valid = [...new Set(ids)].filter((id) => typeof id === 'string' && id.length > 0 && !id.includes('/') && Buffer.byteLength(id) <= 1500);
    return await this.firestore().get(this.collection, valid, this.scope?.transaction) as Map<string, T>;
  }

  async findUnique({ where: { id } }: { where: { id: string } }) {
    return (await this.findByIds([id])).get(id) ?? null;
  }

  async findUniqueOrThrow(options: { where: { id: string } }) {
    const row = await this.findUnique(options);
    if (!row) throw new Error('Record not found');
    return row;
  }

  private async apply(...writes: Write[]) {
    if (this.scope) this.scope.writes.push(...writes);
    else await this.firestore().commit(writes);
  }

  async create({ data }: { data: Partial<T> }) {
    const row: Row = { ...defaults[this.collection], id: randomUUID() };
    Object.assign(row, data);
    await this.insert(row);
    return row as T;
  }

  private async insert(row: Row) {
    const db = this.firestore();
    const writes = [db.write(this.collection, documentKey(this.collection, row), row, 'create')];
    if (this.collection === 'users') {
      writes.push(db.write('usernames', hash(String(row.username)), { id: row.id }, 'create'));
    }
    await this.apply(...writes);
  }

  async importRows(rows: T[]) {
    const existing = await this.findByIds(rows.map((row) => documentKey(this.collection, row)));
    for (const row of rows) {
      const previous = existing.get(documentKey(this.collection, row));
      if (previous) {
        if (Object.keys(previous).length !== Object.keys(row).length ||
            Object.keys(row).some((key) => previous[key] !== row[key])) {
          throw new Error(`Firestore contains a different ${this.collection} record with ID ${row.id}`);
        }
      } else {
        await this.insert(row);
      }
    }
  }

  async update({ where: { id }, data }: { where: { id: string }; data: Partial<T> }) {
    const current = await this.findUniqueOrThrow({ where: { id } });
    await this.patch([current], data);
    return { ...current, ...data };
  }

  async patch(rows: T[], data: Partial<T>) {
    const db = this.firestore();
    const writes: Write[] = rows.map((row) => db.write(this.collection, documentKey(this.collection, row), data as Fields, 'patch'));
    if (this.collection === 'users' && typeof data.username === 'string') {
      for (const row of rows) if (row.username !== data.username) {
        writes.push({ delete: db.name('usernames', hash(String(row.username))) });
        writes.push(db.write('usernames', hash(data.username), { id: row.id }, 'create'));
      }
    }
    await this.apply(...writes);
  }

  async remove(rows: T[]) {
    const db = this.firestore();
    const writes = rows.map((row) => ({ delete: db.name(this.collection, documentKey(this.collection, row)) }));
    if (this.collection === 'users') {
      writes.push(...rows.map(({ username }) => ({ delete: db.name('usernames', hash(String(username))) })));
    }
    await this.apply(...writes);
    return { count: rows.length };
  }

  async deleteMany({ where }: { where?: Where } = {}) {
    return this.remove(await this.findMany({ where }));
  }
}

class Estate {
  private client?: Firestore;
  private readonly firestore = () => this.client ??= new Firestore();
  readonly user: Records<User>;
  readonly farm: Records<Farm>;
  readonly worker: Records<Worker>;
  readonly attendanceRecord: Records<AttendanceRecord>;
  readonly payment: Records<Payment>;
  readonly paymentRequest: Records<Row>;
  readonly auditLog: Records<AuditLog>;
  readonly setting: Records<Row>;
  readonly pushSubscription: Records<Row>;
  readonly workerChange: Records<Row>;
  readonly notificationEvent: Records<Row>;
  readonly notification: Records<Row>;
  readonly chatThread: Records<Row>;
  readonly chatTurn: Records<Row>;
  readonly chatArchive: Records<Row>;

  constructor(private readonly scope?: Scope) {
    this.user = new Records<User>('users', this.firestore, scope);
    this.farm = new Records<Farm>('farms', this.firestore, scope);
    this.worker = new Records<Worker>('workers', this.firestore, scope);
    this.attendanceRecord = new Records<AttendanceRecord>('attendance', this.firestore, scope);
    this.payment = new Records<Payment>('payments', this.firestore, scope);
    this.paymentRequest = new Records<Row>('paymentRequests', this.firestore, scope);
    this.auditLog = new Records<AuditLog>('auditLogs', this.firestore, scope);
    this.setting = new Records<Row>('settings', this.firestore, scope);
    this.pushSubscription = new Records<Row>('pushSubscriptions', this.firestore, scope);
    this.workerChange = new Records<Row>('workerChanges', this.firestore, scope);
    this.notificationEvent = new Records<Row>('notificationEvents', this.firestore, scope);
    this.notification = new Records<Row>('notifications', this.firestore, scope);
    this.chatThread = new Records<Row>('chatThreads', this.firestore, scope);
    this.chatTurn = new Records<Row>('chatTurns', this.firestore, scope);
    this.chatArchive = new Records<Row>('chatArchives', this.firestore, scope);
  }

  checkConnection() {
    return this.auditLog.findMany({ take: 1 });
  }

  transaction<T>(callback: (tx: Estate) => Promise<T>) {
    // Nested estate operations participate in the caller's atomic commit.
    if (this.scope) return callback(this);
    return this.firestore().transaction((transaction, writes) => callback(new Estate({ transaction, writes })));
  }

  archiveFarm(id: string) {
    return this.transaction(async (tx) => {
      const farm = await tx.farm.findUnique({ where: { id } });
      if (!farm) return null;
      if (farm.archived_at) return farm;
      const now = Date.now();
      await tx.farm.patch([farm], { archived_at: now, updated_at: now });
      return { ...farm, archived_at: now };
    });
  }

  deleteUser(id: string) {
    return this.transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id } });
      if (user) await tx.user.remove([user]);
      return user;
    });
  }

  archiveWorker(id: string, username: string) {
    return this.transaction(async (tx) => {
      const worker = await tx.worker.findUnique({ where: { id } });
      if (!worker) return null;
      if (worker.archived_at) return worker;
      const now = Date.now();
      await tx.workerChange.create({ data: { worker_id: id, worker_name: worker.name, kind: 'WORKER_ARCHIVE', effective_from: new Date(now + 19800000).toISOString().slice(0, 10), created_at: now, username, description: `${worker.name}: archived; attendance and payments retained` } });
      await tx.worker.patch([worker], { archived_at: now, is_active: false, updated_at: now });
      return { ...worker, archived_at: now, is_active: false };
    });
  }

  saveAttendance(date: string, farmId: string, records: [string, string][], username: string, expected?: Record<string, string | null>) {
    return this.transaction(async (tx) => {
      const farm = await tx.farm.findUnique({ where: { id: farmId } });
      if (!farm) return null;
      if (farm.archived_at) throw new WorkerInputError('This farm is archived. Restore it before recording attendance.');
      const workers = await tx.worker.findByIds(records.map(([worker]) => worker));
      if (workers.size !== records.length) throw new Error('One or more workers were not found');
      const ids = records.map(([worker]) => attendanceKey(date, farmId, worker));
      const prior = await tx.attendanceRecord.findByIds(ids);
      const now = Date.now();
      const versions: Record<string, string | null> = {};
      for (const [workerId, status] of records) {
        const existing = prior.get(attendanceKey(date, farmId, workerId));
        const worker = workers.get(workerId)!;
        if (expected && expected[workerId] !== attendanceVersion(existing)) throw new AttendanceChangedError();
        if (worker.archived_at || worker.is_active === false) throw new WorkerInputError(`${worker.name} is inactive or archived. Reload the worker list.`);
        const hourly = rateAt(worker, date).employment_type === 'hourly';
        if (hourly ? !(status === '0' || validHoursStatus(status)) : !['1', '0.5', 'OT', '0'].includes(status)) {
          throw new WorkerInputError(hourly ? `Enter hours from 0 to 24 for ${worker.name}` : `Use daily attendance for ${worker.name}`);
        }
        if ((existing?.status.startsWith('H:') || status.startsWith('H:')) && hoursFromStatus(existing?.status || '0') !== hoursFromStatus(status)) {
          await tx.workerChange.create({ data: { worker_id: workerId, worker_name: worker.name, kind: existing ? 'HOURS_CHANGE' : 'HOURS_RECORD', effective_from: date, created_at: now, username, farm_id: farmId,
            before: String(hoursFromStatus(existing?.status || '0')), after: String(hoursFromStatus(status)), description: `${worker.name}: hours on ${formatDateDDMMYYYY(date)} at ${farm.name} ${existing ? 'changed' : 'recorded'} from ${hoursFromStatus(existing?.status || '0')} to ${hoursFromStatus(status)}` } });
        }
        const data = { status, revision: randomUUID(), recorded_by: username, updated_at: Math.max(now, (existing?.updated_at || 0) + 1) };
        if (existing) { await tx.attendanceRecord.patch([existing], data); versions[workerId] = attendanceVersion({ ...existing, ...data }); }
        else { const saved = await tx.attendanceRecord.create({ data: { ...data, date, farm_id: farmId, worker_id: workerId, created_at: now } }); versions[workerId] = attendanceVersion(saved); }
      }
      // Lock referenced rows against concurrent cascades, including when the first attendance record is added.
      await tx.farm.patch([farm], { updated_at: now });
      await tx.worker.patch([...workers.values()], { updated_at: now });
      return { ...farm, versions };
    });
  }

  applyAttendanceEdits(date: string, farmId: string, edits: AttendanceEdit[], username: string, afterApply?: (tx: Estate) => Promise<void>) {
    return this.transaction(async (tx) => {
      const farm = await tx.farm.findUnique({ where: { id: farmId } });
      if (!farm) throw new AttendanceChangedError();
      if (farm.archived_at) throw new WorkerInputError('This farm is archived. Restore it before changing attendance.');
      const workers = await tx.worker.findByIds(edits.map(({ workerId }) => workerId));
      if (workers.size !== edits.length) throw new AttendanceChangedError();
      const ids = edits.map(({ workerId }) => attendanceKey(date, farmId, workerId));
      const prior = await tx.attendanceRecord.findByIds(ids);
      const now = Date.now();
      for (const edit of edits) {
        const worker = workers.get(edit.workerId)!;
        const existing = prior.get(attendanceKey(date, farmId, edit.workerId));
        if ((existing?.status ?? null) !== edit.before || attendanceVersion(existing) !== edit.beforeVersion || (edit.action === 'set' && (worker.is_active === false || worker.archived_at))) {
          throw new AttendanceChangedError();
        }
        if (edit.action === 'remove') {
          if (!existing) throw new AttendanceChangedError();
          if (existing.status.startsWith('H:')) await tx.workerChange.create({ data: { worker_id: worker.id, worker_name: worker.name, kind: 'HOURS_DELETE', effective_from: date, created_at: now, username, farm_id: farmId, before: String(hoursFromStatus(existing.status)), after: 'Deleted', description: `${worker.name}: ${hoursFromStatus(existing.status)} hours on ${formatDateDDMMYYYY(date)} at ${farm.name} deleted` } });
          await tx.attendanceRecord.remove([existing]);
        } else {
          const hourly = rateAt(worker, date).employment_type === 'hourly';
          if (hourly ? !(edit.status === '0' || validHoursStatus(edit.status || '')) : !['1', '0.5', 'OT', '0'].includes(edit.status || '')) {
            throw new WorkerInputError(hourly ? `Enter hours from 0 to 24 for ${worker.name}` : `Use daily attendance for ${worker.name}`);
          }
          const data = { status: edit.status!, revision: randomUUID(), recorded_by: username, updated_at: Math.max(now, (existing?.updated_at || 0) + 1) };
          if (existing) await tx.attendanceRecord.patch([existing], data);
          else await tx.attendanceRecord.create({ data: { ...data, date, farm_id: farmId, worker_id: edit.workerId, created_at: now } });
        }
        await tx.workerChange.create({ data: {
          worker_id: worker.id, worker_name: worker.name, kind: 'AI_ATTENDANCE_CHANGE', effective_from: date, created_at: now, username, farm_id: farmId,
          before: existing?.status ?? 'No record', after: edit.action === 'remove' ? 'Deleted' : edit.status!,
          description: `Changes done in AI: ${worker.name} at ${farm.name} on ${formatDateDDMMYYYY(date)}: ${attendanceStatusLabel(existing?.status)} to ${edit.action === 'remove' ? 'Deleted' : attendanceStatusLabel(edit.status)}`,
        } });
      }
      await tx.farm.patch([farm], { updated_at: now });
      await tx.worker.patch([...workers.values()], { updated_at: now });
      if (afterApply) await afterApply(tx);
      return { farm, count: edits.length };
    });
  }
}

export const db = new Estate();

export function usernameConflict(error: unknown) {
  return error instanceof FirestoreError && error.code === 'ALREADY_EXISTS';
}
