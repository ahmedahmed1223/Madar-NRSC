import { Router } from 'express';
import { z } from 'zod';
import { foldArabic, matchesSearch, parseQuery } from '../shared/arabicSearch';
import { assistanceFor, citedExtracts } from '../shared/editorialAssistance';
import { SINGLETON_ID } from '../shared/collections';
import { ENTITY_ID_PATTERN, type EntityRow } from '../shared/collections';
import type { StudioEvidenceHit, StudioEvidenceKind, StudioEvidenceWorkspace } from '../shared/studioEvidence';
import { recordedNewsDate } from '../shared/coverageSourceDate';
import { isUnderEmbargo } from '../shared/newsWorkflow';
import { redactEditorialExcerpt } from '../shared/aiStudioGovernance';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { coverageRecordAccess } from './coverageAccess';
import type { NewsroomDatabase } from './db';
import { BusinessWriteError } from './postgres/businessCommands';
import type { CloudEvidenceIndex } from './asyncEvidenceIndex';
import { rankLocalEvidence, replayEvidenceRanking, type EvidenceLocalScorer, type EvidenceReplay } from './studioEvidenceReplay';

const id = z.string().regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..');
const querySchema = z.string().trim().min(2).max(100);
const clean = (value: unknown, max = 1200) => typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
const searchable = (query: string, ...parts: unknown[]) => {
  return matchesSearch(query, ...parts.map(value => clean(value, 5000)));
};
const snippet = (query: string, text: string) => {
  const position = text ? foldArabic(text).indexOf(foldArabic(query).split(' ')[0] || '') : -1;
  return text.length <= 220 ? text : text.slice(Math.max(0, (position < 0 ? 0 : position) - 70), Math.max(0, (position < 0 ? 0 : position) - 70) + 220) + '…';
};
const kindPath: Record<StudioEvidenceKind, string> = { news: '/news/', wire: '/wires/', story: '/stories/', episode: '/episodes/', program: '/programs/' };
const groundingStatuses = new Set(['APPROVED', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED']);
const SCAN_CAP = 2_000;
const flagged = (d: Record<string, unknown>) => d.isPrivate === true || d.private === true || d.isSensitive === true || d.confidential === true ||
  d.privateMessageMedia !== undefined || d.rightsRestricted === true || (d.rights && typeof d.rights === 'object' && (d.rights as { status?: unknown }).status === 'RESTRICTED') ||
  ['restricted', 'confidential', 'classified'].includes(String(d.sensitivity || d.classification || '').toLowerCase());

function publishedExcerpt(row: EntityRow) {
  const data = row.d as Record<string, unknown>;
  if (data.status !== 'PUBLISHED' || flagged(data) || isUnderEmbargo(data as never)) return;
  const title = redactEditorialExcerpt(clean(data.title, 160));
  const text = redactEditorialExcerpt(clean(data.summary || data.content, 900));
  return title && text ? { title, text } : undefined;
}

export const publishedStudioEvidenceSelection = z.strictObject({
  confirmed: z.literal(true),
  references: z.array(z.strictObject({ kind: z.literal('news'), id, version: z.int().min(1) })).min(1).max(6),
}).refine(value => new Set(value.references.map(reference => reference.id)).size === value.references.length);

/** Only published newsroom copy with the exact visible revision is eligible for explicit external submission. */
export function resolvePublishedStudioEvidence(db: NewsroomDatabase, auth: AuthContext,
  references: z.infer<typeof publishedStudioEvidenceSelection>['references']) {
  const access = coverageRecordAccess(db, auth);
  const resolved = [];
  for (const reference of references) {
    const row = db.getRow('news', reference.id);
    if (!row || row.v !== reference.version || !access.canRead('news', row)) return null;
    const excerpt = publishedExcerpt(row);
    if (!excerpt) return null;
    resolved.push({ id: row.id, version: row.v, ...excerpt });
  }
  return resolved;
}

export type WorkspaceEvidenceInput =
  | { kind: 'news'; id: string; version: number }
  | { kind: 'wire'; id: string; version: number }
  | { kind: 'transcript'; materialId: string; title: string; startMs?: number | null; quote: string };

function formatCueMs(ms?: number | null) {
  if (ms === undefined || ms === null || !Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Resolves authorized published news, wire excerpts, and Mashhad transcript citations for AI Workspace. */
export function resolveWorkspaceEvidence(
  db: NewsroomDatabase,
  auth: AuthContext,
  references: readonly WorkspaceEvidenceInput[],
): { id: string; version: number; title: string; text: string }[] | null {
  const access = coverageRecordAccess(db, auth);
  const resolved: { id: string; version: number; title: string; text: string }[] = [];
  for (const reference of references) {
    if (reference.kind === 'news') {
      const row = db.getRow('news', reference.id);
      if (!row || row.v !== reference.version || !access.canRead('news', row)) return null;
      const excerpt = publishedExcerpt(row);
      if (!excerpt) return null;
      resolved.push({ id: row.id, version: row.v, ...excerpt });
    } else if (reference.kind === 'wire') {
      const row = db.getRow('wires', reference.id);
      if (!row || row.v !== reference.version || !access.canRead('wires', row)) return null;
      const data = row.d as Record<string, unknown>;
      if (flagged(data)) return null;
      const title = redactEditorialExcerpt(clean(data.title, 160));
      const text = redactEditorialExcerpt(clean(data.summary, 900));
      if (!title || !text) return null;
      resolved.push({ id: row.id, version: row.v, title: `برقية: ${title}`, text });
    } else {
      if (auth.moduleAllowed?.('media') === false || !auth.can('media.view')) return null;
      const cue = formatCueMs(reference.startMs ?? null);
      const title = redactEditorialExcerpt(clean(reference.title, 180));
      const quote = redactEditorialExcerpt(clean(reference.quote, 500));
      if (!title || !quote) return null;
      resolved.push({
        id: reference.materialId,
        version: 1,
        title: `تفريغ مَشهد: ${title}${cue ? ` [${cue}]` : ''}`,
        text: quote,
      });
    }
  }
  return resolved;
}

function hit(row: EntityRow, kind: StudioEvidenceKind, query: string, title: unknown, body: unknown, extra: Partial<StudioEvidenceHit> = {}): StudioEvidenceHit {
  // Wire titles and attribution have separate fields. Keep this preview for the actual text.
  const text = kind === 'wire' ? clean(body, 4000) : [title, body].map(value => clean(value)).filter(Boolean).join(' — ');
  return { id: row.id, kind, title: clean(title, 300) || 'مادة بلا عنوان', excerpt: snippet(query, text),
    href: kindPath[kind] + encodeURIComponent(row.id), version: row.v, ...extra };
}

export function searchStudioEvidence(db: NewsroomDatabase, auth: AuthContext, workspace: StudioEvidenceWorkspace, contextId: string | undefined, query: string, limit = 12) {
  const access = coverageRecordAccess(db, auth);
  if (workspace === 'newsroom' && contextId && !access.canRead('stories', db.getRow('stories', contextId))) throw new BusinessWriteError(404, 'التغطية غير متاحة.');
  if (workspace === 'programmes' && contextId && !access.canRead('episodes', db.getRow('episodes', contextId))) throw new BusinessWriteError(404, 'الحلقة غير متاحة.');
  const found: StudioEvidenceHit[] = [];
  const collections = workspace === 'newsroom' ? ['news', 'wires', 'stories'] as const : ['news', 'wires', 'stories', 'episodes', 'programs'] as const;
  const bounded = Object.fromEntries(collections.map(collection => {
    const rows = db.listCollection(collection, { limit: SCAN_CAP + 1 });
    return [collection, { rows: rows.slice(0, SCAN_CAP), partial: rows.length > SCAN_CAP }];
  })) as Record<typeof collections[number], { rows: EntityRow[]; partial: boolean }>;
  const partial = Object.values(bounded).some(page => page.partial);
  const approvedWireIds = new Set(bounded.news.rows.flatMap(row => access.canRead('news', row as EntityRow) &&
    groundingStatuses.has(String(row.d?.status)) && !isUnderEmbargo(row.d as never) && typeof row.d?.wireId === 'string' ? [row.d.wireId] : []));
  for (const row of bounded.news.rows) {
    if (!access.canRead('news', row as EntityRow) || !searchable(query, row.d?.title, row.d?.summary, row.d?.content)) continue;
    const data = row.d as Record<string, unknown>;
    const wireId = typeof data.wireId === 'string' && id.safeParse(data.wireId).success ? data.wireId : undefined;
    const wire = wireId ? db.getRow('wires', wireId) : null;
    const sourceRow = access.canRead('wires', wire) ? wire : null;
    const date = recordedNewsDate(data.eventDate);
    const unshareable = flagged(data) || isUnderEmbargo(data as never) || !groundingStatuses.has(String(data.status));
    found.push(hit(row as EntityRow, 'news', query, data.title, data.summary || data.content, {
      source: sourceRow ? clean(sourceRow.d?.sourceName, 160) : undefined,
      eventDate: date?.value,
      publishedAt: clean(data.publishDate, 80) || undefined,
      publishedExcerpt: publishedExcerpt(row),
      relatedArticleId: workspace === 'newsroom' && row.d?.storyId === contextId ? row.id : undefined,
      canAttach: !unshareable, attachReason: unshareable ? (isUnderEmbargo(data as never) ? 'المادة تحت الحظر.' : flagged(data) ? 'المادة خاصة أو خاضعة لقيد مشاركة.' : 'يجب اعتماد الخبر قبل استخدامه في المساعد.') : undefined,
    }));
  }
  for (const row of bounded.wires.rows) {
    if (!access.canRead('wires', row as EntityRow) || !searchable(query, row.d?.title, row.d?.summary, row.d?.sourceName)) continue;
    const restricted = flagged(row.d as Record<string, unknown>);
    found.push(hit(row as EntityRow, 'wire', query, row.d?.title, row.d?.summary, { source: clean(row.d?.sourceName, 160) || undefined,
      publishedAt: clean(row.d?.publishedAt, 80) || undefined, retrievedAt: clean(row.d?.fetchedAt, 80) || undefined,
      canAttach: !restricted && approvedWireIds.has(row.id), attachReason: restricted ? 'المادة خاصة أو خاضعة لقيد مشاركة.' : approvedWireIds.has(row.id) ? undefined : 'المادة المصدرية غير مرتبطة بخبر معتمد.' }));
  }
  for (const row of bounded.stories.rows) {
    if (!access.canRead('stories', row as EntityRow) || !searchable(query, row.d?.title, row.d?.description, row.d?.keywords)) continue;
    const restricted = flagged(row.d as Record<string, unknown>);
    found.push(hit(row as EntityRow, 'story', query, row.d?.title, row.d?.description, { canAttach: !restricted, attachReason: restricted ? 'المادة خاصة أو خاضعة لقيد مشاركة.' : undefined }));
  }
  if (workspace === 'programmes') {
    for (const row of bounded.episodes.rows) {
      if (!access.canRead('episodes', row as EntityRow) || !searchable(query, row.d?.title, row.d?.description, row.d?.discussionTopics, row.d?.introScript)) continue;
      const restricted = flagged(row.d as Record<string, unknown>);
      found.push(hit(row as EntityRow, 'episode', query, row.d?.title, row.d?.description || row.d?.discussionTopics, { source: clean(row.d?.programName, 160) || undefined,
        canAttach: !restricted, attachReason: restricted ? 'المادة خاصة أو خاضعة لقيد مشاركة.' : undefined }));
    }
    for (const row of bounded.programs.rows) {
      if (!access.canRead('programs', row as EntityRow) || !searchable(query, row.d?.name, row.d?.description, row.d?.notes)) continue;
      const restricted = flagged(row.d as Record<string, unknown>);
      found.push(hit(row as EntityRow, 'program', query, row.d?.name, row.d?.description, { source: clean(row.d?.shortName, 160) || undefined,
        canAttach: !restricted, attachReason: restricted ? 'المادة خاصة أو خاضعة لقيد مشاركة.' : undefined }));
    }
  }
  found.sort((a, b) => Number(b.relatedArticleId === undefined) - Number(a.relatedArticleId === undefined) || a.title.localeCompare(b.title, 'ar'));
  return { total: found.length, items: found.slice(0, limit), partial };
}

/** Authorized evidence search (local lexical, optional local scorer, or cloud embeddings) for AI Newsroom and Programs Studio. */
export function studioEvidenceRouter(
  db: NewsroomDatabase,
  replay?: EvidenceReplay,
  scorer?: EvidenceLocalScorer,
  cloudIndex?: CloudEvidenceIndex,
): Router {
  const router = Router();
  router.get('/evidence', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const workspace = z.enum(['newsroom', 'programmes']).safeParse(req.query.workspace);
    const contextId = req.query.storyId ?? req.query.episodeId;
    const parsedContext = contextId === undefined ? undefined : id.safeParse(contextId);
    const query = querySchema.safeParse(req.query.q);
    const limit = z.coerce.number().int().min(1).max(30).catch(12).parse(req.query.limit);
    if (!workspace.success || !query.success || (contextId !== undefined && !parsedContext?.success) || (req.query.storyId && req.query.episodeId)) throw new BusinessWriteError(400, 'طلب البحث عن الأدلة غير صالح.');
    if (workspace.data === 'newsroom' && req.query.episodeId || workspace.data === 'programmes' && req.query.storyId) throw new BusinessWriteError(400, 'معرّف السياق لا يطابق مساحة البحث.');
    const selectedId = parsedContext?.success ? parsedContext.data : undefined;
    const activeScorer: EvidenceLocalScorer | undefined = scorer ?? (cloudIndex?.isAvailable()
      ? (q, passages, signal) => cloudIndex.scoreFor(
        () => currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true),
        q,
        passages,
        signal,
      )
      : undefined);
    // Widen local retrieval only. Never increase the amount sent to a cloud scorer.
    const candidateLimit = scorer && (req.query.ranking === 'semantic' || req.query.ranking === 'hybrid') ? 30 : limit;
    const read = () => db.transaction(() => {
      const auth = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      if (!auth) throw new BusinessWriteError(404, 'التغطية غير متاحة.');
      const result = searchStudioEvidence(db, auth, workspace.data, selectedId, query.data, candidateLimit);
      const scope = { userId: auth.user.id, dbId: db.dbId };
      const items = !activeScorer && replay && req.query.ranking === 'hybrid' && !result.partial
        ? replayEvidenceRanking(replay, { ...scope, workspace: workspace.data }, query.data, result.items) : result.items;
      const minimum = assistanceFor(db.getRow('settings', SINGLETON_ID)?.d?.editorialAssistance, auth.user.stationId).minimumSources;
      return { workspace: workspace.data, contextId: selectedId, scope, query: query.data, minimum,
        total: result.total, items, partial: result.partial };
    });
    let data = read();
    const requested = req.query.ranking === 'semantic' || req.query.ranking === 'hybrid' ? req.query.ranking : 'lexical';
    let applied = 'lexical';
    const parsed = parseQuery(query.data);
    if (scorer && requested !== 'lexical' && data.partial && !parsed.empty && !parsed.phrases.length && !parsed.excluded.length) {
      // Local pilot only. A bounded second window can add published matches without
      // disclosing more passages to an external scorer or holding a DB transaction.
      const candidates = () => db.transaction(() => {
        const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
        if (!actor) throw new BusinessWriteError(404, 'التغطية غير متاحة.');
        const access = coverageRecordAccess(db, actor);
        return db.listCollection('news', { limit: SCAN_CAP + 240 }).slice(SCAN_CAP).flatMap(row => {
          if (!access.canRead('news', row)) return [];
          const excerpt = publishedExcerpt(row);
          return excerpt ? [hit(row, 'news', query.data, excerpt.title, excerpt.text,
            { publishedExcerpt: excerpt, canAttach: true, publishedAt: clean(row.d?.publishDate, 80) || undefined })] : [];
        });
      });
      const extra = candidates();
      if (extra.length) {
        const closed = new AbortController();
        res.once('close', () => closed.abort());
        const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(8000)]);
        const matches: { item: StudioEvidenceHit; score: number }[] = [];
        try {
          for (let i = 0; i < extra.length; i += 30) {
            signal.throwIfAborted();
            const batch = extra.slice(i, i + 30);
            const scores = await Promise.race([
              scorer(data.query, batch.map(({ publishedExcerpt: e }) => e!.title + '. ' + e!.text), signal),
              new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
            ]);
            if (scores.length !== batch.length || scores.some(s => !Number.isFinite(s) || Math.abs(s) > 1)) throw new Error('Invalid local scores');
            batch.forEach((item, index) => {
              if (scores[index] >= 0.8) matches.push({ item, score: scores[index] });
            });
          }
        } catch { matches.length = 0; }
        if (closed.signal.aborted) return;
        data = read();
        if (!signal.aborted && matches.length && JSON.stringify(extra) === JSON.stringify(candidates())) {
          const additions = matches.sort((a, b) => b.score - a.score).map(m => m.item);
          const split = requested === 'hybrid' ? Math.min(3, limit - 1) : 0;
          data.items.splice(split, 0, ...additions);
          data.total += additions.length;
          applied = requested;
        }
      }
    } else if (activeScorer && requested !== 'lexical' && !data.partial) {
      // Never hold an application transaction during inference. Discard scores if any authorized result changed.
      const closed = new AbortController();
      const pending = rankLocalEvidence(activeScorer, data.query, data.items, closed.signal, requested);
      if (pending) {
        res.once('close', () => closed.abort());
        const ranked = await pending;
        if (closed.signal.aborted) return;
        const current = read();
        if (ranked !== data.items && JSON.stringify(current) === JSON.stringify(data)) {
          applied = requested;
          data = { ...current, items: ranked };
        } else data = current;
      }
    }
    const { minimum, ...visible } = data;
    const items = visible.items.slice(0, limit);
    res.json({ data: { ...visible, items, ...(activeScorer && { ranking: { requested, applied } }),
      ...(req.query.digest === '1' && { digest: { minimum, quotes: citedExtracts(items, visible.query, minimum) } }) } });
  });
  return router;
}
