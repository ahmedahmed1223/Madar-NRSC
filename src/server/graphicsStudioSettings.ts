import { Router } from 'express';
import { z } from 'zod';
import type { User } from '../types';
import { trustedStudioAddress } from '../shared/ografStudioUrl';
import { currentBusinessActor, requirePermission } from './auth';
import type { NewsroomDatabase } from './db';
import { graphicsWorkerStatus } from './graphicsWorkerQueue';

const settingsKey = 'graphicsStudio.settings.v1';
const input = z.strictObject({
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
  enabled: z.boolean(),
  certificationEnabled: z.boolean(),
  studioUrl: z.string().max(2048),
});
const stored = input.extend({ updatedAt: z.iso.datetime() });

// loadConfig has already rejected the application host for this trusted origin.
const trustedOrigins = (configured?: string) =>
  configured?.startsWith('https://') ? [new URL(configured).origin] : [];

export function graphicsStudioPolicy(db: NewsroomDatabase, configured?: string, workerDirectory?: string, hold = false) {
  const raw = hold ? db.lockMeta(settingsKey, '') : db.getMeta(settingsKey);
  const policy = raw ? stored.parse(JSON.parse(raw)) : undefined;
  // Ignore a previously trusted endpoint after a restore or a change of host.
  const allowedOrigins = trustedOrigins(configured);
  const selected = policy ? trustedStudioAddress(policy.studioUrl, allowedOrigins, '') : configured;
  const enabled = !!selected && (policy?.enabled ?? true);
  return {
    revision: policy?.revision ?? 0,
    enabled,
    certificationEnabled: enabled && !!workerDirectory && (policy?.certificationEnabled ?? true),
    studioUrl: selected ?? configured ?? '',
    allowedOrigins,
    updatedAt: policy?.updatedAt,
  };
}

export function graphicsStudioSettingsRouter(db: NewsroomDatabase, configured: string | undefined,
  workerDirectory: string | undefined, audit: (actor: User, details: string, ip?: string) => void) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  router.use(requirePermission('system.settings'));
  router.get('/', async (_req, res) => {
    const workerStatus = await graphicsWorkerStatus(workerDirectory);
    res.json({ ...graphicsStudioPolicy(db, configured, workerDirectory), workerStatus });
  });
  router.put('/', async (req, res) => {
    const parsed = input.safeParse(req.body);
    if (!req.is('application/json') || !parsed.success || Object.keys(req.query).length) {
      return res.status(400).json({ error: 'راجع حقول إعدادات استوديو الجرافيك.' });
    }
    const { revision, enabled, certificationEnabled } = parsed.data;
    const studioUrl = trustedStudioAddress(parsed.data.studioUrl, trustedOrigins(configured), '');
    if (!studioUrl) {
      return res.status(400).json({ error: 'اختر مسارًا على نطاق الاستوديو الموثوق دون بيانات دخول أو معاملات إضافية.' });
    }
    const workerStatus = await graphicsWorkerStatus(workerDirectory);
    const result = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
      if (!actor?.can('system.settings')) return { status: 403, error: 'لا تملك صلاحية إدارة الاستوديو.' };
      const current = graphicsStudioPolicy(db, configured, workerDirectory, true);
      if (revision !== current.revision) return { status: 409, error: 'تغيّرت الإعدادات. حدّثها ثم أعد الحفظ.' };
      if (certificationEnabled && (!enabled || !workerDirectory || workerStatus !== 'ready')) {
        return { status: 409, error: 'يتطلب تفعيل الفحص تشغيل الاستوديو واتصال خدمة الفحص المعزولة.' };
      }
      const next = { revision: revision + 1, studioUrl, enabled, certificationEnabled, updatedAt: new Date().toISOString() };
      db.setMeta(settingsKey, JSON.stringify(next));
      audit(actor.user, 'تحديث إعدادات OGraf · المراجعة ' + next.revision +
        ' · المحرر ' + (enabled ? 'مفعّل' : 'معطّل') + ' · الفحص ' + (certificationEnabled ? 'مفعّل' : 'معطّل'), req.ip);
      return { status: 200, data: { ...next, allowedOrigins: current.allowedOrigins, workerStatus } };
    });
    return res.status(result.status).json(result.data ?? { error: result.error });
  });
  return router;
}
