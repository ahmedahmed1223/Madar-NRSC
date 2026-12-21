import { Router } from 'express';
import { createHash } from 'crypto';
import type { AuthContext } from './auth';
import { requireAuth, buildAuthContext } from './auth';
import { projectDatabaseRoster } from './rosterProjection';
import { writeNotification } from './notifications';
import { enrollReceiptEscalation } from './receiptEscalation';
import { recordAuditEntry } from './businessAudit';
import { auditHumanReview, humanReviewReceipt } from './aiHumanReview';
import { AI_REVIEW_REQUIRED } from '../shared/aiHumanReview';
import type { NewsroomDatabase } from './db';
import type { EntityRow } from '../shared/collections';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { departmentsOf, departmentStationIds, isDepartmentId } from '../shared/departments';
import { handoverDraftError, handoverPlainText, shiftHandoverPath, type HandoverDraftInput, type HandoverReference, type HandoverRow, type ShiftHandover } from '../shared/shiftHandovers';
import { canRead, stationBindingVisible } from './policy';
import { moduleAllowed, requireModule } from './moduleAccess';
import { handoverTaskWork, handoverWork } from '../shared/handoverWork';
import { stepTypesOf } from '../shared/productionCards';
import { editableReference, type PublicationState } from '../shared/shiftHandovers';
import { incomingNewsScope, projectedNews, snapshotHandoverNews } from './shiftHandoverNews';

class HandoverError extends Error {
  constructor(public status: number, message: string, public current?: HandoverRow) { super(message); }
}
const deny = () => { throw new HandoverError(403, 'صلاحياتك لا تسمح بهذا الإجراء'); };
const notFound = () => { throw new HandoverError(404, 'التسليم غير متاح'); };

function handoverAuthorStationVisible(
  db: NewsroomDatabase,
  auth: AuthContext,
  handover: ShiftHandover,
  settings = db.getRow('settings', 'singleton')?.d,
): boolean {
  const departments = departmentsOf(settings);
  const department = departments.find(item => item.id === handover.departmentId);
  const deptStations = department ? departmentStationIds(department, departments) : undefined;
  if (deptStations && !deptStations.some(stationId => stationBindingVisible(auth, stationId, settings))) {
    return false;
  }
  const authorStationId = db.getRow('users', handover.authorId)?.d?.stationId;
  return stationBindingVisible(auth, authorStationId, settings);
}

export function handoverRosterMembers(db: NewsroomDatabase, handover: HandoverDraftInput, source = false): string[] {
  if (!source && handover.recipientUserId) return [handover.recipientUserId];
  const date = source ? handover.sourceDate : handover.recipientDate;
  const shift = source ? handover.sourceShift : handover.recipientShift;
  return [...new Set(projectDatabaseRoster(db, date, date).filter(entry => entry.departmentId === handover.departmentId && entry.shift === shift).map(entry => entry.userId))];
}
export function handoverVisible(db: NewsroomDatabase, auth: AuthContext, handover: ShiftHandover): boolean {
  if (!auth.can('handover.view')) return false;
  if (handover.state === 'DRAFT') return handover.authorId === auth.user.id;
  if (handoverRosterMembers(db, handover).includes(auth.user.id)) return true;
  const settings = db.getRow('settings', 'singleton')?.d;
  const departments = departmentsOf(settings);
  const department = departments.find(item => item.id === handover.departmentId);
  const deptStations = department ? departmentStationIds(department, departments) : undefined;
  if (deptStations && !deptStations.some(stationId => stationBindingVisible(auth, stationId, settings))) {
    return false;
  }
  if (isDepartmentId(auth.user.departmentId, departments) && auth.user.departmentId === handover.departmentId) {
    return true;
  }
  return auth.can('handover.manage') && handoverAuthorStationVisible(db, auth, handover, settings);
}
const canSource = (db: NewsroomDatabase, auth: AuthContext, draft: HandoverDraftInput) =>
  (isDepartmentId(auth.user.departmentId, departmentsOf(db.getRow('settings', 'singleton')?.d)) && auth.user.departmentId === draft.departmentId) || handoverRosterMembers(db, draft, true).includes(auth.user.id);

