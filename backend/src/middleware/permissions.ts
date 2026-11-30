import type { Request, Response, NextFunction } from 'express';

// Creation grants are separate from legacy management flags and admin powers.
export function requireCreationPermission(permission: 'add_workers' | 'add_farms') {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.role === 'admin' || req.user?.permissions?.[permission] === true) {
      next();
      return;
    }
    res.status(403).json({ error: 'Your administrator has not enabled this action for your account.' });
  };
}
