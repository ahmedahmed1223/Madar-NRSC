import { Router } from 'express';
import { z } from 'zod';
import { addDaysIso } from '../shared/dates';
import { rosterHours } from '../shared/roster';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { projectDatabaseRoster } from './rosterProjection';

const period = z.object({ from: z.iso.date(), to: z.iso.date() })
  .refine(({ from, to }) => from <= to && to <= addDaysIso(from, 30));

export function myRosterRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const auth = req.auth!;
    if (!moduleAllowed(auth, 'planning')) {
      res.status(403).json({ error: 'جدول الدوام غير متاح لهذا الحساب.' });
      return;
    }
    const parsed = period.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'اختر فترة دوام صالحة لا تتجاوز 31 يومًا.' });
      return;
    }
    const { from, to } = parsed.data;
    const shifts = projectDatabaseRoster(db, from, to, [auth.user]).flatMap(entry => {
      if (entry.userId !== auth.user.id || !moduleAllowed(auth, 'planning', entry.stationId ?? auth.user.stationId)) return [];
      const hours = rosterHours(entry);
      return hours ? [{ id: entry.id, date: entry.date, departmentId: entry.departmentId, stationId: entry.stationId,
        isLead: entry.isLead, ...hours }] : [];
    });
    res.json({ shifts });
  });
  return router;
}
