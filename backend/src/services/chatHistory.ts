import { createHash } from 'node:crypto';
import { db } from '../db/estate';
import { googleRequest } from './googleSheets';
import type { ChatReply } from './attendanceChat';
import type { Selection } from './aiQuestion';
import type { ReportSheet } from './reportService';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const xorHashes = (values: string[]) => { const bytes = Buffer.alloc(32); for (const value of values) { const next = Buffer.from(value, 'hex'); for (let i = 0; i < 32; i++) bytes[i] ^= next[i]; } return bytes.toString('hex'); };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const indiaDate = (time: number) => new Date(time + 19_800_000).toISOString().slice(0, 10);
const ownerPrefix = (owner: string) => `${Buffer.from(owner).toString('base64url')}:`;
type Turn = Awaited<ReturnType<typeof db.chatTurn.findUniqueOrThrow>>;
export class ChatHistoryError extends Error { constructor(message: string, public status = 409) { super(message); } }
export type ChatContext = { id: string; threadId: string; owner: string; prompt: string; previous?: string; replay?: ChatReply; selection?: Selection; lookupRevision?: number };

export async function recentChats(owner: string) {
  return db.chatThread.findMany({ where: { sort_key: { startsWith: ownerPrefix(owner) } }, orderBy: { sort_key: 'desc' }, take: 10 });
}
export async function readChat(owner: string, id: string) {
  const thread = await db.chatThread.findUnique({ where: { id } });
  if (!thread || thread.owner_id !== owner) throw new ChatHistoryError('Conversation not found', 404);
  const turns = await db.chatTurn.findMany({ where: { thread_id: id }, orderBy: { created_at: 'asc' } });
  return { id, title: thread.title, messages: turns.flatMap((turn) => [
    { id: `${turn.id}:user`, role: 'user', content: String(turn.prompt) },
    { id: `${turn.id}:assistant`, role: 'assistant', content: turn.status === 'complete' ? String(turn.reply) : 'This request did not finish. Review attendance before submitting a new request.' },
  ]) };
}

// Reserve a stable request ID before calling the model or changing attendance.
// The thread lease serializes requests; attendance and its final reply commit together.
export async function beginChat(body: Record<string, unknown>, owner: string, username: string, prompt: string): Promise<ChatContext | undefined> {
  if (body.conversationId === undefined && body.requestId === undefined) return undefined; // Older API clients.
  if (typeof body.conversationId !== 'string' || !uuid.test(body.conversationId) || typeof body.requestId !== 'string' || !uuid.test(body.requestId)) throw new ChatHistoryError('Invalid conversation or request ID', 400);
  const threadId = body.conversationId, id = hash(`${owner}|${body.requestId}`);
  const fingerprint = hash(JSON.stringify([threadId, prompt, body.pendingToken || null]));
  return db.transaction(async (tx) => {
    const old = await tx.chatTurn.findUnique({ where: { id } });
    if (old) {
      if (old.fingerprint !== fingerprint) throw new ChatHistoryError('This request ID was already used for another message');
      if (old.status !== 'complete') throw new ChatHistoryError('This request is still processing or was interrupted. Reload the conversation before continuing.');
      const { lookupRevision, ...replay } = JSON.parse(String(old.response)) as ChatReply & { lookupRevision?: number };
      return { id, threadId, owner, prompt, replay, lookupRevision };
    }
    const thread = await tx.chatThread.findUnique({ where: { id: threadId } });
    if (thread && thread.owner_id !== owner) throw new ChatHistoryError('Conversation not found', 404);
    if (thread && Number(thread.busy_until) > Date.now()) throw new ChatHistoryError('Wait for the current response before sending another message');
    if (thread && Number(thread.turn_count) >= 50) throw new ChatHistoryError('This conversation has reached 100 messages. Start a new chat to continue.');
    if (!thread) {
      const quotaId = `chat-quota-${hash(owner)}`, quota = await tx.setting.findUnique({ where: { id: quotaId } });
      const count = quota ? Number(quota.thread_count) : await tx.chatThread.countBy('owner_id', owner);
      if (count >= 25) throw new ChatHistoryError('Chat archiving needs attention. Try an existing chat or ask the administrator to restore the Google Sheets backup.', 503);
      if (quota) await tx.setting.patch([quota], { thread_count: count + 1 });
      else await tx.setting.create({ data: { id: quotaId, thread_count: count + 1 } });
      if (count >= 10) {
        const jobId = `chat-retention-${hash(owner)}`;
        if (!await tx.setting.findUnique({ where: { id: jobId } })) await tx.setting.create({ data: { id: jobId, kind: 'chat-retention', owner_id: owner } });
      }
    }
    const now = Date.now(), data = { updated_at: now, sort_key: `${ownerPrefix(owner)}${now}|${threadId}`, active_request: id, busy_until: now + 120_000, turn_count: Number(thread?.turn_count || 0) + 1 };
    if (thread) await tx.chatThread.patch([thread], data);
    else await tx.chatThread.create({ data: { id: threadId, owner_id: owner, username, title: prompt.replace(/\s+/g, ' ').slice(0, 70), created_at: now, ...data } });
    await tx.chatTurn.create({ data: { id, thread_id: threadId, owner_id: owner, username, prompt, fingerprint, created_at: now, status: 'working', archive_state: 'working' } });
    return { id, threadId, owner, prompt, previous: String(thread?.recent_context || '') };
  });
}

