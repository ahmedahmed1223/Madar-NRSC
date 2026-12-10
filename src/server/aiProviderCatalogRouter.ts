import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { inspectAiProviderCatalog } from './aiProviderAdminCatalog';
import { changeAiVault, readAiVaultMetadata } from './aiCredentialVault';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import { AI_PROVIDERS, type AppConfig } from './config';
import type { NewsroomDatabase } from './db';

const reviewTtlMs = 2 * 60_000;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revocation = z.strictObject({
  profileId: z.uuidv4(),
  expectedVersion: digest,
});
const reviewFields = {
  fingerprint: digest,
  review: z.strictObject({ expiresAt: z.int().positive(), proof: digest }),
};
const confirmation = revocation.extend(reviewFields);
const create = z.strictObject({
  action: z.literal('create'),
  provider: z.enum(AI_PROVIDERS),
  expectedVersion: digest,
});
const rotate = revocation.extend({ action: z.literal('rotate') });
const secret = z.string().min(8).max(512).refine(value => !/[^\x21-\x7e]/.test(value));
const credential = z.discriminatedUnion('action', [create, rotate]);
const credentialConfirmation = z.discriminatedUnion('action', [
  create.extend({ ...reviewFields, secret }),
  rotate.extend({ ...reviewFields, secret }),
]);

type Intent = (z.infer<typeof revocation> & {action: 'revoke'}) | z.infer<typeof credential>;
type Confirmation = (z.infer<typeof confirmation> & {action: 'revoke'}) | z.infer<typeof credentialConfirmation>;

const errors = {
  FORBIDDEN: { status: 403, error: 'لا تملك صلاحية إدارة مراجع اتصال الذكاء الاصطناعي' },
  AI_PROVIDER_CATALOG_UNAVAILABLE: { status: 503, error: 'تعذّر التحقق من سجل اتصالات الذكاء الاصطناعي' },
  AI_PROVIDER_CATALOG_INVALID: { status: 400, error: 'بيانات مراجعة مرجع الاتصال غير صالحة' },
  AI_PROVIDER_VERSION_CHANGED: { status: 409, error: 'تغيّر سجل الاتصالات. حدّث القائمة وأعد المعاينة.' },
  AI_PROVIDER_PROFILE_UNAVAILABLE: { status: 404, error: 'مرجع الاتصال غير متاح لهذا الإجراء' },
  AI_PROVIDER_REVIEW_INVALID: { status: 409, error: 'تعذّر التحقق من المراجعة لهذه الجلسة. افتح معاينة جديدة.' },
  AI_PROVIDER_REVIEW_EXPIRED: { status: 409, error: 'انتهت مهلة المراجعة. افتح معاينة جديدة.' },
  AI_PROVIDER_CAPACITY: { status: 409, error: 'بلغ سجل مراجع الاتصال سعته.' },
  AI_PROVIDER_ENCRYPTION_REQUIRED: { status: 503, error: 'تتطلب إدارة مراجع الاتصال تفعيل تشفير الخزنة.' },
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
  const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, true);
  if (!actor) return { kind: 'forbidden' } as const;
  const projection = inspectAiProviderCatalog(actor, config, db);
  if (projection.kind === 'forbidden') return { kind: 'forbidden' } as const;
  if (projection.kind !== 'ready') return { kind: 'unavailable' } as const;
  const databaseId = db.getMeta('db_id');
  if (!databaseId) return { kind: 'unavailable' } as const;

  const binding = { userId: initial.user.id, sessionId: initial.sessionId, databaseId };
  let catalog: ReturnType<typeof inspectAiProviderCatalog> | undefined;
  const vault = readAiVaultMetadata(db, binding, (actor, action) => {
    if (action !== 'inspect' || actor.user.id !== initial.user.id || !sameScope(actor, initial)) return false;
    catalog = inspectAiProviderCatalog(actor, config, db);
    return catalog.kind === 'ready';
  });
  if (vault.kind === 'forbidden' || catalog?.kind === 'forbidden') return { kind: 'forbidden' } as const;
  if (vault.kind !== 'ready' || catalog?.kind !== 'ready') return { kind: 'unavailable' } as const;
  return { kind: 'ready', binding, data: { ...catalog.data, version: vault.version, profiles: vault.profiles } } as const;
}

