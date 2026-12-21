import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { stationPolicySchema, policyPrompt, type StationPolicy } from '../shared/aiEditorialPolicy';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { moduleAllowed } from './moduleAccess';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { promptDraftSchema, exemplarSchema, exemplarReviewSchema, qualityReviewSchema, redactEditorialExcerpt,
  summarizeQuality, type PromptRecord, type EditorialExemplar, type QualityReview, studioScopeSchema } from '../shared/aiStudioGovernance';

const STORE_KEY = 'aiStudio.editorialGovernance.v1';
const MAX_PROMPTS = 80;
const MAX_VERSIONS_PER_PROMPT = 15;
const MAX_EXEMPLARS = 500;
const MAX_REVIEWS = 5_000;
type Store = { revision: number; prompts: PromptRecord[]; exemplars: EditorialExemplar[]; reviews: QualityReview[]; policies?: StationPolicy[] };
const empty: Store = { revision: 0, prompts: [], exemplars: [], reviews: [] };
const selectedVersion = {
  key: z.string().min(2).max(64), domain: z.enum(['news','programmes']), scope: studioScopeSchema,
  version: z.number().int().positive(), expectedRevision: z.number().int().positive(),
};
const promptAction = z.discriminatedUnion('action', [
  stationPolicySchema.extend({ action: z.literal('publish-policy') }),
  promptDraftSchema,
  z.strictObject({ action: z.literal('publish'), ...selectedVersion }),
  z.strictObject({ action: z.literal('reject'), ...selectedVersion }),
  z.strictObject({ action: z.literal('revert'), ...selectedVersion }),
  exemplarSchema, exemplarReviewSchema, qualityReviewSchema,
]);
const sameScope = (a: z.infer<typeof studioScopeSchema>, b: z.infer<typeof studioScopeSchema>) => a.domain === b.domain && a.stationId === b.stationId && a.departmentId === b.departmentId;
const contentSafe = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '').trim();
const readStore = (raw: string | null): Store => {
  if (!raw) return structuredClone(empty);
  const parsed = JSON.parse(raw);
  if (parsed?.policies !== undefined) parsed.policies = z.array(stationPolicySchema).parse(parsed.policies);
  if (!parsed || !Number.isSafeInteger(parsed.revision) || !Array.isArray(parsed.prompts) || parsed.prompts.length > MAX_PROMPTS ||
      !Array.isArray(parsed.exemplars) || parsed.exemplars.length > MAX_EXEMPLARS || !Array.isArray(parsed.reviews) || parsed.reviews.length > MAX_REVIEWS ||
      parsed.prompts.some((prompt: PromptRecord) => !Array.isArray(prompt.versions) || prompt.versions.length > MAX_VERSIONS_PER_PROMPT)) throw new Error('invalid store');
  const reviews: QualityReview[] = parsed.reviews.map((review: Partial<QualityReview> & Pick<QualityReview,'id'|'sampleIds'|'domain'|'scope'|'rubric'|'note'|'reviewedBy'|'reviewedAt'>) => ({
    ...review,
    sampleSetId: review.sampleSetId ?? createHash('sha256').update(JSON.stringify([review.domain, review.scope, [...review.sampleIds].sort()])).digest('hex'),
    evaluation: review.evaluation ?? { runLabel: 'baseline', modelLabel: 'unknown/legacy-review' },
  }));
  // Legacy records carried one title. Freeze that last known title before any subsequent draft can change it.
  for (const prompt of parsed.prompts as PromptRecord[]) {
    for (const version of prompt.versions) version.title ??= prompt.title;
  }
  return { ...parsed, reviews } as Store;
};
const domainModuleAllowed = (auth: AuthContext, domain: 'news'|'programmes') =>
  moduleAllowed(auth, domain === 'news' ? 'editorialAi' : 'programmeAi', auth.user.stationId);
const canSetPolicy = (actor: AuthContext, domain: StationPolicy['domain']) => !!actor.user.stationId &&
  actor.can('system.settings') && ['ADMIN', 'SUPER_ADMIN'].includes(actor.user.role) && domainModuleAllowed(actor, domain);

function stationPolicy(store: Store, stationId: string, domain: StationPolicy['domain']): StationPolicy {
  return store.policies?.find(item => item.domain === domain && item.stationId === stationId)
    ?? { domain, stationId, revision: 0, rules: [] };
}