export async function completeChat(context: ChatContext | undefined, reply: ChatReply, tx?: typeof db): Promise<void> {
  if (!context || context.replay) return;
  if (!tx) return db.transaction((transaction) => completeChat(context, reply, transaction));
  const turn = await tx.chatTurn.findUniqueOrThrow({ where: { id: context.id } });
  const thread = await tx.chatThread.findUniqueOrThrow({ where: { id: context.threadId } });
  if (thread.active_request !== context.id) throw new ChatHistoryError('This request was interrupted. Reload the conversation before continuing.');
  if (turn.status === 'complete') throw new ChatHistoryError('This request has already completed. Reload the conversation.');
  // Confirmation tokens are short-lived capabilities, never chat-history data.
  const { pendingToken: _token, attendancePreview: _preview, ...safe } = reply;
  const savedReply = reply.reply.length > 30_000 ? `${reply.reply.slice(0, 29_900)}\n[Response shortened to the chat message limit]` : reply.reply;
  reply.reply = savedReply; // The displayed response and its archive stay identical.
  await tx.chatTurn.patch([turn], { status: 'complete', reply: savedReply, response: JSON.stringify({ ...safe, reply: savedReply, lookupRevision: context.lookupRevision }), archive_state: 'pending', completed_at: Date.now() });
  const previous = JSON.parse(String(thread.recent_context || '[]')) as { user: string; assistant: string; selection?: Selection }[];
  previous.push({ user: context.prompt.slice(0, 4000), assistant: savedReply.slice(0, 6000), selection: context.selection });
  while (previous.length > 1 && (previous.length > 4 || JSON.stringify(previous).length > 12_000)) previous.shift();
  await tx.chatThread.patch([thread], { busy_until: 0, recent_context: JSON.stringify(previous) });
}

