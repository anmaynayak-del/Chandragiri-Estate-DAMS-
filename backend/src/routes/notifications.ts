import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { db } from '../db/estate';
import { pushConfig, validPushEndpoint, subscriptionId, notifyDevices } from '../services/pushService';
import { notificationInbox, markNotificationsRead, NotificationAccessError } from '../services/notificationService';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);
notificationsRouter.get('/', async (req, res, next) => {
  try {
    if (req.query.before !== undefined && typeof req.query.before !== 'string') { res.status(400).json({ error: 'Invalid notification page' }); return; }
    res.json(await notificationInbox(req.user!, req.query.before as string | undefined));
  } catch (error) { if (error instanceof NotificationAccessError) res.status(400).json({ error: error.message }); else next(error); }
});
notificationsRouter.post('/read', async (req, res, next) => {
  try {
    const ids = req.body.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id))) { res.status(400).json({ error: 'Choose up to 100 notifications to mark as read' }); return; }
    await markNotificationsRead(req.user!.id, ids);
    res.json({ success: true });
  } catch (error) { if (error instanceof NotificationAccessError) res.status(403).json({ error: error.message }); else next(error); }
});
notificationsRouter.get('/key', async (_req, res, next) => {
  try { res.json({ publicKey: (await pushConfig()).publicKey }); } catch (error) { next(error); }
});
notificationsRouter.post('/subscribe', async (req, res, next) => {
  try {
    const { endpoint } = req.body;
    if (!validPushEndpoint(endpoint)) { res.status(400).json({ error: 'Unsupported push subscription' }); return; }
    const id = subscriptionId(endpoint);
    await db.transaction(async (tx) => {
      const existing = await tx.pushSubscription.findUnique({ where: { id } });
      const data = { user_id: req.user!.id, revision: req.user!.updated_at, release: req.user!.session_release!, expires_at: req.user!.session_expires_at!, endpoint, created_at: Date.now() };
      if (existing) await tx.pushSubscription.patch([existing], data);
      else await tx.pushSubscription.create({ data: { id, ...data } });
    });
    res.json({ success: true });
  } catch (error) { next(error); }
});
notificationsRouter.post('/test', async (req, res, next) => {
  try {
    const result = await notifyDevices(req.user!.id);
    if (!result.sent) { res.status(503).json({ error: 'Notification delivery could not be confirmed. Please enable notifications again.' }); return; }
    res.json({ success: true, ...result });
  } catch (error) { next(error); }
});