export function activeStationPolicy(db: NewsroomDatabase, stationId: string | undefined, domain: StationPolicy['domain'], hold = false) {
  if (!stationId) return stationPolicy(empty, '', domain);
  const raw = hold ? db.lockMeta(STORE_KEY, JSON.stringify(empty)) : db.getMeta(STORE_KEY);
  return stationPolicy(readStore(raw), stationId, domain);
}
const canManage = (auth: AuthContext, domain: 'news'|'programmes') => domainModuleAllowed(auth, domain) && (domain === 'news'
  ? auth.can('news.edit_any') || auth.can('news.edit_own') || auth.can('news.create')
  : auth.can('programs.manage') || auth.can('episodes.edit'));
const canReview = (auth: AuthContext, domain: 'news'|'programmes') => domainModuleAllowed(auth, domain) && (domain === 'news'
  ? auth.can('news.review') || auth.can('news.approve')
  : auth.can('programs.manage'));
const prunePromptHistory = (prompt: PromptRecord) => {
  while (prompt.versions.length >= MAX_VERSIONS_PER_PROMPT) {
    const idx = prompt.versions.findIndex(v => v.number !== prompt.activeVersion && (v.status === 'rejected' || v.status === 'superseded'));
    if (idx < 0) break;
    prompt.versions.splice(idx, 1);
  }
};

/**
 * Resolve the active, published newsroom instructions immediately before an assistant call.
 * Exemplar text is excluded unless the caller passes an explicit per-call consent flag and the
 * actor has review authority for that workspace. This function never returns drafts or private
 * review notes and performs no provider call.
 */
export function currentStudioEditorialGuidance(db: NewsroomDatabase, actor: AuthContext,
  workspace: 'news'|'programmes', options: { includeApprovedExemplars?: boolean } = {}) {
  const scope = actorScope(actor, workspace);
  if (!scope || !(canManage(actor, workspace) || canReview(actor, workspace))) return { revision: 0, instructions: [], exemplars: [] as { title: string; material: string }[] };
  const store = readStore(db.getMeta(STORE_KEY));
  const candidates = store.prompts.filter(prompt => prompt.domain === workspace && sameScope(prompt.scope, scope) && prompt.activeVersion !== null)
    .map(prompt => {
      const version = prompt.versions.find(item => item.number === prompt.activeVersion && item.status === 'published');
      return version ? { key: prompt.key, title: version.title, version: version.number, body: version.body } : null;
    }).filter((item): item is NonNullable<typeof item> => item !== null).slice(0, 8);
  let remaining = 12_000;
  const instructions = candidates.flatMap(item => {
    if (remaining <= 0) return [];
    const body = item.body.slice(0, remaining); remaining -= body.length;
    return [{ ...item, body }];
  });
  const exemplars = options.includeApprovedExemplars === true && canReview(actor, workspace)
    ? store.exemplars.filter(item => item.domain === workspace && item.status === 'approved' && sameScope(item.scope, scope))
      .slice(-3).map(({ title, material }) => ({ title, material: redactEditorialExcerpt(material) })) : [];
  return { revision: store.revision, instructions, exemplars };
}