export function handoverTarget(db: NewsroomDatabase, auth: AuthContext, reference: HandoverReference): any | null {
  const target = db.getRow(reference.collection, reference.id)?.d;
  const permission = reference.collection === 'news' ? auth.can('news.view')
    : reference.collection === 'bulletins' || reference.collection === 'bulletinStories' ? auth.can('rundown.view') || auth.can('bulletins.edit') || auth.can('bulletins.manage')
    : reference.collection === 'episodes' ? auth.can('programs.view') || auth.can('episodes.view')
    : reference.collection === 'productionCards' ? auth.can('cards.view') : auth.can('tasks.view');
  return target && !target.deletedAt && permission && canRead(auth, reference.collection, target, (c, id) => db.getRow(c, id)?.d) ? target : null;
}
export function projectHandover(db: NewsroomDatabase, auth: AuthContext, row: EntityRow, receiptsByPublication?: Map<string, any[]>): HandoverRow {
  const { references, lastRemindedAt: _private, ...record } = row.d as ShiftHandover;
  const settings = db.getRow('settings', 'singleton')?.d;
  const canManageHandover = auth.can('handover.manage') && handoverAuthorStationVisible(db, auth, row.d, settings);
  const currentRecipients = record.state === 'PUBLISHED' ? handoverRosterMembers(db, row.d) : [];
  // Roster assignment grants access to this handover, not to unrelated station identities.
  // Filter only what is shown: acknowledgments and incoming membership remain independent.
  const visibleParticipant = (id: string) => {
    if (id === auth.user.id || auth.can('system.settings')) return true;
    const participant = db.getRow('users', id)?.d;
    return !!participant && !participant.deletedAt && canRead(auth, 'users', participant) &&
      stationBindingVisible(auth, participant.stationId, settings);
  };
  const storedReceipts = record.state === 'PUBLISHED'
    ? (receiptsByPublication ? (receiptsByPublication.get(row.id) || []) : db.listCollection('handoverReceipts').map(r => r.d).filter(r => r.publicationId === row.id))
    : [];
  const receipts = storedReceipts.filter(receipt => visibleParticipant(receipt.userId)).map(receipt => {
    if (!receipt.taskIds) return receipt;
    const taskIds = receipt.taskIds.filter((id: string) => references.some(ref => ref.collection === 'tasks' && ref.id === id && handoverTarget(db, auth, ref)));
    return { ...receipt, taskIds };
  });
  const recipients = currentRecipients.filter(visibleParticipant)
    .map(id => db.getRow('users', id)?.d).filter(u => u && u.isActive && !u.deletedAt)
    .map(u => ({ userId: u.id, userName: u.fullName, received: storedReceipts.some(r => r.userId === u.id) }));
  const newsScope = references.some(ref => ref.offerNews) && currentRecipients.includes(auth.user.id)
    ? incomingNewsScope(db, auth, row.d) : undefined;
  return { ...row, d: { ...record, references: references.map(ref => {
    const target = handoverTarget(db, auth, ref);
    const atPublication = (ref as HandoverReference & { atPublication?: PublicationState }).atPublication;
    return target ? { ...editableReference(ref), available: true as const, title: String(target.title || target.slug || target.name || 'مرجع'),
      ...(atPublication && { atPublication }),
      ...(ref.collection === 'news' && { newsState: projectedNews(db, ref, newsScope) }),
      ...(ref.collection === 'productionCards' ? { work: handoverWork(target, stepTypesOf(db.getRow('settings', 'singleton')?.d)) }
        : ref.collection === 'tasks' ? { work: handoverTaskWork(target) } : {}) } : { available: false as const };
  }) }, receipts, recipients,
    canAcknowledge: record.state === 'PUBLISHED' && record.authorId !== auth.user.id && currentRecipients.includes(auth.user.id),
    canPublish: record.state === 'DRAFT' && record.authorId === auth.user.id && auth.can('handover.publish') && (canSource(db, auth, row.d) || !!record.supersedesId && canManageHandover),
    canRemind: record.state === 'PUBLISHED' && canManageHandover,
    lastReminderAt: canManageHandover ? row.d.lastRemindedAt : undefined,
  };
}
export function accessibleHandover(db: NewsroomDatabase, auth: AuthContext, id: string): EntityRow {
  if (!auth.can('handover.view')) deny();
  if (!ENTITY_ID_PATTERN.test(id)) notFound();
  const row = db.getRow('shiftHandovers', id);
  if (!row || !handoverVisible(db, auth, row.d)) notFound();
  return row!;
}
function checkVersion(db: NewsroomDatabase, auth: AuthContext, row: EntityRow, baseV: unknown) {
  if (!Number.isInteger(baseV) || baseV !== row.v) throw new HandoverError(409, 'تغير التسليم؛ راجع النسخة الحالية', projectHandover(db, auth, row));
}
function checkDraftAuthority(db: NewsroomDatabase, auth: AuthContext, draft: HandoverDraftInput) {
  if (!auth.can('handover.view') || !auth.can('handover.publish')) deny();
  if (draft.supersedesId) {
    const previous = accessibleHandover(db, auth, draft.supersedesId);
    const canManagePrevious = auth.can('handover.manage') && handoverAuthorStationVisible(db, auth, previous.d);
    if (previous.d.state !== 'PUBLISHED' || previous.d.departmentId !== draft.departmentId) deny();
    if (!canManagePrevious && previous.d.authorId !== auth.user.id) deny();
    if (!canManagePrevious && !canSource(db, auth, draft)) deny();
  } else if (!canSource(db, auth, draft)) deny();
}

