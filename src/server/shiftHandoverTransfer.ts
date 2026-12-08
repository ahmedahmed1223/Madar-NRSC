import { createHash } from 'node:crypto';
import { Router } from 'express';
import { taskAssigneeId } from '../shared/assignedWork';
import { ENTITY_ID_PATTERN, type CollectionName, type EntityRow } from '../shared/collections';
import { stationTimeZone } from '../shared/dates';
import { rosterEntryWindow } from '../shared/roster';
import { departmentsOf, departmentStationIds, findDepartmentId } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { isTaskClosed } from '../shared/taskWorkflow';
import type { User } from '../types';
import { buildAuthContext, requireAuth, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead, POLICIES, stationBindingVisible } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';
import { projectDatabaseRoster } from './rosterProjection';
import { handoverRosterMembers, handoverVisible } from './shiftHandovers';
import type { SyncService } from './sync';

type Issue = { mode: 'issue'; publicationId: string; body: unknown };
type Act = { mode: 'inspect' | 'accept'; publicationId: string; offerId: string; body?: unknown };
type Input = Issue | Act;
type Receipt = { acceptedByUserId: string; acceptedAt: string; taskId: string; taskVersion: number; priorReminderSettingsCleared: boolean };
type Offer = {
  id: string; publicationId: string; publishedAt: string; taskId: string;
  taskVersion: number; issuerId: string; fromId: string; recipientId: string;
  stationId: string; departmentId: string; expiresAt: string; issuedAt: string;
  receipt?: Receipt;
};
type Context = { db: NewsroomDatabase; sync: SyncService; auth: AuthContext; ip?: string };

const enabled = () => process.env.MADAR_HANDOVER_TASK_TRANSFER === '1';
const fail = (status = 404, message = 'عرض نقل مسؤولية المهمة غير متاح'): never => { throw new BusinessWriteError(status, message); };
const stale = (): never => fail(409, 'تغيّر العرض أو المهمة. اطلب عرضًا جديدًا.');
const validId = (id: unknown): id is string => typeof id === 'string' && ENTITY_ID_PATTERN.test(id) && id !== '.' && id !== '..';
const key = (id: string) => 'handover-task-transfer.v1.' + id;
const digest = (value: string[]) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const active = (db: NewsroomDatabase, id: string) => {
  const user = db.getRow('users', id)?.d as User | undefined;
  return user && user.isActive !== false && !user.deletedAt ? user : undefined;
};
const lookup = (db: NewsroomDatabase) => (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;

function publication(db: NewsroomDatabase, auth: AuthContext, id: string): EntityRow {
  const row = db.getRow('shiftHandovers', id);
  if (!row || row.d.state !== 'PUBLISHED' || typeof row.d.publishedAt !== 'string' ||
      !moduleAllowed(auth, 'planning') || !handoverVisible(db, auth, row.d)) return fail();
  return row;
}

function scopedPeople(db: NewsroomDatabase, pub: EntityRow, task: EntityRow, issuerId: string, fromId: string, recipientId: string) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const departments = departmentsOf(settings);
  const stationId = task.d.stationId;
  const departmentId = task.d.departmentId;
  const department = departments.find(item => item.id === departmentId && !item.archived);
  if (!validId(stationId) || !validId(departmentId) || !department || pub.d.departmentId !== departmentId ||
      !stationsOf(settings).some(item => item.id === stationId) ||
      departmentStationIds(department, departments)?.includes(stationId) === false) return fail();

  const member = (id: string): User => {
    const user = active(db, id);
    if (!user || user.stationId !== stationId || findDepartmentId(user, departments) !== departmentId) return fail();
    return user;
  };
  const issuer = buildAuthContext(db, member(issuerId), 'handover-transfer-offer');
  const from = member(fromId);
  const recipient = buildAuthContext(db, member(recipientId), 'handover-transfer-recipient');
  if (recipientId === fromId || recipientId === pub.d.authorId ||
      (pub.d.authorId !== fromId && !handoverRosterMembers(db, pub.d, true).includes(from.id)) ||
      !handoverRosterMembers(db, pub.d).includes(recipientId)) return fail();
  const roster = projectDatabaseRoster(db, pub.d.recipientDate, pub.d.recipientDate).filter(entry =>
    entry.departmentId === departmentId && entry.shift === pub.d.recipientShift && entry.userId === recipientId);
  const window = roster.length === 1 ? rosterEntryWindow(roster[0], stationTimeZone(settings?.defaultTimezone) || 'UTC') : null;
  if (!window) return fail();
  for (const actor of [issuer, recipient]) {
    if (!moduleAllowed(actor, 'planning', stationId) || !moduleAllowed(actor, 'tasks', stationId) ||
        !stationBindingVisible(actor, stationId, settings) || !handoverVisible(db, actor, pub.d) ||
        !canRead(actor, 'tasks', task.d, lookup(db))) return fail();
  }
  if (!issuer.can('handover.manage') || !issuer.can('tasks.create_assign') || !recipient.can('tasks.view')) return fail();
  return { issuer, recipient, stationId, departmentId, window };
}

