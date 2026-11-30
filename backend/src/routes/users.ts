import { Router, Request, Response } from 'express';
import { db, usernameConflict } from '../db/estate';
import { requireAuth } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { auditedMutation } from '../services/auditService';
import { hashPassword, validNewPassword } from '../services/passwordService';

async function validatedPermissions(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid permissions');
  const source = value as Record<string, unknown>;
  const result: Record<string, boolean | string[]> = {};
  for (const key of ['add_workers', 'add_farms', 'manage_workers', 'record_attendance', 'manage_farms', 'view_reports', 'manage_users']) {
    if (source[key] !== undefined) {
      if (typeof source[key] !== 'boolean') throw new Error('Invalid permissions');
      result[key] = source[key] as boolean;
    }
  }
  if (source.farm_ids !== undefined) {
    if (!Array.isArray(source.farm_ids) || source.farm_ids.length > 200 || source.farm_ids.some((id) => typeof id !== 'string')) throw new Error('Invalid farm access');
    const ids = [...new Set(source.farm_ids as string[])];
    if ((await db.farm.findByIds(ids)).size !== ids.length) throw new Error('One or more selected farms no longer exist');
    result.farm_ids = ids;
  }
  return result;
}

export const usersRouter = Router();

// Strictly guard all user management endpoints with auth + admin check
usersRouter.use(requireAuth, requireAdmin);

// GET /api/users
usersRouter.get('/', async (_req: Request, res: Response): Promise<void> => {
  try {
    const rawUsers = await db.user.findMany({
      orderBy: { created_at: 'asc' },
    });

    // Firestore may contain older profile documents in this collection. Only
    // expose complete application sign-in accounts in the admin console.
    const users = rawUsers.filter((u) => typeof u.username === 'string' && u.username.trim() && typeof u.password_hash === 'string' && u.password_hash)
      .map((u) => {
      let permissions = {};
      if (u.permissions) {
        try {
          permissions = JSON.parse(u.permissions);
        } catch {}
      }
      return {
        id: u.id,
        username: u.username,
        role: u.role,
        account_type: u.account_type,
        expires_at: u.expires_at,
        permissions,
        language: u.language,
        theme: u.theme,
        isExpired: u.account_type === 'time_bound' && u.expires_at ? Date.now() > u.expires_at : false,
        created_at: u.created_at,
        updated_at: u.updated_at,
      };
    });

    res.json({ users });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to fetch users' });
  }
});

// POST /api/users
usersRouter.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, password, role, account_type, duration_val, duration_unit, permissions } = req.body;

    if (typeof username !== 'string' || !username.trim() || username.trim().length > 64 || !validNewPassword(password)) {
      res.status(400).json({ error: 'Username and a password of 12 to 128 characters are required' });
      return;
    }
    if (account_type !== undefined && !['normal', 'time_bound', 'demo'].includes(account_type)) {
      res.status(400).json({ error: 'Invalid account type' });
      return;
    }
    if (account_type === 'time_bound' && (!Number.isFinite(Number(duration_val)) || Number(duration_val) <= 0 || !['hours', 'days', 'months'].includes(duration_unit))) {
      res.status(400).json({ error: 'A positive access duration is required' });
      return;
    }

    const cleanUsername = String(username).trim();
    const existing = await db.user.findFirst({
      where: { username: { equals: cleanUsername } },
    });

    if (existing) {
      res.status(400).json({ error: `Username '${cleanUsername}' is already taken.` });
      return;
    }

    const passwordHash = await hashPassword(password);
    const userRole = role === 'admin' ? 'admin' : 'user';
    const accType = account_type || 'normal';

    let expiresAt: number | null = null;
    if (accType === 'time_bound' && duration_val && duration_unit) {
      const val = Number(duration_val);
      let multiplier = 3600 * 1000; // hours default
      if (duration_unit === 'days') multiplier = 86400 * 1000;
      if (duration_unit === 'months') multiplier = 30 * 86400 * 1000;
      expiresAt = Date.now() + Math.round(val * multiplier);
    }

    const defaultPermissions =
      userRole === 'admin'
        ? {
            add_workers: true,
            add_farms: true,
            manage_workers: true,
            record_attendance: true,
            manage_farms: true,
            view_reports: true,
            manage_users: true,
          }
        : {
            add_workers: false,
            add_farms: false,
            manage_workers: false,
            record_attendance: true,
            manage_farms: false,
            view_reports: true,
            manage_users: false,
          };

    let finalPermissions;
    try { finalPermissions = { ...defaultPermissions, ...(permissions === undefined ? {} : await validatedPermissions(permissions)) }; }
    catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
    const now = Date.now();

    const created = await auditedMutation(async (tx) => tx.user.create({
      data: {
        username: cleanUsername,
        password_hash: passwordHash,
        role: userRole,
        account_type: accType,
        expires_at: expiresAt,
        permissions: JSON.stringify(finalPermissions),
        language: 'en',
        theme: 'olive-cream',
        created_at: now,
        updated_at: now,
      },
    }), (created) => ({
      action_type: 'USER_CREATE',
      action_description: `Admin created user '${created.username}' with role '${created.role}' and account type '${created.account_type}'`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { id: created.id, username: created.username, role: created.role },
      req,
    }));

    const userPayload = {
      id: created.id,
      username: created.username,
      role: created.role,
      account_type: created.account_type,
      expires_at: created.expires_at,
      permissions: finalPermissions,
      language: created.language,
      theme: created.theme,
      isExpired: false,
      created_at: created.created_at,
      updated_at: created.updated_at,
    };

    res.status(201).json({ success: true, user: userPayload });
  } catch (err: any) {
    if (usernameConflict(err)) {
      res.status(400).json({ error: 'This username is already taken' });
      return;
    }
    res.status(500).json({ error: err?.message || 'Failed to create user' });
  }
});

