import '../src/config/local';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { db } from '../src/db/estate';

async function main() {
  const source = resolve(process.env.SQLITE_SOURCE_PATH || 'prisma/dev.db');
  await access(source);
  const apply = process.argv.includes('--apply');
  const sqlite = new PrismaClient({ datasourceUrl: 'file:' + source.replace(/\\/g, '/') });
  try {
    const [users, farms, workers, attendance, payments, logs] = await sqlite.$transaction([
      sqlite.user.findMany(), sqlite.farm.findMany(), sqlite.worker.findMany(),
      sqlite.attendanceRecord.findMany(), sqlite.payment.findMany(), sqlite.auditLog.findMany(),
    ]);
    const counts = {
      users: users.length, farms: farms.length, workers: workers.length,
      attendance: attendance.length, payments: payments.length, auditLogs: logs.length,
    };
    console.log(apply ? `Importing into Firestore project ${process.env.FIRESTORE_PROJECT_ID || '(unset)'}` : 'SQLite dry run', counts);
    if (!apply) return;
    await db.checkConnection();
    await copy(users, (batch) => db.transaction((tx) => tx.user.importRows(batch)));
    await copy(farms, (batch) => db.transaction((tx) => tx.farm.importRows(batch)));
    await copy(workers, (batch) => db.transaction((tx) => tx.worker.importRows(batch)));
    await copy(attendance, (batch) => db.transaction((tx) => tx.attendanceRecord.importRows(batch)));
    await copy(payments, (batch) => db.transaction((tx) => tx.payment.importRows(batch)));
    await copy(logs, (batch) => db.transaction((tx) => tx.auditLog.importRows(batch)));
    console.log('Firestore import complete.');
  } finally {
    await sqlite.$disconnect();
  }
}

async function copy<T>(rows: T[], write: (batch: T[]) => Promise<void>) {
  for (let offset = 0; offset < rows.length; offset += 100) {
    await write(rows.slice(offset, offset + 100));
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Import failed');
  process.exitCode = 1;
});
