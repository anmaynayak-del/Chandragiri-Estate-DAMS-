import { db } from '../db/estate';

// Assigned-farm reads use Firestore's farm index instead of scanning the estate.
export async function readAttendance(farmIds?: string[]) {
  if (farmIds === undefined) return db.attendanceRecord.findMany();
  const groups = await Promise.all([...new Set(farmIds)].map((farm_id) => db.attendanceRecord.findMany({ where: { farm_id } })));
  return groups.flat();
}
