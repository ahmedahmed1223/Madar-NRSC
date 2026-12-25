import type { AuditLog, User } from '../types';
import { newId } from '../shared/ids';
import type { NewsroomDatabase } from './db';
import type { CgHistoryStamp } from '../shared/cgHistory';

export function recordAuditEntry(db: NewsroomDatabase, actor: Pick<User, 'id' | 'fullName' | 'role'> | null,
  actionType: string, targetEntity: string, targetId: string, severity: string, details: string, ip?: string, cgHistory?: CgHistoryStamp) {
  const entry: AuditLog = {
    id: newId('aud'), userId: actor?.id || 'system', userName: actor?.fullName || 'النظام',
    userRole: actor?.role || 'SUPER_ADMIN', actionType, targetEntity, targetId, severity, details,
    ipAddress: ip || 'unknown', timestamp: new Date().toISOString(),
    ...(cgHistory && { stationId: cgHistory.stationId, cgHistory }),
  };
  db.writeRow('auditLogs', entry.id, entry, db.positionBounds('auditLogs').min - 1, actor?.id ?? null);
}
