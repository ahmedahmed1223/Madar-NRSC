import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('reuses the bounded storage inventory and exposes its observation time across concurrent monitor reads', async () => {
  const server = await createTestServer();
  try {
    const aggregate = vi.spyOn(server.db, 'uploadStorageInventory');
    const orphan = vi.spyOn(server.db, 'findOrphanUploads');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const responses = await Promise.all(Array.from({ length: 3 }, () => admin.get('/api/v1/admin/overview').expect(200)));
    expect(aggregate).toHaveBeenCalledTimes(1);
    expect(orphan).toHaveBeenCalledTimes(1);
    const times = responses.map(res => res.body.data.storage.inventoryMeasuredAt);
    expect(times[0]).toEqual(expect.any(String));
    expect(new Set(times).size).toBe(1);
    aggregate.mockRestore();
    orphan.mockRestore();
  } finally { server.close(); }
});

it('reports configured local, cloud-only and hybrid policies without changing them', async () => {
  const server = await createTestServer({ BACKUP_INTERVAL_HOURS: '6' });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    for (const storage of [
      { primaryMedia: 'local', keepLocalCopy: true, primaryBackups: 'local', scheduledBackups: true },
      { primaryMedia: 'dropbox', keepLocalCopy: false, primaryBackups: 'gdrive', scheduledBackups: false },
      { primaryMedia: 'gdrive', keepLocalCopy: true, primaryBackups: 'none', scheduledBackups: false },
    ]) {
      const settings = server.db.getRow('settings', 'singleton')!;
      server.db.writeRow('settings', settings.id, { ...settings.d, storage }, settings.p, null);
      const { data } = (await admin.get('/api/v1/admin/overview').expect(200)).body;
      expect(data.storage.policy).toEqual({ primaryMedia: storage.primaryMedia, keepLocalCopy: storage.keepLocalCopy });
      expect(data.storage.backup).toMatchObject({ target: storage.primaryBackups, status: storage.scheduledBackups ? 'overdue' : 'disabled' });
      expect(server.db.getRow('settings', 'singleton')!.d.storage).toEqual(storage);
    }
  } finally { server.close(); }
});
