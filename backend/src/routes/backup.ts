import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { sheetsSettings, saveSheetsSettings, runBackup } from '../services/sheetsService';
import { logAuditEvent } from '../services/auditService';
import { normalizeDate } from '../services/dates';

export const backupRouter = Router();
backupRouter.use(requireAuth, requireAdmin);
backupRouter.get('/', async (_req, res, next) => { try { res.json(await sheetsSettings()); } catch (error) { next(error); } });
backupRouter.put('/', async (req, res) => {
  try {
    if (typeof req.body.url !== 'string') { res.status(400).json({ error: 'A Google Sheets URL is required' }); return; }
    const result = await saveSheetsSettings(req.body.url, { action_type: 'BACKUP_SETTINGS', action_description: 'Admin updated the Google Sheets destination', username: req.user!.username, user_id: req.user!.id, req });
    res.json(result);
  } catch (error) { res.status(400).json({ error: (error as Error).message }); }
});
backupRouter.post('/sync', async (req, res) => {
  try {
    const { start, end, farms, audit } = req.body || {};
    if (farms !== undefined && (!Array.isArray(farms) || farms.some((id: unknown) => typeof id !== 'string'))) { res.status(400).json({ error: 'Invalid farm selection' }); return; }
    const normStart = typeof start === 'string' && start ? (normalizeDate(start) ?? start) : undefined;
    const normEnd = typeof end === 'string' && end ? (normalizeDate(end) ?? end) : undefined;
    await logAuditEvent({ action_type: 'BACKUP_REQUEST', action_description: 'Admin requested a Google Sheets backup', username: req.user!.username, user_id: req.user!.id, req });
    res.json(await runBackup({ filter: { start: normStart, end: normEnd, farms, audit: !!audit } }));
  } catch (error) { res.status(503).json({ error: (error as Error).message }); }
});
