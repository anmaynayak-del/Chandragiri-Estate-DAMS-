import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import { installFirestoreDouble } from './firestore-double.ts';
import { db } from '../src/db/estate.ts';
import { estateReport } from '../src/services/reportService.ts';
import { saveSheetsSettings, syncGoogleSheets } from '../src/services/sheetsService.ts';
import { reportBytes } from '../../frontend/src/lib/estateExport.ts';
import { attendanceVersion } from '../src/db/estate.ts';
import { prepareAttendanceSelection, continueAttendance } from '../src/services/attendanceChat.ts';
const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const XLSX = require('@e965/xlsx');
process.env.FIRESTORE_PROJECT_ID = 'demo-export-check'; process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.JWT_SECRET = 'isolated-ai-export-check-secret-not-for-production';
const restore = installFirestoreDouble();
const realFetch = globalThis.fetch;
let failSettingsAudit = false;
const properties = new Map(); const rows = new Map(); let appended = 0, snapshots = 0, changeAppended = 0;
globalThis.fetch = async (input, opts = {}) => {
  const url = new URL(String(input));
  if (url.hostname === 'oauth2.googleapis.com') return Response.json({access_token:'test-token',expires_in:3600});
  if (url.hostname !== 'sheets.googleapis.com') {
    const body = JSON.parse(String(opts.body || '{}'));
    if (failSettingsAudit && url.pathname.endsWith(':commit') && body.writes?.some((write: any) => write.update?.fields?.action_type?.stringValue === 'BACKUP_SETTINGS')) return Response.json({ error: { status: 'FAILED_PRECONDITION', message: 'Simulated backup settings audit failure' } }, { status: 400 });
    return realFetch(input, opts);
  }
  const body = opts.body ? JSON.parse(String(opts.body)) : {};
  if (url.pathname.endsWith(':batchUpdate')) {
    for(const op of body.requests || []) {
      if(op.addSheet) {const p=op.addSheet.properties; properties.set(p.title,p); if(p.title.startsWith('Backup '))snapshots++;}
      if(op.updateCells?.start) {
        const title = [...properties].find(([,v])=>v.sheetId===op.updateCells.start.sheetId)[0];
        rows.set(title,op.updateCells.rows.map(row=>row.values.map(cell=>cell.userEnteredValue || {})));
      }
    }
    return Response.json({replies:[]});
  }
  if(url.pathname.includes('/values/')) {
    const title = decodeURIComponent(url.pathname).includes("'Worker Changes'!") ? 'Worker Changes' : 'Audit Archive';
    if(url.pathname.endsWith(':append')) { if(title === 'Audit Archive') appended += body.values.length; else changeAppended += body.values.length; const prev=rows.get(title)||[];rows.set(title,[...prev,...body.values.map(row=>row.map(value=>({stringValue:value})))]);return Response.json({updates:{updatedRows:body.values.length}}); }
    return Response.json({values:(rows.get(title)||[]).map(row=>[row[0].stringValue])});
  }
  return Response.json({sheets:[...properties.values()].map(p=>({properties:p}))});
};
try {
  const now = Date.now();
  await db.paymentRequest.create({ data: { id: 'saved-payment-attempt', fingerprint: 'test-fingerprint', payment_id: 'saved-payment', created_at: now } });
  await db.farm.create({data:{id:'farm',name:'General',created_at:now,updated_at:now}});
  await db.worker.create({data:{id:'worker',name:'=HYPERLINK("https://example.com")',daily_wage:500,overtime_charge:80,created_at:now,updated_at:now}});
  await db.saveAttendance('2026-11-16','farm',[['worker','0.5']],'test');
  await db.saveAttendance('2026-11-17','farm',[['worker','OT']],'test');
  for(let n=0;n<105;n++) await db.auditLog.create({data:{username:'test',action_type:'TEST',action_description:'Audit '+n,created_at:now+n}});
  const report = await estateReport({start:'2026-11-16',end:'2026-11-17',farms:['farm'],audit:true});
  const file=path.join(os.tmpdir(), 'chandragiri-export-check-' + process.pid + '.xlsx');fs.writeFileSync(file,reportBytes(report));
  const book=XLSX.readFile(file,{cellStyles:true});
  assert.deepEqual(book.SheetNames,['ATT-26','MW-26','Payments','Audit Logs']);
  const att=book.Sheets['ATT-26'];const wage=book.Sheets['MW-26'];
  assert.equal(att.A4.t,'s');assert.equal(att.A4.f,undefined);
  assert.equal(att.AM4.v,1.5);assert.match(att.AM4.f,/COUNTIF/);
  assert.equal(wage.H2.v,830);assert.match(wage.G2.f,/COUNTIF/);assert.equal(wage.H3.v,830);
  assert.equal(book.Sheets['Audit Logs']['!ref'],'A1:F1'); // Current-day audits are outside the requested date window.
  await db.payment.create({data:{worker_id:'worker',amount:100,type:'wage',date:'2026-01-05',recorded_by:'test',created_at:now,updated_at:now}});
  await db.payment.create({data:{worker_id:'worker',amount:200,type:'wage',date:'2026-12-05',recorded_by:'test',created_at:now,updated_at:now}});
  const allData = await estateReport();
  assert.equal(allData.start, '2026-01-05');
  assert.ok(allData.end >= '2026-12-05');
  assert.equal(allData.sheets.find(sheet => sheet.name === 'Payments')!.rows.length, 3);
  assert.equal(allData.sheets.find(sheet => sheet.name === 'Payments')!.rows[1][0], '05-01-2026');
  const bounded = await estateReport({start:'2026-11-16',end:'2026-11-17'});
  assert.equal(bounded.sheets.find(sheet => sheet.name === 'Payments')!.rows.length, 1);
  const olderAudit = Date.parse('2025-12-31T23:00:00+05:30');
  await db.auditLog.create({data:{username:'test',action_type:'TEST',action_description:'Earlier archive history',created_at:olderAudit}});
  assert.equal((await estateReport({audit:true})).start, '2025-12-31');
  assert.equal((await estateReport()).start, '2026-01-05');
  await db.worker.update({ where: { id: 'worker' }, data: { daily_wage: 600, wage_history: JSON.stringify([
    { employment_type: 'daily', role: 'Field Worker', daily_wage: 500, hourly_rate: 0, overtime_charge: 80, effective_from: '0001-01-01' },
    { employment_type: 'daily', role: 'Field Worker', daily_wage: 600, hourly_rate: 0, overtime_charge: 80, effective_from: '2026-11-17' },
  ]) } });
  await db.workerChange.create({ data: { id: 'wage-change', worker_id: 'worker', worker_name: 'Export worker', kind: 'WAGE_CHANGE', effective_from: '2026-11-17', created_at: now, username: 'test', description: 'Export worker: INR 500 to INR 600, effective 17-11-2026' } });
  const changedReport = await estateReport({ start: '2026-11-16', end: '2026-11-17' });
  const changedBytes = reportBytes(changedReport);
  const changedBook = XLSX.read(changedBytes, { type: 'array', cellStyles: true });
  assert.match(changedBook.Sheets['MW-26'].A1.v, /500.*600.*17-11-2026/);
  assert.equal(changedBook.Sheets['MW-26'].H3.v, 930);
  assert.equal(changedBook.Sheets['MW-26'].H3.f, 'SUM(E3:E3)+G3');
  assert.equal(changedBook.Sheets['MW-26'].G3.f, 'COUNTIF(\'ATT-26\'!B4:AL4,"OT")*80');
  assert.equal(changedBook.Sheets['MW-26'].H4.f, 'SUM(H3:H3)');
  assert.ok(changedBook.Sheets['MW-26'].E3.f.includes("'ATT-26'!"));
  assert.match(changedBook.Sheets.Payments.A1.v, /500.*600/);
  const archive = XLSX.CFB.read(Buffer.from(changedBytes), { type: 'buffer' });
  const xmlPart = (name: string) => Buffer.from(archive.FileIndex[archive.FullPaths.findIndex((entry: string) => entry.endsWith(name))].content).toString();
  assert.match(xmlPart('xl/styles.xml'), /color rgb="FFCC0000"/);
  assert.match(xmlPart('xl/worksheets/sheet2.xml'), /<c r="A1" s="3"/);
  const privateKey=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString();
  process.env.FIRESTORE_SERVICE_ACCOUNT=JSON.stringify({client_email:'test@example.invalid',private_key:privateKey});
  await saveSheetsSettings('https://docs.google.com/spreadsheets/d/123456789012345678901234567890/edit');
  const beforeSettings = await db.setting.findUniqueOrThrow({ where: { id: 'google-sheets' } });
  failSettingsAudit = true;
  await assert.rejects(saveSheetsSettings('https://docs.google.com/spreadsheets/d/another-destination-1234567890/edit', { action_type: 'BACKUP_SETTINGS', action_description: 'Test destination update', username: 'test' }));
  failSettingsAudit = false;
  assert.deepEqual(await db.setting.findUniqueOrThrow({ where: { id: 'google-sheets' } }), beforeSettings, 'Failed audit must retain the original backup destination');

  const first=await syncGoogleSheets();assert.equal(first.archived,106);assert.equal(appended,106);assert.equal(snapshots,1);
  assert.equal(first.workerChangesArchived, 1); assert.equal(changeAppended, 1);
  const backupRows = [...rows].find(([name]) => name.startsWith('Backup '))![1];
  assert.ok(backupRows.some((row: any[]) => row[0].stringValue === 'paymentRequests' && row[1].stringValue === 'saved-payment-attempt'), 'Daily snapshots must preserve payment retry receipts');
  const second=await syncGoogleSheets();assert.equal(second.archived,0);assert.equal(appended,106);assert.equal(snapshots,1);
  assert.equal(second.workerChangesArchived, 0); assert.equal(changeAppended, 1);
  assert.equal(rows.get('Worker Changes')[1][0].stringValue, 'wage-change');
  assert.equal(rows.get('MW-26')[0][0].stringValue, 'Month'); // Offline notices do not enter Google Sheets.
  assert.equal(rows.get('Payments')[0][0].stringValue, 'Date');
  assert.ok(rows.get('MW-26')[1][7].formulaValue.startsWith('='));
  assert.equal(rows.get('ATT-26')[3][0].stringValue,'=HYPERLINK("https://example.com")');
  await db.worker.create({ data: { id: 'hourly-export', name: 'Hourly export', role: 'JCB', employment_type: 'hourly', hourly_rate: 100, created_at: now, updated_at: now } });
  await db.saveAttendance('2026-11-17', 'farm', [['hourly-export', 'H:2.25']], 'test');
  const mixed = await estateReport({ start: '2026-11-16', end: '2026-11-17', farms: ['farm'] });
  const mixedBook = XLSX.read(reportBytes(mixed), { type: 'array' });
  const mixedRows = XLSX.utils.sheet_to_json(mixedBook.Sheets['MW-26'], { header: 1 });
  const mixedHeader = mixedRows.find((row: any[]) => row[0] === 'Month');
  const mixedTotal = mixedRows.find((row: any[]) => row[1] === 'Total');
  assert.equal(mixedTotal[mixedHeader.indexOf('Total Days')], 1.5);
  assert.equal(mixedTotal[mixedHeader.indexOf('Total Hours')], 2.25);
  assert.equal(mixedTotal[mixedHeader.indexOf('Total Earned')], 1155);
  const hourlyCalendar = XLSX.utils.sheet_to_json(mixedBook.Sheets['ATT-26'], { header: 1 }).find((row: any[]) => row[0] === 'Hourly export (hours)');
  assert.equal(hourlyCalendar[38], 0); assert.equal(hourlyCalendar[39], 2.25);
  await syncGoogleSheets();
  const googleHeader = rows.get('MW-26')[0].map((cell: any) => cell.stringValue);
  assert.ok(googleHeader.includes('Total Days') && googleHeader.includes('Total Hours'));
  await db.user.create({ data: { id: 'export-staff', username: 'export-staff', role: 'user', permissions: JSON.stringify({ farm_ids: ['farm'] }), password_hash: 'unused-test-hash', created_at: now, updated_at: now } });
  const existingAttendance = await db.attendanceRecord.findMany({ where: { date: '2026-11-17', farm_id: 'farm' } });
  const selection = await prepareAttendanceSelection({ date: '2026-11-17', farm_id: 'farm', records: { worker: '1', 'hourly-export': 'H:3' }, expected: Object.fromEntries(existingAttendance.map((record) => [record.worker_id, attendanceVersion(record)])) }, 'export-staff', now);
  assert(selection.pendingToken); assert.equal(selection.attendancePreview!.entries.length, 2);
  await continueAttendance('yes', selection.pendingToken, 'export-staff', now, 'export-staff');
  const aiReport = await estateReport({ start: '2026-11-16', end: '2026-11-17', farms: ['farm'], excludePayments: true });
  const aiWorkbook = XLSX.read(reportBytes(aiReport), { type: 'array' });
  const trailRows = XLSX.utils.sheet_to_json(aiWorkbook.Sheets['Attendance Changes'], { header: 1 });
  assert.equal(trailRows.length, 3);
  assert(trailRows.slice(1).every((row: any[]) => row[5] === 'AI' && row[6] === 'export-staff' && row[8].startsWith('Changes done in AI:')));
  const aiWages = XLSX.utils.sheet_to_json(aiWorkbook.Sheets['MW-26'], { header: 1 });
  assert(aiWages.some((row: any[]) => typeof row[0] === 'string' && row[0].includes('Changes done in AI:')));
  const aiHeader = aiWages.find((row: any[]) => row[0] === 'Month');
  const aiTotal = aiWages.find((row: any[]) => row[1] === 'Total');
  assert.equal(aiTotal[aiHeader.indexOf('Total Earned')], 1150);
  await syncGoogleSheets({ auditOnly: true });
  assert(rows.get('Audit Archive').some((row: any[]) => row[3].stringValue === 'AI_ATTENDANCE_CHANGE' && row[4].stringValue.startsWith('Changes done in AI:')));
  assert.equal(rows.get('Worker Changes').filter((row: any[]) => row[4].stringValue === 'AI_ATTENDANCE_CHANGE').length, 2);
  await syncGoogleSheets();
  assert.equal(rows.get('Attendance Changes').length, 3);
  assert(rows.get('Attendance Changes').slice(1).every((row: any[]) => row[5].stringValue === 'AI' && row[8].stringValue.startsWith('Changes done in AI:')));
  const auditRowsAfterAi = appended, changesAfterAi = changeAppended;
  await syncGoogleSheets({ auditOnly: true });
  assert.equal(appended, auditRowsAfterAi); assert.equal(changeAppended, changesAfterAi, 'AI audit and worker changes must archive once across retries');
  console.log('PASS: workbook structure, formula caches, overtime, totals, text safety, all-data dates include payment/audit history, all 106 audit logs archived once, backup retries and daily snapshot idempotence.');
  console.log('PASS: real AI confirmation provenance in Excel attendance-change rows/monthly notices, recomputed totals, Google Sheets reports/audit archive/worker-change archive and retry deduplication.');
} finally { globalThis.fetch=realFetch;restore(); }
