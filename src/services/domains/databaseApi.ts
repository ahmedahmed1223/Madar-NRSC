import type { DbStats, SqlQueryResult, DbBackupFileInfo } from '../../types';
import type { BackupStatus, BackupVerification, BackupRehearsal, DatabaseDiagnosticReport, RecentServerErrors } from '../../shared/databaseDiagnostics';
import { apiFetch, downloadDatabaseFile } from '../http';
import { dataStore } from '../dataStore';

/** Administrative transport. Identity confirmation stays in request bodies, never download URLs. */
export const databaseApi = {
  async getDbStats(): Promise<DbStats & { sqlConsoleEnabled?: boolean; resetEnabled?: boolean; confirmationTotpRequired?: boolean }> {
    const res = await apiFetch<{ data: DbStats }>('/api/v1/db/stats');
    return res.data;
  },

  async executeSqlQuery(query: string): Promise<SqlQueryResult> {
    try {
      const res = await apiFetch<{ data: SqlQueryResult }>('/api/v1/db/query', { method: 'POST', json: { query } });
      return res.data;
    } catch (err: any) {
      return { columns: ['Error'], values: [[err.message]], rowCount: 0, executionTimeMs: 0, error: err.message } as SqlQueryResult;
    }
  },

  async resetDatabase(confirmationToken: string, localAirEnded: boolean): Promise<DbStats> {
    const res = await apiFetch<{ data: DbStats }>('/api/v1/db/reset', { method: 'POST', json: { confirmationToken, localAirEnded }, confirmationErrors: true });
    await dataStore.pull();
    return res.data;
  },

  async getBackups(): Promise<DbBackupFileInfo[]> {
    const res = await apiFetch<{ data: DbBackupFileInfo[] }>('/api/v1/db/backups');
    return res.data;
  },
  async getBackupStatus(): Promise<BackupStatus> {
    return (await apiFetch<{ data: BackupStatus }>('/api/v1/db/backup-status')).data;
  },
  async getServerErrors(): Promise<RecentServerErrors> {
    return (await apiFetch<{ data: RecentServerErrors }>('/api/v1/db/errors')).data;
  },
  async getDatabaseDiagnostics(): Promise<DatabaseDiagnosticReport> {
    return (await apiFetch<{ data: DatabaseDiagnosticReport }>('/api/v1/db/diagnostics')).data;
  },
  async verifyBackup(fileName: string): Promise<BackupVerification> {
    return (await apiFetch<{ data: BackupVerification }>('/api/v1/db/backups/verify', { method: 'POST', json: { fileName } })).data;
  },
  async rehearseBackup(fileName: string): Promise<BackupRehearsal> {
    return (await apiFetch<{ data: BackupRehearsal }>('/api/v1/db/backups/rehearse', { method: 'POST', json: { fileName } })).data;
  },
  async confirmDatabaseOperation(input: { action: 'restore' | 'reset'; fileName?: string; password: string; totp?: string }): Promise<{ token: string; expiresAt: string }> {
    return (await apiFetch<{ data: { token: string; expiresAt: string } }>('/api/v1/db/confirm-operation', { method: 'POST', json: input, confirmationErrors: true })).data;
  },

  /** Sends the one-time confirmation in the request body before reading the file. */
  async downloadConfirmedDatabase(kind: 'download' | 'export', input: { fileName?: string; password: string; totp?: string }) {
    const { token } = (await apiFetch<{ data: { token: string } }>('/api/v1/db/confirm-operation', { method: 'POST', json: { action: kind, ...input }, confirmationErrors: true })).data;
    return downloadDatabaseFile(kind === 'download' ? '/api/v1/db/backups/download' : '/api/v1/db/export', {
      fileName: input.fileName, confirmationToken: token,
    });
  },

  async createBackup(): Promise<DbBackupFileInfo | null> {
    const res = await apiFetch<{ data: DbBackupFileInfo }>('/api/v1/db/backups', { method: 'POST' });
    return res.data;
  },

  async restoreBackup(fileName: string, confirmationToken: string, localAirEnded: boolean): Promise<DbStats> {
    const res = await apiFetch<{ data: DbStats }>('/api/v1/db/backups/restore', { method: 'POST', json: { fileName, confirmationToken, localAirEnded }, confirmationErrors: true });
    await dataStore.pull();
    return res.data;
  },

};
