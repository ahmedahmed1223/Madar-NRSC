import { expect, it } from 'vitest';
import { recentConversation, withPinnedCorrection } from '../../src/shared/conversationWindow';

it('M079 retains one active correction as old turns age out, excluding isolated requests', () => {
  const pin = 'العدد الصحيح مئة';
  const history: {input:string;output:string;state:string}[] = [];
  for (let round = 0; round < 11; round++) {
    const window = recentConversation(history);
    const input = withPinnedCorrection('خبر ' + round, pin, window, true);
    expect([...window.map(m=>m.content), input].join(' ').split(pin)).toHaveLength(2);
    expect(withPinnedCorrection('سؤال مستقل', pin, window, false)).toBe('سؤال مستقل');
    history.push({input, output:'جواب', state:'complete'});
  }
});
import { claimContexts } from '../../src/components/aiWorkspace/ClaimReview';
import { reviewChangedClaims } from '../../src/components/settings/aiStudioQuality/AiQualityComparisonPanel';

it('M087 flags numeric changes or omissions in 30 Arabic fixtures for independent review', () => {
  for (const place of ['غزة','رفح','خان يونس','القدس','نابلس']) {
    for (const item of ['مدرسة','مركزًا','أسرة','عيادة','منزلًا','مصنعًا']) {
      const source = 'شمل المسح في ' + place + ' ١٢ ' + item;
      expect(reviewChangedClaims(source, source.replace('١٢','12'))).toBe(false);
      expect(reviewChangedClaims(source, source.replace('١٢','21'))).toBe(true);
      expect(reviewChangedClaims(source, source.replace('١٢',''))).toBe(true);
    }
  }
});
import { serviceCosts } from '../../src/server/aiAdminUsageReports';
import { routeExplanation } from '../../src/components/settings/AiFeaturePolicyFields';
import { aiServicePreferencesSchema } from '../../src/shared/aiServicePreferences';
import type { AiUsageAttempt } from '../../src/server/aiUsageRollup';

it('preserves city and unit for changed Arabic claims', () => {
  const base = claimContexts('غزة ٣٠٪، رفح ٢٠ أسرة');
  expect(base).toEqual(claimContexts('غزة 30%، رفح 20 أسرة'));
  for (const item of claimContexts('غزة 20%، رفح 30 أسرة')) expect(base).not.toContainEqual(item);
});

it('reports the average across 10 requests including 5 retries and distinguishes pending, unknown and free', () => {
  function attempt(i: number, outcome: AiUsageAttempt['outcome']): AiUsageAttempt {
    return { requestId: String(i), attemptId: i + outcome, at: 100 + i, actorId: 'me', stationId: 'a', departmentId: 'news',
      modelId: 'test', provider: 'openai', feature: 'GENERAL_CHAT', usage: {}, outcome,
      cost: outcome === 'unknown' ? { kind: 'unknown' } : { kind: 'actual', currency: 'USD', amount: '0.02' } };
  }
  const pending = [attempt(41, 'unknown'), attempt(40, 'unknown')];
  const rows = [...Array.from({ length: 10 }, (_, i) => attempt(i, 'success')),
    ...Array.from({ length: 5 }, (_, i) => attempt(i, 'failure')), ...pending];
  expect(serviceCosts(rows, new Set(pending))).toMatchObject([{ successes: 10, retries: 5, pending: 2, oldest: 140, averageUsd: '0.03' }]);
  rows[0].cost = { kind: 'unknown' };
  expect(serviceCosts(rows, new Set(pending))[0].averageUsd).toBeNull();
  rows[0].cost = { kind: 'actual', currency: 'USD', amount: '0' };
  expect(serviceCosts([rows[0]], new Set())[0].averageUsd).toBe('0');
});

it('previews stopped features, local routes, missing and valid tariffs without a provider call', () => {
  const settings = aiServicePreferencesSchema.parse({ generationEnabled: true, catalogEnabled: false,
    checks: { openai: false, gemini: false, openrouter: false }, meteringEnabled: true, reportsEnabled: false,
    defaultProvider: 'openai', models: { openai: 'gpt-4o', gemini: 'gemini-2.5-flash', openrouter: 'openai/gpt-4o' },
    dailyRequests: 3, roleLimits: {}, scopedRequestLimits: {}, requireKnownAttemptCost: false });
  const now = Date.parse('2026-12-16T12:00:00Z');
  expect(routeExplanation(settings, null, now)).toContain('متوقفة');
  expect(routeExplanation(settings, { provider: 'ollama', model: 'local' }, now)).toContain('Ollama');
  settings.requireKnownAttemptCost = true;
  expect(routeExplanation(settings, undefined, now)).toContain('التحقق');
  settings.textTariffs = [{ provider: 'openai', modelId: 'gpt-4o', pricedAt: '2026-12-01T00:00:00Z', validUntil: '2027-01-01T00:00:00Z',
    inputPerMillion: '1', outputPerMillion: '2', currency: 'USD', maxChargePerAttempt: '1', priceRef: 'test' }];
  expect(routeExplanation(settings, undefined, now)).toContain('تعرفة سارية');
});
