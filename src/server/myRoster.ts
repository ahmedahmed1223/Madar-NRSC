import { Router } from 'express';
import { z } from 'zod';
import { addDaysIso } from '../shared/dates';
import { departmentName, departmentsOf } from '../shared/departments';
import type { PersonalRosterResponse } from '../shared/personalRosterCache';
import { rosterHours } from '../shared/roster';
import { stationName, stationsArchiveOf, stationsOf } from '../shared/stations';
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
    const settings = db.getRow('settings', 'singleton')?.d;
    const departments = departmentsOf(settings);
    const stations = stationsOf(settings);
    const archive = stationsArchiveOf(settings);
    const shifts = projectDatabaseRoster(db, from, to, [auth.user]).flatMap(entry => {
      const stationId = entry.stationId ?? auth.user.stationId;
      if (entry.userId !== auth.user.id || !moduleAllowed(auth, 'planning', stationId)) return [];
      const hours = rosterHours(entry);
      return hours ? [{ id: entry.id, date: entry.date, departmentId: entry.departmentId,
        departmentLabel: departmentName(entry.departmentId, departments), stationId,
        stationLabel: stationId ? stationName(stations, stationId, archive) : undefined, isLead: entry.isLead, ...hours }] : [];
    });
    res.json({ shifts, from, to, fetchedAt: new Date().toISOString(), userId: auth.user.id, dbId: db.dbId } satisfies PersonalRosterResponse);
  });
  return router;
}
