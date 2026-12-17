import { rateAt, validHoursStatus, attendanceStatusLabel, WorkerInputError } from './wages';
import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import type { Farm, Worker, User } from '@prisma/client';
import { ENV } from '../config/env';
import { db, AttendanceEdit, attendanceVersion, AttendanceChangedError } from '../db/estate';
import { formatDateDDMMYYYY, isDate, normalizeDate } from './dates';
import { canUseFarm } from './farmAccess';
import { writeAuditEvent, dispatchAuditNotification } from './auditService';

type DraftEntry = AttendanceEdit & { workerName: string };
type Draft = {
  purpose: 'attendance-draft';
  prompts: string[];
  owner: string;
  revision: number;
  date: string;
  farmId: string;
  farmName: string;
  entries: DraftEntry[];
};
export type AttendancePreview = { date: string; farmId: string; farmName: string; entries: { workerId: string; workerName: string; before: string | null; after: string | null }[] };
export type ChatReply = { reply: string; pendingToken?: string; mode?: 'confirm' | 'edit'; changed?: boolean; attendancePreview?: AttendancePreview };
export class AttendanceAccessError extends Error {}
export class AttendanceVersionRequiredError extends Error {}

const nameKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
const statusLabels: Record<string, string> = { '1': 'Full Day', '0.5': 'Half Day', OT: 'Overtime', '0': 'Absent' };
const statusValue = (value: string) => {
  const key = nameKey(value);
  if (['full day', 'full', 'present', '1'].includes(key)) return '1';
  if (['half day', 'half', '0.5'].includes(key)) return '0.5';
  if (['overtime', 'ot'].includes(key)) return 'OT';
  if (['absent', '0'].includes(key)) return '0';
  return null;
};
const todayInIndia = () => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
};
const stripIntro = (value: string) => value.trim()
  .replace(/^(?:please\s+)?(?:add|mark|record|update|set|edit|remove|delete|clear)\s+(?:the\s+)?(?:attendance\s+)?(?:for\s+|of\s+)?/i, '')
  .replace(/^attendance\s+(?:for\s+|of\s+)?/i, '')
  .trim();
