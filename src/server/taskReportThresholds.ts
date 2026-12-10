import { Router } from 'express';
import { z } from 'zod';
import { SINGLETON_ID } from '../shared/collections';
import { stationsOf } from '../shared/stations';
import { currentBusinessActor, requireAuth } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { changeBus } from './sync';
import { canEditStationTaskThresholds } from './operationalReports';

const threshold = z.number().int().positive();
const sampleEventThreshold = z.number().int().min(10).max(5000);
const activeDayThreshold = z.number().int().min(3).max(28);
const update = z.strictObject({
  expectedVersion: z.number().int().nonnegative(),
  thresholds: z.strictObject({
    overdueMinutes: threshold.optional(),
    maxOpenTasks: threshold.optional(),
    forecastIncomingMin: sampleEventThreshold.optional(),
    forecastCompletedMin: sampleEventThreshold.optional(),
    forecastActiveDaysMin: activeDayThreshold.optional(),
  }),
});

export function taskReportThresholdsRouter(db: NewsroomDatabase) {
  const router = Router();
  router.put('/:station', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const station = req.params.station;
    const input = update.safeParse(req.body);
    if (!input.success || typeof station !== 'string' ||
        !/^[A-Za-z0-9_-]{1,40}$/.test(station) || Object.keys(req.query).length > 0) {
      return res.status(400).json({ success: false, code: 'TASK_WARNING_SETTINGS_INVALID', error: 'راجع حدود متابعة المهام' });
    }
    const initial = req.auth!;
    const result = db.transaction(() => {
      const session = db.getSession(initial.sessionId, true);
      if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) return { code: 'FORBIDDEN' } as const;
      const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId });
      const settings = db.getRow('settings', SINGLETON_ID);
      if (!actor || actor.user.stationId !== initial.user.stationId ||
          !canEditStationTaskThresholds(actor, station, settings?.d)) return { code: 'FORBIDDEN' } as const;
      if (!settings || settings.v !== input.data.expectedVersion) return { code: 'TASK_WARNING_SETTINGS_CHANGED' } as const;
      const thresholds = input.data.thresholds;
      const next = stationsOf(settings.d).map(row => row.id === station ? { ...row, taskWarnings: thresholds } : row);
      const saved = db.writeRow('settings', SINGLETON_ID, { ...settings.d, stations: next }, settings.p, actor.user.id);
      recordAuditEntry(db, actor.user, 'TASK_REPORT_THRESHOLDS_UPDATED', 'station', station, 'INFO', 'تحديث حدود متابعة المهام', req.ip);
      return { version: saved.v, thresholds } as const;
    });

    if ('code' in result) {
      const forbidden = result.code === 'FORBIDDEN';
      return res.status(forbidden ? 403 : 409).json({ success: false, code: result.code,
        error: forbidden ? 'حدود متابعة المهام غير متاحة للإدارة في هذه المحطة' : 'تغيّرت إعدادات المحطة. أعد تحميل التقرير.' });
    }
    changeBus.emit('rev', db.currentRev(), ['settings', 'auditLogs']);
    return res.json({ success: true, data: result });
  });
  return router;
}
