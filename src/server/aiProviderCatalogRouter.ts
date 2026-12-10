import { createHash } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { inspectAiProviderCatalog } from './aiProviderAdminCatalog';
import { readAiVaultMetadata } from './aiCredentialVault';
import { requirePermission, type AuthContext } from './auth';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';

const revocation = z.strictObject({
  profileId: z.uuidv4(),
  expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
});

const errors = {
  FORBIDDEN: { status: 403, error: 'لا تملك صلاحية الاطلاع على إعدادات مزوّدي الذكاء الاصطناعي' },
  AI_PROVIDER_CATALOG_UNAVAILABLE: { status: 503, error: 'تعذّر قراءة إعدادات مزوّدي الذكاء الاصطناعي' },
  AI_PROVIDER_CATALOG_INVALID: { status: 400, error: 'بيانات معاينة مزوّد الذكاء الاصطناعي غير صالحة' },
  AI_PROVIDER_VERSION_CHANGED: { status: 409, error: 'تغيّر سجل الاتصالات. حدّث القائمة وأعد المعاينة.' },
  AI_PROVIDER_PROFILE_UNAVAILABLE: { status: 404, error: 'مرجع الاتصال غير متاح للمعاينة' },
} as const;

function fail(res: Response, code: keyof typeof errors) {
  const { status, error } = errors[code];
  return res.status(status).json({ success: false, code, error });
}

function snapshot(db: NewsroomDatabase, config: AppConfig, initial: AuthContext) {
  return db.transaction(() => {
    const session = db.getSession(initial.sessionId, true);
    if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) {
      return { kind: 'forbidden' } as const;
    }
    const databaseId = db.getMeta('db_id');
    if (!databaseId) return { kind: 'unavailable' } as const;

    let catalog: ReturnType<typeof inspectAiProviderCatalog> | undefined;
    const vault = readAiVaultMetadata(db, { userId: initial.user.id, sessionId: initial.sessionId, databaseId }, (actor, action) => {
      if (action !== 'inspect' ||
          actor.user.stationId !== initial.user.stationId || actor.user.departmentId !== initial.user.departmentId) return false;
      catalog = inspectAiProviderCatalog(actor, config, db);
      return catalog.kind === 'ready';
    });
    if (vault.kind === 'forbidden') return { kind: 'forbidden' } as const;
    if (vault.kind !== 'ready' || catalog?.kind !== 'ready') return { kind: 'unavailable' } as const;
    return { kind: 'ready', data: { ...catalog.data, version: vault.version, profiles: vault.profiles } } as const;
  });
}

export function aiProviderCatalogRouter(db: NewsroomDatabase, config: AppConfig) {
  const router = Router();
  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
  const guard = [noStore, requirePermission('system.settings')];

  router.get('/', ...guard, (req, res) => {
    if (Object.keys(req.query).length > 0) return fail(res, 'AI_PROVIDER_CATALOG_INVALID');
    const current = snapshot(db, config, req.auth!);
    if (current.kind === 'forbidden') return fail(res, 'FORBIDDEN');
    if (current.kind !== 'ready') return fail(res, 'AI_PROVIDER_CATALOG_UNAVAILABLE');
    return res.json({ success: true, data: current.data });
  });

  router.post('/preview-revocation', ...guard, (req, res) => {
    const input = revocation.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length > 0) return fail(res, 'AI_PROVIDER_CATALOG_INVALID');
    const current = snapshot(db, config, req.auth!);
    if (current.kind === 'forbidden') return fail(res, 'FORBIDDEN');
    if (current.kind !== 'ready') return fail(res, 'AI_PROVIDER_CATALOG_UNAVAILABLE');

    const { version, profiles, managedCredentialsEnabled } = current.data;
    if (version !== input.data.expectedVersion) return fail(res, 'AI_PROVIDER_VERSION_CHANGED');
    const profile = profiles.find(value => value.id === input.data.profileId);
    if (profile?.state !== 'active') return fail(res, 'AI_PROVIDER_PROFILE_UNAVAILABLE');
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['ai-provider-revocation-v1', version, profile.id, profile.provider, profile.revision]))
      .digest('hex');
    return res.json({ success: true, data: { action: 'revoke', version, fingerprint, profile, managedCredentialsEnabled } });
  });

  return router;
}
