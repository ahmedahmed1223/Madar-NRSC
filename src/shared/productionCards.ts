/**
 * Production cards: one card travels with each item (news, brief, report, bulletin, programme)
 * between stations. It says what has to be done, who owns each step, when it is due and when it
 * airs, carries the approved script and the links to pictures and interviews, and keeps a record
 * of what each colleague did, so the next person sees what is complete and what is missing.
 *
 * The rules below are shared by the browser (to explain a refusal before sending) and the server
 * (which enforces them), so both always agree.
 */
import { pendingStepDependencies, stepExecutionRulesError, stepReceiptPending, stepStartError, type StepExecutionRules } from './cardExecution';
import { stationName, stationScope, stationsOf, type Station } from './stations';
import { allDepartments, departmentName, type Department } from './departments';
import { workReminderError, workReminderInstant, type WorkReminderOptions } from './workReminders';
import { deliverablesError, type TaskDeliverable } from './workContext';
import { CARD_KINDS, customCardKindsOf, type CustomCardKindDef } from './taskCustomization';

export { CARD_KINDS };
export type CardKind = (typeof CARD_KINDS)[number]['id'] | (string & {});
export const cardKindName = (id?: string, customKinds?: readonly { id: string; name: string }[]) =>
  CARD_KINDS.find((k) => k.id === id)?.name || customKinds?.find((k) => k.id === id)?.name || 'مادة';

/** Archived types stay searchable in reports and selectable only on their existing records. */
export function cardKindOptions(customKinds: readonly CustomCardKindDef[] = [], current?: string, includeArchived = false) {
  const kinds: readonly CustomCardKindDef[] = [...CARD_KINDS, ...customKinds];
  return kinds.filter(kind => includeArchived || !kind.archived || kind.id === current)
    .map(kind => ({ value: kind.id, label: kind.name + (kind.archived ? ' (مؤرشف)' : '') }));
}

export function cardKindError(id: string, customKinds?: readonly { id: string; archived?: boolean }[], previousId?: string) {
  if (CARD_KINDS.some(kind => kind.id === id)) return null;
  const custom = customKinds?.find(kind => kind.id === id);
  if (!custom) return 'نوع المادة غير معروف';
  return custom.archived && id !== previousId ? 'نوع المادة مؤرشف. اختر نوعًا نشطًا' : null;
}

/** A kind of step; the weight says how heavy this kind of work is when loads are compared. */
export interface StepType {
  pastWeights?: { until: string; weight: number }[];
  id: string;
  name: string;
  /** 1 (light) to 10 (heavy). */
  weight: number;
}

/** Starting list; an administrator edits names and weights, adds and removes types in the settings. */
export const DEFAULT_STEP_TYPES: StepType[] = [
  { id: 'gather', name: 'جمع المادة ميدانياً', weight: 3 },
  { id: 'verify', name: 'التحقق', weight: 2 },
  { id: 'edit', name: 'التحرير', weight: 2 },
  { id: 'prep', name: 'الإعداد', weight: 2 },
  { id: 'montage', name: 'المونتاج', weight: 3 },
  { id: 'graphics', name: 'الجرافيك', weight: 2 },
  { id: 'translate', name: 'الترجمة', weight: 2 },
  { id: 'monitor', name: 'الرصد والمتابعة', weight: 2 },
  { id: 'quality', name: 'مراجعة الجودة', weight: 2 },
  { id: 'approve', name: 'الاعتماد', weight: 1 },
  { id: 'publish', name: 'النشر والإدراج في البث', weight: 1 },
];

export const MAX_STEP_TYPES = 40;
const TYPE_ID = /^[a-zA-Z0-9_-]{1,40}$/;

export function stepTypesOf(settings: { cardStepTypes?: StepType[] } | null | undefined): StepType[] {
  return Array.isArray(settings?.cardStepTypes) && settings!.cardStepTypes!.length ? settings!.cardStepTypes! : DEFAULT_STEP_TYPES;
}

export const stepTypeName = (types: StepType[], id?: string) => types.find((t) => t.id === id)?.name || 'مهمة';

export function stepTypesError(value: unknown): string | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_STEP_TYPES) return `أنواع المهام بين 1 و${MAX_STEP_TYPES}`;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const type of value) {
    if (!type || typeof type.id !== 'string' || !TYPE_ID.test(type.id)) return 'معرّف نوع المهمة غير صالح';
    if (typeof type.name !== 'string' || !type.name.trim() || type.name.length > 60) return 'اسم نوع المهمة مطلوب وبحد أقصى 60 حرفاً';
    if (!Number.isInteger(type.weight) || type.weight < 1 || type.weight > 10) return 'وزن نوع المهمة رقم صحيح بين 1 و10';
    const name = type.name.trim().toLocaleLowerCase();
    if (ids.has(type.id) || names.has(name)) return 'اسم نوع المهمة أو معرّفه مكرر';
    ids.add(type.id);
    names.add(name);
  }
  return null;
}

export const COMPLEXITIES = [
  { id: 1, name: 'بسيطة' },
  { id: 2, name: 'متوسطة' },
  { id: 3, name: 'معقدة' },
] as const;
export const complexityName = (n?: number) => COMPLEXITIES.find((c) => c.id === n)?.name || 'بسيطة';

export const STEP_STATUSES = [
  { id: 'TODO', name: 'لم تبدأ' },
  { id: 'IN_PROGRESS', name: 'قيد التنفيذ' },
  { id: 'BLOCKED', name: 'متعطلة' },
  { id: 'IN_REVIEW', name: 'بانتظار المراجعة' },
  { id: 'DONE', name: 'مكتملة' },
  { id: 'SKIPPED', name: 'غير مطلوبة' },
] as const;
export type StepStatus = (typeof STEP_STATUSES)[number]['id'];
export const stepStatusName = (s?: string) => STEP_STATUSES.find((x) => x.id === s)?.name || s || '';

export const CARD_STATUSES = [
  { id: 'OPEN', name: 'جارية' },
  { id: 'CLOSED', name: 'منجزة ومؤرشفة' },
  { id: 'CANCELLED', name: 'ملغاة' },
] as const;
export type CardStatus = (typeof CARD_STATUSES)[number]['id'];

export interface CardStep extends StepExecutionRules {
  receiptAssignedAt?: string;
  receiptConfirmedAt?: string;
  skippedReason?: string;
  skippedById?: string;
  skippedAt?: string;
  id: string;
  /** Id of a StepType (see the settings). */
  type: string;
  /** Optional detail, e.g. «شهادة مصوّرة من مخيم جباليا». */
  title?: string;
  assigneeId?: string;
  assigneeName?: string;
  reviewerId?: string;
  reviewerName?: string;
  /** Station doing the step: the assignee's station, or the station asked to pick it up. */
  stationId?: string;
  /** With no assignee: the department asked to pick it up (inside the station when one is given). */
  departmentId?: string;
  /** What has to be checked before the step is handed on (from the workflow template). */
  checklist?: CardChecklistItem[];
  dueAt?: string;
  status: StepStatus;
  complexity: 1 | 2 | 3;
  /** Planned effort in minutes. */
  estimateMinutes?: number;
  /** Actual effort in minutes: the sum of every work session logged on the step (rework adds, never replaces). */
  spentMinutes?: number;
  /** Work sessions, one entry per «تم الإنجاز» or time added; append-only, stamped by the server. */
  timeLog?: CardTimeEntry[];
  /** Handoff note: what is complete and what is missing. */
  note?: string;
  blockedReason?: string;
  /** While blocked: the colleague who can unblock it (e.g. whoever owes the footage). */
  waitingOnId?: string;
  waitingOnName?: string;
  /** Set when a reviewer or the card owner sends the step back for rework; cleared once it is done again. */
  returnedReason?: string;
  returnedById?: string;
  returnedByName?: string;
  returnedAt?: string;
  startedAt?: string;
  doneAt?: string;
  doneById?: string;
  doneByName?: string;
}

