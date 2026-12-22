import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assignmentScope } from '../shared/assignmentScope';
import { ENTITY_ID_PATTERN, type EntityRow } from '../shared/collections';
import { stationTimeZone } from '../shared/dates';
import { departmentsOf, findDepartmentId } from '../shared/departments';
import { canAssignDesk, deskOpen } from '../shared/newsWorkflow';
import { rosterEntryWindow } from '../shared/roster';
import { HANDOVER_REFERENCE_LIMIT, type HandoverNewsSnapshot, type HandoverNewsState, type HandoverReference, type ShiftHandover } from '../shared/shiftHandovers';
import { buildAuthContext, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead, stationBindingVisible } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';
import { projectDatabaseRoster } from './rosterProjection';
import type { SyncService } from './sync';

type PublishedRef = HandoverReference & { snapshot?: HandoverNewsSnapshot & { stationId?: string; fingerprints: string[] } };
const changes = ['العنوان', 'النص', 'الملاحظات الداخلية', 'المواد', 'الجدولة'];
function capture(row: EntityRow): NonNullable<PublishedRef['snapshot']> {
  const d = row.d;
  const owner = d.deskAssignment ?? d.deskReceipt;
  return { version: row.v, status: d.status, stationId: d.stationId,
    ownerId: owner?.userId ?? d.authorId, ownerName: owner?.userName ?? d.authorName,
    fingerprints: [[d.title, d.shortTitle], [d.content, d.summary], [d.internalNotes], [d.mediaIds, d.videos, ...(d.mediaTimeline?.length ? [d.mediaTimeline] : [])], [d.scheduledDate, d.embargoUntil]]
      .map(values => createHash('sha256').update(JSON.stringify(values)).digest('hex')) };
}
function canOffer(db: NewsroomDatabase, issuer: AuthContext, row: EntityRow, departmentId: string) {
  const settings = db.getRow('settings', 'singleton')?.d;
  return issuer.can('handover.publish') && issuer.can('handover.view') && issuer.can('news.view') &&
    canAssignDesk(issuer.can, row.d) && !!row.d.stationId && stationBindingVisible(issuer, row.d.stationId, settings) &&
    moduleAllowed(issuer, 'planning') && moduleAllowed(issuer, 'news', row.d.stationId) &&
    (findDepartmentId(issuer.user, departmentsOf(settings)) === departmentId || issuer.can('handover.manage')) &&
    canRead(issuer, 'news', row.d, (c, id) => db.getRow(c, id)?.d);
}

/** Called inside the publication transaction. A snapshot never grants access to a news item. */
export function snapshotHandoverNews(db: NewsroomDatabase, issuer: AuthContext, draft: ShiftHandover) {
  return draft.references.map((ref): PublishedRef => {
    if (ref.collection !== 'news') return ref;
    const row = db.getRow('news', ref.id);
    if (ref.offerNews && (!row || !canOffer(db, issuer, row, draft.departmentId))) {
      throw new BusinessWriteError(403, 'تعذّر عرض مسؤولية أحد الأخبار. راجع حالته وصلاحية إسناد التحرير.');
    }
    return row && !row.d.deletedAt && canRead(issuer, 'news', row.d) ? { ...ref, snapshot: capture(row) } : ref;
  });
}

export function incomingNewsScope(db: NewsroomDatabase, actor: AuthContext, pub: ShiftHandover) {
  const user = actor.user;
  if (pub.state !== 'PUBLISHED' || user.id === pub.authorId || !user.stationId ||
      !actor.can('handover.view') || !actor.can('news.view') ||
      !(actor.can('news.edit_own') || actor.can('news.edit_any')) ||
      !moduleAllowed(actor, 'planning') || !moduleAllowed(actor, 'news', user.stationId) ||
      (pub.recipientUserId && user.id !== pub.recipientUserId)) return;
  const settings = db.getRow('settings', 'singleton')?.d;
  if (findDepartmentId(user, departmentsOf(settings)) !== pub.departmentId || !stationBindingVisible(actor, user.stationId, settings)) return;
  const outgoing = db.getRow('users', pub.authorId)?.d;
  if (!outgoing?.isActive || outgoing.deletedAt || assignmentScope(outgoing, settings).errorFor(user)) return;
  const issuer = buildAuthContext(db, outgoing, 'handover-news-issuer');
  const shifts = projectDatabaseRoster(db, pub.recipientDate, pub.recipientDate).filter(entry =>
    entry.departmentId === pub.departmentId && entry.userId === user.id && entry.shift === pub.recipientShift &&
    (!entry.stationId || entry.stationId === user.stationId));
  const shift = shifts.length === 1 ? shifts[0] : !shifts.length && pub.recipientUserId ?
    { date: pub.recipientDate, shift: pub.recipientShift } : undefined;
  const window = shift && rosterEntryWindow(shift, stationTimeZone(settings?.defaultTimezone) ?? 'UTC');
  const now = Date.now();
  if (!window || now < window.start || now >= window.end) return;
  if (db.listCollection('shiftHandovers').some(row => row.d.state === 'PUBLISHED' && row.d.supersedesId === pub.id)) return;
  return { issuer, user, departmentId: pub.departmentId };
}