function checkManualRecipient(db: NewsroomDatabase, auth: AuthContext, draft: HandoverDraftInput) {
  if (!draft.recipientUserId) return;
  const user = db.getRow('users', draft.recipientUserId)?.d;
  if (user?.isActive && !user.deletedAt && user.id !== auth.user.id && canRead(auth, 'users', user)) {
    const recipient = buildAuthContext(db, user, 'handover');
    if (recipient.can('handover.view') && moduleAllowed(recipient, 'planning')) return;
  }
  throw new HandoverError(400, 'اختر زميلاً نشطاً يملك صلاحية استلام تسليم الوردية');
}

export function shiftHandoverRouter(db: NewsroomDatabase, emitRevision: () => void): Router {
  const router = Router();
  router.use(requireAuth, requireModule('planning'));
  const endpoint = (operation: (auth: AuthContext, req: any) => any, mutation = false) => (req: any, res: any, next: any) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const result = mutation ? db.transaction(() => operation(req.auth!, req)) : operation(req.auth!, req);
      if (mutation) emitRevision();
      res.json(result);
    } catch (error) {
      if (error instanceof HandoverError) res.status(error.status).json({ error: error.message, code: error.status === 409 ? 'CONFLICT' : undefined, ...(error.current ? { current: error.current } : {}) });
      else next(error);
    }
  };
  router.get('/', endpoint(auth => {
    if (!auth.can('handover.view')) deny();
    const receiptsByPub = new Map<string, any[]>();
    for (const receiptRow of db.listCollection('handoverReceipts')) {
      const pubId = receiptRow.d?.publicationId;
      if (!pubId) continue;
      const bucket = receiptsByPub.get(pubId);
      if (bucket) bucket.push(receiptRow.d);
      else receiptsByPub.set(pubId, [receiptRow.d]);
    }
    return { rows: db.listCollection('shiftHandovers').filter(row => handoverVisible(db, auth, row.d)).sort((a, b) => b.d.updatedAt.localeCompare(a.d.updatedAt)).map(row => projectHandover(db, auth, row, receiptsByPub)) };
  }));
  router.get('/:id', endpoint((auth, req) => ({ row: projectHandover(db, auth, accessibleHandover(db, auth, req.params.id)) })));
  router.get('/:id/publication-status', endpoint((auth, req) => {
    if (!auth.can('handover.view') || !auth.can('handover.publish')) deny();
    const id = req.params.id;
    if (!ENTITY_ID_PATTERN.test(id)) return notFound();
    const row = db.getRow('shiftHandovers', id);
    if (!row || row.d.authorId !== auth.user.id || !canSource(db, auth, row.d)) return notFound();
    // The outgoing assignment can confirm its own write even without recipient read access.
    return { published: row.d.state === 'PUBLISHED' };
  }));
  router.post('/', endpoint((auth, req) => {
    const error = handoverDraftError(req.body);
    if (error) throw new HandoverError(400, error);
    const draft = req.body as HandoverDraftInput;
    checkDraftAuthority(db, auth, draft);
    checkManualRecipient(db, auth, draft);
    if (db.getRow('shiftHandovers', draft.id, true)) throw new HandoverError(409, 'معرّف مستخدم؛ راجع نتيجة الحفظ السابق');
    if (draft.references.some(ref => !handoverTarget(db, auth, ref))) throw new HandoverError(400, 'أحد المراجع غير متاح؛ راجع اختيارك');
    const now = new Date().toISOString();
    const row = db.writeRow('shiftHandovers', draft.id, { ...draft, title: draft.title.trim(), authorId: auth.user.id, authorName: auth.user.fullName, state: 'DRAFT', createdAt: now, updatedAt: now }, db.positionBounds('shiftHandovers').min - 1, auth.user.id);
    return { row: projectHandover(db, auth, row) };
  }, true));
  router.patch('/:id', endpoint((auth, req) => {
    const row = accessibleHandover(db, auth, req.params.id);
    if (row.d.state !== 'DRAFT') throw new HandoverError(409, 'التسليم المنشور لا يعدل؛ أنشئ تصحيحاً');
    if (row.d.authorId !== auth.user.id) deny();
    checkDraftAuthority(db, auth, row.d);
    checkVersion(db, auth, row, req.body?.baseV);
    const draft = req.body?.draft;
    if (Object.keys(req.body || {}).some(k => !['draft', 'baseV'].includes(k)) || handoverDraftError(draft) || draft.id !== row.id || draft.supersedesId !== row.d.supersedesId) throw new HandoverError(400, 'حقول المسودة غير صالحة');
    checkDraftAuthority(db, auth, draft);
    checkManualRecipient(db, auth, draft);
    if (draft.references.some((ref: HandoverReference) => !handoverTarget(db, auth, ref))) throw new HandoverError(400, 'أحد المراجع غير متاح؛ راجع اختيارك');
    return { row: projectHandover(db, auth, db.writeRow('shiftHandovers', row.id, { ...row.d, ...draft, recipientUserId: draft.recipientUserId, title: draft.title.trim(), updatedAt: new Date().toISOString() }, row.p, auth.user.id)) };
  }, true));
  router.delete('/:id', endpoint((auth, req) => {
    const row = accessibleHandover(db, auth, req.params.id);
    if (row.d.state !== 'DRAFT') throw new HandoverError(409, 'التسليم المنشور لا يحذف');
    if (row.d.authorId !== auth.user.id) deny();
    checkDraftAuthority(db, auth, row.d);
    checkVersion(db, auth, row, req.body?.baseV);
    db.deleteRow('shiftHandovers', row.id, auth.user.id);
    recordAuditEntry(db, auth.user, 'SHIFT_HANDOVER_DELETE', 'SHIFT_HANDOVER', row.id, 'INFO', `حذف مسودة تسليم مناوبة: ${row.d.title || row.id}`, req.ip);
    return { success: true };
  }, true));
  router.post('/:id/publish', endpoint((auth, req) => {
    const row = accessibleHandover(db, auth, req.params.id);
    if (row.d.authorId !== auth.user.id) deny();
    checkDraftAuthority(db, auth, row.d);
    checkVersion(db, auth, row, req.body?.baseV);
    if (row.d.state !== 'DRAFT') throw new HandoverError(409, 'هذا التسليم منشور بالفعل');
    if (row.d.aiAssisted && req.body?.aiReviewVersion !== row.v) throw new HandoverError(400, AI_REVIEW_REQUIRED);
    checkManualRecipient(db, auth, row.d);
    const now = new Date().toISOString();
    const references = snapshotHandoverNews(db, auth, row.d).map(ref => {
      const target = handoverTarget(db, auth, ref);
      if (!target) return ref;
      return { ...ref, atPublication: { title: String(target.title || target.slug || target.name || 'مرجع'),
        status: typeof target.status === 'string' ? target.status : undefined, version: db.getRow(ref.collection, ref.id)!.v } };
    });
    // Both account-stamped decisions refer to the same immutable publication, even if
    // reference targets, transfer acceptances or reminder times subsequently change.
    const publicationDigest = createHash('sha256').update(JSON.stringify([row.id, row.v, auth.user.id, now,
      row.d.sourceDate, row.d.sourceShift, row.d.recipientDate, row.d.recipientShift, row.d.departmentId,
      row.d.recipientUserId, row.d.title, row.d.note, references])).digest('hex');
    const published = db.writeRow('shiftHandovers', row.id, { ...row.d, references, publicationDigest,
      ...(row.d.aiAssisted && { aiReview: humanReviewReceipt(auth.user, row.v) }),
      state: 'PUBLISHED', publishedAt: now, updatedAt: now }, row.p, auth.user.id);
    if (row.d.aiAssisted) auditHumanReview(db, auth.user, 'shiftHandovers', row.id, row.v, req.ip);
    alertHandoverRecipients(db, published.d, 'publication', Date.now(), published);
    recordAuditEntry(db, auth.user, 'SHIFT_HANDOVER_PUBLISH', 'SHIFT_HANDOVER', row.id, 'INFO',
      `نشر تسليم مناوبة: ${row.d.title || row.id} (${row.d.departmentId}) · ${row.d.sourceDate} ← ${row.d.recipientDate} · المراجع ${references.length} · بصمة التسليم ${publicationDigest}`, req.ip);
    return { row: projectHandover(db, auth, published) };
  }, true));
  router.post('/:id/acknowledge', endpoint((auth, req) => {
    const row = accessibleHandover(db, auth, req.params.id);
    if (row.d.state !== 'PUBLISHED' || row.d.authorId === auth.user.id || !handoverRosterMembers(db, row.d).includes(auth.user.id)) deny();
    if (Object.keys(req.body || {}).some(k => k !== 'note' && k !== 'taskIds') || !handoverPlainText(req.body?.note ?? '', 500)) throw new HandoverError(400, 'ملاحظة الاستلام غير صالحة');
    const tasks: unknown = req.body?.taskIds ?? [];
    if (!Array.isArray(tasks) || tasks.length > row.d.references.length || new Set(tasks).size !== tasks.length ||
        tasks.some(task => typeof task !== 'string')) throw new HandoverError(400, 'قائمة مهام الاستلام غير صالحة');
    if (tasks.some(task => !row.d.references.some((ref: HandoverReference) =>
      ref.collection === 'tasks' && ref.id === task && handoverTarget(db, auth, ref)))) deny();
    const id = `receipt-${createHash('sha256').update(JSON.stringify([row.id, auth.user.id])).digest('hex')}`;
    const previous = db.getRow('handoverReceipts', id);
    if (previous) {
      const visible = projectHandover(db, auth, row);
      return { receipt: visible.receipts.find(receipt => receipt.id === id), row: visible };
    }
    const receipt = { id, publicationId: row.id, userId: auth.user.id, userName: auth.user.fullName, createdAt: new Date().toISOString(), note: req.body?.note || '',
      ...(tasks.length && { taskIds: tasks }) };
    db.writeRow('handoverReceipts', id, receipt, db.positionBounds('handoverReceipts').min - 1, auth.user.id);
    recordAuditEntry(db, auth.user, 'SHIFT_HANDOVER_RECEIPT', 'SHIFT_HANDOVER', row.id, 'INFO',
      'تأكيد استلام المناوبة · المهام المحددة ' + tasks.length + (row.d.publicationDigest ? ' · بصمة التسليم ' + row.d.publicationDigest : ''), req.ip);
    return { receipt, row: projectHandover(db, auth, row) };
  }, true));
  router.post('/:id/remind', endpoint((auth, req) => {
    const row = accessibleHandover(db, auth, req.params.id);
    if (!auth.can('handover.manage') || !handoverAuthorStationVisible(db, auth, row.d) || row.d.state !== 'PUBLISHED') deny();
    const now = Date.now();
    if (row.d.lastRemindedAt && now - Date.parse(row.d.lastRemindedAt) < 600_000) throw new HandoverError(429, 'يمكن التذكير مرة واحدة كل عشر دقائق');
    const sent = alertHandoverRecipients(db, row.d, `reminder-${now}`, now);
    const updated = db.writeRow('shiftHandovers', row.id, { ...row.d, lastRemindedAt: new Date(now).toISOString() }, row.p, auth.user.id);
    return { sent, row: projectHandover(db, auth, updated) };
  }, true));
  return router;
}

