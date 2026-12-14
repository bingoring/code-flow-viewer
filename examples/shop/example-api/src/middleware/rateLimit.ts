// Example only: read, never run.
import type { NextFunction, Request, Response } from 'express';

const hits = new Map<string, number>();

export function rateLimit(req: Request, res: Response, next: NextFunction): void {
  const key = req.ip ?? 'unknown';
  const count = (hits.get(key) ?? 0) + 1;
  hits.set(key, count);
  if (count > 30) {
    res.status(429).json({ error: 'too_many_requests' });
    return;
  }
  next();
}
