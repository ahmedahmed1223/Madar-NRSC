import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('distinguishes logical upload bytes, recorded remote copies and local filesystem measurements', async () => {
  const server = await createTestServer();
  try {
    const { db, config } = server;
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const now = new Date().toISOString();
    for (const [id, sizeBytes, localEvicted] of [
      ['local', 300, false], ['absent', 500, false], ['cloud', 1_000_000, true], ['managed', 2_000_000, true],
    ] as const) {
      db.insertUpload({ id, storedName: id + '.mp4', originalName: id + '.mp4', mimeType: 'video/mp4',
        sizeBytes, localEvicted, remotePrimary: id === 'managed', uploadedBy: 'usr-1', createdAt: now });
    }
    db.setMeta('storage.upload.destination.managed', JSON.stringify({ id: 'dest', name: 'remote.mp4', folder: '', binding: 'recorded' }));
    db.queueCopy('cloud', 'dropbox');
    db.finishCopy('cloud', 'dropbox', 'remote-cloud');
    db.queueCopy('cloud', 'gdrive');
    db.finishCopy('cloud', 'gdrive', 'another-copy');
    await fs.mkdir(path.join(config.dataDir, 'uploads'), { recursive: true });
    await fs.writeFile(path.join(config.dataDir, 'uploads', 'local.mp4'), Buffer.alloc(300));
    await fs.mkdir(path.join(config.dataDir, 'media-storage-staging'), { recursive: true });
    await fs.writeFile(path.join(config.dataDir, 'media-storage-staging', 'temporary'), Buffer.alloc(48));
    await fs.writeFile(path.join(config.dataDir, 'backups', 'old.sqlite'), Buffer.alloc(63));
    const read = async () => (await admin.get('/api/v1/admin/overview').expect(200)).body.data.storage;
    const expensive = vi.spyOn(db, 'stats');
    const first = await read();
    expect(first.uploads).toEqual({ files: 4, bytes: 3_000_800 });
    expect(first.inventory).toMatchObject({
      evicted: { files: 2, bytes: 3_000_000 }, recordedRemote: { files: 2, bytes: 3_000_000 },
      recordedCopies: { files: 1, bytes: 1_000_000 }, managedReferences: { files: 1, bytes: 2_000_000 },
      expectedLocal: { files: 2, bytes: 800 },
    });
    expect(first.local.status).toBe('measuring');
    await expect.poll(async () => (await read()).local.status).toBe('complete');
    const report = await read();
    expect(report.local).toMatchObject({
      status: 'complete',
      uploads: { apparentBytes: 300, files: 1 },
      temporary: { apparentBytes: 48, files: 1 },
      backups: { apparentBytes: 63, files: 1 },
      missing: { files: 1, bytes: 500, exact: true },
    });
    expect(JSON.stringify(report)).not.toContain(config.dataDir);
    expect(JSON.stringify(report)).not.toContain('remote-cloud');
    expect(expensive).not.toHaveBeenCalled();
    expensive.mockRestore();
  } finally { server.close(); }
});

it('does not treat a previous backup destination as the current successful delivery', async () => {
  const server = await createTestServer({ BACKUP_INTERVAL_HOURS: '6' });
  try {
    server.db.setMeta('backup_last_delivery', JSON.stringify({ status: 'ok', target: 'dropbox', at: new Date().toISOString() }));
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const { data } = (await admin.get('/api/v1/admin/overview').expect(200)).body;
    expect(data.storage.backup).toMatchObject({ target: 'local', status: 'overdue' });
    expect(data.alerts.some((item: { text: string }) => item.text.includes('تسليم ناجح'))).toBe(true);
  } finally { server.close(); }
});

it('labels unused uploads as a sample when the inventory exceeds the orphan cap', async () => {
  const { db, config, close } = await createTestServer();
  try {
    const { adminOverview } = await import('../../src/server/adminOverview');
    const createdAt = new Date(Date.now() - 3600_000).toISOString();
    db.transaction(() => {
      for (let i = 0; i < 1001; i++) {
        db.insertUpload({ id: 'unlinked-' + i, storedName: 'unlinked-' + i, originalName: 'unlinked',
          mimeType: 'video/mp4', sizeBytes: 10, localEvicted: true, uploadedBy: 'usr-1', createdAt });
      }
    });
    expect(adminOverview(db, config).storage.unused).toEqual({ files: 1000, bytes: 10000, sampled: true });
  } finally { close(); }
});