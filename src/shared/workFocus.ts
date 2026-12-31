export const WORK_FOCUS_RECORD_LABELS = {
  tasks: 'مهمة', productionCards: 'تكليف', workLogEntries: 'إنجاز', news: 'خبر',
  bulletinStories: 'قصة نشرة', bulletins: 'نشرة', programs: 'برنامج', episodes: 'حلقة',
} as const;

export type WorkFocusRecordKind = keyof typeof WORK_FOCUS_RECORD_LABELS;
export const WORK_FOCUS_RECORD_KINDS = Object.keys(WORK_FOCUS_RECORD_LABELS) as WorkFocusRecordKind[];
export const WORK_FOCUS_STATES = ['OPEN', 'CLOSED', 'ARCHIVED'] as const;

type WorkFocusScope = { stationIds: string[]; departmentIds: string[] };
export type WorkFocusCategory = Partial<WorkFocusScope> & {
  id: string; name: string; revision: number; archived?: boolean; canManage?: boolean;
};

export function focusWithinScope(item: WorkFocusScope, boundary: Partial<WorkFocusScope>) {
  return (['stationIds', 'departmentIds'] as const).every(key =>
    !boundary[key]?.length || (item[key].length > 0 && item[key].every(id => boundary[key]?.includes(id))));
}

export type WorkFocusDraft = {
  title: string;
  description?: string;
  expectedOutcome?: string;
  categoryId?: string | null;
  parentId?: string | null;
  stationIds: string[];
  departmentIds: string[];
  startsOn: string;
  endsOn: string;
  priority: 'NORMAL' | 'URGENT';
  state: (typeof WORK_FOCUS_STATES)[number];
};

export type WorkFocus = WorkFocusDraft & {
  followUpId?: string;
  closureReason?: string;
  closedById?: string;
  id: string;
  revision: number;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  canManage?: boolean;
  canUnlink?: boolean;
  category?: WorkFocusCategory;
};

export type WorkFocusLink = {
  kind: WorkFocusRecordKind;
  recordId: string;
  path?: string;
  title: string;
  status?: string;
  stationId?: string;
  departmentId?: string;
  dueAt?: string;
  date?: string;
  inherited?: boolean;
};

export const WORK_FOCUS_STAGE_LABELS = {
  active: 'قيد الإعداد والتنفيذ', review: 'بانتظار المراجعة', approved: 'معتمدة أو جاهزة',
  blocked: 'متوقفة أو معادة', complete: 'مكتملة في النظام', archived: 'أرشيف أو ملغاة', unknown: 'حالة أخرى',
} as const;
export type WorkFocusStage = keyof typeof WORK_FOCUS_STAGE_LABELS;
/** A view of the source state, not an inferred broadcast or delivery receipt. */
export function workFocusStage(link: Pick<WorkFocusLink, 'kind' | 'status'>): WorkFocusStage {
  const state = link.status?.toUpperCase() ?? '';
  if (['COMPLETED', 'DONE', 'CLOSED', 'PUBLISHED', 'BROADCASTED'].includes(state) ||
    link.kind === 'workLogEntries' && ['APPROVED', 'RECORDED'].includes(state)) return 'complete';
  if (['ARCHIVED', 'CANCELLED', 'CANCELED', 'UNPUBLISHED'].includes(state)) return 'archived';
  if (['BLOCKED', 'REJECTED', 'NEEDS_REVISION', 'HIATUS'].includes(state)) return 'blocked';
  if (['IN_REVIEW', 'UNDER_REVIEW', 'PENDING_REVIEW', 'PENDING_APPROVAL'].includes(state)) return 'review';
  if (['APPROVED', 'SCHEDULED', 'READY', 'READY_FOR_BROADCAST'].includes(state)) return 'approved';
  if (['DRAFT', 'TODO', 'IN_PROGRESS', 'PLANNING', 'IN_PREPARATION', 'PREPARING', 'RECORDING', 'RECORDED', 'EDITING', 'ACTIVE', 'OPEN', 'ON_AIR', 'PENDING'].includes(state)) return 'active';
  return 'unknown';
}

export type WorkFocusDetail = {
  canExportWorkLog?: boolean;
  focus: WorkFocus;
  links: WorkFocusLink[];
  totals: WorkFocusTotals;
  unresolvedOverdue?: number;
  topic?: { parent?: WorkFocus; children: (WorkFocus & { totals?: WorkFocusTotals })[]; totals: WorkFocusTotals };
};

type WorkFocusTotals = { linked: number; completed: number; overdue: number; approved: number };

export function workFocusLinkTotals(links: WorkFocusLink[], today: string, now = Date.now()): WorkFocusTotals {
  let completed = 0, approved = 0, overdue = 0;
  for (const link of links) {
    const status = link.status?.toUpperCase() || '';
    const done = ['COMPLETED', 'DONE', 'CLOSED', 'PUBLISHED', 'BROADCASTED'].includes(status) ||
      link.kind === 'workLogEntries' && (status === 'APPROVED' || status === 'RECORDED');
    if (done) completed++;
    if (status === 'APPROVED') approved++;
    if (!done && !['ARCHIVED', 'CANCELLED', 'CANCELED', 'REJECTED'].includes(status) && link.dueAt &&
      (link.dueAt.length === 10 ? link.dueAt < today : Date.parse(link.dueAt) < now)) overdue++;
  }
  return { linked: links.length, completed, approved, overdue };
}

export type WorkFocusList = {
  items: WorkFocus[];
  canManage: boolean;
  canManageCategories?: boolean;
  categories?: WorkFocusCategory[];
  stations: { id: string; name: string }[];
  departments: { id: string; name: string }[];
};

export type WorkFocusReportFilters = {
  days: number;
  station?: string;
  department?: string;
  category?: string;
  kind?: WorkFocusRecordKind;
  state?: WorkFocus['state'];
  query?: string;
};

export type WorkFocusUsageReport = {
  canExportWorkLog?: boolean;
  from: string;
  to: string;
  rows: ({
    id: string;
    title: string;
    parentTitle?: string;
    category?: string;
    state: WorkFocus['state'];
    startsOn: string;
    endsOn: string;
  } & WorkFocusTotals)[];
  totals: WorkFocusTotals & { focuses: number; used: number };
  byKind: WorkFocusUsageBucket[];
  byStation: WorkFocusUsageBucket[];
  byDepartment: WorkFocusUsageBucket[];
  stations: WorkFocusList['stations'];
  departments: WorkFocusList['departments'];
  categories: { id: string; name: string }[];
};

type WorkFocusUsageBucket = { id: string; count: number };

export type WorkFocusRecordLinks = { linked: WorkFocus[]; available: WorkFocus[]; canChange?: boolean };
