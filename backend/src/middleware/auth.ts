import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { ENV } from '../config/env';
import { db } from '../db/estate';
import { sessionRelease } from '../services/sessions';

export interface AuthenticatedUser {
  id: string;
  username: string;
  role: string;
  account_type: string;
  expires_at?: number | null;
  permissions?: any;
  language?: string;
  theme?: string;
  created_at: number;
  updated_at: number;
  session_release?: string;
  session_expires_at?: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication token required' });
    return;
  }

  const token = authHeader.split(' ')[1];

  let secret: string;
  try { secret = ENV.JWT_SECRET; } catch (err) { next(err); return; }
  let decoded: { id: string; revision: number; release?: string; exp?: number };
  try {
    decoded = jwt.verify(token, secret, { algorithms: ['HS256'] }) as typeof decoded;
    if (typeof decoded.id !== 'string' || !Number.isFinite(decoded.revision)) throw new Error('Invalid token claims');
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication token' });
    return;
  }
  if (decoded.release !== sessionRelease()) {
    res.status(401).json({ error: 'Chandragiri was updated. Please sign in again.', code: 'RELEASE_CHANGED' }); return;
  }
  try {
    const user = await db.user.findUnique({
      where: { id: decoded.id },
    });

    if (!user) {
      res.status(401).json({ error: 'User account not found' });
      return;
    }
    if (decoded.revision !== Number(user.updated_at || 0)) {
      res.status(401).json({ error: 'Session expired. Please sign in again.' });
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

    let parsedPermissions = {};
    if (user.permissions) {
      try {
        parsedPermissions = JSON.parse(user.permissions);
      } catch {
        parsedPermissions = {};
      }
    }

    req.user = {
      id: user.id,
      username: user.username,
      role: user.role,
      account_type: user.account_type,
      expires_at: user.expires_at,
      permissions: parsedPermissions,
      language: user.language,
      theme: user.theme,
      created_at: user.created_at,
      updated_at: user.updated_at,
      session_release: decoded.release,
      session_expires_at: Number(decoded.exp || 0) * 1000,
    };

    next();
  } catch (err) {
    next(err);
  }
}