const publishedTask = (db: NewsroomDatabase, pub: EntityRow, taskId: string) => {
  const task = db.getRow('tasks', taskId);
  if (!task || task.d.deletedAt || !pub.d.references.some((ref: { collection: string; id: string }) => ref.collection === 'tasks' && ref.id === taskId)) return fail();
  return task;
};
const statusOpen = (task: EntityRow) => ['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED'].includes(task.d.status) &&
  !isTaskClosed(task.d.status) && !task.d.cgOrigin;
const notSuperseded = (db: NewsroomDatabase, pub: EntityRow) =>
  !db.listCollection('shiftHandovers').some(item => item.d.state === 'PUBLISHED' && item.d.supersedesId === pub.id);

function reassignedTask(db: NewsroomDatabase, task: EntityRow, parties: ReturnType<typeof scopedPeople>) {
  const after = { ...task.d, assigneeId: parties.recipient.user.id, assigneeName: parties.recipient.user.fullName };
  // Deadline enrollment does not travel with ownership consent. Keep the deadline itself.
  delete after.reminderOptions;
  const denied = POLICIES.tasks({ auth: parties.issuer, collection: 'tasks', kind: 'update', before: task.d, after,
    list: collection => db.listCollection(collection).map(row => row.d) });
  if (denied || !canRead(parties.recipient, 'tasks', after, lookup(db))) return fail();
  return after;
}