function resolveActor(db: NewsroomDatabase, initial: AuthContext, hold = false) {
  const session = db.getSession(initial.sessionId, hold);
  if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) return null;
  const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, hold);
  if (!actor || actor.user.stationId !== initial.user.stationId || actor.user.departmentId !== initial.user.departmentId || actor.user.role !== initial.user.role) return null;
  return actor;
}
function actorScope(actor: AuthContext, domain: 'news'|'programmes') {
  const stationId = actor.user.stationId;
  const departmentId = actor.user.departmentId;
  if (!stationId || !departmentId) return null;
  return { domain, stationId, departmentId };
}
function visibleStore(store: Store, actor: AuthContext) {
  const prompts = store.prompts.filter(p => {
    const scope = actorScope(actor, p.domain);
    return !!scope && sameScope(p.scope, scope) && (canManage(actor, p.domain) || canReview(actor, p.domain));
  }).map(p => ({
    ...p, versions: p.versions.map(({ createdBy, publishedBy: _publishedBy, ...v }) => ({
      ...v, canPublish: v.status === 'draft' && !!createdBy && createdBy !== actor.user.id && canReview(actor, p.domain),
    })),
    canEdit: canManage(actor, p.domain),
  }));
  const exemplars = store.exemplars.filter(e => {
    const scope = actorScope(actor, e.domain);
    return !!scope && sameScope(e.scope, scope) && (canManage(actor, e.domain) || canReview(actor, e.domain));
  })
    .filter(e => e.status === 'approved' || e.submittedBy === actor.user.id || canReview(actor, e.domain))
    .map(({ sourceRef: _sourceRef, submittedBy: _submittedBy, reviewedBy: _reviewedBy, reviewNote: _reviewNote, ...e }) => ({
      ...e, title: redactEditorialExcerpt(e.title).slice(0, 120), rationale: redactEditorialExcerpt(e.rationale).slice(0, 800),
      material: e.status === 'approved' || store.exemplars.some(sample => sample.id === e.id && sample.submittedBy === actor.user.id) || canReview(actor, e.domain) ? e.material : '',
    }));
  const scopedReviews = store.reviews.filter(r => {
    const scope = actorScope(actor, r.domain);
    return !!scope && sameScope(r.scope, scope) && (canReview(actor, r.domain) || r.reviewedBy === actor.user.id);
  });
  const comparisons = (['news','programmes'] as const).flatMap(domain => {
    const scope = actorScope(actor, domain); if (!scope || !canReview(actor, domain)) return [];
    const rows = scopedReviews.filter(r => sameScope(r.scope, scope));
    const bySampleSet = new Map<string, QualityReview[]>();
    rows.forEach(row => bySampleSet.set(row.sampleSetId, [...(bySampleSet.get(row.sampleSetId) ?? []), row]));
    return [...bySampleSet.entries()].map(([sampleSetId, setReviews]) => {
      const runs = new Map<string, QualityReview[]>();
      setReviews.forEach(row => {
        const key = JSON.stringify(row.evaluation);
        runs.set(key, [...(runs.get(key) ?? []), row]);
      });
      const reviewedSamples = new Set(setReviews.flatMap(row => row.sampleIds));
      return { scope, sampleCount: reviewedSamples.size, runs: [...runs.values()].map(runReviews => ({
        evaluation: runReviews[0].evaluation, ...summarizeQuality(runReviews),
      })) };
    });
  });
  const aggregates = (['news','programmes'] as const).flatMap(domain => {
    const scope = actorScope(actor, domain); if (!scope || !canReview(actor, domain)) return [];
    return [{ scope, ...summarizeQuality(scopedReviews.filter(review => review.domain === domain && sameScope(review.scope, scope))) }];
  });
  const policies = (['news', 'programmes'] as const).filter(domain => canSetPolicy(actor, domain))
    .map(domain => stationPolicy(store, actor.user.stationId!, domain));
  return { revision: store.revision, ...(policies.length && { policies }), scopes: { news: actorScope(actor, 'news'), programmes: actorScope(actor, 'programmes') }, prompts, exemplars, aggregates, comparisons, permissions: {
    news: { manage: canManage(actor, 'news'), review: canReview(actor, 'news') },
    programmes: { manage: canManage(actor, 'programmes'), review: canReview(actor, 'programmes') },
  } };
}

