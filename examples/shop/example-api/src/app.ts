// Example only: read, never run.
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { ordersRouter } from './routes/orders';
import { subscriptionsRouter } from './routes/subscriptions';
import { adminRouter } from './routes/admin';
import { reportsRouter } from './routes/reports';

export const app = express();

app.use(express.json());

app.use((req, res, next) => {
  const site = (req.headers.origin ?? '').replace(/^https?:\/\//, '');
  if (site !== '' && site !== 'shop.example.com') {
    res.status(403).json({ error: 'unknown_site' });
    return;
  }
  next();
});

app.use((req, res, next) => {
  res.setHeader('x-request-id', randomUUID());
  next();
});

app.use('/orders', ordersRouter);
app.use('/subscriptions', subscriptionsRouter);
app.use('/admin', adminRouter);
app.use('/reports', reportsRouter);

app.use((req, res) => {
  res.status(404).json({ error: 'not_found' });
});

app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: 'internal' });
});
