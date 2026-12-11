// Example only: read, never run.
import type { NextFunction, Request, Response } from 'express';

export function requireUser(req: Request, res: Response, next: NextFunction): void {
  if (!req.headers.authorization) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (req.headers['x-role'] !== 'admin') {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  next();
}
