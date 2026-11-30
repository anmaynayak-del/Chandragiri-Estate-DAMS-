import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { db } from '../db/estate';
import { ENV } from '../config/env';
import { requireAuth } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { auditedMutation } from '../services/auditService';
import { limitAttempts } from '../middleware/rateLimit';
import { hashPassword, verifyPassword, needsPasswordUpgrade, validNewPassword } from '../services/passwordService';
import { sessionRelease, SESSION_SECONDS } from '../services/sessions';

export const authRouter = Router();

function nextRevision(previous: number | undefined): number {
  return Math.max(Date.now(), Number(previous || 0) + 1);
}

function signToken(user: { id: string; username: string; role: string; updated_at?: number }) {
  return jwt.sign({
    id: user.id, username: user.username, role: user.role, revision: Number(user.updated_at || 0), release: sessionRelease(),
  }, ENV.JWT_SECRET, { expiresIn: SESSION_SECONDS, algorithm: 'HS256' });
}

// POST /api/auth/login
authRouter.post('/login', limitAttempts('login', 20), async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, password } = req.body;
    if (typeof username !== 'string' || username.trim().length === 0 || username.trim().length > 64 || typeof password !== 'string' || password.length > 128) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }

    const cleanUsername = String(username).trim();
    const user = await db.user.findFirst({
      where: {
        username: {
          equals: cleanUsername,
        },
      },
    });

    if (!user) {
      res.status(401).json({ error: 'Incorrect username or password' });
      return;
    }

    const isValidPassword = await verifyPassword(password, user.password_hash);
    if (!isValidPassword) {
      res.status(401).json({ error: 'Incorrect username or password' });
      return;
    }

    // Check account expiration for time-bound accounts
    if (user.account_type === 'time_bound' && user.expires_at && Date.now() > user.expires_at) {
      res.status(403).json({
        error: 'Your account access period has expired.',
        code: 'ACCOUNT_EXPIRED',
      });
      return;
    }

    const upgradedHash = needsPasswordUpgrade(user.password_hash) ? await hashPassword(password) : undefined;
    const currentUser = await auditedMutation(async (tx) => {
      const fresh = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
      if (fresh.password_hash !== user.password_hash || fresh.updated_at !== user.updated_at) throw new Error('Account changed. Please sign in again.');
      if (!upgradedHash) return fresh;
      return tx.user.update({ where: { id: fresh.id }, data: { password_hash: upgradedHash, updated_at: nextRevision(fresh.updated_at) } });
    }, () => ({ action_type: 'AUTH_LOGIN', action_description: `User '${user.username}' successfully logged in`, username: user.username, user_id: user.id, req }));
    const token = signToken(currentUser);

    let permissions = {};
    if (currentUser.permissions) {
      try {
        permissions = JSON.parse(currentUser.permissions);
      } catch {
        permissions = {};
      }
    }

    const userPayload = {
      id: currentUser.id,
      username: currentUser.username,
      role: currentUser.role,
      account_type: currentUser.account_type,
      expires_at: currentUser.expires_at,
      permissions,
      language: currentUser.language,
      theme: currentUser.theme,
      created_at: currentUser.created_at,
      updated_at: currentUser.updated_at,
    };

    res.json({
      token,
      user: userPayload,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Login failed' });
  }
});

// GET /api/auth/profile
authRouter.get('/profile', requireAuth, async (req: Request, res: Response): Promise<void> => {
  res.json({ user: req.user });
});

// POST /api/auth/password
authRouter.post('/password', requireAuth, requireAdmin, limitAttempts('password-change', 5), async (req: Request, res: Response): Promise<void> => {
  const { current_password, new_password } = req.body;
  if (typeof current_password !== 'string' || !validNewPassword(new_password)) {
    res.status(400).json({ error: 'Current password and a new password of 12 to 128 characters are required' });
    return;
  }
  try {
    const user = await db.user.findUniqueOrThrow({ where: { id: req.user!.id } });
    if (!await verifyPassword(current_password, user.password_hash)) {
      res.status(403).json({ error: 'Current password is incorrect' });
      return;
    }
    const nextHash = await hashPassword(new_password);
    const updated = await auditedMutation(async (tx) => {
      const fresh = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
      if (fresh.updated_at !== user.updated_at || fresh.password_hash !== user.password_hash) throw new Error('Account changed. Sign in again.');
      return tx.user.update({
      where: { id: user.id },
      data: { password_hash: nextHash, updated_at: nextRevision(fresh.updated_at) },
      });
    }, () => ({
      action_type: 'AUTH_PASSWORD_CHANGE', action_description: `User '${user.username}' changed their password`,
      username: user.username, user_id: user.id, req,
    }));
    res.json({ success: true, token: signToken(updated) });
  } catch {
    res.status(500).json({ error: 'Failed to change password' });
  }
});

// POST /api/auth/logout
authRouter.post('/logout', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    if (req.user) {
      const user = req.user;
      await auditedMutation(async (tx) => {
        const fresh = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
        return tx.user.update({ where: { id: user.id }, data: { updated_at: nextRevision(fresh.updated_at) } });
      }, () => ({
        action_type: 'AUTH_LOGOUT',
        action_description: `User '${user.username}' logged out`,
        username: user.username,
        user_id: user.id,
        req,
      }));
    }
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to end session' });
  }
});
