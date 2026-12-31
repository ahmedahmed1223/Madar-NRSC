import fs from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { NewsroomDatabase } from './db';
import type { LocalStorageMeasurement, StorageFolderMeasurement } from '../shared/adminOverview';

const SAMPLE_LIMIT = 10_000;
const CACHE_MS = 90_000;
const SCAN_MS = 1_500;
const ROOTS = ['media-storage-staging', 'resumable-media', 'external-intake-parts', 'backup-staging', 'rehearsals'];

type Expected = { stored_name: string; size_bytes: number };
type Budget = { remaining: number; deadline: number; seen: Set<string> };
const empty = (): StorageFolderMeasurement => ({ files: 0, apparentBytes: 0, allocatedBytes: 0, complete: true });
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

function merge(target: StorageFolderMeasurement, part: StorageFolderMeasurement) {
  target.files += part.files;
  target.apparentBytes += part.apparentBytes;
  target.allocatedBytes = target.allocatedBytes === undefined || part.allocatedBytes === undefined
    ? undefined : target.allocatedBytes + part.allocatedBytes;
  target.complete &&= part.complete;
}

/** Only walk app-owned roots. Never follow symlinks or cross nested mounts. */
async function folder(root: string, budget: Budget, topLevelFiles?: Map<string, number>): Promise<StorageFolderMeasurement> {
  const result = empty();
  const admit = () => budget.remaining-- > 0 && performance.now() < budget.deadline;
  if (!admit()) return { ...result, complete: false };
  let rootStat: BigIntStats;
  try { rootStat = await fs.lstat(root, { bigint: true }); } catch (error) { return { ...result, complete: absent(error) }; }
  try {
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return { ...result, complete: false };
    const walk = async (current: string): Promise<void> => {
      if (!admit()) { result.complete = false; return; }
      const dir = await fs.opendir(current);
      for await (const entry of dir) {
        if (!admit()) { result.complete = false; break; }
        const filename = path.join(current, entry.name);
        let stat: BigIntStats;
        try { stat = await fs.lstat(filename, { bigint: true }); }
        catch { result.complete = false; continue; }
        if (stat.isSymbolicLink() || stat.dev !== rootStat.dev) { result.complete = false; continue; }
        if (stat.isDirectory()) { await walk(filename); continue; }
        if (!stat.isFile()) continue;
        if (current === root) topLevelFiles?.set(entry.name, Number(stat.size));
        // File identifiers may exceed Number.MAX_SAFE_INTEGER on Windows; keep exact bigint identity.
        const identity = stat.ino ? stat.dev + ':' + stat.ino : filename;
        if (budget.seen.has(identity)) continue;
        budget.seen.add(identity);
        result.files++;
        result.apparentBytes += Number(stat.size);
        // POSIX st_blocks counts allocated 512-byte blocks, not the logical size.
        // Windows does not reliably expose this measure through Node.
        result.allocatedBytes = process.platform === 'win32' || stat.blocks < 0n || result.allocatedBytes === undefined
          ? undefined : result.allocatedBytes + Number(stat.blocks) * 512;
      }
    };
    await walk(root);
  } catch { result.complete = false; }
  return result;
}

export async function measureLocalStorage(dataDir: string, expected: Expected[], options: { sampleLimit?: number; scanMs?: number } = {}): Promise<LocalStorageMeasurement> {
  const limit = options.sampleLimit ?? SAMPLE_LIMIT;
  const budget = { remaining: limit, deadline: performance.now() + (options.scanMs ?? SCAN_MS), seen: new Set<string>() };
  const names = new Map<string, number>();
  const uploads = await folder(path.join(dataDir, 'uploads'), budget, names);
  const backups = await folder(path.join(dataDir, 'backups'), budget);
  const temporary = empty();
  for (const name of ROOTS) merge(temporary, await folder(path.join(dataDir, name), budget));
  const missing = { files: 0, bytes: 0, mismatched: 0, exact: uploads.complete && expected.length <= limit };
  if (uploads.complete) {
    const checked = new Set<string>();
    for (const row of expected.slice(0, limit)) {
      const name = row.stored_name;
      if (checked.has(name)) continue;
      checked.add(name);
      if (path.basename(name) !== name || !names.has(name)) { missing.files++; missing.bytes += Number(row.size_bytes); }
      else if (names.get(name) !== Number(row.size_bytes)) missing.mismatched++;
    }
  }
  let disk: LocalStorageMeasurement['disk'];
  try {
    const stat = await fs.statfs(dataDir);
    disk = { freeBytes: Number(stat.bavail) * Number(stat.bsize), totalBytes: Number(stat.blocks) * Number(stat.bsize) };
  } catch { /* Unsupported or unavailable volume. */ }
  return { status: uploads.complete && backups.complete && temporary.complete && missing.exact ? 'complete' : 'partial',
    measuredAt: new Date().toISOString(), uploads, backups, temporary,
    missing: uploads.complete ? missing : undefined, disk };
}

type CacheEntry = { generation: number; startedAt: number; pending: boolean; value?: LocalStorageMeasurement };
const cache = new WeakMap<NewsroomDatabase, CacheEntry>();

/** No filesystem recursion on an overview request. Polls share one bounded scan per database generation. */
export function localStorageSnapshot(db: NewsroomDatabase, dataDir: string): LocalStorageMeasurement {
  const now = Date.now();
  let entry = cache.get(db);
  if (!entry || entry.generation !== db.generation) {
    entry = { generation: db.generation, startedAt: 0, pending: false };
    cache.set(db, entry);
  }
  if (!entry.pending && now - entry.startedAt >= CACHE_MS) {
    const current = entry;
    const expected = db.expectedLocalUploadSample(SAMPLE_LIMIT + 1);
    current.startedAt = now;
    current.pending = true;
    void measureLocalStorage(dataDir, expected).then(value => { current.value = value; }, () => {
      current.value = { status: 'unavailable', measuredAt: new Date().toISOString() };
    }).finally(() => { current.pending = false; });
  }
  if (!entry.value) return { status: now - entry.startedAt > 5_000 ? 'unavailable' : 'measuring' };
  if (entry.pending || now - Date.parse(entry.value.measuredAt || '') > CACHE_MS * 2) return { ...entry.value, status: 'stale' };
  return entry.value;
}

const META_CACHE_MS = 60_000;
function readStorageMetadata(db: NewsroomDatabase) {
  const { total: uploads, ...inventory } = db.uploadStorageInventory();
  const candidates = db.findOrphanUploads(0, 1001);
  const unused = candidates.slice(0, 1000);
  return { uploads, inventory, inventoryMeasuredAt: new Date().toISOString(),
    unused: { files: unused.length, bytes: unused.reduce((sum, row) => sum + row.sizeBytes, 0), sampled: candidates.length > unused.length } };
}
const metadataCache = new WeakMap<NewsroomDatabase, { generation: number; at: number; data: ReturnType<typeof readStorageMetadata> }>();

/** Healthy overview polls must not repeat the inventory and orphan queries. */
export function storageMetadataSnapshot(db: NewsroomDatabase) {
  const now = Date.now();
  const cached = metadataCache.get(db);
  if (cached && cached.generation === db.generation && now - cached.at < META_CACHE_MS) return cached.data;
  const data = readStorageMetadata(db);
  metadataCache.set(db, { generation: db.generation, at: now, data });
  return data;
}