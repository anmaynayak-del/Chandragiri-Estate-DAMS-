import type { User } from '../types';
export const canAddWorkers = (user: User | null) => Boolean(user && (user.role === 'admin' || user.permissions?.add_workers === true));
export const canAddFarms = (user: User | null) => Boolean(user && (user.role === 'admin' || user.permissions?.add_farms === true));
export const canViewPayments = (user: User | null) => Boolean(user && (user.role === 'admin' || !Array.isArray(user.permissions?.farm_ids)));