const headers = ['Message ID', 'Conversation ID', 'User ID', 'Username', 'Timestamp (UTC)', 'Sender', 'Message', 'Request ID', 'SHA256'];
function rowsFor(turn: Turn): string[][] {
  return ['user', 'assistant'].map((role) => {
    const row = [`${turn.id}:${role}`, String(turn.thread_id), String(turn.owner_id), String(turn.username), new Date(Number(turn.created_at)).toISOString(), role, String(role === 'user' ? turn.prompt : turn.reply), turn.id];
    return [...row, hash(JSON.stringify(row))];
  });
}
const range = (tab: string, cells: string) => encodeURIComponent(`'${tab}'!${cells}`);
async function readRows(sheet: string, tab: string): Promise<string[][]> {
  const result = await googleRequest(sheet, `/values/${range(tab, 'A:I')}?valueRenderOption=UNFORMATTED_VALUE`, 'GET');
  return (result.values || []).slice(1).filter((row: unknown[]) => row[0]).map((row: unknown[]) => row.map(String));
}
async function readExpected(sheet: string, tab: string, expected: string[][]) {
  const ids = await googleRequest(sheet, `/values/${range(tab, 'A:A')}`, 'GET');
  const wanted = new Set(expected.map((row) => row[0]));
  const ranges: string[] = [];
  for (const [index, row] of (ids.values || []).entries()) if (wanted.has(String(row[0]))) ranges.push(`'${tab}'!A${index + 1}:I${index + 1}`);
  const result: string[][] = [];
  for (let offset = 0; offset < ranges.length; offset += 100) {
    const query = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE' });
    ranges.slice(offset, offset + 100).forEach((item) => query.append('ranges', item));
    const response = await googleRequest(sheet, `/values:batchGet?${query}`, 'GET');
    for (const item of response.valueRanges || []) for (const row of item.values || []) result.push(row.map(String));
  }
  return result;
}
function verify(row: string[]) {
  if (row.length !== 9 || row[8] !== hash(JSON.stringify(row.slice(0, 8)))) throw new Error('Chat archive verification failed. Firestore copies have been retained.');
}
function compareRows(expected: string[][], actual: string[][]) {
  const byId = new Map<string, string[]>();
  for (const row of actual) {
    if (!expected.some((item) => item[0] === row[0])) continue;
    verify(row);
    const old = byId.get(row[0]);
    if (old && JSON.stringify(old) !== JSON.stringify(row)) throw new Error('Conflicting chat archive IDs. Firestore copies have been retained.');
    byId.set(row[0], row);
  }
  for (const row of expected) if (JSON.stringify(byId.get(row[0])) !== JSON.stringify(row)) throw new Error('Chat archive verification failed. Firestore copies have been retained.');
}

