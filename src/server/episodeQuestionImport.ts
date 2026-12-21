import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { normalizeSearchText } from '../shared/arabicSearch';
import { ENTITY_ID_PATTERN, isLockActive, lockIdFor } from '../shared/collections';
import { canImportEpisodeQuestions, type EpisodeQuestionImportConfirmation, type EpisodeQuestionImportPreview, type EpisodeQuestionImportResult, type EpisodeQuestionImportSelection } from '../shared/episodeQuestionImport';
import { episodeGuestList, guestKey, segmentGuests } from '../shared/episodePlan';
import type { Episode, EpisodeQuestion } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { episodeProgrammeAiAccess } from './episodeResearch';
import { episodeBriefIsOnAir } from './offlineAir';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

export const EPISODE_QUESTION_IMPORT_PREFIX = 'episode_question_import:';
const id = z.string().regex(ENTITY_ID_PATTERN);
const checkedText = z.string().trim().min(2).max(220).refine(text =>
  !/[<>]/.test(text) && !Array.from(text).some(char => char.charCodeAt(0) < 32) && !!normalizeSearchText(text));
const selection = z.strictObject({ segmentId: id.optional(), guestId: id.optional(), questions: z.array(checkedText).min(1).max(6) });
const confirmation = selection.extend({ reviewId: z.uuid(), baseV: z.number().int().positive() });
const reviewExpired = () => new BusinessWriteError(409, 'تغيّرت الحلقة أو المراجعة. راجع النسخة المحفوظة مجددًا.', 'QUESTION_REVIEW_STALE');

type StoredReview = { digest: string; expiresAt: string; result?: EpisodeQuestionImportResult };
function episodeAccess(db: NewsroomDatabase, auth: AuthContext, episodeId: string) {
  const granted = id.safeParse(episodeId).success && auth.can('episodes.edit') && episodeProgrammeAiAccess(db, auth, episodeId);
  if (!granted || granted.episode.d.id !== episodeId) {
    throw new BusinessWriteError(404, 'مراجعة أسئلة الحلقة غير متاحة لهذا الحساب.');
  }
  return granted;
}

function requireWritableLock(db: NewsroomDatabase, auth: AuthContext, episode: Episode) {
  if (!canImportEpisodeQuestions(episode.status) || episodeBriefIsOnAir(db, episode)) {
    throw new BusinessWriteError(409, 'إدراج الأسئلة متاح في الحلقات قيد الإعداد.');
  }
  const lockId = lockIdFor('episodes', episode.id);
  db.serializeEditLock(lockId);
  const lease = db.getRow('editLocks', lockId);
  if (!lease || !isLockActive(lease.d) || lease.d.userId !== auth.user.id) {
    throw new BusinessWriteError(409, 'يلزم قفل تحرير ساري للحلقة. أعد فتح المراجعة بعد الحصول عليه.');
  }
}

function destination(episode: Episode, input: EpisodeQuestionImportSelection) {
  const segment = input.segmentId && episode.rundown?.find(item => item.id === input.segmentId && item.segmentType !== 'BREAK');
  if (input.segmentId && !segment) throw reviewExpired();
  const assigned = segmentGuests(segment);
  const guest = input.guestId && episodeGuestList(episode).find(item => guestKey(item) === input.guestId);
  if (input.guestId && (!guest || (assigned.length > 0 && !assigned.some(item => item.guestId === input.guestId)))) {
    throw reviewExpired();
  }
  const topic = segment && episode.topics?.find(item => item.id === segment.topicId);
  return { segmentTitle: segment ? segment.title : undefined, guestName: guest ? guest.guestName as string : undefined,
    topicName: topic?.title || (segment ? segment.title : '') || 'محور عام' };
}

function digest(input: EpisodeQuestionImportConfirmation, station: string | null) {
  return createHash('sha256').update(JSON.stringify([input.baseV, station, input.segmentId, input.guestId, input.questions])).digest('hex');
}

function reviewKey(episodeId: string, userId: string, reviewId: string) {
  return EPISODE_QUESTION_IMPORT_PREFIX + createHash('sha256').update(JSON.stringify([episodeId, userId, reviewId])).digest('hex');
}

