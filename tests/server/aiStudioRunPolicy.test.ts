import { expect, it } from 'vitest';
import { advanceStudioRun, type StudioContext, type StudioRun, type StudioTransition, startStudioRun } from '../../src/server/aiStudio/runPolicy';

const scope = { installation: 'db-demo', domain: 'news' as const, station: 'gaza', department: 'news-desk', role: 'EDITOR' };
const fixture = (): StudioContext => ({
  actor: { id: 'employee-1', source: 'human', scope: { ...scope }, active: true, canPrepare: true, canReview: true },
  policy: { revision: 5, scope: { ...scope }, enabled: true, allowL3: true,
    caps: { currency: 'USD', runMs: 1_000, stepMs: 140, attempts: 9, stepAttempts: 2, tokens: 100, stepTokens: 30, costMicros: 200, stepCostMicros: 60 } },
  brief: { id: 'brief-1', revision: 2, scope: { ...scope } },
  l3Review: { id: 'review-1', actorId: 'employee-1', briefId: 'brief-1', briefRevision: 2, policyRevision: 5, scope: { ...scope }, reviewedAt: 80, expiresAt: 300 },
  now: 100,
});
const model = { kind: 'model' as const, currency: 'USD', tokens: 30, costMicros: 60 };
const deterministic = { kind: 'deterministic' as const };
const runOf = (result: StudioTransition): StudioRun => {
  expect(result.kind).toBe('state');
  if (result.kind !== 'state') throw new Error('Fixture should reach a state');
  return result.run;
};
const begin = (run: StudioRun, current: StudioContext, role: string, metering = deterministic as typeof deterministic | typeof model) =>
  advanceStudioRun(run, { kind: 'begin', expectedRevision: run.revision, role, metering }, current);
const finish = (run: StudioRun, current: StudioContext, success = true) =>
  advanceStudioRun(run, { kind: 'finish', expectedRevision: run.revision, success }, current);
const review = (run: StudioRun, current: StudioContext, accept = true) =>
  advanceStudioRun(run, { kind: 'review', expectedRevision: run.revision, accept }, current);
const start = (context: StudioContext, mode: 'L1' | 'L2' | 'L3', source: 'explicit' | 'schedule', acknowledged = true) =>
  startStudioRun({ id: 'run-1', mode, source, acknowledged }, context);

it('admits L1 only explicitly, and L2 only with an exact enabled current schedule/window and an explicit budget', () => {
  const ctx = fixture();
  expect(start(ctx, 'L1', 'explicit', false)).toEqual({ kind: 'unavailable' });
  expect(start(ctx, 'L1', 'schedule')).toEqual({ kind: 'unavailable' });
  expect(runOf(start(ctx, 'L1', 'explicit')).roles).toEqual(['Editor']);
  const service: StudioContext = { ...ctx, actor: { ...ctx.actor, source: 'scheduled' } };
  expect(start(service, 'L2', 'schedule')).toEqual({ kind: 'unavailable' });
  const opted: StudioContext = { ...service, policy: { ...service.policy,
    proactive: { enabled: true, from: 100, until: 250, scope, budgetConfigured: true } } };
  const l2 = runOf(start(opted, 'L2', 'schedule'));
  expect(l2.roles).toEqual(['Researcher']);
  expect(l2.deadline).toBe(250);
  expect(start({ ...opted, now: 250 }, 'L2', 'schedule')).toEqual({ kind: 'unavailable' });
  expect(start({ ...opted, policy: { ...opted.policy,
    proactive: { ...opted.policy.proactive!, scope: { ...scope, department: 'other' } } } }, 'L2', 'schedule')).toEqual({ kind: 'unavailable' });
  expect(start({ ...opted, policy: { ...opted.policy,
    proactive: { ...opted.policy.proactive!, budgetConfigured: false } } }, 'L2', 'schedule')).toEqual({ kind: 'unavailable' });
  expect(begin(l2, { ...opted, policy: { ...opted.policy, proactive: undefined } }, 'Researcher')).toEqual({ kind: 'unavailable' });
});

