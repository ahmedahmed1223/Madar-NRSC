import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { currentBusinessActor, requireAuth } from './auth';
import type { NewsroomDatabase } from './db';
import { BusinessWriteError } from './postgres/businessCommands';
import { recordAuditEntry } from './businessAudit';
import { episodeProgrammeAiAccess } from './episodeResearch';

const entityId = z.string().regex(ENTITY_ID_PATTERN);
const proposal = z.object({
  key: z.string().min(1).max(180).regex(/^[a-zA-Z0-9:_-]+$/),
  title: z.string().trim().min(1).max(180),
  detail: z.string().trim().max(1200),
  department: z.string().trim().min(1).max(80),
  source: z.enum(['episode', 'rundown', 'research']),
}).strict();
const saveSchema = z.object({ episodeVersion: z.number().int().positive(), proposals: z.array(proposal).min(1).max(30)
  .refine(rows => new Set(rows.map(row => row.key)).size === rows.length) }).strict();
const MAX_SAVED_DRAFTS = 100;

export interface ProgrammeTaskDraft extends z.output<typeof proposal> {
  id: string;
  episodeId: string;
  programId: string;
  ownerId: string;
  stationId?: string;
  episodeVersion: number;
  status: 'DRAFT';
  updatedAt: string;
}

function metadataKey(userId: string, episodeId: string) {
  return `programme-studio-drafts:${userId}:${episodeId}`;
}

function readDrafts(db: NewsroomDatabase, userId: string, episodeId: string): ProgrammeTaskDraft[] {
  const value = db.getMeta(metadataKey(userId, episodeId));
  if (!value) return [];
  try {
    const rows: unknown = JSON.parse(value);
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => row && row.ownerId === userId && row.episodeId === episodeId && row.status === 'DRAFT') as ProgrammeTaskDraft[];
  } catch { return []; }
}

export function mergeProgrammeTaskDrafts(current: ProgrammeTaskDraft[], proposals: z.output<typeof proposal>[], scope: {
  episodeId: string; programId: string; ownerId: string; stationId?: string; episodeVersion: number; updatedAt: string;
}): ProgrammeTaskDraft[] {
  const byKey = new Map(current.filter(draft => draft.ownerId === scope.ownerId && draft.episodeId === scope.episodeId)
    .map(draft => [draft.key, draft]));
  for (const row of proposals) {
    const previous = byKey.get(row.key);
    byKey.set(row.key, {
      ...row,
      id: previous?.id || `psd_${createHash('sha256').update(`${scope.episodeId}:${row.key}`).digest('hex')}`,
      episodeId: scope.episodeId,
      programId: scope.programId,
      ownerId: scope.ownerId,
      stationId: scope.stationId,
      episodeVersion: scope.episodeVersion,
      status: 'DRAFT',
      updatedAt: scope.updatedAt,
    });
  }
  return [...byKey.values()];
}

function scope(db: NewsroomDatabase, userId: string, sessionId: string, episodeId: string, write: boolean) {
  const auth = currentBusinessActor(db, { userId, sessionId });
  if (!auth) throw new BusinessWriteError(401, 'انتهت صلاحية الجلسة. سجّل الدخول مجددًا.');
  const access = episodeProgrammeAiAccess(db, auth, episodeId);
  if (!access) throw new BusinessWriteError(404, 'الحلقة غير متاحة ضمن نطاقك.');
  if (write && (!auth.can('episodes.edit') || !auth.moduleAllowsNewWork?.('programmeAi', access.station ?? undefined))) {
    throw new BusinessWriteError(403, 'تتطلب مسودات الإنتاج صلاحية تعديل الحلقات وإتاحة إعداد البرامج في محطتك.');
  }
  return { auth, ...access };
}

/** Persist review-only proposals; this route never creates or assigns an operational task. */
export function programmeStudioDraftsRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.get('/:episodeId/drafts', requireAuth, (req, res) => {
    const parsedId = entityId.safeParse(req.params.episodeId);
    if (!parsedId.success || Object.keys(req.query).length) throw new BusinessWriteError(400, 'معرّف الحلقة غير صالح.');
    const result = db.transaction(() => {
      const { auth, episode, station } = scope(db, req.auth!.user.id, req.auth!.sessionId, parsedId.data, false);
      return { episodeVersion: episode.v, drafts: readDrafts(db, auth.user.id, episode.id).map(draft => ({ ...draft, stationId: draft.stationId || station || undefined })) };
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: result });
  });

  router.post('/:episodeId/drafts', requireAuth, (req, res) => {
    const parsedId = entityId.safeParse(req.params.episodeId);
    const body = saveSchema.safeParse(req.body);
    if (!parsedId.success || !body.success) throw new BusinessWriteError(400, 'بيانات مسودات الإنتاج غير صالحة.');
    const result = db.transaction(() => {
      const { auth, episode, program, station } = scope(db, req.auth!.user.id, req.auth!.sessionId, parsedId.data, true);
      // The transaction locks the global revision on Postgres; this owner/episode metadata lock
      // also makes read/merge/write atomic for retries and competing clients.
      if (episode.v !== body.data.episodeVersion) throw new BusinessWriteError(409, 'تغيّرت نسخة الحلقة. أعد قراءة المسودات قبل الحفظ.');
      const key = metadataKey(auth.user.id, episode.id);
      db.lockMeta(key, '[]');
      const drafts = mergeProgrammeTaskDrafts(readDrafts(db, auth.user.id, episode.id), body.data.proposals, {
        episodeId: episode.id, programId: program?.id || String(episode.d.programId || ''), ownerId: auth.user.id,
        stationId: station || undefined, episodeVersion: episode.v, updatedAt: new Date().toISOString(),
      });
      if (drafts.length > MAX_SAVED_DRAFTS) throw new BusinessWriteError(400, 'وصلت مسودات الإنتاج المحفوظة إلى الحد. راجع المسودات السابقة أولًا.');
      db.setMeta(metadataKey(auth.user.id, episode.id), JSON.stringify(drafts));
      recordAuditEntry(db, auth.user, 'PROGRAMME_STUDIO_DRAFTS_SAVED', 'EPISODE', episode.id, 'INFO',
        `حفظ ${body.data.proposals.length} مسودة إنتاج للمراجعة دون إنشاء تكليف أو إسناد`, req.ip);
      return { episodeVersion: episode.v, drafts };
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: result });
  });
  return router;
}