function splitQuestions(questions: EpisodeQuestion[], texts: string[]) {
  const seen = new Set(questions.map(item => normalizeSearchText(item.questionText)));
  const unique: string[] = [];
  const duplicateQuestions: string[] = [];
  for (const text of texts) {
    const normalized = normalizeSearchText(text);
    if (seen.has(normalized)) duplicateQuestions.push(text);
    else unique.push(text);
    seen.add(normalized);
  }
  return { unique, duplicateQuestions };
}

export function previewEpisodeQuestionImport(db: NewsroomDatabase, auth: AuthContext, episodeId: string, body: unknown): EpisodeQuestionImportPreview {
  const parsed = selection.safeParse(body);
  if (!parsed.success) throw new BusinessWriteError(400, 'اختر من سؤال واحد إلى ستة أسئلة نصية للمراجعة.');
  const { episode: row, station } = episodeAccess(db, auth, episodeId);
  const episode = row.d as Episode;
  requireWritableLock(db, auth, episode);
  const { segmentTitle, guestName } = destination(episode, parsed.data);
  const questions = episode.questions || [];
  const { unique, duplicateQuestions } = splitQuestions(questions, parsed.data.questions);
  const result: EpisodeQuestionImportPreview = {
    episodeId, scope: { userId: auth.user.id, dbId: db.dbId }, existingCount: questions.length, duplicateQuestions, segmentTitle, guestName,
  };
  if (!unique.length) return result;

  const reviewed = { ...parsed.data, questions: unique, baseV: row.v, reviewId: randomUUID() };
  const record: StoredReview = { digest: digest(reviewed, station), expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
  db.setMeta(reviewKey(episodeId, auth.user.id, reviewed.reviewId), JSON.stringify(record));
  return { ...result, confirmation: reviewed };
}

export function applyEpisodeQuestionImport(db: NewsroomDatabase, sync: SyncService, auth: AuthContext, episodeId: string, body: unknown, ip?: string): EpisodeQuestionImportResult {
  const parsed = confirmation.safeParse(body);
  if (!parsed.success) throw new BusinessWriteError(400, 'يلزم تأكيد معاينة الأسئلة المختارة.');
  const input = parsed.data;
  const { episode: row, station } = episodeAccess(db, auth, episodeId);
  const key = reviewKey(episodeId, auth.user.id, input.reviewId);
  const raw = db.getMeta(key);
  const review = raw && JSON.parse(raw) as StoredReview;
  if (!review || review.expiresAt <= new Date().toISOString() || review.digest !== digest(input, station)) throw reviewExpired();
  if (review.result) return review.result;

  const episode = row.d as Episode;
  if (row.v !== input.baseV) throw reviewExpired();
  requireWritableLock(db, auth, episode);
  const { guestName, topicName } = destination(episode, input);
  const existing = episode.questions || [];
  if (splitQuestions(existing, input.questions).duplicateQuestions.length) throw reviewExpired();
  const lastPosition = existing.reduce((last, item) => Math.max(last, Number.isSafeInteger(item.orderIndex) ? item.orderIndex : 0), 0);
  const added: EpisodeQuestion[] = input.questions.map((questionText, index) => ({
    id: 'q-' + randomUUID(), episodeId, segmentId: input.segmentId, guestId: input.guestId, kind: 'MAIN', aiAssisted: true,
    topicName, assignedToName: guestName || '', questionText, orderIndex: lastPosition + index + 1, isAsked: false,
  }));
  const result = sync.apply(auth, [{ c: 'episodes', id: episodeId, op: 'upsert', baseV: row.v,
    d: { ...episode, questions: [...existing, ...added] } }], ip, false)[0];
  if (result.ok === false) throw new BusinessWriteError(result.code === 'FORBIDDEN' ? 403 : 409, result.message);
  const saved = { episodeId, version: result.row.v, questionIds: added.map(item => item.id) };
  db.setMeta(key, JSON.stringify({ ...review, expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(), result: saved }));
  return saved;
}
