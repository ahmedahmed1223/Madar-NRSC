import { z } from 'zod';

const windowPolicy = z.strictObject({ daily: z.int().min(0).optional(), monthly: z.int().min(0).optional() });
const scopePolicy = z.strictObject({
  organization: windowPolicy.optional(),
  station: windowPolicy.optional(),
  department: windowPolicy.optional(),
  user: windowPolicy.optional(),
  role: windowPolicy.optional(),
  feature: windowPolicy.optional(),
});
type Policy = z.infer<typeof scopePolicy>;
export type AiRequestScope = { stationId?: string | null; departmentId?: string | null; feature: string };

export function parseAiRequestLimits(value: string | undefined): Policy {
  if (!value?.trim()) return {};
  try {
    return scopePolicy.parse(JSON.parse(value));
  } catch {
    throw new Error('AI_REQUEST_LIMITS must contain nonnegative daily or monthly request counts');
  }
}

const counts = z.record(z.string(), z.int().min(0));
const counter = z.strictObject({ daily: counts, monthly: counts });
type Counts = z.infer<typeof counter>;
export function scopedRequestCounts(value: unknown, sameDay: boolean, sameMonth: boolean): Counts {
  const previous = value === undefined ? { daily: {}, monthly: {} } : counter.parse(value);
  return {
    daily: sameDay ? previous.daily : {},
    monthly: sameMonth ? previous.monthly : {},
  };
}

const scopes = ['organization', 'station', 'department', 'user', 'role', 'feature'] as const;
type Buckets = Record<(typeof scopes)[number], string | null>;

export function reserveScopedRequests(policy: Policy, counts: Counts, scope: AiRequestScope,
  user: string, role: string, day: string, nextDay: string) {
  const buckets: Buckets = {
    organization: 'all',
    station: scope.stationId ?? null,
    department: scope.departmentId ?? null,
    user,
    role,
    feature: scope.feature,
  };
  const nextMonth = new Date(day.slice(0, 7) + '-01T00:00:00.000Z');
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const nextMonthlyReset = nextMonth.toISOString();
  let retryAt: string | undefined;
  const daily = { ...counts.daily };
  const monthly = { ...counts.monthly };
  for (const kind of scopes) {
    const key = JSON.stringify([kind, buckets[kind]]);
    const dayCount = (daily[key] ?? 0) + 1;
    const monthCount = (monthly[key] ?? 0) + 1;
    if (dayCount > (policy[kind]?.daily ?? Number.MAX_SAFE_INTEGER)) retryAt ??= nextDay;
    if (monthCount > (policy[kind]?.monthly ?? Number.MAX_SAFE_INTEGER)) retryAt = nextMonthlyReset;
    daily[key] = dayCount;
    monthly[key] = monthCount;
  }
  return { daily, monthly, retryAt };
}
