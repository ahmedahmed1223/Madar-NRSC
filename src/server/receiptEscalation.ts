import { createHash } from 'node:crypto';
import { taskAssigneeId } from '../shared/assignedWork';
import type { CollectionName, EntityRow } from '../shared/collections';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { departmentsOf, departmentStationIds, findDepartmentId } from '../shared/departments';
import { RECEIPT_ESCALATION_NOTICE_PREFIX } from '../shared/notifications';
import { onDutyAt, rosterEntryWindow } from '../shared/roster';
import { shiftHandoverPath, type ShiftHandover } from '../shared/shiftHandovers';
import { stationsOf } from '../shared/stations';
import { stationWall } from '../shared/stationTime';
import { isTaskClosed } from '../shared/taskWorkflow';
import type { User } from '../types';
import { buildAuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { writeNotification } from './notifications';
import { canRead } from './policy';
import { projectDatabaseRoster } from './rosterProjection';
import { moduleAllowed } from './moduleAccess';

type Kind = 'assignment' | 'handover';
type Scope = { kind: Kind; stationId: string; departmentId: string; graceMinutes: number };
type Pending = Scope & {
  entityId: string; version: number; recipientId: string; noticeId: string;
  dueAt: number; expiresAt: number; key: string;
};
const QUEUE = 'receipt-escalation-queue.v1';
const MAX_QUEUE = 1000;
const HOUR = 60 * 60_000;
const hash = (parts: readonly unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const scopeKey = ({ kind, stationId, departmentId }: Scope) => [kind, stationId, departmentId].join('/');
function rules() {
  const raw = process.env.MADAR_RECEIPT_ESCALATION ?? '';
  if (!raw || raw.length > 20_000) return new Map<string, Scope>();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > 100) return new Map<string, Scope>();
    const configured = new Map<string, Scope>();
    for (const field of parsed) {
      if (!field || !['assignment', 'handover'].includes(field.kind) || !validId(field.stationId) || !validId(field.departmentId) ||
          !Number.isInteger(field.graceMinutes) || field.graceMinutes < 5 || field.graceMinutes > 120 ||
          configured.has(scopeKey(field))) return new Map<string, Scope>();
      configured.set(scopeKey(field), field);
    }
    return configured;
  } catch { return new Map<string, Scope>(); }
}
function readQueue(db: NewsroomDatabase): Pending[] {
  try {
    const records: unknown = JSON.parse(db.getMeta(QUEUE) || '[]');
    return Array.isArray(records) && records.length <= MAX_QUEUE ? records : [];
  } catch { return []; }
}
const active = (db: NewsroomDatabase, id: string) => {
  const user = db.getRow('users', id)?.d as User | undefined;
  return user && user.isActive !== false && !user.deletedAt ? user : undefined;
};
const lookupFor = (db: NewsroomDatabase) => (c: CollectionName, id: string) => db.getRow(c, id)?.d;
function inScope(db: NewsroomDatabase, user: User, stationId: string, departmentId: string) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const departments = departmentsOf(settings);
  const department = departments.find(item => item.id === departmentId && !item.archived);
  return user.stationId === stationId && !!department &&
    findDepartmentId(user, departments) === departmentId &&
    departmentStationIds(department, departments)?.includes(stationId) !== false &&
    stationsOf(settings).some(item => item.id === stationId);
}

function handoverWindow(db: NewsroomDatabase, row: EntityRow, userId: string) {
  const record = row.d as ShiftHandover;
  if (record.state !== 'PUBLISHED' || record.authorId === userId || (record.recipientUserId && record.recipientUserId !== userId)) return null;
  const zone = stationTimeZone(db.getRow('settings', 'singleton')?.d?.defaultTimezone) || 'UTC';
  const roster = projectDatabaseRoster(db, record.recipientDate, record.recipientDate)
    .filter(entry => entry.departmentId === record.departmentId && entry.shift === record.recipientShift);
  // A roster-directed handover is eligible only if it still has one unique recipient. An
  // explicitly selected recipient must also be on that shift to establish an authoritative window.
  if (!record.recipientUserId && new Set(roster.map(entry => entry.userId)).size !== 1) return null;
  const selected = roster.filter(entry => entry.userId === userId);
  return selected.length === 1 ? rosterEntryWindow(selected[0], zone) : null;
}

