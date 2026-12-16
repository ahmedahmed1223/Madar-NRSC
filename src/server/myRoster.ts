import { Router } from 'express';
import { createHash } from 'node:crypto';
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
  router.route('/').get(handle).post(handle);
  function handle(req: import('express').Request, res: import('express').Response) {
    res.setHeader('Cache-Control', 'no-store');
    const auth = req.auth!;
    if (!moduleAllowed(auth, 'planning')) {
      res.status(403).json({ error: 'جدول الدوام غير متاح لهذا الحساب.' });
      return;
    }
    const write = req.method === 'POST';
    const parsed = period.safeParse(write ? req.body : req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'اختر فترة دوام صالحة لا تتجاوز 31 يومًا.' });
      return;
    }
    const { from, to } = parsed.data;
    const settings = db.getRow('settings', 'singleton')?.d;
    const departments = departmentsOf(settings);
    const stations = stationsOf(settings);
    const archive = stationsArchiveOf(settings);
    const schedule = projectDatabaseRoster(db, from, to);
    const shifts = schedule.flatMap(entry => {
      const stationId = entry.stationId ?? auth.user.stationId;
      if (entry.userId !== auth.user.id || !moduleAllowed(auth, 'planning', stationId)) return [];
      const hours = rosterHours(entry);
      const leadName = schedule.find(other => other.isLead && other.date === entry.date && other.shift === entry.shift
        && other.departmentId === entry.departmentId && (other.stationId ?? db.getRow('users', other.userId)?.d.stationId) === stationId)?.userName;
      return hours ? [{ id: entry.id, date: entry.date, departmentId: entry.departmentId,
        departmentLabel: departmentName(entry.departmentId, departments), stationId, leadName,
        stationLabel: stationId ? stationName(stations, stationId, archive) : undefined, isLead: entry.isLead, ...hours }] : [];
    });
    const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
    const key = 'roster:review:' + digest([auth.user.id, auth.user.stationId, auth.user.departmentId]);
    const days: Record<string, string> = {};
    for (let date = from; date <= to; date = addDaysIso(date, 1)) {
      days[date] = shifts.filter(row => row.date === date).map(row =>
        [row.departmentLabel, row.label, row.start + '–' + row.end, row.leadName || (row.isLead ? 'أنت المسؤول' : 'المسؤول غير محدد')].join(' · ')
      ).sort().join(' / ') || 'لا وردية';
      if (date === to) break;
    }
    const revision = digest([key, days]);
    const previous: Record<string, string> = JSON.parse(db.getMeta(key) ?? '{}');
    const changes = Object.entries(days).flatMap(([date, after]) => previous[date] && previous[date] !== after
      ? [{ date, before: previous[date], after }] : []);
    if (write) {
      if (req.body.revision !== revision) { res.status(409).json({ error: 'تغيّر الدوام. حدّث الجدول قبل الإقرار.' }); return; }
      const recorded = db.transaction(() => {
        const state: Record<string, string> = JSON.parse(db.lockMeta(key, '{}') ?? '{}');
        if (req.body.baseline === true && Object.entries(days).some(([date, text]) => state[date] && state[date] !== text)) return false;
        const changed = Object.entries(days).some(([date, text]) => state[date] !== text);
        if (changed) {
          for (const date of Object.keys(days)) delete state[date];
          db.setMeta(key, JSON.stringify(Object.fromEntries(Object.entries({ ...state, ...days }).slice(-124))));
          if (req.body.baseline !== true) db.setMeta(key + ':last', JSON.stringify({ at: new Date().toISOString(), from, to, revision, userId: auth.user.id }));
        }
        return changed;
      });
      res.json({ recorded });
      return;
    }
    const review = changes.length || Object.keys(days).some(date => !previous[date]) ? { revision, changes } : undefined;
    res.json({ shifts, from, to, review, fetchedAt: new Date().toISOString(), userId: auth.user.id, dbId: db.dbId } satisfies PersonalRosterResponse);
  }
  return router;
}
