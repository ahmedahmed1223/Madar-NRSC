import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { inspectAiProviderCatalog } from './aiProviderAdminCatalog';
import { changeAiVault, readAiVaultMetadata } from './aiCredentialVault';
import { requirePermission, type AuthContext } from './auth';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';

const reviewTtlMs = 2 * 60_000;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revocation = z.strictObject({
  profileId: z.uuidv4(),
  expectedVersion: digest,
});
const confirmation = revocation.extend({
  fingerprint: digest,
  review: z.strictObject({ expiresAt: z.int().positive(), proof: digest }),
});

type Revocation = z.infer<typeof revocation>;
type Confirmation = z.infer<typeof confirmation>;

const errors = {
  FORBIDDEN: { status: 403, error: 'لا تملك صلاحية إدارة مراجع اتصال الذكاء الاصطناعي' },
  AI_PROVIDER_CATALOG_UNAVAILABLE: { status: 503, error: 'تعذّر التحقق من سجل اتصالات الذكاء الاصطناعي' },
  AI_PROVIDER_CATALOG_INVALID: { status: 400, error: 'بيانات مراجعة مرجع الاتصال غير صالحة' },
  AI_PROVIDER_VERSION_CHANGED: { status: 409, error: 'تغيّر سجل الاتصالات. حدّث القائمة وأعد المعاينة.' },
  AI_PROVIDER_PROFILE_UNAVAILABLE: { status: 404, error: 'مرجع الاتصال غير متاح للإبطال' },
  AI_PROVIDER_REVIEW_INVALID: { status: 409, error: 'تعذّر التحقق من المراجعة لهذه الجلسة. افتح معاينة جديدة.' },
  AI_PROVIDER_REVIEW_EXPIRED: { status: 409, error: 'انتهت مهلة المراجعة. افتح معاينة جديدة.' },
  AI_PROVIDER_ENCRYPTION_REQUIRED: { status: 503, error: 'يتطلب إبطال مرجع الاتصال تفعيل تشفير الخزنة.' },
} as const;

type ErrorCode = keyof typeof errors;

function fail(res: Response, code: ErrorCode) {
  const { status, error } = errors[code];
  return res.status(status).json({ success: false, code, error });
}

function sameScope(current: AuthContext, initial: AuthContext) {
  return current.user.stationId === initial.user.stationId && current.user.departmentId === initial.user.departmentId;
}

/** Read inside the same database transaction as any confirmed mutation. */
function snapshot(db: NewsroomDatabase, config: AppConfig, initial: AuthContext) {
  const session = db.getSession(initial.sessionId, true);
  if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) {
    return { kind: 'forbidden' } as const;
  }
  const databaseId = db.getMeta('db_id');
  if (!databaseId) return { kind: 'unavailable' } as const;

  const binding = { userId: initial.user.id, sessionId: initial.sessionId, databaseId };
  let catalog: ReturnType<typeof inspectAiProviderCatalog> | undefined;
  const vault = readAiVaultMetadata(db, binding, (actor, action) => {
    if (action !== 'inspect' || !sameScope(actor, initial)) return false;
    catalog = inspectAiProviderCatalog(actor, config, db);
    return catalog.kind === 'ready';
  });
  if (vault.kind === 'forbidden') return { kind: 'forbidden' } as const;
  if (vault.kind !== 'ready' || catalog?.kind !== 'ready') return { kind: 'unavailable' } as const;
  return { kind: 'ready', binding, data: { ...catalog.data, version: vault.version, profiles: vault.profiles } } as const;
}

type Catalog = Extract<ReturnType<typeof snapshot>, {kind: 'ready'}>['data'];

function reviewTarget(catalog: Catalog, input: Revocation) {
  if (catalog.version !== input.expectedVersion) return { code: 'AI_PROVIDER_VERSION_CHANGED' } as const;
  const profile = catalog.profiles.find(value => value.id === input.profileId);
  if (profile?.state !== 'active') return { code: 'AI_PROVIDER_PROFILE_UNAVAILABLE' } as const;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(['ai-provider-revocation-v1', catalog.version, profile.id, profile.provider, profile.revision]))
    .digest('hex');
  return { profile, fingerprint };
}

