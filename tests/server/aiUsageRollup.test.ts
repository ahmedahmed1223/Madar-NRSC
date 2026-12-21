import { expect, it } from 'vitest';
import { type AiUsageAttempt, type AiUsageAuthority, rollupAiUsage } from '../../src/server/aiUsageRollup';

const start = Date.parse('2026-12-01T00:00:00Z');
const end = Date.parse('2027-01-01T00:00:00Z');
const catalog: AiUsageAuthority['modelCatalog'] = {
  openai: new Set(['Editorial-Exact']), gemini: new Set(['Model-A']),
};
const finance: AiUsageAuthority = {
  kind: 'scoped', pairs: [{ stationId: 'gaza', departmentId: 'news' }, { stationId: 'beirut', departmentId: 'programmes' }],
  modelCatalog: catalog,
};
const own: AiUsageAuthority = { kind: 'personal', actorId: 'staff-1', modelCatalog: catalog };
const report = { from: start, until: end };
const attempt = (changes: Partial<AiUsageAttempt> = {}): AiUsageAttempt => ({
  attemptId: 'attempt-a', requestId: 'request-a', actorId: 'staff-1', stationId: 'gaza', departmentId: 'news',
  at: start, provider: 'openai', modelId: 'Editorial-Exact', outcome: 'success',
  usage: { input: 23, output: 0, total: 23 }, cost: { kind: 'actual', currency: 'USD', amount: '0' }, ...changes,
});
const source = (rows: readonly AiUsageAttempt[]) => ({ complete: true, rows });

it('weights only deduplicated attempts in the authorized scope without repricing unknown costs', () => {
  const voice = attempt({ feature: 'VOICE_TRANSCRIBE', cost: { kind: 'unknown' } });
  const rows = [voice, { ...voice }, attempt({ attemptId: 'second', feature: 'BRIEF' }),
    attempt({ requestId: 'other', attemptId: 'third', actorId: 'staff-2', feature: 'VOICE_TRANSCRIBE' })];
  expect(rollupAiUsage(source(rows), own, report)).toMatchObject({
    kind: 'complete', totals: { points: 11, attempts: 2, cost: { unknown: 1 } },
  });
});

it('keeps logical requests separate from deduplicated attempts, token coverage, and per-currency certainty', () => {
  const first = attempt();
  const fallback = attempt({
    attemptId: 'attempt-b', provider: 'gemini', modelId: 'Model-A', outcome: 'unknown', usage: { input: 0, total: 0 },
    cost: { kind: 'estimated', amount: '0.000000000001', currency: 'USD', priceRef: 'price-2026-12', pricedAt: start },
  });
  const euro = attempt({
    attemptId: 'attempt-c', requestId: 'request-b', actorId: 'staff-2', stationId: 'beirut', departmentId: 'programmes',
    outcome: 'failure', usage: { output: 8 }, cost: { kind: 'actual', currency: 'EUR', amount: '0.100000000001' },
  });
  const unknown = attempt({
    attemptId: 'attempt-d', requestId: 'request-c', outcome: 'unknown', usage: {}, cost: { kind: 'unknown' },
  });
  const rows = [first, fallback, { ...first }, euro, unknown];
  const result = rollupAiUsage(source(rows), finance, report);
  expect(result).toMatchObject({ kind: 'complete', totals: {
    requests: 3, attempts: 4, outcomes: { success: 1, failure: 1, unknown: 2 },
    tokens: { input: { sum: '23', known: 2, unknown: 2 }, output: { sum: '8', known: 2, unknown: 2 },
      total: { sum: '23', known: 2, unknown: 2 } },
    cost: { unknown: 1, byCurrency: [
      { currency: 'EUR', actual: { amount: '0.100000000001', attempts: 1 }, estimated: { amount: null, attempts: 0 } },
      { currency: 'USD', actual: { amount: '0', attempts: 1 }, estimated: { amount: '0.000000000001', attempts: 1 } },
    ] },
  }, providers: [
    { provider: 'gemini', totals: { requests: 1, attempts: 1, tokens: { output: { sum: null, known: 0, unknown: 1 } } } },
    { provider: 'openai', totals: { requests: 3, attempts: 3 } },
  ] });
  expect(rollupAiUsage(source([...rows].reverse()), finance, report)).toEqual(result);
  expect(JSON.stringify(result)).not.toMatch(/staff-|request-|attempt-|Editorial-Exact|price-2026/);
});

