import type { NextFunction, Request, Response } from 'express';
import { countSharedAttempt } from '../services/passwordService';

type Attempt = { count: number; resetAt: number };
const attempts = new Map<string, Attempt>();

function clientKey(req: Request) {
  // Cloudflare supplies this header at the edge. Do not use X-Forwarded-For,
  // because clients can supply arbitrary entries to evade throttling.
  const forwarded = req.headers['cf-connecting-ip'];
  const address = Array.isArray(forwarded) ? forwarded[0] : forwarded?.trim();
  return address || req.ip || 'unknown';
}

/** Cloudflare uses a shared Durable Object; local Node uses this process's map. */
export function limitAttempts(namespace: string, maximum = 7, windowMs = 15 * 60_000) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const now = Date.now();
      const client = clientKey(req);
      let attempt = await countSharedAttempt(namespace, client, windowMs);
      if (!attempt) {
        if (attempts.size > 10_000) {
          for (const [key, value] of attempts) if (value.resetAt <= now) attempts.delete(key);
        }
        const key = `${namespace}:${client}`;
        const current = attempts.get(key);
        attempt = !current || current.resetAt <= now ? { count: 0, resetAt: now + windowMs } : current;
        attempt.count += 1;
        attempts.set(key, attempt);
      }
      res.set('RateLimit-Limit', String(maximum));
      res.set('RateLimit-Remaining', String(Math.max(0, maximum - attempt.count)));
      res.set('RateLimit-Reset', String(Math.ceil(attempt.resetAt / 1000)));
      if (attempt.count > maximum) {
        res.set('Retry-After', String(Math.ceil((attempt.resetAt - now) / 1000)));
        res.status(429).json({ error: 'Too many attempts. Please try again later.' });
        return;
      }
      next();
    } catch (error) { next(error); }
  };
}
