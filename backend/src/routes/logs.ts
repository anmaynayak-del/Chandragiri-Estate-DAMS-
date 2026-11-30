import { Router, Request, Response } from 'express';
import { db } from '../db/estate';
import { requireAuth } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';

export const logsRouter = Router();

logsRouter.use(requireAuth, requireAdmin);

// GET /api/logs
logsRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, action_type, start_date, end_date, limit, offset } = req.query;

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
        const startMs = new Date(String(start_date)).getTime();
        if (!isNaN(startMs)) where.created_at.gte = startMs;
      }
      if (end_date) {
        const endMs = new Date(String(end_date)).getTime() + 86400000;
        if (!isNaN(endMs)) where.created_at.lte = endMs;
      }
    }

    const take = limit ? Math.max(1, Math.min(parseInt(String(limit), 10) || 50, 100)) : 100;
    const skip = offset ? Math.max(0, parseInt(String(offset), 10) || 0) : 0;

    const matchingLogs = await db.auditLog.findMany({ where, orderBy: { created_at: 'desc' }, take: Object.keys(where).length ? undefined : skip + take });
    const allLogs = matchingLogs;
    const total = matchingLogs.length;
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
