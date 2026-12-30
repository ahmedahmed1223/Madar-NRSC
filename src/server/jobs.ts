/**
 * Last run of each periodic job, kept in memory so the administrator's overview can show that
 * the background work is alive (and what failed, without details that belong in the server log).
 */
export interface JobRun {
  name: string;
  everyMinutes?: number;
  lastRunAt?: string;
  lastSuccessAt?: string;
  registeredAt?: string;
  incident?: { since: string; resolvedAt?: string };
  ok?: boolean;
  error?: string;
}

const runs = new Map<string, JobRun>();

// Diagnostics shown to administrators are fixed categories, never driver messages.
const jobFaults = {
  connection: 'تعذّر الاتصال بقاعدة بيانات الطابور',
  timeout: 'انتهت مهلة عملية الطابور',
  capacity: 'اكتمل عدد اتصالات قاعدة البيانات',
  contention: 'تعارض في المعاملة أو انتظار القفل',
  configuration: 'تحقّق من إعدادات الطابور وصلاحيات الاتصال',
  unavailable: 'تعذّر إكمال عملية الطابور. راجع سجل الخادم.',
};
export type JobFault = keyof typeof jobFaults;

/** Announces a job before its first run, so the overview lists it as "not run yet". */
export function registerJob(name: string, everyMinutes?: number) {
  if (!runs.has(name)) runs.set(name, { name, everyMinutes, registeredAt: new Date().toISOString() });
}

/** Records the outcome of one run. */
export function recordJob(name: string, error?: unknown, fault?: JobFault) {
  const lastRunAt = new Date().toISOString();
  const previous = runs.get(name);
  const open = previous?.incident && !previous.incident.resolvedAt ? previous.incident : undefined;
  const incident = error ? open ?? { since: lastRunAt } : open ? { ...open, resolvedAt: lastRunAt } : previous?.incident;
  runs.set(name, { ...previous, name, incident, lastRunAt, ...(!error && { lastSuccessAt: lastRunAt }), ok: !error,
    error: error ? (fault ? jobFaults[fault] : 'فشل آخر تشغيل؛ التفاصيل في سجل الخادم') : undefined });
}

/** Runs a job and records how it went; the error is passed on to the caller's own handling. */
export async function trackJob<T>(name: string, run: () => T | Promise<T>): Promise<T> {
  try {
    const result = await run();
    recordJob(name);
    return result;
  } catch (err) {
    recordJob(name, err);
    throw err;
  }
}

export function jobRuns(now = Date.now()): JobRun[] {
  for (const job of runs.values()) {
    const due = Date.parse(job.lastRunAt || job.registeredAt || '') + (job.everyMinutes || 0) * 120_000;
    if (job.everyMinutes && now > due && (!job.incident || job.incident.resolvedAt)) {
      job.incident = { since: new Date(due).toISOString() };
    }
  }
  return [...runs.values()].map(job => ({ ...job }));
}
export const resetJobRuns = () => runs.clear();