// Administrator-only credential and farm assignment changes revoke existing sessions.
usersRouter.put('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, password, permissions } = req.body;
    if ((username !== undefined && (typeof username !== 'string' || !username.trim() || username.trim().length > 64)) ||
        (password !== undefined && !validNewPassword(password))) {
      res.status(400).json({ error: 'Enter a valid username and a password of 12 to 128 characters' }); return;
    }
    const nextPermissions = permissions === undefined ? undefined : await validatedPermissions(permissions);
    const passwordHash = password === undefined ? undefined : await hashPassword(password);
    const updated = await auditedMutation(async (tx) => {
      const target = await tx.user.findUnique({ where: { id: req.params.id } });
      if (!target) return null;
      const cleanName = username === undefined ? target.username : username.trim();
      const duplicate = await tx.user.findFirst({ where: { username: cleanName } });
      if (duplicate && duplicate.id !== target.id) throw new Error('This username is already taken');
      return tx.user.update({ where: { id: target.id }, data: {
        username: cleanName,
        ...(passwordHash ? { password_hash: passwordHash } : {}),
        ...(nextPermissions ? { permissions: JSON.stringify(nextPermissions) } : {}),
        updated_at: Math.max(Date.now(), target.updated_at + 1),
      } });
    }, (updated) => ({ action_type: 'USER_UPDATE', action_description: `Admin updated account '${updated.username}'`,
      username: req.user!.username, user_id: req.user!.id,
      details: { id: updated.id, username: updated.username, password_changed: password !== undefined, permissions: nextPermissions ?? null }, req }));
    if (!updated) { res.status(404).json({ error: 'User not found' }); return; }
    res.json({ success: true, signInAgain: updated.id === req.user!.id });
  } catch (error) {
    const message = (error as Error).message;
    res.status(usernameConflict(error) || /Invalid|selected farms|already taken/.test(message) ? 400 : 500)
      .json({ error: usernameConflict(error) ? 'This username is already taken' : message || 'Could not update account' });
  }
});

// DELETE /api/users/:id
usersRouter.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    if (id === req.user!.id) {
      res.status(400).json({ error: 'You cannot delete your own active administrator account' });
      return;
    }

    const user = await auditedMutation(tx => tx.deleteUser(id), (user) => ({
      action_type: 'USER_DELETE',
      action_description: `Admin deleted user '${user.username}'`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { id: user.id, username: user.username },
      req,
    }));
    if (!user) { res.status(404).json({ error: 'User not found' }); return; }


    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to delete user' });
  }
});
