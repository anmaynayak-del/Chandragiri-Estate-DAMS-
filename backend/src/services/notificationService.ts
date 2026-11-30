import { createHash } from 'node:crypto';
import type { User } from '@prisma/client';
import type { AuthenticatedUser } from '../middleware/auth';
import { db } from '../db/estate';
import { assignedFarmIds, canReadFarm, hasEstateFinancialAccess } from './farmAccess';
import { notifyDevices } from './pushService';
import { indiaToday } from './wages';

export type NotificationEvent = {
  id: string; scope: 'farm' | 'financial' | 'admin'; farm_id: string | null;
  title: string; message: string; url: string; created_at: number; completed: boolean;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const mailboxPrefix = (userId: string) => `${Buffer.from(userId).toString('base64url')}:`;
const scopeKey = (userId: string, scope: string, farmId: string | null) => `${mailboxPrefix(userId)}${scope}:${farmId || ''}`;

function account(user: User): AuthenticatedUser {
  let permissions: unknown = {};
  try { permissions = JSON.parse(user.permissions || '{}'); } catch { permissions = { farm_ids: [] }; }
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) permissions = { farm_ids: [] };
  return { ...user, permissions };
}
export function canSeeNotification(user: AuthenticatedUser, notification: Record<string, unknown>) {
  if (notification.scope === 'admin') return user.role === 'admin';
  if (notification.scope === 'financial') return hasEstateFinancialAccess(user);
  return notification.scope === 'farm' && typeof notification.farm_id === 'string' && canReadFarm(user, notification.farm_id);
}

export function eventForAudit(action: string, description: string, details: any, id: string, createdAt: number): NotificationEvent | null {
  const base = { id, message: description.slice(0, 600), created_at: createdAt, completed: false, farm_id: null };
  if (/^(ATTENDANCE_|AI_ATTENDANCE_)/.test(action)) {
    const farmId = typeof details?.farm_id === 'string' ? details.farm_id : null;
    return { ...base, scope: farmId ? 'farm' : 'admin', farm_id: farmId, title: 'Attendance updated', url: '/attendance/' };
  }
  if (/^(PAYMENT_|PAYMENTS_)/.test(action)) return { ...base, scope: 'financial', title: 'Payment records updated', url: '/payments/' };
  if (action.startsWith('WORKER_')) return { ...base, scope: 'financial', title: 'Worker details updated', url: '/workers/' };
  if (action.startsWith('FARM_') && typeof details?.id === 'string') return { ...base, scope: 'farm', farm_id: details.id, title: 'Farm details updated', url: '/farms/' };
  return null;
}

export async function deliverNotificationEvent(id: string) {
  const stored = await db.notificationEvent.findUnique({ where: { id } });
  if (!stored || stored.completed) return;
  const event = stored as unknown as NotificationEvent;
  const users = (await db.user.findMany()).filter(user =>
    !(user.account_type === 'time_bound' && user.expires_at && user.expires_at <= Date.now()) &&
    Number(user.created_at || 0) <= event.created_at && canSeeNotification(account(user), event));
  const newlyDelivered = new Set<string>();
  for (let start = 0; start < users.length; start += 50) {
    const group = users.slice(start, start + 50);
    const delivered = await db.transaction(async tx => {
      const ids = group.map(user => hash(JSON.stringify([event.id, user.id])));
      const existing = await tx.notification.findByIds(ids);
      const created: string[] = [];
      for (const [index, user] of group.entries()) {
        const messageId = ids[index];
        if (existing.has(messageId)) continue;
        await tx.notification.create({ data: {
          id: messageId, event_id: event.id, user_id: user.id,
          scope: event.scope, farm_id: event.farm_id, title: event.title, message: event.message, url: event.url,
          created_at: event.created_at, read_at: null,
          sort_key: `${mailboxPrefix(user.id)}${String(event.created_at).padStart(16, '0')}:${messageId}`,
          unread_owner: user.id, unread_scope: scopeKey(user.id, event.scope, event.farm_id),
        } });
        created.push(user.id);
      }
      return created;
    });
    delivered.forEach(userId => newlyDelivered.add(userId));
  }
  await db.notificationEvent.update({ where: { id }, data: { completed: true } });
  if (newlyDelivered.size) await notifyDevices(undefined, newlyDelivered);
}

export async function processPendingNotifications() {
  const pending = await db.notificationEvent.findMany({ where: { completed: false }, take: 25 });
  for (const event of pending) {
    try { await deliverNotificationEvent(event.id); }
    catch (error) { console.warn('Notification inbox delivery will retry', error); }
  }
}

export async function publishSystemNotification(id: string, title: string, message: string) {
  const eventId = hash(`system:${id}`);
  await db.transaction(async tx => {
    if (!await tx.notificationEvent.findUnique({ where: { id: eventId } })) {
      await tx.notificationEvent.create({ data: { id: eventId, scope: 'admin', farm_id: null, title, message, url: '/dashboard/', created_at: Date.now(), completed: false } });
    }
  });
  await deliverNotificationEvent(eventId);
}

export async function monthlyExportReminder() {
  const today = indiaToday();
  if (today.endsWith('-01')) await publishSystemNotification(`monthly-export:${today.slice(0, 7)}`, 'Monthly estate export reminder', 'Download and keep your monthly estate Excel export.');
}

async function unreadCount(user: AuthenticatedUser) {
  if (user.role === 'admin') return db.notification.countBy('unread_owner', user.id);
  const farms = assignedFarmIds(user) ?? (await db.farm.findMany()).map(farm => farm.id);
  const scopes = [...new Set(farms)].map(id => scopeKey(user.id, 'farm', id));
  if (hasEstateFinancialAccess(user)) scopes.push(scopeKey(user.id, 'financial', null));
  const counts = await Promise.all(scopes.map(scope => db.notification.countBy('unread_scope', scope)));
  return counts.reduce((sum, count) => sum + count, 0);
}

export class NotificationAccessError extends Error {}
export async function notificationInbox(user: AuthenticatedUser, before?: string) {
  const prefix = mailboxPrefix(user.id);
  if (before && (!before.startsWith(prefix) || before.length > 256)) throw new NotificationAccessError('Invalid notification page');
  const [rows, unread] = await Promise.all([
    db.notification.findMany({ where: { sort_key: { gte: prefix, lt: before || `${prefix}\uf8ff` } }, orderBy: { sort_key: 'desc' }, take: 51 }),
    unreadCount(user),
  ]);
  const page = rows.slice(0, 50);
  return {
    notifications: page.filter(row => canSeeNotification(user, row)).map(row => ({ id: row.id, title: row.title, message: row.message, url: row.url, created_at: row.created_at, read_at: row.read_at })),
    unread, next_cursor: rows.length > 50 ? String(page.at(-1)!.sort_key) : null,
  };
}

export async function markNotificationsRead(userId: string, ids: string[]) {
  await db.transaction(async tx => {
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    const rows = await tx.notification.findByIds(ids);
    if (rows.size !== ids.length || [...rows.values()].some(row => row.user_id !== userId || !canSeeNotification(account(user), row))) throw new NotificationAccessError('These notifications are not available for your account');
    const unread = [...rows.values()].filter(row => !row.read_at);
    if (unread.length) await tx.notification.patch(unread, { read_at: Date.now(), unread_owner: '', unread_scope: '' });
  });
}