it('enforces personal versus explicit station/department intersections without a hidden-data side effect', () => {
  const visible = attempt();
  const second = attempt({ actorId: 'staff-2', requestId: 'request-two', attemptId: 'attempt-two', stationId: 'beirut', departmentId: 'programmes' });
  const entries = [
    visible, second,
    attempt({ actorId: 'hidden', stationId: 'gaza', departmentId: 'programmes', outcome: 'failure' }),
    attempt({ actorId: 'hidden', stationId: 'beirut', departmentId: 'news', modelId: 'private-text' }),
    attempt({ actorId: 'staff-1', stationId: 'invalid', departmentId: null, attemptId: 'moved', requestId: 'request-own-historical' }),
  ];
  expect(rollupAiUsage(source(entries), finance, report)).toEqual(rollupAiUsage(source([visible, second]), finance, report));
  expect(rollupAiUsage(source(entries), own, report)).toMatchObject({ kind: 'complete', totals: { requests: 2, attempts: 2 } });
  expect(rollupAiUsage(source(entries), finance, { ...report, stationId: 'gaza', departmentId: 'programmes' }))
    .toMatchObject({ kind: 'complete', totals: { attempts: 0 } });
  expect(rollupAiUsage(source(entries), undefined, report)).toEqual({ kind: 'unavailable' });
});

it('requires complete bounded data, rejects visible conflicts, and uses an exact configured model and half-open date filter', () => {
  const first = attempt();
  const atEnd = attempt({ at: end, requestId: 'end', attemptId: 'end' });
  expect(rollupAiUsage(source([first, atEnd]), own, { ...report, provider: 'openai', modelId: 'Editorial-Exact' }))
    .toMatchObject({ kind: 'complete', totals: { attempts: 1 } });
  expect(rollupAiUsage(source([first]), own, { ...report, provider: 'OpenAI' })).toEqual({ kind: 'unavailable' });
  expect(rollupAiUsage(source([first]), own, { ...report, provider: 'openai', modelId: 'editorial-exact' })).toEqual({ kind: 'unavailable' });
  expect(rollupAiUsage(source([first]), own, { ...report, until: end + 86_400_000 })).toEqual({ kind: 'unavailable' });
  expect(rollupAiUsage(source([first, { ...first, provider: 'gemini', modelId: 'Model-A' }]), own, { ...report, provider: 'openai' }))
    .toEqual({ kind: 'unavailable' });
  expect(rollupAiUsage({ complete: false, rows: [first] }, own, report)).toEqual({ kind: 'unavailable' });
});

it('returns exact integer/decimal strings, refuses capped or malformed sources, and never emits extra record fields', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const first = { ...attempt({ usage: { input: max }, cost: { kind: 'actual', currency: 'USD', amount: '0.1' } }),
    rawProviderResponse: 'PRIVATE-FIXTURE-TEXT', providerKey: 'PRIVATE-KEY-FIXTURE' };
  const same = { ...first, cost: { kind: 'actual', currency: 'USD', amount: '0.1000' } as const };
  const second = attempt({ attemptId: 'attempt-big', usage: { input: max }, cost: { kind: 'actual', currency: 'USD', amount: '0.2' } });
  const exact = rollupAiUsage(source([first, same, second]), own, report);
  expect(exact).toMatchObject({ kind: 'complete', totals: {
    attempts: 2, tokens: { input: { sum: '18014398509481982', known: 2, unknown: 0 },
      output: { sum: null, known: 0, unknown: 2 }, total: { sum: null, known: 0, unknown: 2 } },
    cost: { byCurrency: [{ currency: 'USD', actual: { amount: '0.3', attempts: 2 } }] },
  } });
  expect(JSON.stringify(exact)).not.toMatch(/PRIVATE|providerKey|rawProviderResponse/);
  expect(rollupAiUsage(source(Array.from({ length: 20_001 }, () => first)), own, report)).toEqual({ kind: 'unavailable' });
  for (const invalid of [
    attempt({ usage: { input: -1 } }),
    attempt({ cost: { kind: 'actual', currency: 'USD', amount: '0.0000000000001' } }),
    attempt({ cost: { kind: 'estimated', currency: 'USD', amount: '1', priceRef: 'future', pricedAt: start + 1 } }),
  ]) expect(rollupAiUsage(source([invalid]), own, report)).toEqual({ kind: 'unavailable' });
});