/** Called only inside authoritative task assignment/publish transactions, never from inbox sync. */
export function enrollReceiptEscalation(db: NewsroomDatabase, kind: Kind, row: EntityRow, recipientId: string, noticeId: string, now = Date.now()) {
  const configured = rules();
  if (!configured.size) return;
  const recipient = active(db, recipientId);
  const departmentId = row.d.departmentId;
  const stationId = kind === 'assignment' ? row.d.stationId : recipient?.stationId;
  if (!recipient || !validId(stationId) || !validId(departmentId) || !inScope(db, recipient, stationId, departmentId)) return;
  const scope = configured.get(scopeKey({ kind, stationId, departmentId, graceMinutes: 0 }));
  if (!scope) return;
  const window = kind === 'handover' ? handoverWindow(db, row, recipientId) : null;
  const author = kind === 'handover' ? active(db, row.d.authorId) : undefined;
  if (kind === 'handover' && (!window || author?.stationId !== stationId)) {
    recordAuditEntry(db, null, 'RECEIPT_ESCALATION_SKIPPED', 'shiftHandovers', row.id, 'INFO', 'تعذر تحديد مناوبة واحدة للمستلم؛ استخدم التذكير اليدوي.');
    return;
  }
  const dueAt = Math.max(now, window?.start ?? now) + scope.graceMinutes * 60_000;
  const expiresAt = Math.min(dueAt + 2 * HOUR, window?.end ?? Infinity);
  if (dueAt >= expiresAt) return;
  const key = RECEIPT_ESCALATION_NOTICE_PREFIX + hash([kind, row.id, row.v, recipientId, noticeId]);
  if (db.getRow('notifications', key, true)) return;
  const pending = readQueue(db);
  if (pending.some(event => event.key === key)) return;
  const next = pending.filter(event => event.kind !== kind || event.entityId !== row.id);
  if (next.length >= MAX_QUEUE) {
    recordAuditEntry(db, null, 'RECEIPT_ESCALATION_SKIPPED', kind === 'handover' ? 'shiftHandovers' : 'tasks', row.id, 'WARNING', 'تجاوزت قائمة التصعيد الحد؛ استخدم المتابعة اليدوية.');
    return;
  }
  db.setMeta(QUEUE, JSON.stringify([...next, { ...scope, entityId: row.id, version: row.v, recipientId, noticeId, dueAt, expiresAt, key }]));
}
type Decision = { status: 'stop' | 'confirmed'; reason: string } | { status: 'send'; supervisor: string; path: string };
function decide(db: NewsroomDatabase, event: Pending, now: number): Decision {
  const recipient = active(db, event.recipientId);
  const kind = event.kind;
  const collection = kind === 'assignment' ? 'tasks' : 'shiftHandovers';
  const row = db.getRow(collection, event.entityId);
  if (!row || row.d.deletedAt || !recipient || !inScope(db, recipient, event.stationId, event.departmentId) ||
      row.d.departmentId !== event.departmentId) return { status: 'stop', reason: 'تغيّر نطاق العمل أو حساب المستلم.' };
  const notice = db.getRow('notifications', event.noticeId)?.d;
  if (!notice || notice.userId !== recipient.id) return { status: 'stop', reason: 'لم يعد إشعار التكليف متاحًا للمستلم.' };
  const recipientAuth = buildAuthContext(db, recipient, 'receipt-escalation');
  const lookup = lookupFor(db);
  if (kind === 'assignment') {
    if (row.v !== event.version || row.d.stationId !== event.stationId || isTaskClosed(row.d.status) ||
        !['CRITICAL', 'URGENT'].includes(row.d.priority) || taskAssigneeId(row.d) !== recipient.id ||
        !canRead(recipientAuth, 'tasks', row.d, lookup)) return { status: 'stop', reason: 'تغيّر التكليف أو انتهى أو سُحبت صلاحية الاطلاع عليه.' };
    if (notice.acknowledgedAt) return { status: 'confirmed', reason: 'أقرّ المستلم الاطلاع صراحةً.' };
  } else {
    // Manual reminders write lastRemindedAt and increment the row version. The published
    // content remains immutable, so only the live recipient window and authority matter here.
    const window = handoverWindow(db, row, recipient.id);
    const corrected = db.listCollection('shiftHandovers').some(item => item.d.state === 'PUBLISHED' && item.d.supersedesId === row.id);
    if (!window || now < window.start || now >= window.end || corrected || active(db, row.d.authorId)?.stationId !== event.stationId ||
        !recipientAuth.can('handover.view') ||
        !moduleAllowed(recipientAuth, 'planning', event.stationId)) return { status: 'stop', reason: 'تغيّرت مناوبة الاستلام أو انتهت صلاحية الاستلام.' };
    const receiptId = 'receipt-' + hash([row.id, recipient.id]);
    if (db.getRow('handoverReceipts', receiptId)) return { status: 'confirmed', reason: 'أكد المستلم تسليم الوردية صراحةً.' };
  }
  const zone = stationTimeZone(db.getRow('settings', 'singleton')?.d?.defaultTimezone) || 'UTC';
  const today = stationWall(now, zone).date;
  const roster = projectDatabaseRoster(db, addDaysIso(today, -1), today);
  const onDuty = new Set(onDutyAt(roster, now, event.departmentId, zone).filter(entry => entry.isLead).map(entry => entry.userId));
  const supervisors = [...onDuty].filter(id => {
    if (id === recipient.id) return false;
    const supervisor = active(db, id);
    if (!supervisor || !inScope(db, supervisor, event.stationId, event.departmentId)) return false;
    const auth = buildAuthContext(db, supervisor, 'receipt-escalation');
    return kind === 'assignment'
      ? auth.can('tasks.create_assign') && canRead(auth, 'tasks', row.d, lookup)
      : auth.can('handover.manage') && auth.can('handover.view') && moduleAllowed(auth, 'planning', event.stationId);
  });
  if (supervisors.length !== 1) return { status: 'stop', reason: 'لا يوجد مشرف مناوب مؤهل واحد في النطاق؛ استخدم المتابعة اليدوية.' };
  return { status: 'send', supervisor: supervisors[0], path: kind === 'assignment' ? `/tasks/${encodeURIComponent(row.id)}` : shiftHandoverPath(row.id) };
}

