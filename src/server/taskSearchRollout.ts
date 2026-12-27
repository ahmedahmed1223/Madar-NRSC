import { createHash } from 'node:crypto';

// Stable across logins, replicas and restarts. Membership is a routing hint,
// never proof of identity. The session and DB are verified by the read pool.
export function taskSearchCohort(userId: string, percent: number) {
  if (percent === 100) return true;
  if (!Number.isInteger(percent) || percent <= 0 || percent > 100) return false;
  return createHash('sha256').update('madar/task-search/v1/').update(userId)
    .digest().readUInt32BE(0) % 100 < percent;
}

type Path = 'assigned-index' | 'standard' | 'sync';
type Summary = { path: Path; percent: number; completed: number; failed: number; p95Ms: number | null; p99Ms: number | null };

// Each process holds only three bounded counters. Summarize successful
// requests separately so fast failures cannot improve measured latency.
export function taskSearchMonitor(percent: number, report: (summary: Summary) => void) {
  const groups = new Map<Path, { since: number; failed: number; durations: number[] }>();
  return (path: Path, status: number, duration: number, now = performance.now()) => {
    const group = groups.get(path) ?? { since: now, failed: 0, durations: [] as number[] };
    if (status >= 200 && status < 300) group.durations.push(duration);
    else group.failed++;
    if (group.failed + group.durations.length < 100 && now - group.since < 300_000) {
      groups.set(path, group);
      return;
    }
    groups.delete(path);
    const samples = group.durations.sort((a, b) => a - b);
    const quantile = (p: number) => samples.length ? Number(samples[Math.ceil(p * samples.length) - 1].toFixed(2)) : null;
    report({ path, percent, completed: samples.length, failed: group.failed, p95Ms: quantile(.95), p99Ms: quantile(.99) });
  };
}