it('narrows an already-authorized station report to an exact employee without exposing hidden accounts', () => {
  const first = attempt({ outcome: 'failure', usage: {}, cost: { kind: 'unknown' } });
  const retry = attempt({
    attemptId: 'attempt-retry', provider: 'gemini', modelId: 'Model-A',
    usage: { input: 13, output: 7, total: 20 },
  });
  const anotherEmployee = attempt({ attemptId: 'attempt-local', requestId: 'request-local', actorId: 'staff-2' });
  const ownOtherStation = attempt({
    attemptId: 'attempt-away', requestId: 'request-away', stationId: 'beirut', departmentId: 'programmes',
  });
  const outsideGrant = attempt({ actorId: 'staff-hidden', stationId: 'gaza', departmentId: 'programmes' });
  const entries = source([first, retry, { ...first }, anotherEmployee, ownOtherStation, outsideGrant]);
  const station = { ...report, stationId: 'gaza', departmentId: 'news' };
  const selected = rollupAiUsage(entries, finance, { ...station, actorId: 'staff-1' });

  expect(selected).toMatchObject({ kind: 'complete', totals: {
    requests: 1, attempts: 2, outcomes: { success: 1, failure: 1, unknown: 0 },
    tokens: { total: { sum: '20', known: 1, unknown: 1 } }, cost: { unknown: 1 },
  } });
  expect(JSON.stringify(selected)).not.toMatch(/staff-|request-|attempt-/);
  // Neither manager nor employee can learn from this report whether an ungranted ID exists.
  for (const authority of [finance, own]) {
    const hidden = rollupAiUsage(entries, authority, { ...report, actorId: 'staff-hidden' });
    expect(hidden).toEqual(rollupAiUsage(entries, authority, { ...report, actorId: 'staff-absent' }));
    expect(hidden).toMatchObject({ kind: 'complete', totals: { requests: 0, attempts: 0 } });
  }
  expect(rollupAiUsage(entries, own, { ...report, actorId: 'staff-2' }))
    .toMatchObject({ kind: 'complete', totals: { attempts: 0 } });
  expect(rollupAiUsage(entries, finance, { ...station, actorId: ' staff-1 ' })).toEqual({ kind: 'unavailable' });
  expect(rollupAiUsage(entries, finance, station)).toMatchObject({ kind: 'complete', totals: { requests: 2, attempts: 3 } });
});

it('keeps a logical request bound to one actor, station and department without inspecting hidden scopes', () => {
  const first = attempt();
  const crossStation = attempt({ attemptId: 'attempt-cross-station', stationId: 'beirut', departmentId: 'programmes' });
  const crossDepartment = attempt({ attemptId: 'attempt-cross-department', departmentId: 'programmes' });
  const crossActor = attempt({ attemptId: 'attempt-cross-actor', actorId: 'staff-2' });
  const detached = attempt({ attemptId: 'attempt-detached', stationId: null, departmentId: null });
  const fallback = attempt({ attemptId: 'same-scope-fallback', provider: 'gemini', modelId: 'Model-A' });
  const gazaOnly: AiUsageAuthority = { ...finance, kind: 'scoped', pairs: [{ stationId: 'gaza', departmentId: 'news' }] };
  for (const [row, authority] of [[crossStation, finance], [crossDepartment, own], [crossActor, finance], [detached, own]] as const) {
    expect(rollupAiUsage(source([first, row]), authority, { ...report, stationId: 'gaza' })).toEqual({ kind: 'unavailable' });
    expect(rollupAiUsage(source([row, first]), authority, report)).toEqual({ kind: 'unavailable' });
  }
  expect(rollupAiUsage(source([first, crossStation, crossDepartment, detached]), gazaOnly, report))
    .toEqual(rollupAiUsage(source([first]), gazaOnly, report));
  expect(rollupAiUsage(source([first, fallback]), finance, report))
    .toMatchObject({ kind: 'complete', totals: { requests: 1, attempts: 2 } });
});


