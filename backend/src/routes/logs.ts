import { Router, Request, Response } from 'express';
import { db } from '../db/estate';
import { requireAuth } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { isDate } from '../services/dates';

export const logsRouter = Router();

logsRouter.use(requireAuth, requireAdmin);

// GET /api/logs
logsRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, action_type, start_date, end_date, limit, offset } = req.query;
    if ((start_date !== undefined && !isDate(start_date)) || (end_date !== undefined && !isDate(end_date)) ||
        (typeof start_date === 'string' && typeof end_date === 'string' && start_date > end_date)) {
      res.status(400).json({ error: 'Choose a valid audit date range' }); return;
    }

    const where: any = {};

    if (username && username !== 'all') {
      where.username = String(username);
    }

    if (action_type && action_type !== 'all') {
      where.action_type = String(action_type);
    }

    if (start_date || end_date) {
      where.created_at = {};
      if (start_date) {
        where.created_at.gte = Date.parse(`${start_date}T00:00:00+05:30`);
      }
      if (end_date) {
        where.created_at.lt = Date.parse(`${end_date}T00:00:00+05:30`) + 86400000;
      }
    }

    const take = limit ? Math.max(1, Math.min(parseInt(String(limit), 10) || 50, 100)) : 100;
    const skip = offset ? Math.max(0, parseInt(String(offset), 10) || 0) : 0;

    const matchingLogs = await db.auditLog.findMany({ where, orderBy: { created_at: 'desc' }, take: Object.keys(where).length ? undefined : skip + take });
    const allLogs = matchingLogs;
    const total = Object.keys(where).length ? matchingLogs.length : await db.auditLog.countAll();
    const logs = matchingLogs.slice(skip, skip + take);

    const formattedLogs = logs.map((l) => {
      let parsedDetails = l.details;
      if (l.details) {
        try {
          parsedDetails = JSON.parse(l.details);
        } catch {}
      }
      return {
        id: l.id,
        user_id: l.user_id,
        username: l.username,
        action_type: l.action_type,
        action_description: l.action_description,
        details: parsedDetails,
        ip_address: l.ip_address,
        user_agent: l.user_agent,
        created_at: l.created_at,
      };
    });

    res.json({
      logs: formattedLogs,
      total,
      filters: {
        actionTypes: [...new Set(allLogs.map((entry) => entry.action_type))].sort(),
        users: [...new Set(allLogs.map((entry) => entry.username))].sort(),
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to fetch audit logs' });
  }
});
