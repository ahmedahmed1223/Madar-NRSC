import { Router } from 'express';
import { z } from 'zod';
import type { User } from '../types';
import { trustedStudioAddress } from '../shared/ografStudioUrl';
import { currentBusinessActor, requirePermission } from './auth';
import type { NewsroomDatabase } from './db';
import { graphicsWorkerStatus } from './graphicsWorkerQueue';

const settingsKey = 'graphicsStudio.settings.v1';
const reviewInput = z.strictObject({
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
  requireIndependentReview: z.boolean(),
});
const studioInput = reviewInput.extend({
  requireIndependentReview: z.boolean().optional(),
  enabled: z.boolean(),
  certificationEnabled: z.boolean(),
  studioUrl: z.string().max(2048),
});
const input = z.union([studioInput, reviewInput]);
const stamp = { updatedAt: z.iso.datetime() };
const stored = z.union([studioInput.extend(stamp), reviewInput.extend(stamp)]);

export const isGraphicsSystemAdmin = (user: User) => user.role === 'ADMIN' || user.role === 'SUPER_ADMIN';

// loadConfig has already rejected the application host for this trusted origin.
const trustedOrigins = (configured?: string) =>
  configured?.startsWith('https://') ? [new URL(configured).origin] : [];

function readSettings(db: NewsroomDatabase, hold: boolean) {
  const raw = hold ? db.lockMeta(settingsKey, '') : db.getMeta(settingsKey);
  return raw ? stored.parse(JSON.parse(raw)) : undefined;
}

export function graphicsStudioPolicy(db: NewsroomDatabase, configured?: string, workerDirectory?: string, hold = false) {
  const policy = readSettings(db, hold);
  const studio = policy && 'studioUrl' in policy ? policy : undefined;
  // Ignore a previously trusted endpoint after a restore or a change of host.
  const allowedOrigins = trustedOrigins(configured);
  const selected = studio ? trustedStudioAddress(studio.studioUrl, allowedOrigins, '') : configured;
  const enabled = !!selected && (studio?.enabled ?? true);
  return {
    revision: policy?.revision ?? 0,
    enabled,
    certificationEnabled: enabled && !!workerDirectory && (studio?.certificationEnabled ?? true),
    requireIndependentReview: policy?.requireIndependentReview ?? true,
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
    const data = parsed.data;
    const workerStatus = await graphicsWorkerStatus(workerDirectory);
    const result = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
      if (!actor?.can('system.settings')) return { status: 403, error: 'لا تملك صلاحية إدارة الاستوديو.' };
      const current = readSettings(db, true);
      if (data.revision !== (current?.revision ?? 0)) return { status: 409, error: 'تغيّرت الإعدادات. حدّثها ثم أعد الحفظ.' };
      const previous = current?.requireIndependentReview ?? true;
      const requireIndependentReview = data.requireIndependentReview ?? previous;
      if (requireIndependentReview !== previous && !isGraphicsSystemAdmin(actor.user)) {
        return { status: 403, error: 'تغيير شرط المراجعة المستقلة متاح لمدير النظام فقط.' };
      }
      // A review-only edit must preserve configured defaults even when the worker is offline.
      let studio: z.infer<typeof input> | undefined = current;
      if ('studioUrl' in data) {
        const studioUrl = trustedStudioAddress(data.studioUrl, trustedOrigins(configured), '');
        if (!studioUrl) {
          return { status: 400, error: 'اختر مسارًا على نطاق الاستوديو الموثوق دون بيانات دخول أو معاملات إضافية.' };
        }
        if (data.certificationEnabled && (!data.enabled || !workerDirectory || workerStatus !== 'ready')) {
          return { status: 409, error: 'يتطلب تفعيل الفحص تشغيل الاستوديو واتصال خدمة الفحص المعزولة.' };
        }
        studio = { ...data, studioUrl };
      }
      const next = { ...studio, revision: data.revision + 1, requireIndependentReview, updatedAt: new Date().toISOString() };
      db.setMeta(settingsKey, JSON.stringify(next));
      const policy = graphicsStudioPolicy(db, configured, workerDirectory);
      audit(actor.user, 'تحديث إعدادات OGraf · المراجعة ' + next.revision +
        ' · المحرر ' + (policy.enabled ? 'مفعّل' : 'معطّل') + ' · الفحص ' + (policy.certificationEnabled ? 'مفعّل' : 'معطّل') +
        ' · المراجعة المستقلة ' + (requireIndependentReview ? 'إلزامية' : 'اختيارية لمدير النظام'), req.ip);
      return { status: 200, data: { ...policy, workerStatus } };
    });
    return res.status(result.status).json(result.data ?? { error: result.error });
  });
  return router;
}