const segments = (value: string) => value.split(/[,;\n]+/).map((part) => part.trim()).filter(Boolean);
const parseWorkerStatus = (part: string) => {
  const cleaned = stripIntro(part).replace(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[\/-]\d{1,2}[\/-]\d{4})\b/g, '').replace(/\b(?:today|on)\b\s*$/i, '').trim();
  const match = cleaned.match(/^(.*?)\s*(?:[:=\-]\s*|\s+)(full\s*day|full|half\s*day|half|overtime|ot|absent|present|0\.5|1|0)$/i);
  return match ? { workerName: match[1].trim(), status: statusValue(match[2]) } : null;
};
const signDraft = (draft: Draft) => jwt.sign({
  purpose: draft.purpose, owner: draft.owner, revision: draft.revision, date: draft.date,
  farmId: draft.farmId, farmName: draft.farmName, entries: draft.entries, prompts: draft.prompts,
}, ENV.JWT_SECRET, {
  algorithm: 'HS256', audience: 'chandragiri-ai', issuer: 'chandragiri-attendance', expiresIn: '10m',
});
function verifyDraft(token: string, owner: string, revision: number): Draft {
  try {
    const draft = jwt.verify(token, ENV.JWT_SECRET, {
      algorithms: ['HS256'], audience: 'chandragiri-ai', issuer: 'chandragiri-attendance',
    }) as Draft;
    if (draft.purpose !== 'attendance-draft' || draft.owner !== owner || draft.revision !== revision ||
        !isDate(draft.date) || typeof draft.farmId !== 'string' || typeof draft.farmName !== 'string' ||
        !Array.isArray(draft.entries) || draft.entries.length < 1 || draft.entries.length > 100 ||
        draft.entries.some((entry) => typeof entry.workerId !== 'string' || typeof entry.workerName !== 'string' ||
          !['set', 'remove'].includes(entry.action) ||
          (entry.action === 'set' && !['1', '0.5', 'OT', '0'].includes(entry.status || '') && !validHoursStatus(entry.status || '')) ||
          (entry.beforeVersion !== null && typeof entry.beforeVersion !== 'string') ||
          (entry.before !== null && !['1', '0.5', 'OT', '0'].includes(entry.before) && !validHoursStatus(entry.before)))) {
      throw new Error('Invalid draft');
    }
    return draft;
  } catch {
    throw new Error('This attendance preview has expired. Please submit the changes again.');
  }
}
function preview(draft: Draft, mode: 'confirm' | 'edit' = 'confirm'): ChatReply {
  const lines = draft.entries.map((entry, index) => {
    const after = entry.action === 'remove' ? 'Remove attendance record' : attendanceStatusLabel(entry.status);
    const before = entry.before === null ? 'no record' : entry.before.startsWith('H:') ? `${entry.before.slice(2)} hours` : statusLabels[entry.before];
    return `${index + 1}. ${entry.workerName}: ${after} (currently ${before})`;
  });
  const tail = mode === 'edit'
    ? 'Which worker should I edit? Reply with “Name half day”, “Name full day”, “Name overtime”, or “Name absent”. Say “remove Name” to leave that person out, or “delete attendance for Name” to delete their saved record.'
    : 'Save these attendance changes? Choose Yes or No. No lets you edit a person before saving.';
  const pendingToken = signDraft(draft);
  if (pendingToken.length > 64_000) throw new WorkerInputError('This preview is too large. Select fewer workers.');
  return { reply: `Attendance for ${formatDateDDMMYYYY(draft.date)} at ${draft.farmName}:\n${lines.join('\n')}\n\n${tail}`, pendingToken, mode,
    attendancePreview: { date: draft.date, farmId: draft.farmId, farmName: draft.farmName, entries: draft.entries.map((entry) => ({ workerId: entry.workerId, workerName: entry.workerName, before: entry.before, after: entry.action === 'remove' ? null : entry.status! })) },
  };
}

export async function prepareAttendanceSelection(input: { date?: unknown; farm_id?: unknown; records?: unknown; expected?: unknown }, owner: string, revision: number): Promise<ChatReply> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new WorkerInputError('Choose a date, farm and attendance selections.');
  const { date: rawDate, farm_id: farmId, records, expected } = input;
  const date = normalizeDate(rawDate);
  if (!date || typeof farmId !== 'string' || !farmId || !records || typeof records !== 'object' || Array.isArray(records)) throw new WorkerInputError('Choose a valid date, farm and attendance selections.');
  const selections = Object.entries(records);
  if (!selections.length || selections.length > 100 || selections.some(([, status]) => typeof status !== 'string' || (!['1', '0.5', 'OT', '0'].includes(status) && !validHoursStatus(status)))) throw new WorkerInputError('Select attendance for 1 to 100 workers. Use daily statuses or hours from 0 to 24.');
  if (!expected || typeof expected !== 'object' || Array.isArray(expected) || selections.some(([id]) => !Object.hasOwn(expected, id) || ((expected as Record<string, unknown>)[id] !== null && typeof (expected as Record<string, unknown>)[id] !== 'string'))) throw new AttendanceVersionRequiredError('Reload attendance before reviewing these changes.');
  const account = await db.user.findUnique({ where: { id: owner } });
  if (!account || account.updated_at !== revision || !canUseFarm({ ...account, permissions: account.permissions ? JSON.parse(account.permissions) : {} }, farmId)) throw new AttendanceAccessError('You do not have attendance access to this farm.');
  const [farm, workers, current] = await Promise.all([
    db.farm.findUnique({ where: { id: farmId } }), db.worker.findByIds(selections.map(([id]) => id)), db.attendanceRecord.findMany({ where: { date, farm_id: farmId } }),
  ]);
  if (!farm || farm.archived_at) throw new WorkerInputError('This farm is unavailable or archived. Reload the farm list.');
  if (workers.size !== selections.length) throw new WorkerInputError('A selected worker no longer exists. Reload the worker list.');
  const prior = new Map(current.map((record) => [record.worker_id, record]));
  const entries: DraftEntry[] = [];
  for (const [id, value] of selections) {
    const worker = workers.get(id)!;
    const existing = prior.get(id);
    if ((expected as Record<string, unknown>)[id] !== attendanceVersion(existing)) throw new AttendanceChangedError();
    if (worker.archived_at || worker.is_active === false) throw new WorkerInputError(`${worker.name} is inactive or archived. Reload the worker list.`);
    const status = value as string;
    const hourly = rateAt(worker, date).employment_type === 'hourly';
    if (hourly ? !(status === '0' || validHoursStatus(status)) : !['1', '0.5', 'OT', '0'].includes(status)) throw new WorkerInputError(hourly ? `Enter hours from 0 to 24 for ${worker.name}` : `Choose daily attendance for ${worker.name}`);
    if (existing?.status === status) continue;
    entries.push({ workerId: id, workerName: worker.name, action: 'set', status, before: existing?.status ?? null, beforeVersion: attendanceVersion(existing) });
  }
  if (!entries.length) throw new WorkerInputError('There are no attendance changes to save.');
  return preview({ purpose: 'attendance-draft', prompts: ['Guided attendance editor'], owner, revision, date, farmId, farmName: farm.name, entries });
}

