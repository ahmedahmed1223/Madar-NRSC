import { EDIT_LOCK_LABELS, isLockActive, parseEditLockId } from '../shared/collections';
import type { AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { canRead, stationBindingVisible } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';

export function editLockTarget(db: NewsroomDatabase, auth: AuthContext, id: string) {
  const target = parseEditLockId(id);
  const lookup = (collection: Parameters<typeof db.getRow>[0], entityId: string) => db.getRow(collection, entityId)?.d;
  const entity = target && lookup(target.collection, target.entityId);
  if (!target || !entity || entity.deletedAt || !canRead(auth, target.collection, entity, lookup)) return;
  const stationId = entity.stationId || (target.collection === 'bulletinStories' ? lookup('bulletins', entity.bulletinId)?.stationId : undefined)
    || (target.collection === 'episodes' ? lookup('programs', entity.programId)?.stationId : undefined);
  if (!stationBindingVisible(auth, stationId, lookup('settings', 'singleton'))) return;
  return { ...target, title: String(entity.title || entity.slug || entity.name || entity.id), stationId };
}

export function revokeEditLock(db: NewsroomDatabase, auth: AuthContext, input: { id: string; version: number; reason: string }, ip?: string) {
  if (!auth.can('system.settings')) throw new BusinessWriteError(403, 'صلاحياتك لا تسمح بتحرير القفل');
  const { id, version, reason } = input;
  db.serializeEditLock(id);
  const target = editLockTarget(db, auth, id);
  if (!target) throw new BusinessWriteError(404, 'السجل غير متاح');
  const row = db.getRow('editLocks', id);
  if (!row || row.v !== version || !isLockActive(row.d)) {
    throw new BusinessWriteError(409, 'تغيّر القفل. حدّث القائمة ثم راجع القفل الحالي', 'EDIT_LOCK_CHANGED');
  }
  const now = new Date().toISOString();
  db.writeRow('editLocks', id, { ...row.d, revokedAt: now, expiresAt: now }, row.p, auth.user.id);
  recordAuditEntry(db, auth.user, 'EDIT_LOCK_REVOKED', target.collection, target.entityId, 'WARNING',
    `فك قفل تحرير ${EDIT_LOCK_LABELS[target.collection]} «${target.title}» الذي كان لدى ${row.d.userName}. السبب: ${reason}`, ip);
}
