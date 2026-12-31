import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { measureLocalStorage } from '../../src/server/storageFootprint';

it('counts hard-linked bytes only once and does not walk linked external directories', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'madar-storage-metrics-'));
  try {
    const uploads = path.join(root, 'uploads');
    const backup = path.join(root, 'backups');
    const external = path.join(root, 'external');
    for (const dir of [uploads, backup, external]) await fs.mkdir(dir);
    await fs.writeFile(path.join(uploads, 'one'), Buffer.alloc(31));
    await fs.link(path.join(uploads, 'one'), path.join(backup, 'same'));
    await fs.writeFile(path.join(external, 'not-madar'), Buffer.alloc(999));
    await fs.symlink(external, path.join(uploads, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const snapshot = await measureLocalStorage(root, []);
    expect(snapshot.status).toBe('partial');
    expect(snapshot.uploads).toMatchObject({ apparentBytes: 31, files: 1, complete: false });
    expect(snapshot.backups).toMatchObject({ apparentBytes: 0, files: 0 });
    expect(snapshot.missing).toBeUndefined();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

it('labels bounded scans as partial instead of claiming a complete zero or missing count', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'madar-storage-bounded-'));
  try {
    const uploads = path.join(root, 'uploads');
    await fs.mkdir(uploads);
    for (let i = 0; i < 25; i++) await fs.writeFile(path.join(uploads, String(i)), Buffer.alloc(20));
    const snapshot = await measureLocalStorage(root, [{ stored_name: 'absent', size_bytes: 200 }], { sampleLimit: 6 });
    expect(snapshot.status).toBe('partial');
    expect(snapshot.uploads?.files).toBeLessThan(25);
    expect(snapshot.uploads?.complete).toBe(false);
    expect(snapshot.missing).toBeUndefined();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