export function aiProviderCatalogRouter(db: NewsroomDatabase, config: AppConfig) {
  const router = Router();
  // As with other in-process review receipts, a restart invalidates pending previews.
  const reviewKey = randomBytes(32);
  function signReview(auth: AuthContext, databaseId: string, target: Revocation & {fingerprint: string}, expiresAt: number) {
    return createHmac('sha256', reviewKey).update(JSON.stringify([
      'madar-provider-vault-revoke-v1', databaseId, auth.sessionId, auth.user.id,
      auth.user.stationId ?? null, auth.user.departmentId ?? null, target.profileId,
      target.expectedVersion, target.fingerprint, expiresAt,
    ])).digest('hex');
  }

  function applyRevocation(initial: AuthContext, input: Confirmation) {
    const current = snapshot(db, config, initial);
    if (current.kind === 'forbidden') return { code: 'FORBIDDEN' } as const;
    if (current.kind !== 'ready') return { code: 'AI_PROVIDER_CATALOG_UNAVAILABLE' } as const;

    const { expiresAt, proof } = input.review;
    const signed = signReview(initial, current.binding.databaseId, input, expiresAt);
    if (!timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(signed, 'hex'))) {
      return { code: 'AI_PROVIDER_REVIEW_INVALID' } as const;
    }
    const now = Date.now();
    if (expiresAt <= now) return { code: 'AI_PROVIDER_REVIEW_EXPIRED' } as const;
    if (expiresAt > now + reviewTtlMs) return { code: 'AI_PROVIDER_REVIEW_INVALID' } as const;

    const target = reviewTarget(current.data, input);
    if ('code' in target) return { code: target.code };
    if (target.fingerprint !== input.fingerprint) return { code: 'AI_PROVIDER_REVIEW_INVALID' } as const;

    const changed = changeAiVault(db, current.binding, (actor, action) =>
      action === 'revoke' && sameScope(actor, initial) && expiresAt > Date.now(), {
      action: 'revoke', id: target.profile.id, expectedVersion: current.data.version,
    });
    if (changed.kind === 'forbidden') {
      return { code: Date.now() >= expiresAt ? 'AI_PROVIDER_REVIEW_EXPIRED' : 'FORBIDDEN' } as const;
    }
    if (changed.kind === 'stale') return { code: 'AI_PROVIDER_VERSION_CHANGED' } as const;
    if (changed.kind === 'not-found') return { code: 'AI_PROVIDER_PROFILE_UNAVAILABLE' } as const;
    if (changed.kind === 'encryption-required') return { code: 'AI_PROVIDER_ENCRYPTION_REQUIRED' } as const;
    if (changed.kind !== 'ready') return { code: 'AI_PROVIDER_CATALOG_UNAVAILABLE' } as const;

    const profile = changed.profiles.find(profile => profile.id === target.profile.id);
    if (profile?.state !== 'revoked') throw new Error('Vault did not return the revoked profile');
    return { data: {
      action: 'revoke',
      version: changed.version,
      profile,
      managedCredentialsEnabled: current.data.managedCredentialsEnabled,
    } } as const;
  }

  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
  const guard = [noStore, requirePermission('system.settings')];

  router.get('/', ...guard, (req, res) => {
    if (Object.keys(req.query).length > 0) return fail(res, 'AI_PROVIDER_CATALOG_INVALID');
    const current = db.transaction(() => snapshot(db, config, req.auth!));
    if (current.kind === 'forbidden') return fail(res, 'FORBIDDEN');
    if (current.kind !== 'ready') return fail(res, 'AI_PROVIDER_CATALOG_UNAVAILABLE');
    return res.json({ success: true, data: current.data });
  });

  router.post('/preview-revocation', ...guard, (req, res) => {
    const input = revocation.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length > 0) return fail(res, 'AI_PROVIDER_CATALOG_INVALID');
    const current = db.transaction(() => snapshot(db, config, req.auth!));
    if (current.kind === 'forbidden') return fail(res, 'FORBIDDEN');
    if (current.kind !== 'ready') return fail(res, 'AI_PROVIDER_CATALOG_UNAVAILABLE');

    const target = reviewTarget(current.data, input.data);
    if ('code' in target) return fail(res, target.code);
    const { fingerprint, profile } = target;
    const expiresAt = Date.now() + reviewTtlMs;
    const proof = signReview(req.auth!, current.binding.databaseId, { ...input.data, fingerprint }, expiresAt);
    return res.json({ success: true, data: {
      action: 'revoke', version: current.data.version, fingerprint, profile,
      review: { expiresAt, proof }, managedCredentialsEnabled: current.data.managedCredentialsEnabled,
    } });
  });

  router.post('/apply-revocation', ...guard, (req, res) => {
    const input = confirmation.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length > 0) return fail(res, 'AI_PROVIDER_CATALOG_INVALID');
    try {
      const result = db.transaction(() => applyRevocation(req.auth!, input.data));
      if ('code' in result) return fail(res, result.code);
      return res.json({ success: true, data: result.data });
    } catch {
      return fail(res, 'AI_PROVIDER_CATALOG_UNAVAILABLE');
    }
  });

  return router;
}