export interface CardChecklistItem {
  text: string;
  done?: boolean;
}

export interface CardTimeEntry {
  id: string;
  minutes: number;
  at?: string;
  byId?: string;
  byName?: string;
}

export interface CardLink {
  label: string;
  url: string;
}

/** A named media reference and editor-provided markers, not a generated clip. */
export interface CardPartialOutput {
  remaining?: string;
  range?: { mediaId: string; startSeconds: number; endSeconds: number };
  /** Request points to the most recent returned output; server stamps the remaining lineage. */
  reviseOutputId?: string;
  rootOutputId?: string;
  revision?: number;
}
export const MAX_PARTIAL_SECONDS = 7 * 24 * 3600;
export const MAX_PARTIAL_REMAINING = 1000;
export const MAX_PARTIAL_RETURN_REASON = 500;

export interface CardPartialReview {
  outputId: string;
  outcome: 'REVIEWED' | 'RETURNED';
}

export interface CardLogEntry {
  id: string;
  at?: string;
  byId?: string;
  byName?: string;
  stationId?: string;
  /** NOTE: written by a colleague. STEP: recorded by the server when a step changes hands or state. */
  kind: 'NOTE' | 'STEP';
  /** A NOTE marked as a decision by the card owner or a supervisor: everyone on the card hears it. */
  decision?: boolean;
  delivery?: 'PARTIAL' | 'FINAL';
  mediaIds?: string[];
  deliveryLinks?: CardLink[];
  partial?: CardPartialOutput;
  partialReview?: CardPartialReview;
  stepId?: string;
  /** Snapshots of an actual state transition, stamped by the server. */
  fromStatus?: StepStatus;
  toStatus?: StepStatus;
  text: string;
}

export interface CardTarget {
  kind: 'news' | 'episode' | 'bulletin';
  id: string;
  title: string;
}

/** A named, active assignment grants access to its exact production item. */
export function cardProductionAssignment(card: ProductionCard, userId: string): string | undefined {
  const target = card.target;
  if (card.deletedAt || card.status !== 'OPEN' || !target || target.kind === 'news') return;
  if (card.ownerId === userId || card.steps?.some((step) => step.assigneeId === userId && step.status !== 'SKIPPED')) {
    return `${target.kind}:${target.id}`;
  }
}

export interface ProductionCard {
  messageOrigin?: import('./messageActions').MessageActionOrigin;
  id: string;
  title: string;
  kind: CardKind;
  /** What has to be done. */
  brief?: string;
  priority: 'NORMAL' | 'URGENT';
  status: CardStatus;
  cancellationReason?: string;
  /** Who decides when the card is stuck. */
  ownerId?: string;
  ownerName?: string;
  ownerStationId?: string;
  /** Delivery deadline for the finished item. */
  dueAt?: string;
  reminderOptions?: WorkReminderOptions;
  /** When it airs. */
  airAt?: string;
  script?: string;
  scriptApproved?: boolean;
  scriptApprovedById?: string;
  scriptApprovedByName?: string;
  scriptApprovedAt?: string;
  links?: CardLink[];
  mediaIds?: string[];
  deliverables?: TaskDeliverable[];
  /** The newsroom record this card produces. */
  target?: CardTarget;
  /** Server-stamped safe context summary for colleagues without access to the target module. */
  contextSnapshot?: import('./workContext').WorkContextSnapshot;
  /** Workflow template the assignment was created from (for reports by template). */
  templateId?: string;
  templateName?: string;
  templateVersion?: number;
  steps: CardStep[];
  log?: CardLogEntry[];
  createdById?: string;
  createdByName?: string;
  createdAt?: string;
  updatedAt?: string;
  closedAt?: string;
  deletedAt?: string | null;
}

// ---------------------------------------------------------------------------
// Reading a card
// ---------------------------------------------------------------------------

export const isStepOpen = (step: CardStep) => step.status !== 'DONE' && step.status !== 'SKIPPED';

export function openStepLoads(steps: CardStep[]) {
  const loads = new Map<string, { count: number; minutes: number; unknown: number }>();
  for (const step of steps) {
    if (!isStepOpen(step) || !step.assigneeId) continue;
    const load = loads.get(step.assigneeId) || { count: 0, minutes: 0, unknown: 0 };
    load.count++;
    if (step.estimateMinutes) load.minutes += Math.max(0, step.estimateMinutes - (step.spentMinutes || 0));
    else load.unknown++;
    loads.set(step.assigneeId, load);
  }
  return loads;
}
const required = (card: ProductionCard) => (card.steps || []).filter((s) => s.status !== 'SKIPPED');

export const hasConfiguredWorkflow = (card: ProductionCard) => card.templateVersion != null || card.steps.some(step =>
  step.reviewerId || step.dependencies !== undefined || step.optional !== undefined || step.receiptMinutes !== undefined || step.executionTrack !== undefined);

export function cardCloseError(card: ProductionCard, before?: ProductionCard | null): string | null {
  if (!hasConfiguredWorkflow(card) && (!before || !hasConfiguredWorkflow(before))) return null;
  return card.steps.some(step => step.optional !== true && step.status !== 'DONE')
    ? 'أكمِل كل المهام الإلزامية واقبل مخرجاتها المرسلة للمراجعة قبل الإغلاق'
    : null;
}

/** The step the card is waiting on: the first one not finished. */
export const currentStep = (card: ProductionCard): CardStep | undefined => (card.steps || []).find(isStepOpen);

export const isStepLate = (step: CardStep, now = Date.now()) => isStepOpen(step) && !!step.dueAt && new Date(step.dueAt).getTime() < now;

/**
 * Whether the step itself is to blame for being late: a step that has not started because an
 * earlier step is blocked or late is waiting, and the delay is reported on that earlier step.
 */
export function isStepOwnLate(card: ProductionCard, step: CardStep, now = Date.now()): boolean {
  if (!isStepLate(step, now)) return false;
  if (step.status !== 'TODO') return true;
  const index = (card.steps || []).findIndex((s) => s.id === step.id);
  const earlier = step.dependencies ? pendingStepDependencies(card, step) : (card.steps || []).slice(0, Math.max(0, index)).filter(isStepOpen);
  return !earlier.some((s) => s.status === 'BLOCKED' || isStepLate(s, now));
}

/** Earlier required steps still open when this one is finished (finishing then needs a confirmation). */
export const openStepsBefore = (card: ProductionCard, stepId: string): CardStep[] => {
  const index = (card.steps || []).findIndex((s) => s.id === stepId);
  const step = card.steps[index];
  if (step?.dependencies) return pendingStepDependencies(card, step);
  return index <= 0 ? [] : card.steps.slice(0, index).filter(isStepOpen);
};

/** Who holds the step, in words: the person, «متاحة لمحطة X» for a station-wide step, or «غير مسندة». */
export function stepAssigneeLabel(step: CardStep, stations?: Station[], labelDepartment?: (department: Department) => string): string {
  if (step.assigneeName) return step.assigneeName;
  const entry = labelDepartment && step.departmentId ? allDepartments().find(d => d.id === step.departmentId) : undefined;
  const department = step.departmentId ? `قسم ${entry && !entry.archived && labelDepartment ? labelDepartment(entry) : departmentName(step.departmentId)}` : '';
  if (step.stationId) return `متاحة ل${department ? `${department} في ` : ''}${stations ? `محطة ${stationName(stations, step.stationId)}` : 'المحطة'}`;
  if (department) return `متاحة ل${department}`;
  return 'غير مسندة';
}

