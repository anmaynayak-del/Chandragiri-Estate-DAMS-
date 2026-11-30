import { AuthenticatedUser } from '../middleware/auth';
import type { Request, Response, NextFunction } from 'express';

export function assignedFarmIds(user: AuthenticatedUser): string[] | undefined {
  return user.role !== 'admin' && Array.isArray(user.permissions?.farm_ids) ? user.permissions.farm_ids : undefined;
}
export function canReadFarm(user: AuthenticatedUser, farmId: string) {
  const ids = assignedFarmIds(user); return ids === undefined || ids.includes(farmId);
}
export function hasEstateFinancialAccess(user: AuthenticatedUser) { return assignedFarmIds(user) === undefined; }
export function requireEstateFinancialAccess(req: Request, res: Response, next: NextFunction) {
  if (!hasEstateFinancialAccess(req.user!)) { res.status(403).json({ error: 'Payments cover the whole estate. Your account has access only to assigned farms.' }); return; }
  next();
}
export function staffWorker<T extends { loan_amount: number; paid_amount: number }>(worker: T, _user: AuthenticatedUser): T {
  // Worker details and balances are editable by all authenticated staff.
  // Farm assignments continue to restrict attendance and report reads separately.
  return worker;
}

export function canUseFarm(user: AuthenticatedUser, farmId: string): boolean {
  if (user.role === 'admin') return true;
  const permissions = user.permissions || {};
  if (permissions.record_attendance === false) return false;
  // Existing accounts retain access until an administrator assigns farms.
  return !Array.isArray(permissions.farm_ids) || permissions.farm_ids.includes(farmId);
}
