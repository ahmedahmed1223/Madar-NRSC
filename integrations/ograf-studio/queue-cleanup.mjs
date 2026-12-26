import { lstat, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const job = new RegExp('^(' + uuid + ')[.](?:ogs|result|tmp|new)$');
const pulse = new RegExp('^[.]ograf-' + uuid + '$');

// One consumer per private queue. Normal rendering times out at 95 seconds.
// An interrupted heartbeat has a private UUID, never the published ready name.
export async function clearAbandonedQueueFiles(queue, identity, now = Date.now()) {
  const root = await lstat(queue);
  if (!root.isDirectory() || root.dev !== identity.dev || root.ino !== identity.ino || root.uid !== identity.uid) return 0;
  const groups = new Map();
  for (const name of await readdir(queue)) {
    const key = job.exec(name)?.[1] ?? (pulse.test(name) ? name : null);
    if (!key) continue;
    const siblings = groups.get(key) ?? [];
    siblings.push(join(queue, name));
    groups.set(key, siblings);
  }
  let count = 0;
  for (const siblings of groups.values()) {
    const old = stat => stat?.isFile() && stat.uid === identity.uid && stat.nlink === 1 && now - stat.mtimeMs > 180000;
    const before = await Promise.all(siblings.map(file => lstat(file).catch(() => null)));
    if (!before.every(old)) continue;
    for (const [i, file] of siblings.entries()) {
      const current = await lstat(file).catch(() => null);
      if (old(current) && current.ino === before[i].ino && current.dev === before[i].dev) {
        await unlink(file).then(() => count++, () => {});
      }
    }
  }
  return count;
}