it('uses nearest-rank percentiles over distinct completed response measurements in the authorized scope', () => {
  const rows = Array.from({ length: 20 }, (_, index) => attempt({
    attemptId: 'measured-' + index, requestId: 'request-measured-' + index, latencyMs: index * 10,
    outcome: index === 0 ? 'failure' : 'success',
  }));
  const old = attempt({ attemptId: 'historical-old', requestId: 'request-old' });
  const unknown = attempt({ attemptId: 'never-returned', requestId: 'request-pending', outcome: 'unknown' });
  const hidden = attempt({ attemptId: 'hidden-latency', requestId: 'request-hidden', stationId: 'istanbul', latencyMs: 91827 });
  const atEnd = attempt({ attemptId: 'future-latency', requestId: 'request-future', at: end, latencyMs: 82514 });
  const rollup = rollupAiUsage(source([...rows, rows[0], old, unknown, hidden, atEnd]), finance, report);
  const latency = { measured: 20, unmeasured: 2, p50Ms: 90, p95Ms: 180 };
  expect(rollup).toMatchObject({ kind: 'complete', totals: { attempts: 22, latency },
    providers: [{ provider: 'openai', totals: { latency } }] });
  expect(JSON.stringify(rollup)).not.toMatch(/91827|82514|hidden-latency|request-measured/);
  expect(rollupAiUsage(source([old, unknown]), own, report)).toMatchObject({ kind: 'complete', totals: {
    latency: { measured: 0, unmeasured: 2, p50Ms: null, p95Ms: null },
  } });
  expect(rollupAiUsage(source([rows[0]]), own, report)).toMatchObject({ kind: 'complete', totals: {
    latency: { measured: 1, unmeasured: 0, p50Ms: 0, p95Ms: 0 },
  } });
  for (const bad of [
    attempt({ latencyMs: -1 }), attempt({ latencyMs: 1.2 }), attempt({ latencyMs: Infinity }),
    attempt({ latencyMs: 20, outcome: 'unknown' }),
  ]) expect(rollupAiUsage(source([bad]), own, report)).toEqual({ kind: 'unavailable' });
});


it('counts only allowed classifications and leaves legacy facts unclassified', () => {
  const known = attempt({ classification: 'valid-empty' });
  const legacy = attempt({ attemptId: 'old-outcome' });
  const outside = attempt({ stationId: 'istanbul', classification: 'completed' });
  expect(rollupAiUsage(source([known, legacy, outside]), finance, report)).toMatchObject({ kind: 'complete', totals: {
    classifications: { classified: 1, unclassified: 1, counts: { 'valid-empty': 1, completed: 0 } },
  } });
  for (const malformed of [
    attempt({ classification: 'valid-empty', outcome: 'failure' }),
    attempt({ classification: 'provider-invalid', outcome: 'unknown' }),
    attempt({ classification: 'rate-limited', outcome: 'success' }),
    attempt({ classification: 'delivery-unknown', outcome: 'unknown', cost: { kind: 'unknown' }, usage: { input: 20 } }),
    attempt({ classification: 'constructor' as AiUsageAttempt['classification'] }),
  ]) expect(rollupAiUsage(source([malformed]), own, report)).toEqual({ kind: 'unavailable' });
});
