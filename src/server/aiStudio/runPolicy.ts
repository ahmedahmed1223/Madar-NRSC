type StudioMode = 'L1' | 'L2' | 'L3';
type Domain = 'news' | 'programmes';
export type StudioAgentRole = 'Researcher' | 'Archivist' | 'Planner' | 'Producer' | 'Editor' | 'Reviewer' | 'Supervisor' | 'Coordinator';

export interface StudioScope {
  installation: string;
  domain: Domain;
  station: string;
  department: string;
  /** Human role scope, not a workflow stage. */
  role: string;
}

interface Limits {
  currency: string;
  runMs: number;
  stepMs: number;
  attempts: number;
  stepAttempts: number;
  tokens: number;
  stepTokens: number;
  costMicros: number;
  stepCostMicros: number;
}

export interface StudioContext {
  /** Trust boundary: supplied by a current canonical actor/ACL check, never a request body or model. */
  actor: { id: string; source: 'human' | 'scheduled'; scope: StudioScope; active: boolean; canPrepare: boolean; canReview: boolean };
  policy: {
    revision: number; scope: StudioScope; enabled: boolean; allowL3: boolean; caps: Limits;
    proactive?: { enabled: boolean; from: number; until: number; scope: StudioScope; budgetConfigured: boolean };
  };
  /** Re-resolved authorized brief/source reference, not its text. The caller owns source ACLs. */
  brief: { id: string; revision: number; scope: StudioScope };
  /** Current canonical human approval evidence only; never a client or agent assertion. */
  l3Review?: {
    id: string; actorId: string; briefId: string; briefRevision: number; policyRevision: number;
    scope: StudioScope; reviewedAt: number; expiresAt: number;
  };
  now: number;
}

type Phase = 'ready' | 'working' | 'review' | 'done' | 'cancelled';
export type StudioRun = Readonly<{
  id: string; actorId: string; scope: Readonly<StudioScope>; mode: StudioMode; revision: number;
  policyRevision: number; briefId: string; briefRevision: number;
  l3ReviewId?: string; l3ReviewedAt?: number; l3ReviewExpiresAt?: number;
  deadline: number; changedAt: number; phase: Phase;
  roles: readonly StudioAgentRole[]; index: number; caps: Readonly<Limits>;
  totalAttempts: number; stepAttempts: number; reservedTokens: number; reservedCostMicros: number;
  stepDeadline: number | null;
}>;

export type StudioTransition =
  | { kind: 'state'; run: StudioRun }
  | { kind: 'unavailable' | 'stale' | 'not-allowed' | 'budget' | 'expired' };

type Meter = { kind: 'deterministic' } |
  { kind: 'model'; currency: string; tokens: number | null; costMicros: number | null };

type Event = { expectedRevision: number } & (
  | { kind: 'begin'; role: string; metering: Meter }
  | { kind: 'finish'; success: boolean }
  | { kind: 'review'; accept: boolean }
  | { kind: 'cancel' }
);

const idPattern = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_RUN_MS = 15 * 60 * 1_000;
const MAX_STEP_MS = 3 * 60 * 1_000;
const MAX_MODEL_TOKENS = 1_000_000;
const whole = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const id = (v: unknown): v is string => typeof v === 'string' && idPattern.test(v);
const revision = (v: unknown) => whole(v, 1, Number.MAX_SAFE_INTEGER - 1);
const time = (v: unknown): v is number => whole(v, 0, Number.MAX_SAFE_INTEGER - MAX_RUN_MS);
const same = (a: StudioScope, b: StudioScope) => a.installation === b.installation && a.domain === b.domain &&
  a.station === b.station && a.department === b.department && a.role === b.role;
const validScope = (s: StudioScope) => !!s && (s.domain === 'news' || s.domain === 'programmes') &&
  id(s.installation) && id(s.station) && id(s.department) && id(s.role);
const authorized = ({ actor }: StudioContext) => actor.active === true && actor.canPrepare === true && id(actor.id) && validScope(actor.scope);
const knownCaps = (c: Limits) => !!c && typeof c.currency === 'string' && /^[A-Z]{3}$/.test(c.currency) &&
  whole(c.runMs, 1, MAX_RUN_MS) && whole(c.stepMs, 1, Math.min(c.runMs, MAX_STEP_MS)) &&
  whole(c.attempts, 1, 32) && whole(c.stepAttempts, 1, Math.min(3, c.attempts)) &&
  whole(c.tokens, 0, MAX_MODEL_TOKENS) && whole(c.stepTokens, 0, c.tokens) &&
  whole(c.costMicros, 0, Number.MAX_SAFE_INTEGER) && whole(c.stepCostMicros, 0, c.costMicros);
