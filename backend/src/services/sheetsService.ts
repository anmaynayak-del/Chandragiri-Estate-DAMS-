import { db } from '../db/estate';
import { googleRequest } from './googleSheets';
import { archiveChatHistory } from './chatHistory';
import { runtimeValue } from '../config/runtime';
import { estateReport, ReportFilter, ReportSheet, ReportCell } from './reportService';
import { publishSystemNotification } from './notificationService';
import { auditedMutation, type AuditLogParams } from './auditService';

type BackupOptions = { auditOnly?: boolean; filter?: ReportFilter };
let coordinator: ((options: BackupOptions) => Promise<unknown>) | undefined;
export function configureBackupCoordinator(run: (options: BackupOptions) => Promise<unknown>) { coordinator = run; }
export function runBackup(options: BackupOptions = {}) { return coordinator ? coordinator(options) : syncGoogleSheets(options); }

export async function sheetsSettings(store = db) {
  const settings = await store.setting.findUnique({ where: { id: 'google-sheets' } });
  const spreadsheetId = String(settings?.spreadsheet_id || runtimeValue('GOOGLE_SHEETS_ID') || '');
  let serviceAccountEmail = '';
  try { serviceAccountEmail = JSON.parse(runtimeValue('FIRESTORE_SERVICE_ACCOUNT') || '{}').client_email || ''; } catch {}
  return { spreadsheetId, url: spreadsheetId ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` : '', serviceAccountEmail,
    lastSuccess: settings?.last_success || null, lastError: settings?.last_error || null, lastAuditSync: settings?.last_audit_sync || null,
    schedule: 'Daily at 12:05 AM India time; audit and chat archives retry every five minutes' };
}

export async function saveSheetsSettings(url: string, audit?: AuditLogParams) {
  const match = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,100})(?:[/?#].*)?$/.exec(url.trim());
  if (!match) throw new Error('Paste a Google Sheets spreadsheet URL, not an Apps Script webhook');
  const id = match[1];
  // Validate edit access before replacing the currently configured destination.
  await googleRequest(id, '', 'GET');
  await googleRequest(id, ':batchUpdate', 'POST', { requests: [] });
  const persist = async (tx: typeof db) => {
    const current = await sheetsSettings(tx);
    await updateSettings({ spreadsheet_id: id, last_error: null, ...(current.spreadsheetId === id ? {} : { last_audit_cursor: 0, last_change_cursor: 0, last_audit_sync: null, last_success: null }) }, tx);
    return { url: `https://docs.google.com/spreadsheets/d/${id}/edit` };
  };
  if (audit) await auditedMutation(persist, result => ({ ...audit, details: { url: result.url } }));
  else await db.transaction(persist);
  return sheetsSettings();
}

async function updateSettings(data: Record<string, string | number | null>, store = db) {
  await store.transaction(async (tx) => {
    const current = await tx.setting.findUnique({ where: { id: 'google-sheets' } });
    if (current) await tx.setting.patch([current], data);
    else await tx.setting.create({ data: { id: 'google-sheets', ...data } });
  });
}

function cellData(cell: ReportCell) {
  if (cell === null) return {};
  if (typeof cell === 'object') return { userEnteredValue: { formulaValue: `=${cell.formula}` } };
  return { userEnteredValue: typeof cell === 'number' ? { numberValue: cell } : { stringValue: cell } };
}

