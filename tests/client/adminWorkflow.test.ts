import { expect, it, vi } from 'vitest';
import { apiService } from '../../src/services/api';
import { dataStore } from '../../src/services/dataStore';
import { STORAGE_KEYS } from '../../src/services/domains/storeContext';
import { storagePurposes } from '../../src/components/settings/StoragePurposeTable';
import { DEFAULT_STORAGE, type StorageStatus } from '../../src/shared/storage';
import { historyCsv, historyPeriod } from '../../src/shared/cgHistory';

it('previews browser conflicts without writing, deduplicates incoming additions and excludes accounts', () => {
  const get = vi.spyOn(dataStore, 'get').mockImplementation(key => key === STORAGE_KEYS.NEWS ? [{ id: 'original', title: 'محفوظ' }] : []);
  const set = vi.spyOn(dataStore, 'set').mockImplementation(() => undefined);
  const settings = vi.spyOn(apiService, 'getSettings').mockReturnValue({ organizationName: 'اختبار' } as ReturnType<typeof apiService.getSettings>);
  try {
    const snapshot = JSON.parse(apiService.exportClientBackup());
    expect(snapshot.scope).toBe('browser-visible-data-only');
    expect(snapshot.data.USERS).toBeUndefined();
    const content = JSON.stringify({ exportedAt: snapshot.exportedAt, data: {
      NEWS: [{ id: 'original', title: 'التعديل' }, { id: 'next' }, { id: 'next' }], USERS: [{ id: 'test' }],
    } });
    expect(apiService.previewClientBackup(content)).toMatchObject({ added: 1, skipped: 3, conflicts: ['NEWS/original'], exportedAt: snapshot.exportedAt });
    expect(set).not.toHaveBeenCalled();
    expect(apiService.restoreClientBackup(content)).toEqual({ added: 1, skipped: 3 });
    expect(set).toHaveBeenCalledExactlyOnceWith(STORAGE_KEYS.NEWS, [{ id: 'original', title: 'محفوظ' }, { id: 'next' }]);
  } finally {
    settings.mockRestore(); get.mockRestore(); set.mockRestore();
  }
});

it('separates a Dropbox media outage from Drive backups and a healthy network bridge', () => {
  const status = { primaryMedia: 'dropbox', primaryBackups: 'gdrive', dropbox: { connected: false }, gdrive: { connected: true },
    share: { enabled: true, mode: 'bridge', bridgeOnline: true }, lastCopies: { dropbox: { state: 'FAILED', at: '2026-12-01' } },
  } as unknown as StorageStatus;
  status.lastBackupDelivery = { target: 'gdrive', at: '2026-12-02', status: 'ok', external: false };
  const rows = storagePurposes(status, DEFAULT_STORAGE, { gdrive: true });
  expect(rows[0]).toMatchObject({ purpose: 'وسائط أساسية', activity: 'فشل النسخ · 2026-12-01' });
  expect(rows[2]).toMatchObject({ name: 'جسر الشبكة', impact: 'متصل' });
  expect(rows[3]).toMatchObject({ name: 'Google Drive', purpose: 'النسخ الاحتياطي' });
  expect(rows[3].activity).toContain('2026-12-02');
  expect(rows[3].impact).toBe('وجهة النسخ مهيأة');
  expect(storagePurposes({ ...status, primaryBackups: 'nas' }, DEFAULT_STORAGE)[3].activity).toBe('لا سجل لهذه الوجهة');
});

it('matches station midnight to UTC and exports only the visible operator label', () => {
  const zone = 'Asia/Hebron';
  const period = historyPeriod('2026-12-05', '2026-12-05', zone);
  expect(period).toEqual({ from: '2026-12-04T22:00:00.000Z', to: '2026-12-05T21:59:59.999Z' });
  const item = { stationId: 'studio', at: period.from!, actorName: 'عضو الفريق', id: 'private', action: 'show', category: 'send', entity: 'urgent', outcome: 'accepted' } as const;
  expect(historyCsv([item], zone)[1]).toEqual(['studio', '2026-12-05 00:00:00', period.from, 'عضو الفريق', 'send', 'show', 'accepted']);
});