const readCaps = ({ currency, runMs, stepMs, attempts, stepAttempts, tokens, stepTokens, costMicros, stepCostMicros }: Limits): Limits =>
  ({ currency, runMs, stepMs, attempts, stepAttempts, tokens, stepTokens, costMicros, stepCostMicros });
const sameCaps = (a: Limits, b: Limits) => {
  if (!knownCaps(b)) return false;
  return (Object.keys(readCaps(a)) as (keyof Limits)[]).every(key => a[key] === b[key]);
};

function validPolicy(ctx: StudioContext, mode: StudioMode) {
  const { actor, policy, brief, now } = ctx;
  if (policy.enabled !== true || !revision(policy.revision) || !id(brief.id) || !revision(brief.revision) ||
      !validScope(policy.scope) || !validScope(brief.scope) || !same(actor.scope, policy.scope) || !same(actor.scope, brief.scope)) return false;
  if (mode === 'L3') {
    const approval = ctx.l3Review;
    return policy.allowL3 === true && !!approval && id(approval.id) &&
      approval.actorId === actor.id && approval.briefId === brief.id && approval.briefRevision === brief.revision &&
      approval.policyRevision === policy.revision && validScope(approval.scope) && same(actor.scope, approval.scope) &&
      time(approval.reviewedAt) && time(approval.expiresAt) &&
      approval.reviewedAt <= now && now < approval.expiresAt && approval.expiresAt - approval.reviewedAt <= MAX_RUN_MS;
  }
  if (mode === 'L2') {
    const gate = policy.proactive;
    return !!gate && gate.enabled === true && gate.budgetConfigured === true && validScope(gate.scope) &&
      same(gate.scope, actor.scope) && time(gate.from) && time(gate.until) && gate.from <= now && now < gate.until;
  }
  return mode === 'L1';
}

const state = (run: StudioRun): StudioTransition => ({ kind: 'state', run: Object.freeze(run) });
const refuse = (kind: Exclude<StudioTransition['kind'], 'state'>): StudioTransition => ({ kind });
const itinerary = (mode: StudioMode, domain: Domain): readonly StudioAgentRole[] => mode === 'L1' ? ['Editor'] :
  mode === 'L2' ? ['Researcher'] : ['Researcher', 'Archivist', domain === 'news' ? 'Planner' : 'Producer', 'Editor', 'Reviewer', 'Supervisor', 'Coordinator'];

/** Dormant admission/projector. Nothing here starts work, authorizes a provider call, or reserves real funds. */
export function startStudioRun(
  request: { id: string; mode: StudioMode; source: 'explicit' | 'schedule'; acknowledged: boolean },
  ctx: StudioContext,
): StudioTransition {
  const { actor, policy, brief, now } = ctx;
  const { mode } = request;
  if (!authorized(ctx) || !time(now) || !id(request.id) || !knownCaps(policy.caps) || !validPolicy(ctx, mode)) return refuse('unavailable');
  if (mode === 'L2' ? (request.source !== 'schedule' || actor.source !== 'scheduled') :
    (request.source !== 'explicit' || request.acknowledged !== true || actor.source !== 'human')) return refuse('unavailable');
  if (mode === 'L3' && actor.canReview !== true) return refuse('unavailable');
  const approval = mode === 'L3' ? ctx.l3Review! : undefined;
  const { installation, domain, station, department, role } = actor.scope;
  const caps = Object.freeze(readCaps(policy.caps));
  return state({
    id: request.id, actorId: actor.id, scope: Object.freeze({ installation, domain, station, department, role }),
    mode, revision: 1, policyRevision: policy.revision, briefId: brief.id, briefRevision: brief.revision,
    ...(approval && { l3ReviewId: approval.id, l3ReviewedAt: approval.reviewedAt, l3ReviewExpiresAt: approval.expiresAt }),
    deadline: Math.min(now + caps.runMs, mode === 'L2' ? policy.proactive!.until : approval?.expiresAt ?? Infinity),
    changedAt: now, phase: 'ready', roles: Object.freeze(itinerary(mode, domain)), index: 0, caps,
    totalAttempts: 0, stepAttempts: 0, reservedTokens: 0, reservedCostMicros: 0, stepDeadline: null,
  });
}

