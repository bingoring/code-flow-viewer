// Example only: read, never run.
import { Router } from 'express';
import { requireAdmin } from '../middleware/auth';

export const adminRouter = Router();
const router = adminRouter;
router.use(requireAdmin);

router.get('/stats', async (_req, res) => {
  res.json({ orders: 0, subscriptions: 0 });
});
