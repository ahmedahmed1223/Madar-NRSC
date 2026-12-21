import { z } from 'zod';
import { aiAttemptPoints, type AiPointBalance, type AiPointLimits } from '../shared/aiPoints';
import type { AiStationQuotaNotice } from '../shared/aiStationQuotaNotice';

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
const scopeKey = (kind: (typeof scopes)[number], id: string | null) => JSON.stringify([kind, id]);

function nextMonthReset(day: string) {
  const month = new Date(day.slice(0, 7) + '-01T00:00:00.000Z');
  month.setUTCMonth(month.getUTCMonth() + 1);
  return month.toISOString();
}

const pointKey = (user: string) => JSON.stringify(['points', user]);
export function personalAiPoints(counts: Counts, user: string, day: string, nextDay: string, limits?: AiPointLimits): AiPointBalance {
  const key = pointKey(user);
  function period(window: 'daily' | 'monthly', resetsAt: string) {
    const used = counts[window][key] ?? 0;
    const limit = limits?.[window] ?? null;
    return { used, limit, remaining: limit === null ? null : Math.max(0, limit - used), resetsAt };
  }
  return { daily: period('daily', nextDay), monthly: period('monthly', nextMonthReset(day)) };
}

/** Project one active warning from each reached, durable station counter. */
export function stationQuotaNotices(policy: Policy, counts: Counts, stationId: string | null | undefined,
  day: string, nextDay: string,
): AiStationQuotaNotice[] {
  if (!stationId || !policy.station) return [];
  const key = scopeKey('station', stationId);
  const notices: AiStationQuotaNotice[] = [];
  if (policy.station.daily !== undefined && (counts.daily[key] ?? 0) >= policy.station.daily) {
    notices.push({ period: 'daily', resetsAt: nextDay });
  }
  if (policy.station.monthly !== undefined && (counts.monthly[key] ?? 0) >= policy.station.monthly) {
    notices.push({ period: 'monthly', resetsAt: nextMonthReset(day) });
  }
  return notices;
}

export function reserveScopedRequests(policy: Policy, counts: Counts, scope: AiRequestScope,
  user: string, role: string, day: string, nextDay: string, pointLimits?: AiPointLimits) {
  const buckets: Buckets = {
    organization: 'all',
    station: scope.stationId ?? null,
    department: scope.departmentId ?? null,
    user,
    role,
    feature: scope.feature,
  };
  const nextMonthlyReset = nextMonthReset(day);
  let retryAt: string | undefined;
  const daily = { ...counts.daily };
  const monthly = { ...counts.monthly };
  for (const kind of scopes) {
    const key = scopeKey(kind, buckets[kind]);
    const dayCount = (daily[key] ?? 0) + 1;
    const monthCount = (monthly[key] ?? 0) + 1;
    if (dayCount > (policy[kind]?.daily ?? Number.MAX_SAFE_INTEGER)) retryAt ??= nextDay;
    if (monthCount > (policy[kind]?.monthly ?? Number.MAX_SAFE_INTEGER)) retryAt = nextMonthlyReset;
    daily[key] = dayCount;
    monthly[key] = monthCount;
  }
  const points = aiAttemptPoints(scope.feature);
  const key = pointKey(user);
  daily[key] = (daily[key] ?? 0) + points;
  monthly[key] = (monthly[key] ?? 0) + points;
  const dailyExceeded = daily[key] > (pointLimits?.daily ?? Number.MAX_SAFE_INTEGER);
  const monthlyExceeded = monthly[key] > (pointLimits?.monthly ?? Number.MAX_SAFE_INTEGER);
  if (dailyExceeded) retryAt ??= nextDay;
  if (monthlyExceeded) retryAt = nextMonthlyReset;
  return { daily, monthly, retryAt, pointsExceeded: dailyExceeded || monthlyExceeded };
}