export function sendDueReceiptEscalations(db: NewsroomDatabase, now = Date.now()) {
  if (!db.getMeta(QUEUE)) return 0;
  return db.transaction(() => {
    const pending = readQueue(db);
    const configured = rules();
    const keep: Pending[] = [];
    let sent = 0;
    for (const event of pending) {
      const scope = configured.get(scopeKey(event));
      if (scope?.graceMinutes === event.graceMinutes && event.dueAt > now) { keep.push(event); continue; }
      const collection = event.kind === 'assignment' ? 'tasks' : 'shiftHandovers';
      if (db.getRow('notifications', event.key, true)) continue;
      const result = scope?.graceMinutes !== event.graceMinutes
        ? { status: 'stop' as const, reason: 'عُطّلت سياسة التصعيد أو تغيرت بعد تسجيله.' }
        : now >= event.expiresAt ? { status: 'stop' as const, reason: 'انتهت نافذة التصعيد.' } : decide(db, event, now);
      if (result.status === 'send') {
        writeNotification(db, { userId: result.supervisor, category: 'system', inAppOnly: true,
          title: event.kind === 'assignment' ? 'تكليف عاجل بانتظار الإقرار' : 'تسليم وردية بانتظار تأكيد الاستلام',
          message: 'لم يصل إقرار المستلم ضمن المهلة. افتح السجل للمتابعة.', linkUrl: result.path,
        }, { id: event.key, createdAt: new Date(now).toISOString() });
        recordAuditEntry(db, null, 'RECEIPT_ESCALATION_SENT', collection, event.entityId, 'INFO', 'أُرسل تنبيه داخلي إلى المشرف المناوب المؤهل.');
        sent++;
      } else {
        recordAuditEntry(db, null, result.status === 'confirmed' ? 'RECEIPT_ESCALATION_CONFIRMED' : 'RECEIPT_ESCALATION_SKIPPED',
          collection, event.entityId, 'INFO', result.reason);
      }
    }
    if (keep.length !== pending.length) db.setMeta(QUEUE, JSON.stringify(keep));
    return sent;
  });
}