/**
 * Pure state transition over a trusted stored run. The caller must later use CAS
 * on its exact revision and reauthorize any actual work. Cancel only changes
 * this state; it is not an acknowledgment from a queue, provider or worker.
 */
export function advanceStudioRun(run: StudioRun, event: Event, ctx: StudioContext): StudioTransition {
  const { actor, policy, brief, now } = ctx;
  if (!authorized(ctx) || !same(run.scope, actor.scope) || actor.id !== run.actorId ||
      !time(now) || now < run.changedAt) return refuse('unavailable');
  if (!revision(run.revision) || event.expectedRevision !== run.revision) return refuse('stale');
  if (run.phase === 'cancelled' || run.phase === 'done') return refuse('not-allowed');
  const next = (change: Partial<StudioRun>) => state({ ...run, ...change, revision: run.revision + 1, changedAt: now });
  if (event.kind === 'cancel') return actor.source === 'human' ? next({ phase: 'cancelled', stepDeadline: null }) : refuse('not-allowed');
  if (policy.revision !== run.policyRevision || brief.id !== run.briefId || brief.revision !== run.briefRevision ||
      !sameCaps(run.caps, policy.caps)) return refuse('stale');
  if (!validPolicy(ctx, run.mode)) return refuse('unavailable');
  if (run.mode === 'L3' && (ctx.l3Review!.id !== run.l3ReviewId || ctx.l3Review!.reviewedAt !== run.l3ReviewedAt ||
      ctx.l3Review!.expiresAt !== run.l3ReviewExpiresAt)) return refuse('stale');
  if (now >= run.deadline || (run.phase === 'working' && (run.stepDeadline === null || now >= run.stepDeadline))) return refuse('expired');
  if (event.kind === 'review') {
    if (run.phase !== 'review' || actor.source !== 'human' || actor.canReview !== true || typeof event.accept !== 'boolean')
      return refuse('not-allowed');
    if (!event.accept) return next({ phase: 'cancelled', stepDeadline: null });
    const index = run.index + 1;
    return next({ phase: index === run.roles.length ? 'done' : 'ready', index, stepAttempts: 0 });
  }
  // An approval receipt does not preserve L3 authority after the human loses it.
  if (run.mode === 'L3' && actor.canReview !== true) return refuse('unavailable');
  if (actor.source !== (run.mode === 'L2' ? 'scheduled' : 'human')) return refuse('not-allowed');
  if (event.kind === 'finish') {
    if (run.phase !== 'working' || typeof event.success !== 'boolean') return refuse('not-allowed');
    return next({ phase: event.success ? 'review' : 'ready', stepDeadline: null });
  }
  if (event.kind !== 'begin' || run.phase !== 'ready' || event.role !== run.roles[run.index]) return refuse('not-allowed');

  const { caps } = run;
  if (run.totalAttempts >= caps.attempts || run.stepAttempts >= caps.stepAttempts) return refuse('budget');
  const meter = event.metering;
  let tokens = 0, cost = 0;
  if (meter?.kind === 'model') {
    // The trusted future caller supplies a conservative upper bound in native-currency
    // micros, rounded up. This projection never bills, estimates, or refunds any amount.
    if (caps.tokens <= run.reservedTokens || caps.costMicros <= run.reservedCostMicros ||
        caps.stepTokens === 0 || caps.stepCostMicros === 0 || meter.currency !== caps.currency || !whole(meter.tokens, 1, caps.stepTokens) || !whole(meter.costMicros, 0, caps.stepCostMicros) ||
        meter.tokens > caps.tokens - run.reservedTokens || meter.costMicros > caps.costMicros - run.reservedCostMicros)
      return refuse('budget');
    tokens = meter.tokens;
    cost = meter.costMicros;
  } else if (meter?.kind !== 'deterministic') return refuse('not-allowed');
  return next({
    phase: 'working', stepDeadline: Math.min(run.deadline, now + caps.stepMs),
    totalAttempts: run.totalAttempts + 1, stepAttempts: run.stepAttempts + 1,
    reservedTokens: run.reservedTokens + tokens, reservedCostMicros: run.reservedCostMicros + cost,
  });
}
