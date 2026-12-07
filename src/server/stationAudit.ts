import type { AuditLog, SystemSettings } from '../types';
import { stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import type { AuthContext } from './auth';

const OPERATIONS = new Set(['CREATE', 'STATUS_CHANGE', 'PUBLISH', 'UNPUBLISH', 'DELETE', 'RESTORE']);
const RECORDS = new Set(['NEWS', 'STORY', 'PROGRAM', 'EPISODE', 'BULLETIN', 'MEDIA', 'TASK', 'DIARY', 'BOOKING', 'RESOURCE', 'REQUEST', 'PRODUCTION_CARD']);

export function readsStationActivity(auth: AuthContext, log: AuditLog | undefined, settings?: SystemSettings) {
  if (!log?.stationId || !auth.can('audit.view_station') || !auth.can('audit.view') ||
      log.severity === 'SECURITY' || !OPERATIONS.has(log.actionType ?? '') || !RECORDS.has(log.targetEntity ?? '')) return false;
  return stationScope(stationsOf(settings), auth.user, stationGroupsOf(settings)).has(log.stationId);
}

/** A supervisor sees activity in their scope without exposing another person's identifying fields. */
export function stationAuditProjection(log: AuditLog): AuditLog {
  return {
    id: log.id, userId: '', userName: 'عضو الفريق',
    actionType: log.actionType, targetEntity: log.targetEntity, stationId: log.stationId,
    severity: log.severity, details: 'نشاط تشغيلي ضمن المحطة', timestamp: log.timestamp,
  };
}