export function cardProgress(card: ProductionCard): { done: number; total: number } {
  const steps = required(card);
  return { done: steps.filter((s) => s.status === 'DONE').length, total: steps.length };
}

export type CardState = 'CLOSED' | 'CANCELLED' | 'BLOCKED' | 'LATE' | 'READY' | 'IN_PROGRESS' | 'NEW';

export const CARD_STATE_NAMES: Record<CardState, string> = {
  CLOSED: 'منجزة',
  CANCELLED: 'ملغاة',
  BLOCKED: 'متعطلة',
  LATE: 'متأخرة',
  READY: 'جاهزة',
  IN_PROGRESS: 'قيد العمل',
  NEW: 'لم تبدأ',
};

/**
 * Where the card stands right now. A blocked card is reported as blocked even when it is also late;
 * cardStates() gives both so lists, counters and badges show the delay too.
 */
export function cardState(card: ProductionCard, now = Date.now()): CardState {
  if (card.status === 'CLOSED') return 'CLOSED';
  if (card.status === 'CANCELLED') return 'CANCELLED';
  const steps = required(card);
  if (steps.some((s) => s.status === 'BLOCKED')) return 'BLOCKED';
  const ready = steps.length > 0 && steps.every((s) => s.status === 'DONE');
  if (ready) return 'READY';
  if (isCardLate(card, now)) return 'LATE';
  return steps.some((s) => s.status !== 'TODO') ? 'IN_PROGRESS' : 'NEW';
}

/** Every state that applies: a blocked card past its deadline is both BLOCKED and LATE. */
export function cardStates(card: ProductionCard, now = Date.now()): CardState[] {
  const state = cardState(card, now);
  return state === 'BLOCKED' && isCardLate(card, now) ? ['BLOCKED', 'LATE'] : [state];
}

/** Open, not ready, and a step or the card itself is past its deadline. */
export function isCardLate(card: ProductionCard, now = Date.now()): boolean {
  if (card.status !== 'OPEN') return false;
  const steps = required(card);
  if (steps.length > 0 && steps.every((s) => s.status === 'DONE')) return false;
  if (steps.some((s) => isStepLate(s, now))) return true;
  return !!card.dueAt && new Date(card.dueAt).getTime() < now;
}

/** Why the card is stuck or late, in words for the chief editor's board. Pass the stations to name station-wide steps. */
export function cardHoldReason(card: ProductionCard, types: StepType[], now = Date.now(), stations?: Station[]): string {
  const blocked = (card.steps || []).filter((s) => s.status === 'BLOCKED');
  if (blocked.length) return blocked.map((s) => `${stepTypeName(types, s.type)}: ${s.blockedReason || 'بدون سبب مكتوب'}`).join(' • ');
  const late = (card.steps || []).filter((s) => isStepOwnLate(card, s, now));
  if (late.length) return late.map((s) => `${stepTypeName(types, s.type)} لم تُسلَّم (${stepAssigneeLabel(s, stations)})`).join(' • ');
  const waiting = currentStep(card);
  if (isCardLate(card, now) && waiting) return `بانتظار ${stepTypeName(types, waiting.type)} (${stepAssigneeLabel(waiting, stations)})`;
  if (!waiting) return card.steps.length ? '' : 'أضف مهمة إلى التكليف لبدء التنفيذ.';
  const label = stepTypeName(types, waiting.type);
  if (waiting.status === 'IN_REVIEW') return 'تنتظر مهمة «' + label + '» قرار المراجع.';
  if (!waiting.assigneeId && !waiting.departmentId && !waiting.stationId) return 'تنتظر مهمة «' + label + '» الإسناد.';
  if (stepReceiptPending(waiting)) return 'تنتظر مهمة «' + label + '» تأكيد الاستلام.';
  const dependencies = pendingStepDependencies(card, waiting);
  if (dependencies.length) return 'تنتظر مهمة «' + label + '» تسليم ' + dependencies.map(step => stepTypeName(types, step.type)).join('، ') + '.';
  return '';
}

export function recordStepWeights(before: StepType[], next: StepType[], now: string): StepType[] {
  return next.map(({ pastWeights: _untrusted, ...type }) => {
    const previous = before.find(old => old.id === type.id);
    const history = previous?.pastWeights ?? [];
    const pastWeights = previous && previous.weight !== type.weight
      ? [...history, { until: now, weight: previous.weight }] : history;
    return pastWeights.length ? { ...type, pastWeights } : type;
  });
}

export const stepPoints = (step: CardStep, types: StepType[]) => {
  const type = types.find(t => t.id === step.type);
  const previous = step.status === 'DONE' && type?.pastWeights?.find(row => !step.doneAt || Date.parse(step.doneAt) < Date.parse(row.until));
  return (previous ? previous.weight : type?.weight ?? 1) * (step.complexity || 1);
};

/** Each station's part in a shared card. The card itself counts once in total production. */
export function cardContributions(card: ProductionCard, types: StepType[]): { stationId: string; steps: number; done: number; points: number }[] {
  const byStation = new Map<string, { stationId: string; steps: number; done: number; points: number }>();
  for (const step of required(card)) {
    const key = step.stationId || '';
    const row = byStation.get(key) || { stationId: key, steps: 0, done: 0, points: 0 };
    row.steps += 1;
    if (step.status === 'DONE') {
      row.done += 1;
      row.points += stepPoints(step, types);
    }
    byStation.set(key, row);
  }
  return [...byStation.values()];
}

// ---------------------------------------------------------------------------
// Who may change what
// ---------------------------------------------------------------------------

export interface CardActor {
  canSkipOptionalStep?: boolean;
  id: string;
  stationId?: string;
  /** A general manager's stations and station groups (see stationScope). */
  managedStationIds?: string[];
  managedGroupIds?: string[];
  stationScopeIds?: string[] | null;
  /** Role code and department decide which kinds of step a colleague may pick up (see stepFitsActor). */
  role?: string;
  departmentId?: string;
  /** cards.manage: creates cards, distributes steps, approves scripts, closes cards. */
  canManage: boolean;
  /** cards.work: carries out steps and documents work. */
  canWork: boolean;
}

export interface CardContext {
  stations: Station[];
  stepTypes: StepType[];
  cardKinds?: readonly CustomCardKindDef[];
  /** Active users by id with their station. */
  users: Map<string, { stationId?: string }>;
}

/** Builds the context the rules need from the shared settings and the user list. */
export function cardContextOf(settings: { stations?: Station[]; cardStepTypes?: StepType[]; cardKinds?: CustomCardKindDef[] } | null | undefined, users: { id: string; stationId?: string; isActive?: boolean; deletedAt?: string | null }[]): CardContext {
  return {
    stations: stationsOf(settings),
    stepTypes: stepTypesOf(settings),
    cardKinds: customCardKindsOf(settings),
    users: new Map(users.filter((u) => u.isActive !== false && !u.deletedAt).map((u) => [u.id, { stationId: u.stationId }])),
  };
}

/**
 * Who does each built-in kind of step, by department and by role. A colleague picks up («يستلم»)
 * only steps that fit their work; supervisors pick up anything. Step types an administrator added
 * later are open to everyone, and so is every type for someone whose role and department are unknown.
 */