const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasName = (text: string, name: string) => new RegExp('(?:^|[^\\p{L}\\p{N}])' + escapePattern(name.trim()).replace(/\s+/g, '\\s+') + '(?=$|[^\\p{L}\\p{N}])', 'iu').test(text);
const eraseName = (text: string, name: string) => text.replace(new RegExp(escapePattern(name.trim()).replace(/\s+/g, '\\s+'), 'giu'), ' ');
const statusPattern = /\b(?:full\s*day|half\s*day|overtime|present|absent|full|half|ot)\b|(?<![\d-])0\.5(?![\d-])|(?<![\d-])[01](?![\d-])/gi;

export function isAttendanceCommand(prompt: string): boolean {
  if (/\bread[ -]only\b/i.test(prompt)) return false;
  // Prohibitions in a lookup must never become mutation intent.
  const command = prompt.replace(/\b(?:do\s+not|don['’]?t|never)\s+(?:add|mark|record|update|set|edit|remove|delete|clear|change|save)\b[^.!?;\n]*/gi, '').trim();
  if (/^\s*(?:how|what|why|when|where|who|explain|show|list|display|read|check|tell|was|were|did|is|are|has)\b/i.test(command)) return false;
  return (/\b(?:add|mark|record|update|set|edit|remove|delete|clear)\b/i.test(command) &&
    /\b(?:attendance|half|full|overtime|absent|present)\b/i.test(command)) ||
    (/\b(?:half\s*day|full\s*day|overtime|absent|present)\b/i.test(command) && /[,;\n]|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[\/-]\d{1,2}[\/-]\d{4}\b/.test(command));
}

export async function prepareAttendance(prompt: string, owner: string, revision: number): Promise<ChatReply> {
  const dates = prompt.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[\/-]\d{1,2}[\/-]\d{4}\b/g) || [];
  const normalized = dates.map((value) => (/^\d{4}-/.test(value) ? (isDate(value) ? value : null) : normalizeDate(value.replace(/\//g, '-'))));
  if (normalized.length > 1 || normalized.some((value) => !value)) return { reply: 'Please use one valid date in DD-MM-YYYY format.' };
  const date = normalized[0] || todayInIndia();
  const [farms, workers, account]: [Farm[], Worker[], User | null] = await Promise.all([db.farm.findMany(), db.worker.findMany(), db.user.findUnique({ where: { id: owner } })]);
  const text = dates.reduce((value, dateText) => value.replace(dateText, ' '), prompt);
  const farmMatches = farms.filter((farm) => hasName(text, farm.name));
  if (farmMatches.length !== 1) return { reply: 'Please include one exact, unambiguous farm name with the workers, date and attendance status. These can appear in any order.' };
  const farm = farmMatches[0];
  if (farm.archived_at) return { reply: 'This farm is archived. Ask an administrator to restore it before changing attendance.' };
  if (!account || !canUseFarm({ ...account, permissions: account.permissions ? JSON.parse(account.permissions) : {} }, farm.id)) return { reply: 'You do not have attendance access to this farm. Ask an administrator to assign it.' };
  const withoutFarm = eraseName(text, farm.name);
  const current = await db.attendanceRecord.findMany({ where: { date, farm_id: farm.id } });
  const prior = new Map(current.map((record) => [record.worker_id, record.status]));
  const remove = /\b(?:remove|delete|clear)\b/i.test(prompt);
  let remainingNames = withoutFarm;
  let selected: Worker[] = [];
  for (const worker of [...workers].sort((a, b) => b.name.length - a.name.length)) {
    if (hasName(remainingNames, worker.name)) { selected.push(worker); remainingNames = eraseName(remainingNames, worker.name); }
  }
  if (!selected.length && remove && /\b(?:attendance|all|day)\b/i.test(prompt)) selected = workers.filter((worker) => prior.has(worker.id));
  if (!selected.length || selected.length > 100) return { reply: 'Please include exact worker names. To clear a day, say delete attendance with the date and farm name.' };
  for (const worker of selected) if (workers.filter((other) => nameKey(other.name) === nameKey(worker.name)).length !== 1) return { reply: 'More than one worker has the name ' + worker.name + '. Please make worker names unique before changing attendance.' };
  const withoutNames = selected.reduce((value, worker) => eraseName(value, worker.name), withoutFarm);
  const globalStatuses = [...withoutNames.matchAll(statusPattern)].map((match) => statusValue(match[0]));
  const entries: DraftEntry[] = [];
  for (const worker of selected) {
    if (!remove && rateAt(worker, date).employment_type === 'hourly') return { reply: `Use the hours input on Attendance for ${worker.name}. Nothing has been saved.` };
    let status: string | null = null;
    if (!remove) {
      const workerSegments = segments(withoutFarm).filter((part) => hasName(part, worker.name) &&
        !selected.some((other) => other.name.length > worker.name.length && hasName(other.name, worker.name) && hasName(part, other.name)));
      const values = workerSegments.flatMap((part) => [...eraseName(part, worker.name).matchAll(statusPattern)].map((match) => statusValue(match[0])));
      const unique = [...new Set(values)];
      status = unique.length === 1 ? unique[0] : globalStatuses.length === 1 ? globalStatuses[0] : null;
      if (!status) return { reply: 'Please specify full day, half day, overtime or absent for ' + worker.name + '. Nothing has been saved.' };
      if (!worker.is_active) return { reply: worker.name + ' is inactive. Activate the worker before marking attendance.' };
    }
    const before = prior.get(worker.id) ?? null;
    if (remove && before === null) return { reply: worker.name + ' has no saved attendance for ' + formatDateDDMMYYYY(date) + ' at ' + farm.name + '.' };
    entries.push({ workerId: worker.id, workerName: worker.name, action: remove ? 'remove' : 'set', status: status || undefined, before, beforeVersion: attendanceVersion(current.find((record) => record.worker_id === worker.id)) });
  }
  return preview({ purpose: 'attendance-draft', prompts: [prompt], owner, revision, date, farmId: farm.id, farmName: farm.name, entries });
}

export async function continueAttendance(prompt: string, token: string, owner: string, revision: number, username: string, req?: Request, onSaved?: (tx: typeof db, response: ChatReply) => Promise<void>): Promise<{ response: ChatReply; applied?: Draft }> {
  const draft = verifyDraft(token, owner, revision);
  const account = await db.user.findUnique({ where: { id: owner } });
  if (!account || !canUseFarm({ ...account, permissions: account.permissions ? JSON.parse(account.permissions) : {} }, draft.farmId)) throw new AttendanceAccessError('You do not have attendance access to this farm');
  draft.prompts = [...(draft.prompts || []), prompt].slice(-20);
  const choice = nameKey(prompt);
  if (['cancel', 'stop', 'never mind'].includes(choice)) return { response: { reply: 'Attendance change cancelled. Nothing was saved.' } };
  if (['no', 'n'].includes(choice)) return { response: preview(draft, 'edit') };
  if (['yes', 'y', 'confirm'].includes(choice)) {
    let eventId: string | null = null;
    const response = { reply: `Saved ${draft.entries.length} attendance change${draft.entries.length === 1 ? '' : 's'} for ${formatDateDDMMYYYY(draft.date)} at ${draft.farmName} in Firestore.`, changed: true };
    await db.applyAttendanceEdits(draft.date, draft.farmId, draft.entries, username, async (tx) => {
      const currentAccount = await tx.user.findUnique({ where: { id: owner } });
      if (!currentAccount || currentAccount.updated_at !== revision || !canUseFarm({ ...currentAccount, permissions: currentAccount.permissions ? JSON.parse(currentAccount.permissions) : {} }, draft.farmId)) throw new AttendanceAccessError('Your attendance access changed. Sign in again and reload attendance.');
      const event = await writeAuditEvent(tx, {
        action_type: 'AI_ATTENDANCE_CHANGE', action_description: `Changes done in AI: ${username} confirmed ${draft.entries.length} attendance ${draft.entries.length === 1 ? 'change' : 'changes'} at '${draft.farmName}' on ${formatDateDDMMYYYY(draft.date)}`,
        username, user_id: owner, req,
        details: { source: 'AI', prompts: draft.prompts, confirmation: prompt, date: draft.date, farm_id: draft.farmId, farm_name: draft.farmName, changes: draft.entries.map(({ workerId, workerName, action, status, before }) => ({ workerId, workerName, action, status, before })) },
      });
      eventId = event?.id ?? null;
      await onSaved?.(tx, response);
    });
    if (eventId) await dispatchAuditNotification(eventId);
    return { response, applied: draft };
  }
  const drop = prompt.match(/^(?:remove|leave out)\s+(.+)$/i);
  if (drop && !/^attendance\b/i.test(drop[1])) {
    const index = draft.entries.findIndex((entry) => nameKey(entry.workerName) === nameKey(drop[1]));
    if (index < 0) return { response: { reply: `That worker is not in the current preview.\n\n${preview(draft, 'edit').reply}`, pendingToken: token, mode: 'edit' } };
    draft.entries.splice(index, 1);
    if (draft.entries.length === 0) return { response: { reply: 'No attendance changes remain. Nothing was saved.' } };
    return { response: preview(draft) };
  }
  const deleteMatch = prompt.match(/^delete\s+attendance\s+for\s+(.+)$/i);
  const parsed = deleteMatch ? { workerName: deleteMatch[1].trim(), status: null } : parseWorkerStatus(prompt);
  const index = parsed ? draft.entries.findIndex((entry) => nameKey(entry.workerName) === nameKey(parsed.workerName)) : -1;
  if (index < 0 || (!deleteMatch && !parsed?.status)) {
    return { response: { reply: `Tell me which listed worker to edit and the corrected status.\n\n${preview(draft, 'edit').reply}`, pendingToken: token, mode: 'edit' } };
  }
  if (deleteMatch && draft.entries[index].before === null) {
    return { response: { reply: `${draft.entries[index].workerName} has no saved attendance record to delete. Choose a status or leave the worker out.`, pendingToken: token, mode: 'edit' } };
  }
  draft.entries[index] = { ...draft.entries[index], action: deleteMatch ? 'remove' : 'set', status: parsed?.status || undefined };
  return { response: preview(draft) };
}
