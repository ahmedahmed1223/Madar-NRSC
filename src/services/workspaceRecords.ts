import { isWorkspaceRecord, MAX_WORKSPACE_RECORDS, workspaceRecordKey, type WorkspaceRecord } from '../shared/workspaceRecords';
export * from '../shared/workspaceRecords';

export const workspaceRecordsStorageKey = (database: string, account: string) =>
  'madar-workspace-records:v1:' + JSON.stringify([database, account]);

export function readWorkspaceRecords(key: string): WorkspaceRecord[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const known = new Set<string>();
    return raw.slice(0, MAX_WORKSPACE_RECORDS).filter((record): record is WorkspaceRecord => {
      if (!isWorkspaceRecord(record) || known.has(workspaceRecordKey(record))) return false;
      known.add(workspaceRecordKey(record));
      return true;
    }).map(({ kind, id }) => ({ kind, id }));
  } catch { return []; }
}