/** Editorial governance storage is scoped to the authenticated station and department. Mutations are CAS protected and audited. */
export function aiStudioGovernanceRouter(db: NewsroomDatabase) {
  const router = Router();
  router.use(requireAuth);
  router.get('/guidance', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const domain = z.enum(['news','programmes']).safeParse(req.query.domain);
    if (!domain.success || Object.keys(req.query).some(key => key !== 'domain')) return res.status(400).json({ success: false, code: 'AI_STUDIO_DOMAIN', error: 'حدد نطاق الأخبار أو البرامج.' });
    try {
      const result = db.transaction(() => {
        const actor = resolveActor(db, req.auth!, true);
        if (!actor || !(canManage(actor, domain.data) || canReview(actor, domain.data))) return null;
        const current = currentStudioEditorialGuidance(db, actor, domain.data);
        const policy = activeStationPolicy(db, actor.user.stationId, domain.data);
        if (policy.rules.length) current.instructions.unshift({ key: 'station-policy', title: 'سياسات المحطة',
          version: policy.revision, body: policyPrompt(policy.rules) });
        return current;
      });
      if (!result) return res.status(403).json({ success: false, code: 'AI_STUDIO_FORBIDDEN', error: 'لا تتوفر تعليمة منشورة لهذا النطاق.' });
      return res.json({ success: true, data: { revision: result.revision, instructions: result.instructions } });
    } catch { return res.status(503).json({ success: false, code: 'AI_STUDIO_UNAVAILABLE', error: 'تعذّر قراءة التعليمات المنشورة.' }); }
  });
  router.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = db.transaction(() => {
        const actor = resolveActor(db, req.auth!, true); if (!actor) return null;
        const store = readStore(db.getMeta(STORE_KEY));
        return visibleStore(store, actor);
      });
      if (!result) return res.status(403).json({ success: false, code: 'AI_STUDIO_SCOPE', error: 'تعذّر التحقق من نطاق المحطة والقسم.' });
      return res.json({ success: true, data: result });
    } catch { return res.status(503).json({ success: false, code: 'AI_STUDIO_UNAVAILABLE', error: 'تعذّرت قراءة حوكمة الاستوديو.' }); }
  });
  router.post('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const input = promptAction.safeParse(req.body);
    if (!req.is('application/json') || Object.keys(req.query).length || !input.success) return res.status(400).json({ success: false, code: 'AI_STUDIO_INVALID', error: 'راجع بيانات الإجراء والنسخة والنطاق.' });
    try {
      const result = db.transaction(() => {
        const actor = resolveActor(db, req.auth!, true); if (!actor) return { kind: 'forbidden' as const };
        const store = readStore(db.lockMeta(STORE_KEY, JSON.stringify(empty)));
        const now = new Date().toISOString();
        const command = input.data;
        if (command.action === 'publish-policy') {
          const { domain, stationId, rules, revision } = command;
          if (stationId !== actor.user.stationId || !canSetPolicy(actor, domain)) return { kind: 'forbidden' as const };
          const previous = stationPolicy(store, stationId, domain);
          if (previous.revision !== revision) return { kind: 'changed' as const };
          store.policies = [...(store.policies ?? []).filter(item => item !== previous),
            { stationId, domain, rules, revision: revision + 1 }];
          store.revision++;
          recordAuditEntry(db, actor.user, 'AI_EDITORIAL_POLICY_PUBLISHED', 'AI_EDITORIAL_POLICY', stationId, 'INFO',
            `نشر سياسة ${domain} · نسخة ${revision + 1} · عدد القواعد ${rules.length} · مقيّدة ${rules.filter(rule => rule.action === 'supervisor').length}`, req.ip);
        } else if (command.action === 'save-draft') {
          const { key, title, domain, scope, body, expectedRevision } = command;
          const ownedScope = actorScope(actor, domain);
          if (!ownedScope || !sameScope(scope, ownedScope) || !canManage(actor, domain)) return { kind: 'forbidden' as const };
          let prompt = store.prompts.find(p => p.key === key && sameScope(p.scope, scope));
          if ((prompt?.revision ?? 0) !== expectedRevision) return { kind: 'changed' as const };
          if (!prompt) {
            if (store.prompts.length >= MAX_PROMPTS) return { kind: 'capacity' as const };
            prompt = { key, title, domain, scope, revision: 0, versions: [], activeVersion: null, changedAt: now }; store.prompts.push(prompt);
          }
          prunePromptHistory(prompt);
          if (prompt.versions.length >= MAX_VERSIONS_PER_PROMPT) return { kind: 'capacity' as const };
          const number = (prompt.versions.at(-1)?.number ?? 0) + 1;
          prompt.versions.push({ number, title, body: contentSafe(body), status: 'draft', createdAt: now, createdBy: actor.user.id });
          if (prompt.activeVersion === null) prompt.title = title;
          prompt.revision++; prompt.changedAt = now; store.revision++;
          recordAuditEntry(db, actor.user, 'AI_STUDIO_PROMPT_DRAFT_SAVED', 'AI_STUDIO_PROMPT', key, 'INFO', `حفظ مسودة تعليمة تحريرية ${key}، النسخة ${number}`, req.ip);
        } else if (command.action === 'publish' || command.action === 'reject' || command.action === 'revert') {
          const scope = actorScope(actor, command.domain);
          const prompt = scope && store.prompts.find(p => p.key === command.key && p.domain === command.domain && sameScope(p.scope, scope));
          if (!scope || !sameScope(scope, command.scope) || !prompt || !canReview(actor, command.domain)) return { kind: 'forbidden' as const };
          if (prompt.revision !== command.expectedRevision) return { kind: 'changed' as const };
          if (command.action !== 'revert') {
            const candidate = prompt.versions.find(v => v.number === command.version && v.status === 'draft');
            if (!candidate) return { kind: 'missing' as const };
            if (!candidate.createdBy || candidate.createdBy === actor.user.id) return { kind: 'independent' as const };
            if (command.action === 'reject') {
              candidate.status = 'rejected';
              candidate.rejectedAt = now;
              // Keep a rejected proposal out of the heading while retaining its version for review.
              const remaining = prompt.versions.filter(v => v.status === 'draft').at(-1)
                ?? prompt.versions.find(v => v.number === prompt.activeVersion);
              if (remaining) prompt.title = remaining.title;
            } else {
              prompt.versions = prompt.versions.map(v => v.number === command.version ? { ...v, status: 'published', publishedAt: now, publishedBy: actor.user.id } : v.status === 'published' ? { ...v, status: 'superseded' } : v);
              prompt.activeVersion = command.version;
              prompt.title = candidate.title;
            }
          } else {
            const source = prompt.versions.find(v => v.number === command.version && (v.status === 'published' || v.status === 'superseded'));
            if (!source) return { kind: 'missing' as const };
            prunePromptHistory(prompt);
            if (prompt.versions.length >= MAX_VERSIONS_PER_PROMPT) return { kind: 'capacity' as const };
            const number = (prompt.versions.at(-1)?.number ?? 0) + 1;
            if (prompt.activeVersion === null) prompt.title = source.title;
            prompt.versions.push({ number, title: source.title, restoredFrom: source.number, body: source.body, status: 'draft', createdAt: now, createdBy: actor.user.id });
          }
          prompt.revision++; prompt.changedAt = now; store.revision++;
          const [actionType, detail] = command.action === 'publish'
            ? ['AI_STUDIO_PROMPT_PUBLISHED', `اعتماد ونشر النسخة ${command.version}`]
            : command.action === 'reject'
              ? ['AI_STUDIO_PROMPT_REJECTED', `رفض مسودة النسخة ${command.version}`]
              : ['AI_STUDIO_PROMPT_REVERTED', `استرجاع النسخة ${command.version} في المسودة ${prompt.versions.at(-1)!.number}`];
          recordAuditEntry(db, actor.user, actionType,
            'AI_STUDIO_PROMPT', prompt.key, 'INFO', `${detail} · ${command.domain} · ${scope.stationId} · ${scope.departmentId}`, req.ip);
        } else if (command.action === 'submit-exemplar') {
          const scope = actorScope(actor, command.domain);
          if (!scope || !sameScope(command.scope, scope) || !canManage(actor, command.domain)) return { kind: 'forbidden' as const };
          if (store.exemplars.length >= MAX_EXEMPLARS) return { kind: 'capacity' as const };
          const exemplar: EditorialExemplar = { id: randomUUID(), title: contentSafe(command.title), domain: command.domain, scope, material: redactEditorialExcerpt(contentSafe(command.material)), rationale: contentSafe(command.rationale), ...(command.sourceRef && { sourceRef: contentSafe(command.sourceRef) }), revision: 1, status: 'pending', submittedBy: actor.user.id, submittedAt: now };
          store.exemplars.push(exemplar); store.revision++;
          recordAuditEntry(db, actor.user, 'AI_STUDIO_EXEMPLAR_SUBMITTED', 'AI_STUDIO_EXEMPLAR', exemplar.id, 'INFO', 'إيداع مثال تحريري للمراجعة', req.ip);
        } else if (command.action === 'review-exemplar') {
          const exemplar = store.exemplars.find(e => e.id === command.id);
          const scope = exemplar ? actorScope(actor, exemplar.domain) : null;
          if (!exemplar || !scope || !sameScope(exemplar.scope, scope) || !canReview(actor, exemplar.domain)) return { kind: 'forbidden' as const };
          if (exemplar.revision !== command.expectedRevision || exemplar.status !== 'pending') return { kind: 'changed' as const };
          if (!exemplar.submittedBy || exemplar.submittedBy === actor.user.id) return { kind: 'independent' as const };
          exemplar.status = command.decision === 'approve' ? 'approved' : 'rejected'; exemplar.revision++;
          exemplar.reviewedBy = actor.user.id; exemplar.reviewedAt = now; exemplar.reviewNote = contentSafe(command.note); store.revision++;
          recordAuditEntry(db, actor.user, 'AI_STUDIO_EXEMPLAR_REVIEWED', 'AI_STUDIO_EXEMPLAR', exemplar.id, 'INFO', `مراجعة مثال تحريري: ${command.decision}`, req.ip);
        } else {
          const exemplarIds = new Set(store.exemplars.filter(e => { const scope = actorScope(actor, e.domain); return e.status === 'approved' && command.sampleIds.includes(e.id) && !!scope && sameScope(e.scope, scope); }).map(e => e.id));
          const eligible = command.sampleIds.filter(id => exemplarIds.has(id));
          if (eligible.length !== command.sampleIds.length) return { kind: 'missing' as const };
          const domain = store.exemplars.find(e => e.id === eligible[0])!.domain;
          const scope = actorScope(actor, domain);
          if (!scope || !canReview(actor, domain) || eligible.some(id => { const e = store.exemplars.find(v => v.id === id)!; return e.domain !== domain || !sameScope(e.scope, scope); })) return { kind: 'forbidden' as const };
          const prompt = command.evaluation.promptKey && command.evaluation.promptVersion
            ? store.prompts.find(p => p.key === command.evaluation.promptKey && p.domain === domain && sameScope(p.scope, scope)) : undefined;
          if (command.evaluation.promptKey && (!prompt || !prompt.versions.some(v => v.number === command.evaluation.promptVersion && v.publishedAt))) return { kind: 'missing' as const };
          const sortedIds = [...eligible].sort();
          const sampleSetId = createHash('sha256').update(JSON.stringify([domain, scope, sortedIds])).digest('hex');
          const review: QualityReview = { id: randomUUID(), sampleIds: sortedIds, sampleSetId, domain, scope, evaluation: command.evaluation, rubric: command.rubric, note: contentSafe(command.note), reviewedBy: actor.user.id, reviewedAt: now };
          if (store.reviews.length >= MAX_REVIEWS) return { kind: 'capacity' as const };
          store.reviews.push(review); store.revision++;
          recordAuditEntry(db, actor.user, 'AI_STUDIO_QUALITY_REVIEWED', 'AI_STUDIO_QUALITY_REVIEW', review.id, 'INFO', `مراجعة جودة تحريرية لعينة من ${eligible.length} أمثلة`, req.ip);
        }
        db.setMeta(STORE_KEY, JSON.stringify(store));
        return { kind: 'saved' as const, data: visibleStore(store, actor) };
      });
      if (result.kind === 'independent') return res.status(403).json({ success: false, code: 'AI_STUDIO_INDEPENDENT_REVIEW', error: 'يجب أن يراجع هذه المسودة شخص آخر في المحطة والقسم نفسيهما.' });
      if (result.kind === 'forbidden') return res.status(403).json({ success: false, code: 'AI_STUDIO_FORBIDDEN', error: 'لا تسمح صلاحياتك بهذا الإجراء في هذا النطاق.' });
      if (result.kind === 'changed') return res.status(409).json({ success: false, code: 'AI_STUDIO_STALE', error: 'تغيّرت النسخة أو حالة المثال. أعد القراءة قبل المتابعة.' });
      if (result.kind === 'missing') return res.status(404).json({ success: false, code: 'AI_STUDIO_TARGET', error: 'العينة أو النسخة غير متاحة لهذا الإجراء.' });
      if (result.kind === 'capacity') return res.status(409).json({ success: false, code: 'AI_STUDIO_CAPACITY', error: 'بلغت هذه المكتبة حدّ السجلات. راجع المسؤول قبل الإضافة.' });
      return res.json({ success: true, data: result.data });
    } catch { return res.status(503).json({ success: false, code: 'AI_STUDIO_UNAVAILABLE', error: 'تعذّر تأكيد حفظ التغيير.' }); }
  });
  return router;
}
