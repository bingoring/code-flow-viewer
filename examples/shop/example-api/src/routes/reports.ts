// Example only: read, never run.
import { Router } from 'express';
import { requireUser, requireAdmin } from '../middleware/auth';
import { ReportRepo } from '../reports/repo';

export const reportsRouter = Router();
const r = reportsRouter;
const repo = new ReportRepo();

r.use('/daily', requireAdmin);
reportsRouter.use(requireUser);

r.get(
  '/daily/:day',
  async (req, res) => {
    res.json(await repo.find());
  },
);

r.post<{ id: string }>(
  '/:id/export',
  async (req, res) => {
    res.status(202).json({ id: req.params.id });
  },
);
