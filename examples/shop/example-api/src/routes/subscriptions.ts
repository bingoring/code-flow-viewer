// Example only: read, never run.
import { Router } from 'express';
import { requireUser } from '../middleware/auth';
import { subscriptionService } from '../subscriptions/service';

export const subscriptionsRouter = Router();
const router = subscriptionsRouter;

router.post('/renew', requireUser, async (req, res) => {
  await subscriptionService.renew(req.user.id);
  res.status(202).json({ status: 'requested' });
});