async function writeSheets(id: string, sheets: ReportSheet[]) {
  const current = await googleRequest(id, '?fields=sheets.properties', 'GET');
  const properties = new Map<string, any>((current.sheets || []).map((sheet: any) => [sheet.properties.title, sheet.properties]));
  const requests: any[] = [];
  let nextId = Math.max(0, ...[...properties.values()].map((item) => item.sheetId)) + 1;
  for (const sheet of sheets) {
    let property = properties.get(sheet.name);
    const rowCount = Math.max(sheet.rows.length, 100), columnCount = Math.max(1, ...sheet.rows.map((row) => row.length));
    if (!property) {
      property = { sheetId: nextId++, title: sheet.name, gridProperties: { rowCount, columnCount } };
      requests.push({ addSheet: { properties: property } }); properties.set(sheet.name, property);
    } else requests.push({ updateSheetProperties: { properties: { sheetId: property.sheetId, gridProperties: { rowCount: Math.max(rowCount, property.gridProperties.rowCount), columnCount: Math.max(columnCount, property.gridProperties.columnCount) } }, fields: 'gridProperties.rowCount,gridProperties.columnCount' } });
    const sheetId = property.sheetId;
    requests.push({ unmergeCells: { range: { sheetId } } });
    requests.push({ updateCells: { range: { sheetId }, fields: 'userEnteredValue,userEnteredFormat' } });
    requests.push({ updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: sheet.rows.map((row) => ({ values: row.map(cellData) })), fields: 'userEnteredValue' } });
    requests.push({ repeatCell: { range: { sheetId }, cell: { userEnteredFormat: { textFormat: { fontFamily: 'Calibri', fontSize: 11 }, verticalAlignment: 'MIDDLE', numberFormat: { type: 'NUMBER', pattern: '0.##' } } }, fields: 'userEnteredFormat' } });
    for (const row of sheet.headerRows || [0]) requests.push({ repeatCell: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1 }, cell: { userEnteredFormat: { backgroundColor: { red: 0.88, green: 0.91, blue: 0.82 }, textFormat: { bold: true }, wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.backgroundColor,userEnteredFormat.textFormat.bold,userEnteredFormat.wrapStrategy' } });
    for (const column of sheet.sundayColumns || []) requests.push({ repeatCell: { range: { sheetId, startColumnIndex: column, endColumnIndex: column + 1 }, cell: { userEnteredFormat: { backgroundColor: { red: 1, green: 0.9, blue: 0.9 } } }, fields: 'userEnteredFormat.backgroundColor' } });
    for (const [r1, c1, r2, c2] of sheet.merges || []) requests.push({ mergeCells: { range: { sheetId, startRowIndex: r1, endRowIndex: r2 + 1, startColumnIndex: c1, endColumnIndex: c2 + 1 }, mergeType: 'MERGE_ALL' } });
    for (const [index, width] of (sheet.widths || []).entries()) requests.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: index, endIndex: index + 1 }, properties: { pixelSize: Math.min(600, width * 8) }, fields: 'pixelSize' } });
  }
  // Keep formula references and updates atomic within each report.
  await googleRequest(id, ':batchUpdate', 'POST', { requests });
}

