import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { NewsroomDatabase } from '../src/server/db';
import { localStorageSnapshot, storageMetadataSnapshot } from '../src/server/storageFootprint';

function measure(fn: () => unknown, count = 40) {
  const times: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return { p50: Number(times[Math.ceil(count * .5) - 1].toFixed(3)), p95: Number(times[Math.ceil(count * .95) - 1].toFixed(3)) };
}

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'madar-storage-bench-'));
  const db = new NewsroomDatabase(directory);
  try {
    const createdAt = new Date().toISOString();
    db.transaction(() => {
      for (let i = 0; i < 20_000; i++) {
        const id = 'synthetic-task-' + i;
        db.writeRow('tasks', id, { id, title: 'Synthetic workload ' + i, status: 'COMPLETED' }, i, null);
      }
      for (let i = 0; i < 5_000; i++) {
        const id = 'upload-' + i;
        db.insertUpload({ id, storedName: id, originalName: id, sizeBytes: 64, mimeType: 'video/mp4', uploadedBy: 'fixture', localEvicted: i >= 1000, createdAt });
        if (i >= 1000) db.queueCopy(id, 'dropbox', 'DONE', 'fixture-' + id);
      }
    });
    await fs.mkdir(path.join(directory, 'uploads'));
    for (let i = 0; i < 1000; i += 20) await Promise.all(Array.from({ length: 20 }, (_, offset) =>
      fs.writeFile(path.join(directory, 'uploads', 'upload-' + (i + offset)), Buffer.alloc(64))));
    if (db.stats().fileSizeBytes !== db.databaseSizeBytes()) throw new Error('Database size mismatch');
    const oldSize = measure(() => db.stats().fileSizeBytes);
    const directSize = measure(() => db.databaseSizeBytes());
    const oldUploads = measure(() => db.uploadsSummary());
    const inventory = measure(() => db.uploadStorageInventory());
    storageMetadataSnapshot(db);
    const cachedInventory = measure(() => storageMetadataSnapshot(db));
    const start = performance.now();
    const initial = localStorageSnapshot(db, directory);
    const initialRequestMs = Number((performance.now() - start).toFixed(3));
    let current = initial;
    while (current.status === 'measuring' && performance.now() - start < 5000) {
      await new Promise(resolve => setTimeout(resolve, 20));
      current = localStorageSnapshot(db, directory);
    }
    const scanWallMs = Number((performance.now() - start).toFixed(3));
    const cachedRequest = measure(() => localStorageSnapshot(db, directory), 100);
    console.log(JSON.stringify({ scope: 'isolated SQLite synthetic 20k tasks, 5k upload records, 1k files; milliseconds',
      oldSize, directSize, oldUploads, inventory, cachedInventory, initialRequestMs, scanWallMs, cachedRequest,
      scanStatus: current.status, files: current.uploads?.files, logicalBytes: db.uploadStorageInventory().total.bytes }, null, 2));
  } finally {
    db.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}
void main();