type Catalog = Extract<ReturnType<typeof snapshot>, {kind: 'ready'}>['data'];

function reviewTarget(catalog: Catalog, input: Intent) {
  if (catalog.version !== input.expectedVersion) return { code: 'AI_PROVIDER_VERSION_CHANGED' } as const;
  if (input.action === 'create') {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['ai-provider-credential-v1', input.action, catalog.version, input.provider]))
      .digest('hex');
    return { provider: input.provider, profile: undefined, fingerprint };
  }
  const profile = catalog.profiles.find(value => value.id === input.profileId);
  if (profile?.state !== 'active') return { code: 'AI_PROVIDER_PROFILE_UNAVAILABLE' } as const;
  const domain = input.action === 'revoke' ? 'ai-provider-revocation-v1' : 'ai-provider-rotation-v1';
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([domain, catalog.version, profile.id, profile.provider, profile.revision]))
    .digest('hex');
  return { provider: profile.provider, profile, fingerprint };
}

export function aiProviderCatalogRouter(db: NewsroomDatabase, config: AppConfig) {
  const router = Router();
  // As with other in-process review receipts, a restart invalidates pending previews.
  const reviewKey = randomBytes(32);
  function signReview(auth: AuthContext, databaseId: string, intent: Intent, fingerprint: string, expiresAt: number) {
    return createHmac('sha256', reviewKey).update(JSON.stringify([
      'madar-provider-vault-review-v1', databaseId, auth.sessionId, auth.user.id,
      auth.user.stationId ?? null, auth.user.departmentId ?? null, intent.action,
      intent.action === 'create' ? intent.provider : intent.profileId, intent.expectedVersion, fingerprint, expiresAt,
    ])).digest('hex');
  }

  function previewOperation(initial: AuthContext, input: Intent) {
    const current = db.transaction(() => snapshot(db, config, initial));
    if (current.kind === 'forbidden') return { code: 'FORBIDDEN' } as const;
    if (current.kind !== 'ready') return { code: 'AI_PROVIDER_CATALOG_UNAVAILABLE' } as const;
    if (input.action !== 'revoke' && current.data.storageEncryption !== 'configured') {
      return { code: 'AI_PROVIDER_ENCRYPTION_REQUIRED' } as const;
    }
    const target = reviewTarget(current.data, input);
    if ('code' in target) return { code: target.code };
    const { fingerprint, profile, provider } = target;
    const expiresAt = Date.now() + reviewTtlMs;
    const proof = signReview(initial, current.binding.databaseId, input, fingerprint, expiresAt);
    return { data: {
      action: input.action, version: current.data.version, fingerprint, ...(profile && { profile }),
      ...(input.action !== 'revoke' && { provider }),
      review: { expiresAt, proof }, managedCredentialsEnabled: current.data.managedCredentialsEnabled,
    } } as const;
  }

  function applyOperation(initial: AuthContext, input: Confirmation) {
    const current = snapshot(db, config, initial);
    if (current.kind === 'forbidden') return { code: 'FORBIDDEN' } as const;
    if (current.kind !== 'ready') return { code: 'AI_PROVIDER_CATALOG_UNAVAILABLE' } as const;

    const { expiresAt, proof } = input.review;
    const signed = signReview(initial, current.binding.databaseId, input, input.fingerprint, expiresAt);
    if (!timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(signed, 'hex'))) {
      return { code: 'AI_PROVIDER_REVIEW_INVALID' } as const;
    }
    const now = Date.now();
    if (expiresAt <= now) return { code: 'AI_PROVIDER_REVIEW_EXPIRED' } as const;
    if (expiresAt > now + reviewTtlMs) return { code: 'AI_PROVIDER_REVIEW_INVALID' } as const;

    const target = reviewTarget(current.data, input);
    if ('code' in target) return { code: target.code };
    if (target.fingerprint !== input.fingerprint) return { code: 'AI_PROVIDER_REVIEW_INVALID' } as const;

    const expectedVersion = current.data.version;
    const change = input.action === 'create'
      ? { action: input.action, provider: input.provider, secret: input.secret, expectedVersion }
      : input.action === 'rotate'
        ? { action: input.action, id: input.profileId, secret: input.secret, expectedVersion }
        : { action: input.action, id: input.profileId, expectedVersion };
    const changed = changeAiVault(db, current.binding, (actor, action) =>
      action === input.action && sameScope(actor, initial) && expiresAt > Date.now(), change);
    if (changed.kind === 'forbidden') {
      return { code: Date.now() >= expiresAt ? 'AI_PROVIDER_REVIEW_EXPIRED' : 'FORBIDDEN' } as const;
    }
    if (changed.kind === 'stale') return { code: 'AI_PROVIDER_VERSION_CHANGED' } as const;
    if (changed.kind === 'not-found') return { code: 'AI_PROVIDER_PROFILE_UNAVAILABLE' } as const;
    if (changed.kind === 'encryption-required') return { code: 'AI_PROVIDER_ENCRYPTION_REQUIRED' } as const;
    if (changed.kind === 'capacity') return { code: 'AI_PROVIDER_CAPACITY' } as const;
    if (changed.kind !== 'ready') return { code: 'AI_PROVIDER_CATALOG_UNAVAILABLE' } as const;

    const profile = input.action === 'create'
      ? changed.profiles.find(item => !current.data.profiles.some(prior => prior.id === item.id))
      : changed.profiles.find(item => item.id === input.profileId);
    const expectedState = input.action === 'revoke' ? 'revoked' : 'active';
    if (profile?.state !== expectedState || profile.provider !== target.provider ||
        profile.revision !== (target.profile?.revision ?? 0) + 1) {
      throw new Error('Vault did not return the reviewed change');
    }
    return { data: {
      action: input.action, version: changed.version, profile, managedCredentialsEnabled: current.data.managedCredentialsEnabled,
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

  function preview(res: Response, auth: AuthContext, input: Intent) {
    const result = previewOperation(auth, input);
    if ('code' in result) return fail(res, result.code);
    return res.json({ success: true, data: result.data });
  }

  function apply(res: Response, auth: AuthContext, input: Confirmation) {
    try {
      const result = db.transaction(() => applyOperation(auth, input));
      if ('code' in result) return fail(res, result.code);
      return res.json({ success: true, data: result.data });
    } catch {
      return fail(res, 'AI_PROVIDER_CATALOG_UNAVAILABLE');
    }
  }

  router.post('/preview-revocation', ...guard, (req, res) => {
    const input = revocation.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length > 0) return fail(res, 'AI_PROVIDER_CATALOG_INVALID');
    return preview(res, req.auth!, { ...input.data, action: 'revoke' });
  });

  router.post('/apply-revocation', ...guard, (req, res) => {
    const input = confirmation.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length > 0) return fail(res, 'AI_PROVIDER_CATALOG_INVALID');
    return apply(res, req.auth!, { ...input.data, action: 'revoke' });
  });

  router.post('/preview-credential', ...guard, (req, res) => {
    const input = credential.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length > 0) return fail(res, 'AI_PROVIDER_CATALOG_INVALID');
    return preview(res, req.auth!, input.data);
  });

  router.post('/apply-credential', ...guard, (req, res) => {
    const input = credentialConfirmation.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length > 0) return fail(res, 'AI_PROVIDER_CATALOG_INVALID');
    return apply(res, req.auth!, input.data);
  });

  return router;
}
