// Example only: read, never run.
import { Router } from 'express';
import { requireUser, requireAdmin } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';
import { orderService } from '../orders/service';

export const ordersRouter = Router();
const router = ordersRouter;

router.post('/:id/pay', requireUser, rateLimit, async (req, res) => {
  await orderService.pay(req.params.id);
  res.status(202).json({ status: 'requested' });
});

router.delete('/:id', requireAdmin, async (req, res) => {
  await orderService.cancel(req.params.id);
  res.status(204).end();
});