async function archiveAudits(id: string) {
  const settings = await db.setting.findUnique({ where: { id: 'google-sheets' } });
  const cursor = Number(settings?.last_audit_cursor || 0);
  // Overlap the cursor by a minute for equal timestamps and commits in flight.
  // Deduplication by audit ID makes retries safe without rereading all history.
  const logs = await db.auditLog.findMany({ ...(cursor ? { where: { created_at: { gte: Math.max(0, cursor - 60_000) } } } : {}), orderBy: { created_at: 'asc' } });
  if (!logs.length) { await updateSettings({ last_audit_sync: Date.now() }); return 0; }
  let metadata = await googleRequest(id, '?fields=sheets.properties', 'GET');
  if (!metadata.sheets?.some((sheet: any) => sheet.properties.title === 'Audit Archive')) {
    await writeSheets(id, [{ name: 'Audit Archive', rows: [['ID', 'Timestamp', 'User', 'Action', 'Description', 'Details']], widths: [36, 25, 20, 25, 60, 80], headerRows: [0] }]);
  }
  const archived = await googleRequest(id, `/values/${encodeURIComponent("'Audit Archive'!A:A")}`, 'GET');
  const ids = new Set((archived.values || []).map((row: string[]) => row[0]));
  const missing = logs.filter((log) => !ids.has(log.id));
  for (let start = 0; start < missing.length; start += 500) {
    await googleRequest(id, `/values/${encodeURIComponent("'Audit Archive'!A:F")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, 'POST', {
      values: missing.slice(start, start + 500).map((log) => [log.id, new Date(log.created_at).toISOString(), log.username, log.action_type, log.action_description, log.details || '']),
    });
  }
  await updateSettings({ last_audit_sync: Date.now(), last_audit_cursor: Math.max(cursor, ...logs.map((log) => Number(log.created_at))) });
  return missing.length;
}

async function archiveWorkerChanges(id: string) {
  const settings = await db.setting.findUnique({ where: { id: 'google-sheets' } });
  const cursor = Number(settings?.last_change_cursor || 0);
  const changes = await db.workerChange.findMany({ ...(cursor ? { where: { created_at: { gte: Math.max(0, cursor - 60_000) } } } : {}), orderBy: { created_at: 'asc' } });
  if (cursor && !changes.length) return 0;
  const metadata = await googleRequest(id, '?fields=sheets.properties', 'GET');
  if (!metadata.sheets?.some((sheet: any) => sheet.properties.title === 'Worker Changes')) {
    await writeSheets(id, [{ name: 'Worker Changes', rows: [['ID', 'Recorded At (India)', 'Effective / Work Date', 'Worker', 'Change', 'Description', 'Changed By', 'Previous', 'New']], widths: [38, 26, 20, 24, 20, 100, 22, 80, 80], headerRows: [0] }]);
  }
  const archived = await googleRequest(id, `/values/${encodeURIComponent("'Worker Changes'!A:A")}`, 'GET');
  const ids = new Set((archived.values || []).map((row: string[]) => row[0]));
  const missing = changes.filter((change) => !ids.has(change.id));
  const indiaTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' });
  for (let start = 0; start < missing.length; start += 500) {
    await googleRequest(id, `/values/${encodeURIComponent("'Worker Changes'!A:I")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, 'POST', {
      values: missing.slice(start, start + 500).map((change) => [change.id, indiaTime.format(new Date(Number(change.created_at))), change.effective_from, change.worker_name, change.kind, change.description, change.username, change.before || '', change.after || '']),
    });
  }
  await updateSettings({ last_change_cursor: Math.max(cursor, ...changes.map((change) => Number(change.created_at)), cursor || Date.now()) });
  return missing.length;
}

export async function syncGoogleSheets({ auditOnly = false, filter }: BackupOptions = {}) {
  const { spreadsheetId } = await sheetsSettings();
  if (!spreadsheetId) throw new Error('Configure a Google Sheets destination first');
  try {
    const archived = await archiveAudits(spreadsheetId);
    const workerChangesArchived = await archiveWorkerChanges(spreadsheetId);
    const chatsArchived = await archiveChatHistory(spreadsheetId);
    if (!auditOnly) {
      const report = await estateReport(filter || {});
      const [farms, workers, attendance, payments, paymentRequests, notifications, notificationEvents] = await Promise.all([db.farm.findMany(), db.worker.findMany(), db.attendanceRecord.findMany(), db.payment.findMany(), db.paymentRequest.findMany(), db.notification.findMany(), db.notificationEvent.findMany()]);
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      // Daily immutable data snapshots include every record, regardless of report filters.
      const snapshot: ReportSheet = { name: `Backup ${date}`, rows: [['Collection', 'ID', 'Record JSON', 'Backup Time'], ...Object.entries({ farms, workers, attendance, payments, paymentRequests, notifications, notificationEvents }).flatMap(([collection, records]) => records.map((record) => [collection, record.id, JSON.stringify(record), new Date().toISOString()]))], widths: [18, 38, 100, 26], headerRows: [0] };
      const meta = await googleRequest(spreadsheetId, '?fields=sheets.properties', 'GET');
      const alreadyBackedUp = meta.sheets?.some((sheet: any) => sheet.properties.title === snapshot.name);
      await writeSheets(spreadsheetId, [...report.sheets, ...(alreadyBackedUp ? [] : [snapshot])]);
      await updateSettings({ last_success: Date.now(), last_error: null });
    } else await updateSettings({ last_error: null });
    return { success: true, archived, workerChangesArchived, chatsArchived, url: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` };
  } catch (error) {
    await updateSettings({ last_error: (error as Error).message.slice(0, 2000) }).catch(() => {});
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    await publishSystemNotification(`backup-failure:${date}`, 'Estate backup needs attention', 'A Google Sheets synchronization failed. Check the backup status on your dashboard.').catch(() => {});
    throw error;
  }
}
