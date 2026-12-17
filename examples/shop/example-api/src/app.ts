// Example only: read, never run.
import express from 'express';
import { ordersRouter } from './routes/orders';
import { subscriptionsRouter } from './routes/subscriptions';
import { adminRouter } from './routes/admin';
import { reportsRouter } from './routes/reports';

export const app = express();

app.use(express.json());
app.use('/orders', ordersRouter);
app.use('/subscriptions', subscriptionsRouter);
app.use('/admin', adminRouter);
app.use('/reports', reportsRouter);
