import { db } from '../db/estate';
import { Request } from 'express';
import { eventForAudit, deliverNotificationEvent } from './notificationService';

let backgroundTask: ((task: Promise<unknown>) => void) | undefined;
export function configureBackgroundTasks(run: (task: Promise<unknown>) => void) { backgroundTask = run; }

export interface AuditLogParams {
  action_type: string;
  action_description: string;
  username: string;
  user_id?: string | null;
  details?: any;
  req?: Request;
}

export async function writeAuditEvent(tx: typeof db, {
  action_type,
  action_description,
  username,
  user_id = null,
  details = null,
  req,
}: AuditLogParams) {
  const ip_address = req
    ? (req.headers['cf-connecting-ip'] as string) || req.socket?.remoteAddress || '127.0.0.1'
    : '127.0.0.1';
  const user_agent = req ? (req.headers['user-agent'] as string) || 'Internal' : 'Internal';
  const saved = await tx.auditLog.create({ data: {
    action_type, action_description, username, user_id,
    details: details ? (typeof details === 'string' ? details : JSON.stringify(details)) : null,
    ip_address, user_agent, created_at: Date.now(),
  } });
  const event = eventForAudit(action_type, action_description, details, saved.id, saved.created_at);
  if (event) await tx.notificationEvent.create({ data: event });
  return event;
}

export async function dispatchAuditNotification(id: string) {
  const task = deliverNotificationEvent(id).catch((error) => console.warn('Notification inbox delivery will retry', error));
  if (backgroundTask) backgroundTask(task); else await task;
}

export async function logAuditEvent(params: AuditLogParams): Promise<void> {
  const event = await db.transaction(tx => writeAuditEvent(tx, params));
  if (event) await dispatchAuditNotification(event.id);
}

/** Commit the estate change, audit entry and notification outbox together. */
export async function auditedMutation<T>(
  mutate: (tx: typeof db) => Promise<T>,
  describe: (result: NonNullable<T>) => AuditLogParams | null,
): Promise<T> {
  const committed = await db.transaction(async (tx) => {
    const result = await mutate(tx);
    const params = result == null ? null : describe(result as NonNullable<T>);
    const event = params ? await writeAuditEvent(tx, params) : null;
    return { result, event };
  });
  if (committed.event) await dispatchAuditNotification(committed.event.id);
  return committed.result;
}