function alertHandoverRecipients(db: NewsroomDatabase, record: ShiftHandover, kind: string, now: number, publication?: EntityRow): number {
  const acknowledged = new Set(db.listCollection('handoverReceipts').filter(r => r.d.publicationId === record.id).map(r => r.d.userId));
  let sent = 0;
  for (const id of handoverRosterMembers(db, record)) {
    const user = db.getRow('users', id)?.d;
    if (!user || !user.isActive || user.deletedAt || id === record.authorId || acknowledged.has(id)) continue;
    const auth = buildAuthContext(db, user, 'notification');
    if (!moduleAllowed(auth, 'planning') || !handoverVisible(db, auth, record)) continue;
    const notificationId = `handover-${createHash('sha256').update(JSON.stringify([record.id, id, kind])).digest('hex')}`;
    if (db.getRow('notifications', notificationId, true)) continue;
    writeNotification(db, { userId: id, title: kind === 'publication' ? 'تسليم وردية جديد' : 'تذكير باستلام الوردية', message: 'يوجد تسليم منشور لورديتك ينتظر الاستلام الصريح.', category: 'assignment', linkUrl: shiftHandoverPath(record.id) }, { id: notificationId, createdAt: new Date(now).toISOString() });
    if (publication) enrollReceiptEscalation(db, 'handover', publication, id, notificationId, now);
    sent++;
  }
  return sent;
}