it('uses only fixed L3 roles, authorizes each step, and does not allow supervisors or services to approve for a human', () => {
  const ctx = fixture();
  expect(start({ ...ctx, l3Review: { ...ctx.l3Review!, briefRevision: 1 } }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  const state = runOf(start(ctx, 'L3', 'explicit'));
  expect(state.roles).toEqual(['Researcher', 'Archivist', 'Planner', 'Editor', 'Reviewer', 'Supervisor', 'Coordinator']);
  expect(begin(state, ctx, 'shell')).toEqual({ kind: 'not-allowed' });
  expect(begin(state, ctx, 'Archivist')).toEqual({ kind: 'not-allowed' });
  let run = state;
  for (const role of state.roles) {
    run = runOf(begin(run, ctx, role));
    run = runOf(finish(run, ctx));
    expect(run.phase).toBe('review');
    expect(review(run, { ...ctx, actor: { ...ctx.actor, source: 'scheduled' } })).toEqual({ kind: 'not-allowed' });
    expect(review(run, { ...ctx, actor: { ...ctx.actor, canReview: false } })).toEqual({ kind: 'not-allowed' });
    run = runOf(review(run, ctx));
  }
  expect(run).toMatchObject({ phase: 'done', totalAttempts: 7, reservedTokens: 0, reservedCostMicros: 0 });
  expect(begin(run, ctx, 'Coordinator')).toEqual({ kind: 'not-allowed' });
  expect(JSON.stringify(run)).not.toMatch(/INSERT|UPDATE|broadcast|tool|endpoint|prompt|effect/);
  const programmeScope = { ...scope, domain: 'programmes' as const };
  const programme = { ...ctx, actor: { ...ctx.actor, scope: programmeScope },
    policy: { ...ctx.policy, scope: programmeScope }, brief: { ...ctx.brief, scope: programmeScope },
    l3Review: { ...ctx.l3Review!, scope: programmeScope } };
  expect(runOf(start(programme, 'L3', 'explicit')).roles[2]).toBe('Producer');
});

it('admits only bounded metering, including unknown expense refusal, bounded retries and fixed time', () => {
  let ctx = fixture();
  let state = runOf(start(ctx, 'L3', 'explicit'));
  expect(advanceStudioRun(state, { kind: 'begin', expectedRevision: state.revision, role: 'Researcher',
    metering: { ...model, costMicros: null } }, ctx)).toEqual({ kind: 'budget' });
  expect(begin(state, ctx, 'Researcher', { ...model, tokens: 31 })).toEqual({ kind: 'budget' });
  expect(begin(state, ctx, 'Researcher', { ...model, currency: 'EUR' })).toEqual({ kind: 'budget' });
  const first = runOf(begin(state, ctx, 'Researcher', model));
  expect(finish(first, { ...ctx, now: 240 })).toEqual({ kind: 'expired' });
  state = runOf(finish(first, ctx, false));
  state = runOf(begin(state, ctx, 'Researcher', model));
  state = runOf(finish(state, ctx, false));
  expect(begin(state, ctx, 'Researcher', model)).toEqual({ kind: 'budget' });

  ctx = fixture();
  ctx.policy.caps.tokens = 35;
  ctx.policy.caps.attempts = 2;
  state = runOf(start(ctx, 'L3', 'explicit'));
  state = runOf(review(runOf(finish(runOf(begin(state, ctx, 'Researcher', model)), ctx)), ctx));
  expect(begin(state, ctx, 'Archivist', model)).toEqual({ kind: 'budget' });
  state = runOf(review(runOf(finish(runOf(begin(state, ctx, 'Archivist')), ctx)), ctx));
  expect(begin(state, ctx, 'Planner')).toEqual({ kind: 'budget' });
});

it('refuses wrong actor/domain/time/revision, refuses forged operations, and never restarts a canceled run', () => {
  const ctx = fixture();
  const state = runOf(start(ctx, 'L3', 'explicit'));
  const identity = JSON.stringify(state);
  expect(begin(state, { ...ctx, actor: { ...ctx.actor, scope: { ...scope, station: 'beirut' } } }, 'Researcher')).toEqual({ kind: 'unavailable' });
  expect(begin(state, { ...ctx, actor: { ...ctx.actor, scope: { ...scope, domain: 'programmes' } } }, 'Researcher')).toEqual({ kind: 'unavailable' });
  expect(begin(state, { ...ctx, now: 99 }, 'Researcher')).toEqual({ kind: 'unavailable' });
  expect(begin(state, { ...ctx, policy: { ...ctx.policy, revision: 6 } }, 'Researcher')).toEqual({ kind: 'stale' });
  expect(begin(state, { ...ctx, brief: { ...ctx.brief, revision: 3 } }, 'Researcher')).toEqual({ kind: 'stale' });
  expect(advanceStudioRun(state, { kind: 'cancel', expectedRevision: state.revision + 1 }, ctx)).toEqual({ kind: 'stale' });
  const forbidden = { kind: 'publish', expectedRevision: state.revision } as unknown as Parameters<typeof advanceStudioRun>[1];
  expect(advanceStudioRun(state, forbidden, ctx)).toEqual({ kind: 'not-allowed' });
  const active = runOf(begin(state, ctx, 'Researcher'));
  const cancelled = runOf(advanceStudioRun(active, { kind: 'cancel', expectedRevision: active.revision },
    { ...ctx, policy: { ...ctx.policy, revision: 6 } }));
  expect(cancelled.phase).toBe('cancelled');
  expect(finish(cancelled, ctx)).toEqual({ kind: 'not-allowed' });
  expect(JSON.stringify(state)).toBe(identity);
});

it('keeps only allowlisted limits, rejects in-place policy drift, and rejects a replayed transition', () => {
  const ctx = fixture();
  const extra = { ...ctx.policy.caps, providerSecret: 'PRIVATE-SYNTHETIC-VALUE' };
  ctx.policy.caps = extra;
  const first = runOf(start(ctx, 'L3', 'explicit'));
  expect(JSON.stringify(first)).not.toMatch(/providerSecret|PRIVATE/);
  const event = { kind: 'begin' as const, expectedRevision: first.revision, role: 'Researcher', metering: deterministic };
  const once = runOf(advanceStudioRun(first, event, ctx));
  expect(advanceStudioRun(once, event, ctx)).toEqual({ kind: 'stale' });
  expect(once.totalAttempts).toBe(1);
  ctx.policy.caps.tokens = 40;
  expect(first.caps.tokens).toBe(100);
  expect(finish(once, ctx)).toEqual({ kind: 'stale' });
  const ready = runOf(finish(once, fixture()));
  const rejected = runOf(review(ready, fixture(), false));
  expect(rejected.phase).toBe('cancelled');
  expect(begin(rejected, fixture(), 'Archivist')).toEqual({ kind: 'not-allowed' });
});

it('keeps deterministic work available but rejects zero-cap model attempts, even when quoted free', () => {
  for (const key of ['tokens', 'costMicros', 'stepTokens', 'stepCostMicros'] as const) {
    const ctx = fixture();
    ctx.policy.caps[key] = 0;
    if (key === 'tokens') ctx.policy.caps.stepTokens = 0;
    if (key === 'costMicros') ctx.policy.caps.stepCostMicros = 0;
    const run = runOf(start(ctx, 'L1', 'explicit'));
    expect(begin(run, ctx, 'Editor', { ...model, tokens: 0, costMicros: 0 })).toEqual({ kind: 'budget' });
    expect(begin(run, ctx, 'Editor').kind).toBe('state');
  }
  const ctx = fixture();
  const ready = runOf(start(ctx, 'L1', 'explicit'));
  expect(begin(ready, ctx, 'Editor', { ...model, tokens: 0, costMicros: 0 })).toEqual({ kind: 'budget' });
  expect(begin(ready, ctx, 'Editor', { ...model, costMicros: 0 }).kind).toBe('state');
});

it('requires fresh explicit human L3 brief approval for exact policy and keeps approved provenance pinned', () => {
  const ctx = fixture();
  expect(start({ ...ctx, actor: { ...ctx.actor, canReview: false } }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  expect(start({ ...ctx, l3Review: undefined }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  expect(start({ ...ctx, now: 300 }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  expect(start({ ...ctx, now: 79 }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  expect(start({ ...ctx, policy: { ...ctx.policy, revision: 6 } }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  expect(start({ ...ctx, brief: { ...ctx.brief, id: 'other-brief' } }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  expect(start({ ...ctx, l3Review: { ...ctx.l3Review!, scope: { ...scope, station: 'another' } } }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  const run = runOf(start(ctx, 'L3', 'explicit'));
  expect(run).toMatchObject({ l3ReviewId: 'review-1', deadline: 300 });
  expect(begin(run, { ...ctx, l3Review: { ...ctx.l3Review!, id: 'review-2' } }, 'Researcher')).toEqual({ kind: 'stale' });
  expect(begin(run, { ...ctx, l3Review: undefined }, 'Researcher')).toEqual({ kind: 'unavailable' });
  expect(advanceStudioRun(run, { kind: 'cancel', expectedRevision: run.revision }, { ...ctx, l3Review: undefined }).kind).toBe('state');
});

it.each(['news', 'programmes'] as const)('stops self-approved L3 %s steps when reviewer access is revoked', (domain) => {
  const base = fixture();
  const domainScope = { ...scope, domain };
  const current: StudioContext = { ...base,
    actor: { ...base.actor, scope: domainScope }, policy: { ...base.policy, scope: domainScope },
    brief: { ...base.brief, scope: domainScope }, l3Review: { ...base.l3Review!, scope: domainScope } };
  const otherScope = { ...domainScope, domain: domain === 'news' ? 'programmes' as const : 'news' as const };
  expect(start({ ...current, brief: { ...current.brief, scope: otherScope } }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  expect(start({ ...current, l3Review: { ...current.l3Review!, scope: otherScope } }, 'L3', 'explicit')).toEqual({ kind: 'unavailable' });
  const ready = runOf(start(current, 'L3', 'explicit'));
  const working = runOf(begin(ready, current, 'Researcher'));
  const revoked = { ...current, actor: { ...current.actor, canReview: false } };
  expect(begin(ready, revoked, 'Researcher')).toEqual({ kind: 'unavailable' });
  expect(finish(working, revoked)).toEqual({ kind: 'unavailable' });
  const pending = runOf(finish(working, current));
  expect(review(pending, revoked)).toEqual({ kind: 'not-allowed' });
  expect(runOf(review(pending, current)).phase).toBe('ready');
  expect(runOf(advanceStudioRun(working, { kind: 'cancel', expectedRevision: working.revision }, revoked)).phase).toBe('cancelled');
  const manual = runOf(start(revoked, 'L1', 'explicit'));
  expect(begin(manual, revoked, 'Editor').kind).toBe('state');
});
