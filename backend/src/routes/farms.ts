import { Router, Request, Response } from 'express';
import { db } from '../db/estate';
import { requireAuth } from '../middleware/auth';
import { auditedMutation } from '../services/auditService';
import { requireAdmin } from '../middleware/admin';
import { requireCreationPermission } from '../middleware/permissions';
import { canReadFarm } from '../services/farmAccess';

export const farmsRouter = Router();

// Apply auth middleware to all farm routes
farmsRouter.use(requireAuth);

// GET /api/farms
farmsRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const farms = await db.farm.findMany({
      orderBy: { created_at: 'asc' },
    });
    res.json({ farms: farms.filter((farm) => canReadFarm(req.user!, farm.id) && (!farm.archived_at || req.query.include_archived === 'true')) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to fetch farms' });
  }
});

// POST /api/farms
farmsRouter.post('/', requireCreationPermission('add_farms'), async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, location } = req.body;
    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Farm name is required' });
      return;
    }

    const now = Date.now();
    const farm = await auditedMutation(async (tx) => {
      const creator = await tx.user.findUniqueOrThrow({ where: { id: req.user!.id } });
      let permissions: Record<string, any> = {};
      try { permissions = JSON.parse(creator.permissions || '{}') || {}; } catch {}
      const farm = await tx.farm.create({
        data: {
          name: name.trim(),
          location: location ? String(location).trim() : null,
          created_by: req.user?.username || null,
          created_at: now,
          updated_at: now,
        },
      });
      // A user with assigned farms must be able to use the farm they just added.
      if (creator.role !== 'admin' && Array.isArray(permissions.farm_ids)) {
        await tx.user.update({ where: { id: creator.id }, data: {
          permissions: JSON.stringify({ ...permissions, farm_ids: [...permissions.farm_ids, farm.id] }),
        } });
      }
      return farm;
    }, (farm) => ({
      action_type: 'FARM_CREATE',
      action_description: `Farm '${farm.name}' was created`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { id: farm.id, name: farm.name },
      req,
    }));

    res.status(201).json({ success: true, farm });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to create farm' });
  }
});

// PUT /api/farms/:id
farmsRouter.put('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { name, location } = req.body;
    if (!canReadFarm(req.user!, id) || (req.user!.role !== 'admin' && req.body.archived !== undefined)) {
      res.status(403).json({ error: 'You can edit names and notes only for farms you can access. Archive and restore require an administrator.' }); return;
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      res.status(400).json({ error: 'Farm name is required' });
      return;
    }

    const existing = await db.farm.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Farm not found' });
      return;
    }
    if (existing.archived_at && req.user!.role !== 'admin') { res.status(403).json({ error: 'Archived farms can only be changed by an administrator' }); return; }

    const updated = await auditedMutation(async (tx) => tx.farm.update({
      where: { id },
      data: {
        ...(req.body.archived === false && { archived_at: null }),
        ...(name !== undefined && { name: name.trim() }),
        ...(location !== undefined && { location: location ? String(location).trim() : null }),
        updated_at: Date.now(),
      },
    }), (updated) => ({
      action_type: 'FARM_UPDATE',
      action_description: `Farm '${updated.name}' was updated`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { id: updated.id, name: updated.name },
      req,
    }));

    res.json({ success: true, farm: updated });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to update farm' });
  }
});

// DELETE /api/farms/:id
farmsRouter.delete('/:id', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const existing = await auditedMutation(async (tx) => tx.archiveFarm(id), (existing) => ({
      action_type: 'FARM_ARCHIVE',
      action_description: `Farm '${existing.name}' archived; attendance retained`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { id: existing.id, name: existing.name },
      req,
    }));
    if (!existing) {
      res.status(404).json({ error: 'Farm not found' });
      return;
    }


    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to delete farm' });
  }
});
