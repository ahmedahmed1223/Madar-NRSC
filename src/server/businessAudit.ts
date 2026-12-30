import type { AuditLog, User } from '../types';
import { newId } from '../shared/ids';
import type { NewsroomDatabase } from './db';
import type { CgHistoryStamp } from '../shared/cgHistory';
import { departmentsOf, findDepartmentId } from '../shared/departments';
import { stationsOf } from '../shared/stations';

export function recordAuditEntry(db: NewsroomDatabase, actor: (Pick<User, 'id' | 'fullName' | 'role' | 'departmentId' | 'stationId'> & { department?: string }) | null,
  actionType: string, targetEntity: string, targetId: string, severity: string, details: string, ip?: string, cgHistory?: CgHistoryStamp) {
  if (cgHistory && actionType === 'CG_COMMAND') {
    const settings = db.getRow('settings', 'singleton')?.d;
    const teams = departmentsOf(settings);
    const actorDepartmentId = actor?.departmentId || findDepartmentId(actor, teams);
    cgHistory = { ...cgHistory, actorStationId: actor?.stationId, actorDepartmentId,
      actorStationName: stationsOf(settings).find(s => s.id === actor?.stationId)?.name,
      actorDepartmentName: teams.find(d => d.id === actorDepartmentId)?.name };
  }
  const entry: AuditLog = {
    id: newId('aud'), userId: actor?.id || 'system', userName: actor?.fullName || 'النظام',
    userRole: actor?.role || 'SUPER_ADMIN', actionType, targetEntity, targetId, severity, details,
    ipAddress: ip || 'unknown', timestamp: new Date().toISOString(),
    ...(actor?.stationId && {actorStationId: actor.stationId}),
    ...(actor?.departmentId && {actorDepartmentId: actor.departmentId}),
    ...(cgHistory && { stationId: cgHistory.stationId, cgHistory }),
  };
  db.writeRow('auditLogs', entry.id, entry, db.positionBounds('auditLogs').min - 1, actor?.id ?? null);
}