export function projectedNews(db: NewsroomDatabase, ref: PublishedRef, scope: ReturnType<typeof incomingNewsScope>): HandoverNewsState | undefined {
  const before = ref.snapshot;
  if (!before) return;
  const row = db.getRow('news', ref.id);
  if (!row) return;
  const { fingerprints, stationId, ...current } = capture(row);
  const atPublication = { version: before.version, status: before.status, ownerId: before.ownerId, ownerName: before.ownerName, acceptance: before.acceptance };
  const diff = changes.filter((_, i) => before.fingerprints[i] !== fingerprints[i]);
  if (current.ownerId !== before.ownerId) diff.push('المسؤول');
  if (current.status !== before.status) diff.push('الحالة');
  if (row.v !== before.version && !diff.length) diff.push('تحديث آخر');
  const canAccept = !!scope && !!ref.offerNews && !before.acceptance && deskOpen(row.d) && before.stationId === stationId &&
    current.ownerId === before.ownerId && scope.user.stationId === stationId && row.d.deskAssignment?.userId !== scope.user.id &&
    canOffer(db, scope.issuer, row, scope.departmentId);
  return { current, atPublication, changes: diff, canAccept };
}

const selection = z.object({
  items: z.array(z.object({ id: z.string().regex(ENTITY_ID_PATTERN), version: z.number().int().positive() }).strict()).min(1).max(HANDOVER_REFERENCE_LIMIT),
}).strict();

/** The business writer holds the lock and single transaction over every selected item. */
export function acceptHandoverNews({ db, auth, sync, ip }: { db: NewsroomDatabase; auth: AuthContext; sync: SyncService; ip?: string }, publication: EntityRow, raw: unknown) {
  const parsed = selection.safeParse(raw);
  if (!parsed.success || new Set(parsed.data.items.map(item => item.id)).size !== parsed.data.items.length)
    throw new BusinessWriteError(400, 'حدّد أخبارًا مختلفة من هذا التسليم.');
  const pub = publication.d as ShiftHandover;
  const scope = incomingNewsScope(db, auth, pub);
  const unavailable = () => new BusinessWriteError(403, 'قبول الأخبار متاح لمحرر مخوّل في الوردية المستلمة فقط.');
  const stale = () => new BusinessWriteError(409, 'تغيّر أحد الأخبار أو استلمه زميل. راجع النسخة الحالية قبل قبول المسؤولية.');
  if (!scope) throw unavailable();
  const references = structuredClone(pub.references) as PublishedRef[];
  const work = parsed.data.items.map(item => {
    const ref = references.find(r => r.collection === 'news' && r.id === item.id);
    const row = db.getRow('news', item.id);
    if (!ref?.offerNews || !ref.snapshot || !row || row.d.deletedAt || row.d.stationId !== auth.user.stationId ||
        !canRead(auth, 'news', row.d, (c, id) => db.getRow(c, id)?.d)) throw unavailable();
    const previous = ref.snapshot.acceptance;
    if (previous?.userId === auth.user.id && previous.version === item.version && row.d.deskAssignment?.userId === auth.user.id) return null;
    if (previous || row.v !== item.version || !deskOpen(row.d)) throw stale();
    if (!projectedNews(db, ref, scope)?.canAccept) throw unavailable();
    return { row, ref };
  });
  for (const entry of work) {
    if (!entry) continue;
    const { row, ref } = entry;
    const assign = sync.applyBusinessOperation(scope.issuer, { c: 'news', op: 'upsert', id: row.id, baseV: row.v,
      d: { ...row.d, deskAssignment: { userId: auth.user.id }, deskReceipt: null } }, ip);
    if (assign.ok === false) throw assign.code === 'FORBIDDEN' ? unavailable() : stale();
    const accepted = sync.applyBusinessOperation(auth, { c: 'news', op: 'upsert', id: row.id, baseV: assign.row.v,
      d: { ...assign.row.d, deskReceipt: { userId: auth.user.id } } }, ip);
    if (accepted.ok === false) throw accepted.code === 'FORBIDDEN' ? unavailable() : stale();
    ref.snapshot!.acceptance = { userId: auth.user.id, userName: auth.user.fullName, acceptedAt: accepted.row.d.deskReceipt.at, version: row.v };
    recordAuditEntry(db, auth.user, 'SHIFT_HANDOVER_NEWS_ACCEPTED', 'news', row.id, 'INFO',
      `تسليم ${pub.id} · المسؤول السابق ${ref.snapshot!.ownerId ?? '—'} · المسؤول الجديد ${auth.user.id} · الإصدار ${row.v} ← ${accepted.row.v}`, ip);
  }
  if (work.some(Boolean)) db.writeRow('shiftHandovers', pub.id, { ...pub, references }, publication.p, auth.user.id);
  return { status: 200, data: { accepted: work.length } };
}