// Called by the existing serialized five-minute backup coordinator. Bounded batches
// stay below Firestore's transaction limit and Sheets' recommended payload size.
export async function archiveChatHistory(spreadsheetId: string) {
  const interrupted = await db.chatTurn.findMany({ where: { archive_state: 'working' } });
  for (const turn of interrupted.filter((turn) => Number(turn.created_at) < Date.now() - 300_000).slice(0, 50)) {
    await db.transaction(async (tx) => {
      const fresh = await tx.chatTurn.findUnique({ where: { id: turn.id } });
      if (!fresh || fresh.status === 'complete') return;
      const reply = 'This request was interrupted. Review the current attendance before submitting another request.';
      await tx.chatTurn.patch([fresh], { status: 'complete', reply, response: JSON.stringify({ reply }), archive_state: 'pending' });
    });
  }
  const pending = await db.chatTurn.findMany({ where: { archive_state: 'pending' }, take: 50 });
  const groups = new Map<string, Turn[]>();
  for (const turn of pending) {
    const tab = `Chats ${indiaDate(Number(turn.created_at)).slice(0, 7)}`;
    groups.set(tab, [...groups.get(tab) || [], turn]);
  }
  for (const [tab, turns] of groups) {
    const meta = await googleRequest(spreadsheetId, '?fields=sheets.properties', 'GET');
    if (!meta.sheets?.some((sheet: any) => sheet.properties.title === tab)) {
      await googleRequest(spreadsheetId, ':batchUpdate', 'POST', { requests: [{ addSheet: { properties: { title: tab, gridProperties: { rowCount: 100, columnCount: 9 } } } }] });
    }
    const first = await googleRequest(spreadsheetId, `/values/${range(tab, 'A1:I1')}`, 'GET');
    if (!first.values?.length) await googleRequest(spreadsheetId, `/values/${range(tab, 'A1:I1')}?valueInputOption=RAW`, 'PUT', { values: [headers] });
    else if (JSON.stringify(first.values[0]) !== JSON.stringify(headers)) throw new Error('Chat archive headings changed. Restore the headings before retrying; Firestore copies have been retained.');
    const expected = turns.flatMap(rowsFor);
    let actual = await readExpected(spreadsheetId, tab, expected);
    const ids = new Set(actual.map((row) => row[0]));
    const missing = expected.filter((row) => !ids.has(row[0]));
    // Split by bytes as well as count (UTF-8 names can occupy several bytes).
    let batch: string[][] = [], bytes = 0;
    const append = async () => { if (batch.length) await googleRequest(spreadsheetId, `/values/${range(tab, 'A:I')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, 'POST', { values: batch }); batch = []; bytes = 0; };
    for (const row of missing) { const size = Buffer.byteLength(JSON.stringify(row)); if (bytes + size > 1_500_000) await append(); batch.push(row); bytes += size; }
    await append();
    actual = await readExpected(spreadsheetId, tab, expected);
    compareRows(expected, actual);
    await db.transaction(async (tx) => {
      const current = await tx.chatTurn.findByIds(turns.map((turn) => turn.id));
      for (const owner of new Set(turns.map((turn) => String(turn.owner_id)))) {
        const id = hash(`${spreadsheetId}|${tab}|${owner}`);
        const catalog = await tx.chatArchive.findUnique({ where: { id } });
        const added = turns.filter((turn) => turn.owner_id === owner && current.get(turn.id)?.archive_state !== 'verified').flatMap(rowsFor);
        const data = { message_count: Number(catalog?.message_count || 0) + added.length, digest: xorHashes([String(catalog?.digest || '0'.repeat(64)), ...added.map((row) => row[8])]) };
        if (catalog) await tx.chatArchive.patch([catalog], data);
        else await tx.chatArchive.create({ data: { id, spreadsheet_id: spreadsheetId, tab, owner_id: owner, month: tab.slice(6), created_at: Date.now(), ...data } });
      }
      for (const turn of turns) {
        const fresh = current.get(turn.id);
        if (!fresh || JSON.stringify(rowsFor(fresh)) !== JSON.stringify(rowsFor(turn))) throw new Error('Chat changed during archiving. Please retry.');
        await tx.chatTurn.patch([fresh], { archive_state: 'verified', archive_sheet: spreadsheetId, archive_tab: tab });
      }
    });
  }
  // Also retry retention after a crash between verification and cleanup.
  const jobs = await db.setting.findMany({ where: { kind: 'chat-retention' }, take: 10 });
  let pruned = 0;
  for (const job of jobs) {
    const ownerThreads = await db.chatThread.findMany({ where: { sort_key: { startsWith: ownerPrefix(String(job.owner_id)) } }, orderBy: { sort_key: 'desc' }, take: 25 });
    for (const thread of ownerThreads.slice(10)) {
      if (pruned >= 5) return { turns: pending.length, conversationsRemoved: pruned };
      if (Number(thread.busy_until) > Date.now()) continue;
      const turns = await db.chatTurn.findMany({ where: { thread_id: thread.id } });
      if (turns.some((turn) => turn.archive_state !== 'verified')) continue;
      const locations = new Map<string, Turn[]>();
      for (const turn of turns) { const key = `${turn.archive_sheet}|${turn.archive_tab}`; locations.set(key, [...locations.get(key) || [], turn]); }
      for (const entries of locations.values()) compareRows(entries.flatMap(rowsFor), await readExpected(String(entries[0].archive_sheet), String(entries[0].archive_tab), entries.flatMap(rowsFor)));
      await db.transaction(async (tx) => {
        const fresh = await tx.chatThread.findUnique({ where: { id: thread.id } });
        const current = await tx.chatTurn.findMany({ where: { thread_id: thread.id } });
        const latest = await tx.chatThread.findMany({ where: { sort_key: { startsWith: ownerPrefix(String(thread.owner_id)) } }, orderBy: { sort_key: 'desc' }, take: 10 });
        if (!fresh || latest.some((item) => item.id === thread.id) || fresh.updated_at !== thread.updated_at || current.length !== turns.length || current.some((turn) => turn.archive_state !== 'verified' || !turns.some((old) => old.id === turn.id))) return;
        const quota = await tx.setting.findUnique({ where: { id: `chat-quota-${hash(String(thread.owner_id))}` } });
        await tx.chatTurn.remove(current); await tx.chatThread.remove([fresh]);
        if (quota) await tx.setting.patch([quota], { thread_count: Math.max(0, Number(quota.thread_count) - 1) });
        pruned++;
      });
    }
    await db.transaction(async (tx) => {
      const quota = await tx.setting.findUnique({ where: { id: `chat-quota-${hash(String(job.owner_id))}` } });
      const current = await tx.setting.findUnique({ where: { id: job.id } });
      if (current && quota && Number(quota.thread_count) <= 10) await tx.setting.remove([current]);
    });
  }
  return { turns: pending.length, conversationsRemoved: pruned };
}

export async function chatExport(owner: string | undefined, start?: string, end?: string): Promise<ReportSheet> {
  const [live, archives] = await Promise.all([
    db.chatTurn.findMany(owner ? { where: { owner_id: owner } } : {}),
    db.chatArchive.findMany(owner ? { where: { owner_id: owner } } : {}),
  ]);
  const selected = (row: string[]) => (!owner || row[2] === owner) && (!start || indiaDate(Date.parse(row[4])) >= start) && (!end || indiaDate(Date.parse(row[4])) <= end);
  const messages = new Map<string, string[]>();
  const add = (row: string[]) => {
    if (!selected(row)) return;
    verify(row);
    const old = messages.get(row[0]);
    if (old && JSON.stringify(old) !== JSON.stringify(row)) throw new Error('Conflicting chat history records. Contact the administrator.');
    messages.set(row[0], row);
  };
  const locations = new Map(archives.filter((entry) => (!start || String(entry.month) >= start.slice(0, 7)) && (!end || String(entry.month) <= end.slice(0, 7))).map((entry) => [`${entry.spreadsheet_id}|${entry.tab}`, entry]));
  for (const entry of locations.values()) {
    const archived = await readRows(String(entry.spreadsheet_id), String(entry.tab));
    for (const catalog of archives.filter((item) => item.spreadsheet_id === entry.spreadsheet_id && item.tab === entry.tab)) {
      const unique = new Map<string, string[]>();
      for (const row of archived.filter((row) => row[2] === catalog.owner_id)) {
        verify(row);
        if (unique.has(row[0]) && JSON.stringify(unique.get(row[0])) !== JSON.stringify(row)) throw new Error('Conflicting chat archive IDs');
        unique.set(row[0], row);
      }
      if (unique.size !== Number(catalog.message_count) || xorHashes([...unique.values()].map((row) => row[8])) !== catalog.digest) throw new Error('Some archived chats are missing or have changed. Restore the Google Sheets archive before exporting.');
    }
    archived.forEach(add);
  }
  for (const turn of live) if (turn.status === 'complete') rowsFor(turn).forEach(add);
  const rows = [...messages.values()].sort((a, b) => a[4].localeCompare(b[4]) || a[7].localeCompare(b[7]) || (a[5] === b[5] ? 0 : a[5] === 'user' ? -1 : 1));
  return { name: 'Chat History', rows: [headers, ...rows], widths: [40, 38, 30, 22, 28, 15, 100, 40, 65], headerRows: [0], notices: ['Chat history is scoped to the exporting account, or all users when an administrator selects all users. Times are UTC; date filters use India time. Historical previews cannot be confirmed from saved chats.'] };
}
