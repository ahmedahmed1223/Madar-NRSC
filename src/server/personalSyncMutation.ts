import { ENTITY_ID_PATTERN, type EntityRow, type SyncOp, type SyncOpResult } from '../shared/collections';
import { MODULE_UNAVAILABLE } from '../shared/moduleAccess';
import { preparePersonalTask } from '../shared/personalTasks';
import { preparePersonalNote } from '../shared/personalWorkspace';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowsRecord } from './moduleAccess';
import { POLICIES } from './policy';
import { isPlainObject } from './syncStampers';

export type PersonalCollection = 'personalNotes' | 'personalTasks';
export type PersonalSyncOp = SyncOp & { c: PersonalCollection };
export type PersonalMutation = {
  collection: PersonalCollection;
  id: string;
  data: unknown;
  position: number;
  deleted: boolean;
};

export function isPersonalSyncOp(value: unknown): value is PersonalSyncOp {
  return isPlainObject(value) && (value.c === 'personalTasks' || value.c === 'personalNotes') &&
    typeof value.id === 'string' && ENTITY_ID_PATTERN.test(value.id) && (value.op === 'upsert' || value.op === 'delete');
}

export function preparePersonalMutation(db: NewsroomDatabase, auth: AuthContext, op: PersonalSyncOp,
  limit: number): { mutation: PersonalMutation } | { result: SyncOpResult } {
  const { c: collection, id } = op;
  const current = db.getRow(collection, id) ?? undefined;
  const before = current?.d ?? null;
  if (collection === 'personalTasks' && op.op === 'upsert' && !current && typeof op.baseV === 'number' && op.baseV > 0) {
    return { result: { ok: false, code: 'NOT_FOUND', message: 'لم يعد السجل موجوداً' } };
  }
  if (collection === 'personalTasks' && (!moduleAllowsRecord(auth, collection, collection, before) ||
    !moduleAllowsRecord(auth, collection, collection, op.d))) {
    return { result: { ok: false, code: 'FORBIDDEN', message: MODULE_UNAVAILABLE } };
  }
  const owner = db.privateRecordOwner(collection, id);
  if (owner && owner !== auth.user.id) {
    return { result: { ok: false, code: 'FORBIDDEN', message: 'هذا السجل الخاص غير متاح لك' } };
  }
  const conflict = (message: string) => ({ result: { ok: false, code: 'CONFLICT', message, current } as SyncOpResult });
  const forbidden = (message: string) => ({ result: { ok: false, code: 'FORBIDDEN', message, current } as SyncOpResult });
  const invalid = (message: string, row?: EntityRow) => ({ result: { ok: false, code: 'INVALID', message, current: row } as SyncOpResult });

  if (op.op === 'delete') {
    if (!current) return { result: { ok: true, row: { c: collection, id, v: 0, p: 0, deleted: true } } };
    if (op.baseV !== current.v) return conflict('تغيّر السجل؛ راجع النسخة الحالية قبل حذفه');
    const denied = POLICIES[collection]({ auth, collection, kind: 'delete', before, after: null });
    if (denied) return forbidden(denied);
    if (collection === 'personalTasks') {
      if (before.deletedAt) return { result: { ok: true, row: current } };
      return { mutation: { collection, id, data: { ...before, deletedAt: new Date().toISOString() },
        position: current.p, deleted: false } };
    }
    return { mutation: { collection, id, data: before, position: current.p, deleted: true } };
  }

  if (collection === 'personalNotes' && !current && typeof op.baseV === 'number' && op.baseV > 0) {
    return { result: { ok: false, code: 'NOT_FOUND', message: 'حُذفت الملاحظة التي كنت تعمل عليها' } };
  }
  if (owner && !current) return conflict('حُذف هذا السجل؛ أنشئ سجلًا جديدًا');
  if (collection === 'personalTasks' && (before?.deletedAt || (isPlainObject(op.d) && op.d.deletedAt))) {
    return { result: { ok: false, code: 'FORBIDDEN', message: 'استخدم سلة المحذوفات لاستعادة المهمة' } };
  }
  if (!isPlainObject(op.d)) return invalid('بيانات غير صالحة');
  if (Buffer.byteLength(JSON.stringify(op.d)) > limit) return invalid('حجم السجل يتجاوز الحد المسموح');
  if (current && op.baseV !== current.v) {
    return conflict(op.baseV === undefined ? 'السجل موجود مسبقاً' : 'تم تعديل هذا السجل من مستخدم آخر، تم تحميل أحدث نسخة');
  }
  let after;
  try {
    after = collection === 'personalNotes'
      ? preparePersonalNote(id, auth.user.id, op.d as unknown as Parameters<typeof preparePersonalNote>[2], before)
      : preparePersonalTask(id, auth.user.id, op.d as unknown as Parameters<typeof preparePersonalTask>[2], before);
  } catch (error) {
    return invalid(error instanceof Error ? error.message : 'بيانات غير صالحة', current);
  }
  const denied = POLICIES[collection]({ auth, collection, kind: current ? 'update' : 'create', before, after });
  if (denied) return forbidden(denied);
  const position = typeof op.p === 'number' && Number.isFinite(op.p) ? op.p : current?.p ?? db.positionBounds(collection).max + 1;
  return { mutation: { collection, id, data: after, position, deleted: false } };
}