export const STEP_TYPE_FIT: Record<string, { departments: string[]; roles: string[] }> = {
  gather: { departments: ['field', 'newsroom', 'reports'], roles: ['REPORTER', 'JOURNALIST', 'REPORTS_EDITOR'] },
  verify: { departments: ['newsroom', 'monitoring', 'quality', 'reports'], roles: ['JOURNALIST', 'EDITOR', 'MONITOR', 'QUALITY', 'REPORTS_EDITOR'] },
  edit: { departments: ['newsroom', 'reports', 'production'], roles: ['JOURNALIST', 'EDITOR', 'REPORTS_EDITOR', 'PREPARER', 'PRODUCER'] },
  prep: { departments: ['production'], roles: ['PREPARER', 'PRODUCER'] },
  montage: { departments: ['montage'], roles: ['MONTAGE'] },
  graphics: { departments: ['graphics'], roles: [] },
  translate: { departments: ['newsroom', 'monitoring'], roles: ['JOURNALIST', 'MONITOR'] },
  monitor: { departments: ['monitoring'], roles: ['MONITOR'] },
  quality: { departments: ['quality'], roles: ['QUALITY'] },
  // Approval is a supervisor's decision.
  approve: { departments: [], roles: [] },
  publish: { departments: ['control', 'direction'], roles: ['DIRECTOR', 'EDITOR', 'PRODUCER'] },
};

/** Whether this kind of step is the colleague's kind of work (supervisors: always). */
export function stepFitsActor(type: string, actor: Pick<CardActor, 'canManage' | 'role' | 'departmentId'>): boolean {
  if (actor.canManage) return true;
  const fit = STEP_TYPE_FIT[type];
  if (!fit || (!actor.role && !actor.departmentId)) return true;
  return (!!actor.role && fit.roles.includes(actor.role)) || (!!actor.departmentId && fit.departments.includes(actor.departmentId));
}

/** Step types whose holder reviews what came before and may send it back for rework. */
export const REVIEW_STEP_TYPES = ['quality', 'approve'];

export function canReviewCardStep(card: ProductionCard, step: CardStep, actorId: string): boolean {
  return card.status === 'OPEN' && !!step.reviewerId && step.reviewerId === actorId &&
    (step.status === 'IN_REVIEW' || step.status === 'DONE');
}

export function isConfiguredReviewReturn(before: CardStep | undefined, after: CardStep): boolean {
  return !!before?.reviewerId && (before.status === 'IN_REVIEW' || before.status === 'DONE') &&
    (after.status === 'IN_PROGRESS' || after.status === 'TODO');
}

/** Whether the actor may send earlier steps of this card back: the owner, a supervisor, or whoever holds an open review step. */
export function canSendBack(card: ProductionCard, actor: CardActor, reviewStepId?: string): boolean {
  if (card.status !== 'OPEN') return false;
  if (actor.canManage || card.ownerId === actor.id) return true;
  return (card.steps || []).some((s) => s.assigneeId === actor.id && isStepOpen(s) && REVIEW_STEP_TYPES.includes(s.type) && (!reviewStepId || s.id === reviewStepId));
}

/** Done steps before the reviewer's step that can be sent back (all done steps for the owner or a supervisor). */
export function sendBackTargets(card: ProductionCard, fromStepId?: string): CardStep[] {
  const index = fromStepId ? (card.steps || []).findIndex((s) => s.id === fromStepId) : card.steps.length;
  return (card.steps || []).slice(0, index < 0 ? card.steps.length : index).filter((s) => s.status === 'DONE' && !s.reviewerId);
}

/**
 * Sends `targetId` back for rework with a reason: it reopens (in progress when someone holds it),
 * and done steps after it up to the reviewer's step wait again. Their history stays in the log.
 */
export function sendBackCard(card: ProductionCard, targetId: string, reason: string, fromStepId?: string): ProductionCard {
  const target = card.steps.findIndex((s) => s.id === targetId);
  const until = fromStepId ? card.steps.findIndex((s) => s.id === fromStepId) : card.steps.length;
  return {
    ...card,
    steps: card.steps.map((s, i) => {
      if (i === target) return { ...s, status: s.assigneeId ? 'IN_PROGRESS' : 'TODO', returnedReason: reason.trim() };
      if (i > target && (until < 0 || i < until) && s.status === 'DONE' && !s.reviewerId) return { ...s, status: 'TODO' };
      return s;
    }),
  };
}

/**
 * Whether a supervisor may close, cancel, reopen or delete this card: central management and the
 * main station govern every card; a branch governs cards its own station owns and those of the
 * branches it follows, never the main station's. The card owner always may.
 */
export function canGovernCard(card: Pick<ProductionCard, 'ownerId' | 'ownerStationId'>, actor: CardActor, stations: Station[]): boolean {
  if (!actor.canManage) return false;
  if (actor.stationScopeIds != null && (!card.ownerStationId || !stationScope(stations, actor).has(card.ownerStationId))) return false;
  if (card.ownerId === actor.id) return true;
  // Central management: no station of their own and no stations given to follow.
  if (!actor.stationId && !actor.managedStationIds?.length && !actor.managedGroupIds?.length) return true;
  // A station that no longer exists governs nothing (it is not central management).
  const own = stations.find((s) => s.id === actor.stationId);
  if (own?.isMain) return true;
  if (!card.ownerStationId || (own && card.ownerStationId === own.id)) return true;
  const owner = stations.find((s) => s.id === card.ownerStationId);
  if (!owner || owner.isMain) return false;
  return stationScope(stations, actor).has(owner.id);
}

/** Review of one output is separate from the workflow's final step approval. */
export function partialReviewFor(card: ProductionCard, outputId: string): CardLogEntry | undefined {
  return card.log?.find(entry => entry.partialReview?.outputId === outputId);
}

const activePartialStep = (card: ProductionCard, output: CardLogEntry) => {
  if (card.deletedAt || card.status !== 'OPEN' || output.delivery !== 'PARTIAL' || !output.byId) return undefined;
  const step = card.steps.find(item => item.id === output.stepId);
  return step && isStepOpen(step) && step.status !== 'IN_REVIEW' && step.assigneeId === output.byId ? step : undefined;
};

export function canReviewPartial(card: ProductionCard, output: CardLogEntry, actor: CardActor, stations: Station[]): boolean {
  const step = activePartialStep(card, output);
  if (!step || output.byId === actor.id || partialReviewFor(card, output.id)) return false;
  return step.reviewerId ? step.reviewerId === actor.id && actor.canWork : canGovernCard(card, actor, stations);
}

export function canRevisePartial(card: ProductionCard, output: CardLogEntry, actor: CardActor): boolean {
  const step = activePartialStep(card, output);
  const review = partialReviewFor(card, output.id);
  return !!step && actor.canWork && output.byId === actor.id && !stepStartError(card, step) &&
    !!review?.at && !!review.byId && review.partialReview?.outcome === 'RETURNED' &&
    !card.log?.some(entry => entry.partial?.reviseOutputId === output.id);
}

export const GOVERN_DENIED = 'إغلاق التكليف وإلغاؤه وحذفه لمحطته المالكة أو المحطة الرئيسية';

/** Time logged on a step: the sum of its work sessions on top of what was noted before sessions existed. */
export const timeLogMinutes = (entries?: CardTimeEntry[]) => (entries || []).reduce((sum, e) => sum + (Number.isFinite(e?.minutes) ? e.minutes : 0), 0);