/** The dispatcher already holds the current actor, database writer lock, and transaction. */
export function executeShiftHandoverTransfer(context: Context, input: Input) {
  const { db, sync, auth, ip } = context;
  if (!enabled() || !validId(input.publicationId)) return fail();
  const pub = publication(db, auth, input.publicationId);
  const now = new Date();
  if (input.mode === 'issue') {
    if (!auth.can('handover.manage') || !auth.can('tasks.create_assign')) return fail();
    const body = input.body as { taskId?: unknown; expectedTaskVersion?: unknown; recipientId?: unknown; requestId?: unknown; expiresAt?: unknown } | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(field => !['taskId', 'expectedTaskVersion', 'recipientId', 'requestId', 'expiresAt'].includes(field)) ||
        !validId(body.taskId) || !validId(body.recipientId) || !Number.isSafeInteger(body.expectedTaskVersion) ||
        typeof body.requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,64}$/.test(body.requestId) ||
        typeof body.expiresAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(body.expiresAt)) return fail(400, 'بيانات عرض النقل غير صالحة');
    const expiry = Date.parse(body.expiresAt);
    if (!Number.isFinite(expiry) || new Date(expiry).toISOString() !== body.expiresAt || expiry <= now.getTime() ||
        expiry - now.getTime() > 12 * 60 * 60_000) return fail(400, 'حدد مهلة صالحة لا تتجاوز ١٢ ساعة');
    const task = publishedTask(db, pub, body.taskId);
    const id = digest([auth.user.id, pub.id, body.requestId]);
    const stored = db.getMeta(key(id));
    if (stored) {
      const previous: Offer = JSON.parse(stored);
      if (previous.taskId !== body.taskId || previous.recipientId !== body.recipientId ||
          previous.taskVersion !== body.expectedTaskVersion || previous.expiresAt !== body.expiresAt) return stale();
      scopedPeople(db, pub, task, previous.issuerId, previous.fromId, previous.recipientId);
      if (!previous.receipt && (task.v !== previous.taskVersion || taskAssigneeId(task.d) !== previous.fromId ||
          !statusOpen(task) || !notSuperseded(db, pub))) return stale();
      return { status: 200, data: previous };
    }
    const fromId = taskAssigneeId(task.d);
    if (!fromId) return fail();
    const parties = scopedPeople(db, pub, task, auth.user.id, fromId, body.recipientId);
    if (task.v !== body.expectedTaskVersion || !statusOpen(task) || !notSuperseded(db, pub)) return stale();
    if (expiry <= parties.window.start || expiry > parties.window.end) return fail(400, 'يجب أن ينتهي العرض ضمن نافذة الوردية المستلمة');
    reassignedTask(db, task, parties);
    const offer: Offer = { id, publicationId: pub.id, publishedAt: pub.d.publishedAt, taskId: task.id, taskVersion: task.v,
      issuerId: auth.user.id, fromId, recipientId: body.recipientId, stationId: parties.stationId, departmentId: parties.departmentId,
      expiresAt: body.expiresAt, issuedAt: now.toISOString() };
    db.setMeta(key(id), JSON.stringify(offer));
    recordAuditEntry(db, auth.user, 'HANDOVER_TASK_TRANSFER_OFFERED', 'tasks', task.id, 'INFO', `عرض نقل بموافقة صريحة · ${id}`, ip);
    return { status: 201, data: offer };
  }

  if (!/^[a-f0-9]{64}$/.test(input.offerId)) return fail();
  const raw = db.getMeta(key(input.offerId));
  if (!raw) return fail();
  const offer: Offer = JSON.parse(raw);
  if (offer.publicationId !== pub.id || offer.publishedAt !== pub.d.publishedAt ||
      (input.mode === 'accept' ? auth.user.id !== offer.recipientId : ![offer.issuerId, offer.recipientId].includes(auth.user.id))) return fail();
  const task = publishedTask(db, pub, offer.taskId);
  const parties = scopedPeople(db, pub, task, offer.issuerId, offer.fromId, offer.recipientId);
  if (parties.stationId !== offer.stationId || parties.departmentId !== offer.departmentId) return fail();
  if (input.mode === 'accept' && input.body !== undefined &&
      (!input.body || typeof input.body !== 'object' || Array.isArray(input.body) || Object.keys(input.body).length)) return fail(400, 'لا يجوز تعديل تفاصيل العرض عند قبوله');
  if (offer.receipt) return { status: 200, data: input.mode === 'accept' ? offer.receipt : offer };
  if (task.v !== offer.taskVersion || taskAssigneeId(task.d) !== offer.fromId ||
      Date.parse(offer.expiresAt) <= now.getTime() || Date.parse(offer.expiresAt) > parties.window.end ||
      Date.parse(offer.expiresAt) <= parties.window.start || !statusOpen(task) || !notSuperseded(db, pub)) return stale();
  if (input.mode === 'accept' && now.getTime() < parties.window.start) return fail(409, 'القبول متاح عند بدء الوردية المستلمة');
  const after = reassignedTask(db, task, parties);
  if (input.mode === 'inspect') return { status: 200, data: offer };

  const result = sync.applyHandoverTaskTransfer(parties.issuer, { c: 'tasks', op: 'upsert', id: task.id, baseV: task.v,
    d: { ...after, historyReason: 'نقل المسؤولية بعد قبول المستلم صراحةً ضمن تسليم الوردية' } }, ip);
  if (result.ok === false) {
    if (result.code === 'FORBIDDEN') return fail();
    return stale();
  }
  const receipt: Receipt = { acceptedByUserId: auth.user.id, acceptedAt: now.toISOString(), taskId: task.id, taskVersion: result.row.v,
    priorReminderSettingsCleared: Boolean(task.d.reminderOptions) };
  db.setMeta(key(offer.id), JSON.stringify({ ...offer, receipt }));
  recordAuditEntry(db, auth.user, 'HANDOVER_TASK_TRANSFER_ACCEPTED', 'tasks', task.id, 'INFO',
    `قُبل نقل المسؤولية · العرض ${offer.id} · المخوّل ${offer.issuerId} · المسؤول السابق ${offer.fromId} · النسخة ${task.v} ← ${result.row.v} · ${receipt.priorReminderSettingsCleared ? "أُزيل إعداد تذكيرات المسؤول السابق" : "لا إعداد تذكيرات سابق"}`, ip);
  return { status: 200, data: receipt };
}

export function shiftHandoverTransferRouter(sync: SyncService): Router {
  const router = Router();
  router.param('publicationId', (_req, _res, next, id) => validId(id) ? next() : next(new BusinessWriteError(404, 'التسليم غير متاح')));
  const endpoint = (mode: Input['mode']) => async (req: Parameters<import('express').RequestHandler>[0], res: Parameters<import('express').RequestHandler>[1]) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!enabled()) return fail();
    const publicationId = String(req.params.publicationId);
    const input: Input = mode === 'issue' ? { mode, publicationId, body: req.body }
      : { mode, publicationId, offerId: String(req.params.offerId), body: req.body };
    const result = await sync.runBusiness(req.auth!, { kind: 'shiftHandoverTransfer', input }, req.ip);
    res.status(result.status).json({ success: true, data: result.data });
  };
  router.post('/:publicationId/transfer-offers', requireAuth, endpoint('issue'));
  router.get('/:publicationId/transfer-offers/:offerId', requireAuth, endpoint('inspect'));
  router.post('/:publicationId/transfer-offers/:offerId/accept', requireAuth, endpoint('accept'));
  return router;
}