const ID = /^[A-Za-z0-9_.:\-]{1,128}$/;
/** Compares values whatever the order of their keys; absent, null and undefined are the same. */
const stable = (value: unknown): string => {
  if (value === undefined || value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const same = (a: unknown, b: unknown) => stable(a) === stable(b);
const isIso = (v: unknown) => typeof v === 'string' && v.length <= 40 && Number.isFinite(new Date(v).getTime());
const optText = (v: unknown, max: number) => v === undefined || v === null || (typeof v === 'string' && v.length <= max);
const optMinutes = (v: unknown) => v === undefined || v === null || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100000);
const isCardLink = (link: CardLink) => !!link && typeof link.label === 'string' && link.label.length <= 160 &&
  typeof link.url === 'string' && link.url.length <= 2000 && /^https?:\/\/\S+$/i.test(link.url);

export const MAX_CARD_STEPS = 30;
export const MAX_CHECKLIST = 20;

/** Shape of a card, whoever writes it. */
export function cardError(card: ProductionCard, customKinds?: readonly { id: string; archived?: boolean }[], previousKind?: string): string | null {
  if (!card || typeof card !== 'object') return 'تكليف غير صالح';
  if (typeof card.title !== 'string' || !card.title.trim() || card.title.length > 200) return 'عنوان التكليف مطلوب وبحد أقصى 200 حرف';
  const kindError = cardKindError(card.kind, customKinds, previousKind);
  if (kindError) return kindError;
  if (card.priority !== 'NORMAL' && card.priority !== 'URGENT') return 'أولوية التكليف غير معروفة';
  if (!CARD_STATUSES.some((s) => s.id === card.status)) return 'حالة التكليف غير معروفة';
  if (!optText(card.cancellationReason, 1000)) return 'سبب الإلغاء بحد أقصى 1000 حرف';
  if (!optText(card.brief, 5000)) return 'وصف المطلوب بحد أقصى 5000 حرف';
  if (!optText(card.script, 60000)) return 'النص بحد أقصى 60000 حرف';
  for (const key of ['dueAt', 'airAt'] as const) if (card[key] && !isIso(card[key])) return 'موعد التسليم أو البث غير صالح';
  if (card.target !== undefined && card.target !== null) {
    const t = card.target;
    if (!t || !['news', 'episode', 'bulletin'].includes(t.kind) || typeof t.id !== 'string' || !ID.test(t.id) || typeof t.title !== 'string' || t.title.length > 300) return 'ربط التكليف بمادة غير صالح';
  }
  if (card.links !== undefined) {
    if (!Array.isArray(card.links) || card.links.length > 40) return 'الحد الأقصى 40 رابطاً';
    if (card.links.some(link => !isCardLink(link))) return 'كل رابط يحتاج عنواناً يبدأ بـ http أو https';
  }
  if (card.mediaIds !== undefined && (!Array.isArray(card.mediaIds) || card.mediaIds.length > 100 || card.mediaIds.some((id) => typeof id !== 'string' || !ID.test(id)))) return 'مواد المكتبة المرفقة غير صالحة';
  const delivErr = deliverablesError(card.deliverables);
  if (delivErr) return delivErr;
  if (!Array.isArray(card.steps) || card.steps.length > MAX_CARD_STEPS) return `الحد الأقصى ${MAX_CARD_STEPS} مهمة في التكليف`;
  const reminderError = workReminderError(card.reminderOptions, [card.dueAt, card.airAt, ...card.steps.map(step => step?.dueAt)].some(date => Number.isFinite(workReminderInstant(date))));
  if (reminderError) return reminderError;
  const stepIds = new Set<string>();
  for (const step of card.steps) {
    if (!step || typeof step.id !== 'string' || !ID.test(step.id) || stepIds.has(step.id)) return 'معرّف المهمة غير صالح أو مكرر';
    stepIds.add(step.id);
    if (typeof step.type !== 'string' || !TYPE_ID.test(step.type)) return 'نوع المهمة غير صالح';
    if (!STEP_STATUSES.some((s) => s.id === step.status)) return 'حالة المهمة غير معروفة';
    if (step.reviewerId != null && (typeof step.reviewerId !== 'string' || !ID.test(step.reviewerId))) return 'مراجع المهمة غير صالح';
    if (step.status === 'IN_REVIEW' && !step.reviewerId) return 'عيّن مراجعًا قبل إرسال المخرجات للمراجعة';
    if (![1, 2, 3].includes(step.complexity)) return 'درجة التعقيد غير معروفة';
    if (!optText(step.title, 200) || !optText(step.note, 3000) || !optText(step.blockedReason, 1000)) return 'نص المهمة أطول من المسموح';
    if (!optMinutes(step.estimateMinutes) || !optMinutes(step.spentMinutes)) return 'الوقت بالدقائق رقم صحيح موجب';
    if (step.dueAt && !isIso(step.dueAt)) return 'موعد تسليم المهمة غير صالح';
    if (step.status === 'BLOCKED' && !(step.blockedReason || '').trim()) return 'اكتب سبب التعطل';
    if (!optText(step.skippedReason, 1000)) return 'سبب التجاوز بحد أقصى 1000 حرف';
    if (step.receiptConfirmedAt && !isIso(step.receiptConfirmedAt)) return 'تاريخ تأكيد الاستلام غير صالح';
    if (!optText(step.returnedReason, 1000)) return 'سبب الإعادة بحد أقصى 1000 حرف';
    // Department ids only: administrators may add departments, so the list is not fixed here.
    if (step.departmentId !== undefined && step.departmentId !== null && (typeof step.departmentId !== 'string' || !TYPE_ID.test(step.departmentId))) return 'قسم المهمة غير معروف';
    if (step.checklist !== undefined && step.checklist !== null) {
      if (!Array.isArray(step.checklist) || step.checklist.length > MAX_CHECKLIST) return `الحد الأقصى ${MAX_CHECKLIST} بنداً في قائمة التحقق`;
      if (step.checklist.some((item) => !item || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 200 || (item.done !== undefined && typeof item.done !== 'boolean'))) return 'بند قائمة التحقق مطلوب وبحد أقصى 200 حرف';
    }
    if (step.waitingOnId !== undefined && step.waitingOnId !== null && (typeof step.waitingOnId !== 'string' || !ID.test(step.waitingOnId))) return 'الزميل المطلوب منه الحل غير صالح';
    if (step.timeLog !== undefined && step.timeLog !== null) {
      if (!Array.isArray(step.timeLog) || step.timeLog.length > 200) return 'سجل الوقت ممتلئ';
      for (const entry of step.timeLog) {
        if (!entry || typeof entry.id !== 'string' || !ID.test(entry.id) || !Number.isInteger(entry.minutes) || entry.minutes < 1 || entry.minutes > 1440) return 'وقت الجلسة بالدقائق بين 1 و1440';
      }
    }
  }
  const rulesError = stepExecutionRulesError(card.steps);
  if (rulesError) return rulesError;
  if (card.log !== undefined) {
    if (!Array.isArray(card.log) || card.log.length > 500) return 'سجل التكليف ممتلئ';
    for (const entry of card.log) {
      if (!entry || typeof entry.id !== 'string' || !ID.test(entry.id) || typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 3000) return 'ملاحظة التوثيق مطلوبة وبحد أقصى 3000 حرف';
      if (entry.delivery !== undefined && (!['PARTIAL', 'FINAL'].includes(entry.delivery) || !entry.stepId || !ID.test(entry.stepId) ||
        (entry.mediaIds !== undefined && (!Array.isArray(entry.mediaIds) || entry.mediaIds.length > 100 || entry.mediaIds.some(id => typeof id !== 'string' || !ID.test(id)))) ||
        (entry.deliveryLinks !== undefined && (!Array.isArray(entry.deliveryLinks) || entry.deliveryLinks.length > 40 || entry.deliveryLinks.some(link => !isCardLink(link)))))) return 'التسليم غير صالح';
      if (entry.partial !== undefined) {
        const partial = entry.partial;
        if (entry.delivery !== 'PARTIAL' || !partial || typeof partial !== 'object' || Array.isArray(partial) ||
          (partial.remaining !== undefined && (typeof partial.remaining !== 'string' || partial.remaining.length > MAX_PARTIAL_REMAINING))) return 'بيانات التسليم الجزئي غير صالحة';
        if ((partial.reviseOutputId !== undefined && (typeof partial.reviseOutputId !== 'string' || !ID.test(partial.reviseOutputId))) ||
          (partial.rootOutputId !== undefined && (typeof partial.rootOutputId !== 'string' || !ID.test(partial.rootOutputId))) ||
          (partial.revision !== undefined && (!Number.isInteger(partial.revision) || partial.revision < 1 || partial.revision > 500))) return 'مرجع إصدار التسليم غير صالح';
        const range = partial.range;
        if (range !== undefined && (!range || typeof range !== 'object' || Array.isArray(range) ||
          typeof range.mediaId !== 'string' || !entry.mediaIds?.includes(range.mediaId) ||
          !Number.isInteger(range.startSeconds) || !Number.isInteger(range.endSeconds) ||
          range.startSeconds < 0 || range.endSeconds <= range.startSeconds || range.endSeconds > MAX_PARTIAL_SECONDS)) return 'نطاق التسليم الجزئي غير صالح';
      }
      if (entry.partialReview !== undefined) {
        const review = entry.partialReview;
        if (!review || typeof review !== 'object' || Array.isArray(review) || entry.delivery || entry.partial ||
          typeof review.outputId !== 'string' || !ID.test(review.outputId) || !['REVIEWED', 'RETURNED'].includes(review.outcome) ||
          (review.outcome === 'RETURNED' && entry.text.trim().length > MAX_PARTIAL_RETURN_REASON)) return 'مراجعة التسليم الجزئي غير صالحة';
      }
      if (entry.decision !== undefined && entry.decision !== null && typeof entry.decision !== 'boolean') return 'نوع الملاحظة غير صالح';
    }
  }
  return null;
}

const CARD_LOCKED = ['cancellationReason', 'title', 'kind', 'brief', 'priority', 'status', 'ownerId', 'dueAt', 'airAt', 'target', 'templateId', 'templateName', 'templateVersion', 'reminderOptions'] as const;
const STEP_LOCKED = ['executionTrack', 'dependencies', 'optional', 'receiptMinutes', 'type', 'title', 'dueAt', 'complexity', 'estimateMinutes', 'stationId', 'departmentId'] as const;

/**
 * Whether the actor may take an unassigned step: it is open to everyone or addressed to their
 * station, and it is their kind of work (supervisors take anything).
 */
export const canClaimStep = (step: CardStep, actor: CardActor) =>
  !step.assigneeId &&
  actor.canWork &&
  (!step.stationId || step.stationId === actor.stationId) &&
  (!step.departmentId || (actor.canManage && !!step.stationId) || step.departmentId === actor.departmentId) &&
  stepFitsActor(step.type, actor);

/** Fields a reviewer or the owner changes on someone else's done step when sending it back. */
const RETURN_KEYS = new Set(['status', 'returnedReason', 'returnedById', 'returnedByName', 'returnedAt']);
const REVIEW_RETURN_KEYS = new Set([...RETURN_KEYS, 'dueAt']);
const changedKeys = (a: object, b: object) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same((a as any)[k], (b as any)[k]));

/** Returns an Arabic error when the actor may not make this change, otherwise null. */
export function cardChangeError(before: ProductionCard | null, after: ProductionCard, actor: CardActor, ctx: CardContext): string | null {
  const shape = cardError(after, ctx.cardKinds, before?.kind);
  if (shape) return shape;
  if (before && (before.templateId !== after.templateId || before.templateVersion !== after.templateVersion)) return 'يبقى إصدار القالب محفوظًا للتكليف الجاري';
  if (before?.steps?.some(step => step.status === 'IN_REVIEW' && !after.steps.some(next => next.id === step.id))) {
    return 'لا يمكن حذف خطوة تنتظر المراجعة. اقبل المخرجات أو أعدها للعمل أولًا.';
  }
  if (after.status === 'CLOSED' && before?.status !== 'CLOSED') {
    const closeError = (before && cardCloseError(before)) || cardCloseError(after, before);
    if (closeError) return closeError;
  }
  const oldLog = before?.log || [];
  const newLog = after.log || [];
  const appended = newLog.slice(oldLog.length);
  // Structured partial output is an append-only operation, even if the assignee also
  // manages the card. The ordinary client save stamps updatedAt optimistically and the
  // server stamps it again; it is not an edit to the card's meaning.
  if (appended.some(entry => entry.partial || entry.partialReview) && (!before ||
    !same({ ...before, log: undefined, updatedAt: undefined }, { ...after, log: undefined, updatedAt: undefined }) ||
    appended.some(entry => (!entry.partial && !entry.partialReview) || entry.decision))) return 'سجّل التسليم الجزئي منفصلًا عن أي تعديل أو قرار في التكليف';
  const logIds = new Set(oldLog.map(entry => entry.id));
  for (const entry of appended) {
    if (logIds.has(entry.id)) return 'معرّف التوثيق مكرر';
    logIds.add(entry.id);
  }
  const reviewDecisions = new Set<string>();
  const partialReviews = new Set<string>();
  const revisedOutputs = new Set<string>();

  // People and stations are checked only where this write names them: a colleague who has since
  // left, or a station removed later, must not freeze the cards they were on.
  if (after.ownerId && after.ownerId !== before?.ownerId && !ctx.users.has(after.ownerId)) return 'صاحب القرار غير موجود أو موقوف';
  for (const step of after.steps) {
    const prev = before?.steps.find((s) => s.id === step.id);
    if (step.reviewerId && step.reviewerId !== prev?.reviewerId && !ctx.users.has(step.reviewerId)) return 'مراجع المهمة غير موجود أو موقوف';
    const reviewReturn = isConfiguredReviewReturn(prev, step);
    if (before && prev && reviewReturn) {
      if (!canReviewCardStep(before, prev, actor.id) || !changedKeys(prev, step).every(key => REVIEW_RETURN_KEYS.has(key))) return 'إعادة المخرجات للمراجع المحدد';
      if (!step.returnedReason?.trim() || !step.dueAt || Date.parse(step.dueAt) === Date.parse(prev.dueAt || '')) return 'اكتب سبب الإعادة وحدد موعدًا جديدًا';
      reviewDecisions.add(step.id);
    } else if (step.status === 'DONE' && (prev?.reviewerId || step.reviewerId) && (prev?.status !== 'DONE' || prev.reviewerId !== step.reviewerId)) {
      if (!before || !prev || prev.status !== 'IN_REVIEW' || !canReviewCardStep(before, prev, actor.id) ||
        changedKeys(prev, step).some(key => key !== 'status')) return 'قبول المخرجات بعد تسليمها للمراجع المحدد فقط';
      reviewDecisions.add(step.id);
    } else if (step.status === 'IN_REVIEW' && prev?.status !== 'IN_REVIEW') {
      if (!prev || !isStepOpen(prev) || prev.assigneeId !== actor.id || before?.status !== 'OPEN' ||
        prev.assigneeId !== step.assigneeId || prev.reviewerId !== step.reviewerId ||
        appended.filter(entry => entry.delivery === 'FINAL' && entry.stepId === step.id).length !== 1) return 'إرسال المخرجات للمراجعة للمكلّف بعد تسجيل التسليم النهائي';
    } else if (prev?.status === 'IN_REVIEW' && (step.status !== 'IN_REVIEW' || !same(step.note, prev.note)) &&
      !(step.status === 'SKIPPED' && step.optional === true)) return 'تنتظر المخرجات قرار المراجع';
    if (prev?.reviewerId && prev.status === 'DONE' && step.status === 'DONE' && !same(prev.note, step.note)) return 'أعد الخطوة للتعديل قبل تغيير مخرجاتها المقبولة';
    if (step.receiptConfirmedAt && step.receiptConfirmedAt !== prev?.receiptConfirmedAt &&
      (!prev?.receiptMinutes || prev.assigneeId !== actor.id || step.assigneeId !== actor.id || prev.receiptConfirmedAt || !isStepOpen(prev))) return 'تأكيد الاستلام للمكلّف بهذه المهمة';
    const recipientChanged = step.assigneeId !== prev?.assigneeId;
    const startingOrCompleting = step.status === 'IN_PROGRESS' || step.status === 'IN_REVIEW' || step.status === 'DONE';
    if (!reviewReturn && startingOrCompleting && (step.status !== prev?.status || recipientChanged)) {
      const blocker = stepStartError(before || after, {
        ...step,
        status: 'IN_PROGRESS',
        receiptConfirmedAt: recipientChanged ? undefined : step.receiptConfirmedAt,
      });
      if (blocker) return blocker;
    }
    if (step.status === 'SKIPPED' && prev?.status !== 'SKIPPED') {
      if (step.optional === false || (step.type === 'approve' && step.optional !== undefined)) return 'لا يمكن تجاوز مهمة إلزامية';
      if (step.optional && !step.skippedReason?.trim()) return 'اكتب سبب تجاوز المهمة';
      if (step.optional && !actor.canManage && !actor.canSkipOptionalStep) return 'تجاوز المهمة الاختيارية لصاحب الصلاحية';
    }
    if (step.assigneeId && step.assigneeId !== prev?.assigneeId && !ctx.users.has(step.assigneeId)) return 'المكلف غير موجود أو موقوف';
    if (step.waitingOnId && step.waitingOnId !== prev?.waitingOnId && !ctx.users.has(step.waitingOnId)) return 'الزميل المطلوب منه الحل غير موجود أو موقوف';
    if (step.stationId && step.stationId !== prev?.stationId && !ctx.stations.some((s) => s.id === step.stationId)) return 'محطة المهمة غير موجودة';
    // Work sessions are a record too: time is added, never rewritten.
    const oldTime = prev?.timeLog || [];
    const newTime = step.timeLog || [];
    if (newTime.length < oldTime.length || oldTime.some((entry, i) => !same(entry, newTime[i]))) return 'سجل الوقت للإضافة فقط';
  }

  // Earlier log entries are a record: nobody rewrites them.
  if (newLog.length < oldLog.length || oldLog.some((entry, i) => (entry.delivery || entry.partialReview) ? !same(entry, newLog[i]) :
    newLog[i]?.id !== entry.id || newLog[i]?.text !== entry.text)) return 'سجل التوثيق للإضافة فقط ولا يُعدَّل';
  for (const entry of appended) {
    if (entry.partialReview) {
      const { outputId } = entry.partialReview;
      const source = before?.log?.find(item => item.id === outputId);
      if (!source || !before || entry.stepId !== source.stepId || partialReviews.has(outputId) ||
        !canReviewPartial(before, source, actor, ctx.stations)) return 'مراجعة هذا التسليم غير متاحة بصلاحياتك الحالية';
      partialReviews.add(outputId);
    }
    if (entry.partial) {
      if (entry.partial.rootOutputId !== undefined || entry.partial.revision !== undefined) return 'يحدد النظام مرجع الإصدار ورقمه';
      const outputId = entry.partial.reviseOutputId;
      if (!outputId) continue;
      const source = before?.log?.find(item => item.id === outputId);
      if (!source || !before || entry.stepId !== source.stepId || revisedOutputs.has(outputId) || !canRevisePartial(before, source, actor)) {
        return 'لا يمكن إرسال إصدار جديد إلا للتسليم المعاد إلى مقدّمه الحالي';
      }
      revisedOutputs.add(outputId);
    }
  }
  const isOwner = !!before && before.ownerId === actor.id;
  for (const delivery of appended.filter(entry => entry.delivery)) {
    const step = before?.steps.find(item => item.id === delivery.stepId);
    const next = after.steps.find(item => item.id === delivery.stepId);
    if (!step || !next || step.assigneeId !== actor.id || before?.status !== 'OPEN' || !isStepOpen(step) ||
      step.status === 'IN_REVIEW' || (delivery.delivery === 'FINAL' && next.reviewerId && next.status !== 'IN_REVIEW')) return 'تسليم المخرجات للمكلّف بهذه المهمة';
    if (delivery.partial && delivery.deliveryLinks?.some(link => !before.links?.some(attached => same(attached, link)))) return 'اختر روابط مرتبطة بالتكليف بالفعل';
    const blocker = stepStartError(before, step);
    if (blocker) return blocker;
    if (delivery.mediaIds?.some(id => !after.mediaIds?.includes(id))) return 'أرفق مواد التسليم بالتكليف أولًا';
    if (delivery.deliveryLinks?.some(link => !after.links?.some(attached => same(attached, link)))) return 'أضف روابط التسليم إلى التكليف أولًا';
  }
  if (newLog.slice(oldLog.length).some((e) => e.decision) && !actor.canManage && !isOwner) return 'تسجيل القرار لصاحب التكليف أو مسؤولي التكليف';

  const scope = stationScope(ctx.stations, actor);
  const outOfScope = (userId: string) => {
    const station = ctx.users.get(userId)?.stationId;
    return station ? !scope.has(station) : actor.stationScopeIds != null && userId !== actor.id;
  };

  if (actor.canManage) {
    if (!before && after.status !== 'OPEN') return 'التكليف الجديد يبدأ جارياً';
    // A branch closes, cancels and reopens only the cards it governs.
    if (before && before.status !== after.status && !canGovernCard(before, actor, ctx.stations)) return GOVERN_DENIED;
    if (after.status === 'CANCELLED' && before?.status !== 'CANCELLED' && !after.cancellationReason?.trim()) return 'اكتب سبب الإلغاء';
    // Supervisors distribute work inside the stations they follow.
    for (const step of after.steps) {
      const prev = before?.steps.find((s) => s.id === step.id);
      if (step.reviewerId && step.reviewerId !== prev?.reviewerId && outOfScope(step.reviewerId)) return 'لا يمكنك اختيار مراجع من محطة غير مرتبطة بمحطتك';
      if (!step.assigneeId || step.assigneeId === prev?.assigneeId) continue;
      if (outOfScope(step.assigneeId)) return 'لا يمكنك تكليف زميل من محطة غير مرتبطة بمحطتك';
    }
    return null;
  }

  if (!actor.canWork && !reviewDecisions.size) return 'صلاحياتك لا تسمح بالعمل على التكليفات';
  if (!before) return 'إنشاء التكليفات وتوزيع مهامها لمسؤولي التكليف';
  if (before.status !== 'OPEN') return 'التكليف مغلق؛ يعيد فتحه مسؤول التكليف';
  if (CARD_LOCKED.some((key) => !same(before[key], after[key]))) return 'تعديل بيانات التكليف ومواعيده لمسؤولي التكليف';
  if (!same(before.scriptApproved ?? false, after.scriptApproved ?? false) && after.scriptApproved) return 'اعتماد النص لمسؤولي التكليف';
  if (before.steps.length !== after.steps.length || before.steps.some((s, i) => after.steps[i]?.id !== s.id)) return 'إضافة المهام وحذفها وترتيبها لمسؤولي التكليف';

  const mine = (step: CardStep) => step.assigneeId === actor.id;
  const returned: number[] = [];
  for (let i = 0; i < before.steps.length; i += 1) {
    const prev = before.steps[i];
    const next = after.steps[i];
    if (same(prev, next)) continue;
    if (reviewDecisions.has(prev.id)) continue;
    if (!actor.canWork) return 'صلاحياتك لا تسمح بالعمل على التكليفات';
    if (prev.reviewerId !== next.reviewerId) return 'اختيار المراجع لمسؤولي التكليف';
    if (actor.canSkipOptionalStep && prev.optional && isStepOpen(prev) && next.status === 'SKIPPED' &&
      changedKeys(prev, next).every(key => key === 'status' || key === 'skippedReason')) continue;
    if (STEP_LOCKED.some((key) => !same(prev[key], next[key]))) return 'تعديل تفاصيل المهمة لمسؤولي التكليف';
    // The assignee ticks the checklist; its items are the supervisor's.
    if (!same((prev.checklist || []).map((c) => c.text), (next.checklist || []).map((c) => c.text))) return 'بنود قائمة التحقق لمسؤولي التكليف';
    // Time is added as work sessions (the server sums them); a total typed by hand may only grow.
    const sessionAdded = (next.timeLog || []).length > (prev.timeLog || []).length;
    if (!sessionAdded && (next.spentMinutes ?? 0) < (prev.spentMinutes ?? 0)) return 'الوقت المسجّل يُضاف إلى ما سبق ولا يُنقص';
    if (!same(prev.assigneeId, next.assigneeId)) {
      const claiming = next.assigneeId === actor.id && canClaimStep(prev, actor);
      const releasing = mine(prev) && !next.assigneeId && prev.status !== 'DONE';
      // The card owner hands a step to another colleague without opening the full form.
      const reassigning = isOwner && prev.status !== 'DONE';
      if (!claiming && !releasing && !reassigning) return 'لا يمكنك تغيير المكلف بهذه المهمة';
      if (reassigning && !claiming && next.assigneeId && outOfScope(next.assigneeId)) return 'لا يمكنك تكليف زميل من محطة غير مرتبطة بمحطتك';
    } else if (!mine(prev)) {
      const sendingBack = prev.status === 'DONE' && (next.status === 'TODO' || next.status === 'IN_PROGRESS') && changedKeys(prev, next).every((k) => RETURN_KEYS.has(k));
      if (!sendingBack) return 'تحدّث المهمة من أُسندت إليه';
      returned.push(i);
    }
  }
  if (returned.length) {
    // Rework goes back with a reason, and only the owner or a reviewer further down the chain sends it.
    if (!(after.steps[Math.min(...returned)].returnedReason || '').trim()) return 'اكتب سبب الإعادة إلى الخطوة السابقة';
    const last = Math.max(...returned);
    const reviews = before.steps.some((s, i) => i > last && mine(s) && isStepOpen(s) && REVIEW_STEP_TYPES.includes(s.type));
    if (!isOwner && !reviews) return 'الإعادة إلى خطوة سابقة لصاحب التكليف أو لمن يراجع المادة (الجودة أو الاعتماد)';
  }
  const worksOnCard = isOwner || after.steps.some(mine);
  if ((!same(before.script, after.script) || !same(before.links, after.links) || !same(before.mediaIds, after.mediaIds) || !same(before.deliverables, after.deliverables)) && !worksOnCard) return 'يعدّل النص والروابط والمواد من له مهمة في التكليف';
  return null;
}

// ---------------------------------------------------------------------------
// Writes based on an older version (made offline, or while a colleague saved)
// ---------------------------------------------------------------------------

const MERGED_CARD_FIELDS = ['cancellationReason', 'title', 'kind', 'brief', 'priority', 'ownerId', 'dueAt', 'airAt', 'target', 'script', 'scriptApproved', 'links', 'mediaIds', 'deliverables', 'reminderOptions'] as const;

/** Takes the sender's change to one value unless the stored value changed differently meanwhile. */
function mergeValue<T>(base: T, mine: T, current: T): { ok: boolean; value: T } {
  if (same(base, mine)) return { ok: true, value: current };
  if (same(base, current) || same(current, mine)) return { ok: true, value: mine };
  return { ok: false, value: current };
}

/**
 * Three-way merge of a card: `base` is the version the browser started from, `mine` what it
 * sent, `current` what is stored now. A reporter who finishes a step without a connection keeps
 * that work even though an editor changed another part of the card meanwhile.
 *
 * Returns the stored card with the sender's changes applied, or null when both sides changed the
 * same thing (or the card's steps were rearranged, or it was closed): the sender then gets the
 * latest version and decides. The result still goes through cardChangeError like any other write.
 */
export function mergeCardChanges(base: ProductionCard, mine: ProductionCard, current: ProductionCard): ProductionCard | null {
  if (base.status !== current.status || base.status !== mine.status || current.deletedAt || mine.deletedAt) return null;
  const order = (card: ProductionCard) => (card.steps || []).map((s) => s.id).join('|');
  if (order(base) !== order(mine)) return null;

  const merged: any = { ...current };
  for (const key of MERGED_CARD_FIELDS) {
    const result = mergeValue(base[key], mine[key], current[key]);
    if (!result.ok) return null;
    merged[key] = result.value;
  }

  const baseSteps = new Map(base.steps.map((s) => [s.id, s]));
  const mineSteps = new Map(mine.steps.map((s) => [s.id, s]));
  const currentIds = new Set(current.steps.map((s) => s.id));
  // A step the sender worked on was removed meanwhile.
  if (mine.steps.some((s) => !currentIds.has(s.id) && !same(baseSteps.get(s.id), s))) return null;
  const steps: CardStep[] = [];
  for (const step of current.steps) {
    const from = baseSteps.get(step.id) as any;
    const sent = mineSteps.get(step.id) as any;
    if (!from || !sent || same(from, sent)) {
      steps.push(step);
      continue;
    }
    const returnToWaiting = (from.status === 'IN_PROGRESS' || from.status === 'BLOCKED') &&
      sent.status === 'TODO' && sent.assigneeId === from.assigneeId;
    if (returnToWaiting && (step.assigneeId !== from.assigneeId || step.status !== from.status)) return null;
    const next: any = { ...step };
    for (const key of new Set([...Object.keys(from), ...Object.keys(sent), ...Object.keys(step)])) {
      const result = mergeValue(from[key], sent[key], (step as any)[key]);
      if (!result.ok) return null;
      next[key] = result.value;
    }
    steps.push(next);
  }
  merged.steps = steps;

  const known = new Set((current.log || []).map((e) => e.id));
  merged.log = [...(current.log || []), ...(mine.log || []).filter((e) => e && !known.has(e.id))];
  return merged;
}

// ---------------------------------------------------------------------------
// Convenience for building cards
// ---------------------------------------------------------------------------

/** Typical chains offered when a card is created; steps are then edited freely. */
export const CARD_STEP_PRESETS: { id: string; name: string; types: string[] }[] = [
  { id: 'field', name: 'تقرير ميداني', types: ['gather', 'verify', 'edit', 'montage', 'quality', 'approve', 'publish'] },
  { id: 'desk', name: 'خبر أو موجز', types: ['edit', 'approve', 'publish'] },
  { id: 'show', name: 'نشرة أو حلقة', types: ['prep', 'edit', 'montage', 'graphics', 'quality', 'approve', 'publish'] },
];
