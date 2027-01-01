import { createHash } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { departmentHead, departmentOptionLabel, departmentsOf, departmentStationIds, findDepartmentId } from '../shared/departments';
import { newId } from '../shared/ids';
import { stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import { departmentWorkLogStarter, isWorkLogStarterFamily, isWorkLogTitleField, WORK_LOG_NO_REFERENCE, WORK_LOG_NO_REFERENCE_LABEL, WORK_LOG_REFERENCE_KINDS, WORK_LOG_OFFLINE_REFERENCE_LIMIT, type OfflineWorkLogReferences, type OfflineWorkLogReferenceRow, type WorkLogField, type WorkLogReferenceKind, type WorkLogTemplate } from '../shared/workLogTemplates';
import { readWorkLogWork } from './departmentWork';
import { DEFAULT_DEPARTMENTS, departmentMemberStation, type Department } from '../shared/departments';
import { normalizeWorkLogTags, WORK_LOG_LONG_TEXT_MAX, WORK_LOG_MAX_FIELDS, workLogDateError, workLogDurationValue, workLogEntriesError, workLogFieldVisible, workLogReferenceDepartment, type WorkLogFieldValue } from '../shared/workLogBatch';
import { workLogEntryTitle } from '../shared/workLogEntryTitle';
import { confirmedDeliveryKeys, filterWorkLogReportEntries, workLogReport, workLogReportTotals, type WorkLogReportEntry, type WorkLogReportTemplate, type WorkLogReviewStatus } from '../shared/workLogReport';
import { WORK_LOG_EXCEL_DEFAULT_COLUMNS, workLogExcelFields } from '../shared/workLogExcel';
import { makeWorkLogExport } from './workLogExport';
import type { CollectionName, EntityRow } from '../shared/collections';
import { completedTaskWorkLog, completedCardStepWorkLog, pendingCgWorkLog, reviewedStepDelivery, type CompletedWorkLogItem } from '../shared/workLogCompletedWork';
import { actorContext, buildAuthContext, currentBusinessActor, type AuthContext } from './auth';
import { canOpenScreen } from '../shared/screens';
import { findUserRole } from '../shared/rbac';
import { stationInAccountScope } from './accountStationScope';
import type { SystemSettings, User } from '../types';
import { stationGroupsOf, stationPlacementLabel, stationScope, stationsOf } from '../shared/stations';
import { matchesQuery } from '../shared/search';
import { compareWorkLogRows, workLogListMatches, workLogPage, WORK_LOG_ROW_KINDS, WORK_LOG_ROW_LABELS, WORK_LOG_ROW_STATUSES,
  WORK_LOG_SEARCH_LIMIT, WORK_LOG_SORT_OPTIONS, type WorkLogListFilters } from '../shared/workLogListFilters';
import type { PersonalWorkLogItem } from '../shared/personalWorkLog';
import type { NewsroomDatabase } from './db';
import { assignedWorkOnly, taskAssigneeId } from '../shared/assignedWork';
import { canRead } from './policy';
import { moduleAllowed, moduleAllowedForUser } from './moduleAccess';
import { canManageWorkLogScope, cgWorkDecision, CHILD_WORK_LOG_APPROVE, CHILD_WORK_LOG_EDIT, CHILD_WORK_LOG_RETURN, CHILD_WORK_LOG_VIEW, directChildWorkLogDepartment,
  managesWorkLogFamilies, workLogDepartments } from '../shared/workLogScope';
import { readFocusCategories } from './workFocusCategories';
import { focusScope } from './workFocusScope';
import { makeWorkFocusLookup, readWorkFocusCatalog, workLogFocusIds } from './workLogFocus';
import { WORK_LOG_FOCUS_PERIODS, workLogCreationMatches, workLogFocusDates, workLogFocusMatches, workLogReferenceHasPeriod } from '../shared/workLogFocus';
import type { WorkFocus } from '../shared/workFocus';
import { workLogCompletionKey } from './workLogCompletions';
import { notifyWorkLogDecision, notifyWorkLogPending, notifyWorkLogReviewers } from './workLogNotices';
import { dailyAchievementFacts, type DailyAchievementRow } from '../shared/dailyAchievementSummary';
import { registerDailyAchievementAudit } from './dailyAchievementAudit';
import { recordAuditEntry } from './businessAudit';
import { DUPLICATE_TRASH_DAYS,duplicateTrashCursor,readDuplicateTrashCursor,verifyDuplicateDeletion,verifyOrdinaryDeletion,exactRestorableProof,duplicateRestoreConflict } from './workLogDuplicateTrash';
import { monitoredWorkTeam, workLogMonitoring, type WorkLogMonitoring } from './workLogMonitoring';
import { writeNotification } from './notifications';

const sourceCollections = {
  task: 'tasks', news: 'news', episode: 'episodes', bulletin: 'bulletins', bulletinStory: 'bulletinStories',
  media: 'media', productionCard: 'productionCards', departmentRequest: 'requests', program: 'programs', guest: 'guests', employee: 'users', resource: 'resources',
} as const satisfies Record<Exclude<WorkLogReferenceKind, 'department' | 'station' | 'workFocus'>, CollectionName>;
const workLogReferenceRoutes: Partial<Record<WorkLogReferenceKind, string>> = {
  task: 'tasks', news: 'news', episode: 'episodes', bulletin: 'bulletins',
  media: 'media', productionCard: 'cards', departmentRequest: 'requests', program: 'programs', workFocus: 'work-focus',
};

function workLogReferencePath(kind: WorkLogReferenceKind, id: string, bulletinId?: string) {
  if (kind === 'bulletinStory' && bulletinId)
    return '/bulletins/' + encodeURIComponent(bulletinId) + '?story=' + encodeURIComponent(id);
  const route = workLogReferenceRoutes[kind];
  return route ? '/' + route + '/' + encodeURIComponent(id) : undefined;
}

const sourceKind = z.enum(['task', 'news', 'episode', 'bulletin', 'media', 'productionCard', 'departmentRequest']);
const referenceKind = z.enum(WORK_LOG_REFERENCE_KINDS);
const id = z.string().min(1).max(160);
const field = z.object({
  id, label: z.string().trim().min(1).max(120),
  kind: z.enum(['text', 'longText', 'number', 'date', 'choice', 'multiChoice', 'checkbox', 'attachment', 'tags', 'reference', 'referenceList', 'time', 'dateTime', 'duration']),
  required: z.boolean().optional(),
  options: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
  referenceKind: referenceKind.optional(), allowNoReference: z.boolean().optional(), referenceScope: z.enum(['sameStation', 'visibleStations']).optional(),
  referenceDepartmentIds: z.array(id).min(1).max(100).optional(),
  referenceEmployeeIds: z.array(id).min(1).max(100).optional(),
  referenceDepartmentField: id.optional(), section: z.string().trim().min(1).max(80).optional(),
  visibleWhen: z.object({ fieldId: id, values: z.array(z.string().min(1).max(120)).min(1).max(30) }).optional(),
  managerOnly: z.boolean().optional(), min: z.number().optional(), whole: z.boolean().optional(),
  durationFrom: id.optional(), durationTo: id.optional(),
}).refine(value => (!value.allowNoReference || value.kind === 'reference') &&
  (!value.referenceScope || (value.kind === 'reference' || value.kind === 'referenceList') && (value.referenceKind === 'department' || value.referenceKind === 'employee' || value.referenceKind === 'workFocus')) &&
  (!(value.referenceDepartmentIds || value.referenceEmployeeIds) || !!value.referenceScope) &&
  (value.referenceKind !== 'workFocus' || (!value.managerOnly && ['reference', 'referenceList'].includes(value.kind))) &&
  (!(value.referenceDepartmentField || value.referenceEmployeeIds) || !!value.referenceScope && value.referenceKind === 'employee') && (!['reference', 'referenceList'].includes(value.kind) || !!value.referenceKind) &&
  (value.kind !== 'duration' || (!!value.durationFrom && !!value.durationTo && value.durationFrom !== value.durationTo)) &&
  (!['choice', 'multiChoice'].includes(value.kind) ||
    (!!value.options?.length && new Set(value.options).size === value.options.length)));
const fieldPresets = z.array(field).max(30).refine(fields => new Set(fields.map(item => item.id)).size === fields.length);
const template = z.object({
  id, title: z.string().trim().min(1).max(120), reviewRequired: z.boolean(),
  profile: z.literal('photography').optional(),
  titleFieldId: id.optional(),
  fields: z.array(field).min(1).max(WORK_LOG_MAX_FIELDS),
}).refine(value => {
  const fields = new Map(value.fields.map(item => [item.id, item]));
  if (value.titleFieldId && !isWorkLogTitleField(fields.get(value.titleFieldId))) return false;
  return fields.size === value.fields.length && value.fields.every(item => {
    if (item.referenceDepartmentField) {
      const controller = fields.get(item.referenceDepartmentField);
      if (controller?.kind !== 'reference' || controller.referenceKind !== 'department' || (controller.managerOnly && !item.managerOnly)) return false;
    }
    if (item.kind === 'duration') {
      const from = fields.get(item.durationFrom!);
      const to = fields.get(item.durationTo!);
      if (from?.kind !== 'time' || to?.kind !== 'time' || !!from.managerOnly !== !!item.managerOnly ||
        !!to.managerOnly !== !!item.managerOnly) return false;
    }
    if (!item.visibleWhen) return true;
    const control = fields.get(item.visibleWhen.fieldId);
    const options = control?.kind === 'checkbox' ? ['true'] : control && ['choice', 'multiChoice'].includes(control.kind) ? control.options ?? [] : [];
    return !!control && !control.visibleWhen && (!control.managerOnly || !!item.managerOnly) &&
      item.visibleWhen.values.every(option => options.includes(option));
  });
});
const configuration = z.object({
  departmentId: id, graceDays: z.number().int().min(0).max(90), requireApproval: z.boolean().optional(),
  templates: z.array(template).min(1).max(30),
  fieldPresets: fieldPresets.optional(),
}).refine(value => new Set(value.templates.map(item => item.id)).size === value.templates.length);
const fieldValues = z.record(z.string().max(160),
  z.union([z.string().max(WORK_LOG_LONG_TEXT_MAX), z.number(), z.boolean(), z.array(z.string().max(128)).max(30)]));
const batch = z.object({
  employeeId: id.optional(),
  offline: z.object({ id: z.uuid(), userId: id, departmentId: id, dbId: z.string().min(1).max(160) }).optional(),
  workDate: z.string().length(10),
  entries: z.array(z.object({
    templateId: id,
    values: fieldValues,
    source: z.object({ kind: sourceKind, id }).optional(),
  })).min(1).max(50),
});
const clock = z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/);
const datesAndSearch = {
  from: z.iso.date().optional(), to: z.iso.date().optional(),
  timeFrom: clock.optional(), timeTo: clock.optional(), q: z.string().trim().max(WORK_LOG_SEARCH_LIMIT).optional(),
};
const appliesInOrder = ({ from, to, timeFrom, timeTo }: WorkLogListFilters) =>
  !(from && to && from > to) && !(timeFrom && timeTo && timeFrom > timeTo);
const groupFilters = { departmentId: id.optional(), stationId: id.optional(), employeeId: id.optional(), templateId: id.optional() };
const paging = {
  page: z.string().regex(/^[1-9][0-9]{0,7}$/).transform(Number).optional(),
  pageSize: z.enum(['25', '50']).transform(value => value === '50' ? 50 as const : 25 as const).optional(),
};
const listSort = z.enum(WORK_LOG_SORT_OPTIONS).optional();
const query = z.object({ ...datesAndSearch, ...groupFilters, fieldId: id.optional(),
  includeRows: z.enum(['0', '1']).optional(), metadataOnly: z.literal('1').optional(), offlineReferences: z.literal('1').optional(),
}).refine(filters => appliesInOrder(filters) && (!filters.fieldId || Boolean(filters.departmentId && filters.templateId)));
const excelRequest = z.object({
  filters: query,
  columns: z.array(z.enum(WORK_LOG_EXCEL_DEFAULT_COLUMNS)).max(WORK_LOG_EXCEL_DEFAULT_COLUMNS.length).optional(),
  fields: z.array(id).max(WORK_LOG_MAX_FIELDS).optional(),
  fieldKeys: z.array(z.string().min(1).max(8192)).max(16384).optional(),
});
const rowQuery = z.object({ ...datesAndSearch, ...groupFilters, ...paging, sort: listSort,
  view: z.enum(['personal', 'reports']).default('personal'), kind: z.enum(WORK_LOG_ROW_KINDS).optional(),
  status: z.enum(WORK_LOG_ROW_STATUSES).optional(), photography: z.literal('1').optional(),
  review: z.literal('1').optional(), entryId: id.optional(),
}).refine(appliesInOrder);
const personalQuery = z.object({ ...datesAndSearch, ...paging, source: z.enum(['manual', 'assignments', 'cg']).optional(),
  totalsOnly: z.literal('1').optional(),
  status: z.enum(['recorded', 'pending', 'approved', 'returned']).optional(), sort: listSort }).refine(appliesInOrder);

type StoredReferenceFields = {
  employeeId: string;
  recordedById?: string;
  departmentId?: string;
  stationId?: string;
  templateSnapshot: WorkLogTemplate;
  values?: Record<string, WorkLogFieldValue>;
  workFocusIds?: string[];
  referenceLabels?: Record<string, string>;
  referenceListLabels?: Record<string, Record<string, string>>;
};

function workLogFormField(field: WorkLogField): WorkLogField {
  const { referenceDepartmentIds, referenceEmployeeIds, ...formField } = field;
  return formField;
}

function workLogFormTemplate(template: WorkLogTemplate): WorkLogTemplate {
  return { ...template, fields: template.fields.map(workLogFormField) };
}

function referenceTitle(record: { title?: string; fullName?: string; name?: string; subject?: string; fileName?: string; slug?: string }, recordId: string) {
  const label = [record.title, record.fullName, record.name, record.subject, record.fileName, record.slug]
    .find(value => typeof value === 'string' && value.trim());
  return label?.trim().slice(0, 240) || recordId;
}

function workLogListReferenceLabels(entry: Pick<StoredReferenceFields, 'referenceListLabels'>) {
  return Object.values(entry.referenceListLabels ?? {}).flatMap(labels => Object.values(labels));
}

function photographyPrefill(record: { priority?: string; description?: string; brief?: string; createdByName?: string; ownerName?: string },
  title: string) {
  const priorities: Record<string, string> = {
    CRITICAL: 'عاجلة', URGENT: 'عاجلة', HIGH: 'عالية', MEDIUM: 'متوسطة', NORMAL: 'عادية', LOW: 'عادية',
  };
  const priority = record.priority && Object.hasOwn(priorities, record.priority) ? priorities[record.priority] : undefined;
  const description = record.description || record.brief;
  const requester = record.createdByName || record.ownerName;
  return { title, priority, description: typeof description === 'string' ? description.slice(0, WORK_LOG_LONG_TEXT_MAX) : undefined,
    requester: typeof requester === 'string' ? requester.slice(0, 120) : undefined };
}

const familyPrefix = '@family:';
const familyOf = (department: Department) => department.workLogType ??
  (department.id !== 'photography' && isWorkLogStarterFamily(department.id) ? department.id : 'general');
const readWorkLogConfig = (db: NewsroomDatabase, departmentId: string) =>
  configuration.safeParse(db.getRow('workLogConfigs', departmentId)?.d).data;
export function workLogDepartmentConfig(db: NewsroomDatabase, department: Department): z.infer<typeof configuration> {
  return {
    ...(readWorkLogConfig(db, department.id) ?? readWorkLogConfig(db, familyPrefix + familyOf(department)) ??
      { graceDays: 2, templates: [departmentWorkLogStarter({ ...department, workLogType: familyOf(department) })] }),
    departmentId: department.id,
  };
}
export const activeWorkLogDepartment = (employee: User, list: readonly Department[]) =>
  list.find(department => !department.archived && department.id === findDepartmentId(employee, list));

export function entryStation(entry: { departmentId?: string; stationId?: string }, list: readonly Department[]) {
  const department = list.find(item => item.id === entry.departmentId);
  return department ? departmentMemberStation(entry.stationId, department, list) : entry.stationId;
}
export const completionDate = (entry: CompletedWorkLogItem & { workDate?: string }, timeZone: string) =>
  entry.workDate || stationWall(Date.parse(entry.completedAt), timeZone).date;

type CompletionAccess = (item: Pick<CompletedWorkLogItem, 'employeeId' | 'departmentId' | 'stationId'>) => boolean;
export type CompletionSnapshot = Record<'productionCards' | 'tasks' | 'workLogCompletions' | 'workLogEntries', EntityRow[]>;

/** The work log and management reports must count the same authorized deliveries and photography records. */
export function reportCompletions(db: NewsroomDatabase, auth: AuthContext, allows: CompletionAccess,
  showsPhoto: (id: string) => boolean = () => true, source?: CompletionSnapshot) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const cards = (source?.productionCards ?? db.listCollection('productionCards'));
  const cardsById = new Map(cards.map(row => [row.id, row.d]));
  const tasksById = source && new Map(source.tasks.map(row=>[row.id,row.d]));
  const lookup = (collection: CollectionName, id: string) => {
    if (collection==='settings'&&id==='singleton') return settings;
    if (collection==='productionCards'&&cardsById.has(id)) return cardsById.get(id);
    if (collection==='tasks'&&tasksById?.has(id)) return tasksById.get(id);
    return db.getRow(collection,id)?.d;
  };
  const list = departmentsOf(settings);
  const durable = (source?.workLogCompletions ?? db.listCollection('workLogCompletions')).map(row => {
    const item = row.d as CompletedWorkLogItem;
    if (item.source.kind !== 'productionCard' || !item.stepId || item.reviewStatus === 'approved') return item;
    const card = cardsById.get(item.source.id);
    const delivery = reviewedStepDelivery(card?.log, item.stepId, item.completedAt);
    if (!delivery?.byId) return item;
    const employee = lookup('users', delivery.byId);
    const step = card?.steps?.find((value: { id: string; doneAt?: string }) =>
      value.id === item.stepId && value.doneAt === item.completedAt);
    return {
      ...item, employeeId: delivery.byId, reviewStatus: 'approved' as const,
      departmentId: step?.departmentId || (employee && findDepartmentId(employee, list)) || item.departmentId,
      stationId: delivery.stationId || step?.stationId || item.stationId,
    };
  });
  const archived = new Set(durable.map(item => item.id));
  const timeZone = stationTimeZone(settings?.defaultTimezone) || 'UTC';
  const current = [
    ...(source?.tasks ?? db.listCollection('tasks')).flatMap(row => completedTaskWorkLog(row.d) ?? []),
    ...cards.flatMap(row =>
      (row.d.steps ?? []).flatMap((step: Parameters<typeof completedCardStepWorkLog>[1]) => completedCardStepWorkLog(row.d, step) ?? [])),
  ].filter(entry => !archived.has(workLogCompletionKey(entry)));
  const authorized = [...durable, ...current].filter(allows).filter(entry => {
    const kind = sourceKind.safeParse(entry.source.kind);
    // Bridge completion history survives removal of its task. Only durable, server-written rows qualify.
    if (!kind.success) return archived.has(entry.id) && ['cgBulletin', 'cgDaily'].includes(entry.source.kind);
    const collection = sourceCollections[kind.data];
    const record = lookup(collection, entry.source.id);
    return record ? canRead(auth, collection, record, lookup) : archived.has(entry.id);
  });
  const taskIds = new Set(authorized.flatMap(item => item.source.kind === 'task' ? [item.source.id] : []));
  if (!taskIds.size) return authorized;
  const linked = (source?.workLogEntries ?? db.listCollection('workLogEntries')).map(({ d }) => d).filter(entry =>
    entry.source?.kind === 'task' && taskIds.has(entry.source.id) &&
    (entry.status === 'approved' || entry.status === 'recorded') && allows(entry));
  const isPhoto = (entry: typeof linked[number]) => entry.templateSnapshot?.profile === 'photography' &&
    ['مكتمل', 'مكتمل جزئيًا'].includes(entry.values?.shootingStatus);
  if (!linked.some(isPhoto)) return authorized;
  const manual = linked.map(entry => ({ ...entry, countStationId: entryStation(entry, list) }));
  const candidateEntries = new Map(authorized.filter(item => item.source.kind === 'task').map(item => [item, {
    ...item, departmentId: item.departmentId ?? '', workDate: completionDate(item, timeZone), templateId: 'task',
    countStationId: entryStation(item, list), status: item.reviewStatus ?? 'recorded' as const,
    delivery: { completedAt: item.completedAt, stepId: item.stepId },
  }] as const));
  const keys = confirmedDeliveryKeys([...manual, ...candidateEntries.values()]);
  const represented = new Set(manual.flatMap(entry => {
    const key = isPhoto(entry) && showsPhoto(entry.id) ? keys.get(entry) : undefined;
    return key ? [key] : [];
  }));
  return authorized.filter(item => {
    const candidate = candidateEntries.get(item);
    const key = candidate && keys.get(candidate);
    return !key || !represented.has(key);
  });
}

export function workLogRouter(db: NewsroomDatabase, changed: () => void = () => {}): Router {
  const router = Router();
  const lookup = (collection: CollectionName, recordId: string) => db.getRow(collection, recordId)?.d;
  const config = (departmentId: string) => readWorkLogConfig(db, departmentId);
  const configFor = (department: Department) => workLogDepartmentConfig(db, department);
  const activeDepartment = activeWorkLogDepartment;
  const formConfig = (department: Department) => {
    const config = configFor(department);
    return { ...config, templates: config.templates.map(workLogFormTemplate),
      fieldPresets: config.fieldPresets?.map(workLogFormField) };
  };
  const settingsForWork = () => lookup('settings', 'singleton');
  const departments = () => departmentsOf(settingsForWork());
  const canManage = (auth: Parameters<typeof canManageWorkLogScope>[0],
    scope: Parameters<typeof canManageWorkLogScope>[1], list: readonly Department[]) =>
    canManageWorkLogScope(auth, scope, list, settingsForWork());
  function recipient(auth: AuthContext, employee: User | undefined, list: readonly Department[],
    settings: ReturnType<typeof settingsForWork>) {
    if (!employee || employee.id === auth.user.id || employee.isActive === false || employee.deletedAt) return null;
    const department = activeDepartment(employee, list);
    if (!department) return null;
    const stationId = departmentMemberStation(employee.stationId, department, list);
    if (!canManageWorkLogScope(auth, { departmentId: department.id, stationId }, list, settings) ||
      !moduleAllowed(auth, 'tasks', stationId) || !moduleAllowedForUser(db, 'tasks', employee.id, stationId)) return null;
    return { employee, department, stationId };
  }
  function recipientSummary(match: NonNullable<ReturnType<typeof recipient>>, stationName?: string) {
    return { id: match.employee.id, name: match.employee.fullName, departmentName: match.department.name, stationName };
  }
  const mayLink = (auth: AuthContext, employeeAuth: AuthContext, collection: CollectionName, record: { deletedAt?: string } | undefined) =>
    !!record && !record.deletedAt && canRead(auth, collection, record, lookup) &&
    (employeeAuth === auth || canRead(employeeAuth, collection, record, lookup));

  function departmentRefVisible(auth: AuthContext, department: Department, list: readonly Department[], stationId = auth.user.stationId) {
    if (department.archived) return false;
    const permitted = departmentStationIds(department, list);
    if (permitted?.length && (!stationId || !permitted.includes(stationId))) return false;
    return moduleAllowed(auth, 'tasks', stationId) && (findDepartmentId(auth.user, list) === department.id ||
      canManage(auth, { departmentId: department.id, stationId }, list));
  }

  type ReferenceRecord = {
    id?: string; stationId?: string; departmentId?: string; kind?: string;
    deletedAt?: string; isActive?: boolean; archived?: boolean; title?: string; fullName?: string; name?: string;
    subject?: string; fileName?: string; priority?: string; description?: string; brief?: string;
    createdByName?: string; ownerName?: string; slug?: string;
  };

  const lookupReference = (kind: Exclude<WorkLogReferenceKind, 'workFocus'>, recordId: string, list: readonly Department[]) =>
    kind === 'department' ? list.find(department => department.id === recordId) :
      kind === 'station' ? stationsOf(settingsForWork()).find(station => station.id === recordId) : lookup(sourceCollections[kind], recordId);

  function focusChoices(auth: AuthContext, employeeAuth: AuthContext, field: WorkLogField | undefined,
    settings: SystemSettings, entryStation = employeeAuth.user.stationId) {
    const actor = focusScope(auth, settings);
    const employee = auth === employeeAuth ? actor : focusScope(employeeAuth, settings);
    const allowedStations = referenceStations(auth, employeeAuth)
      .filter(station => field?.referenceScope === 'visibleStations' || station.id === entryStation);
    const stationIds = new Set(allowedStations.map(station => station.id));
    const maySelect = (focus: WorkFocus) => actor.visible(focus) && employee.visible(focus) &&
      (!focus.stationIds.length || focus.stationIds.some(id => stationIds.has(id))) &&
      (!field?.referenceDepartmentIds?.length || !focus.departmentIds.length ||
        focus.departmentIds.some(id => field.referenceDepartmentIds!.includes(id)));
    const stationNames = new Map(employee.stations.map(station => [station.id, station.name]));
    const departmentNames = new Map(employee.choices.map(department => [department.id, department.name]));
    const trail = (focus: WorkFocus) => [
      focus.stationIds.length ? focus.stationIds.map(id => stationNames.get(id)).filter(Boolean).join('، ') : 'كل المحطات',
      focus.departmentIds.length ? focus.departmentIds.map(id => departmentNames.get(id)).filter(Boolean).join('، ') : 'كل الأقسام',
      focus.startsOn + ' إلى ' + focus.endsOn,
    ].filter(Boolean).join(' · ');
    return { maySelect, trail, today: actor.today, allowedStations, employeeDepartments: employee.choices };
  }

  function mayReference(auth: AuthContext, employeeAuth: AuthContext, kind: Exclude<WorkLogReferenceKind, 'workFocus'>,
    record: ReferenceRecord | undefined, list: readonly Department[], profile?: WorkLogTemplate['profile']) {
    if (!record || record.deletedAt) return false;
    if (kind === 'department') {
      const department = list.find(item => item.id === record.id);
      return !!department && departmentRefVisible(auth, department, list, employeeAuth.user.stationId) &&
        (employeeAuth === auth || departmentRefVisible(employeeAuth, department, list));
    }
    if (kind === 'station') return referenceStations(auth, employeeAuth).some(station => station.id === record.id);
    if (kind === 'employee') {
      const department = activeDepartment(employeeAuth.user, list);
      return !!department && record.id !== employeeAuth.user.id && record.isActive !== false &&
        record.stationId === employeeAuth.user.stationId && findDepartmentId(record, list) === department.id &&
        departmentRefVisible(auth, department, list, record.stationId);
    }
    if (kind === 'resource' && (record.isActive === false ||
      (record.stationId && record.stationId !== employeeAuth.user.stationId) ||
      (profile === 'photography' && !['CAMERA', 'LIVE_UNIT', 'OTHER'].includes(record.kind ?? '')))) return false;
    return mayLink(auth, employeeAuth, sourceCollections[kind], record);
  }

  function referenceStations(auth: AuthContext, employeeAuth: AuthContext) {
    const settings = settingsForWork();
    const stations = stationsOf(settings);
    const groups = stationGroupsOf(settings);
    const canUse = (subject: AuthContext) => {
      const stationIds = stationScope(stations, subject.user, groups);
      const assignedOnly = assignedWorkOnly(subject.can);
      const all = subject.user.role === 'ADMIN' || subject.user.role === 'SUPER_ADMIN';
      return new Set(stations
        .filter(station => (assignedOnly ? station.id === subject.user.stationId : all || stationIds.has(station.id)) &&
          moduleAllowed(subject, 'tasks', station.id))
        .map(station => station.id));
    };
    const actorStations = canUse(auth);
    const beneficiaryStations = employeeAuth === auth ? actorStations : canUse(employeeAuth);
    return stations.filter(station => actorStations.has(station.id) && beneficiaryStations.has(station.id));
  }

  function workLogFieldStations(auth: AuthContext, employeeAuth: AuthContext, field: WorkLogField, stationId = employeeAuth.user.stationId) {
    const stations = referenceStations(auth, employeeAuth);
    return field.referenceScope === 'sameStation' ? stations.filter(station => station.id === stationId) : stations;
  }

  function scopedDepartmentVisible(auth: AuthContext, department: Department, list: readonly Department[], stations: ReadonlySet<string>, field: WorkLogField) {
    if (department.archived || field.referenceDepartmentIds && !field.referenceDepartmentIds.includes(department.id) ||
      (field.referenceScope !== 'sameStation' && assignedWorkOnly(auth.can) && findDepartmentId(auth.user, list) !== department.id)) return false;
    const assigned = departmentStationIds(department, list);
    return assigned ? assigned.some(station => stations.has(station)) : stations.size > 0;
  }

  function scopedReferenceVisible(auth: AuthContext, employeeId: string, kind: WorkLogReferenceKind, record: ReferenceRecord | undefined,
    list: readonly Department[], stations: ReadonlySet<string>, field: WorkLogField, departmentId?: string) {
    if (!record || record.deletedAt) return false;
    if (kind === 'department') {
      const department = list.find(item => item.id === record.id);
      return !!department && scopedDepartmentVisible(auth, department, list, stations, field);
    }
    // A department's template may explicitly share picker labels at the employee's station.
    // It does not grant access to user records or change what the account can assign or manage.
    if (kind !== 'employee' || !record.id || record.id === employeeId || record.isActive === false || !record.stationId ||
      !stations.has(record.stationId) || (field.referenceEmployeeIds && !field.referenceEmployeeIds.includes(record.id)) ||
      (field.referenceScope !== 'sameStation' && !canRead(auth, 'users', record, lookup))) return false;
    const department = list.find(item => item.id === findDepartmentId(record, list));
    return !!department && (!departmentId || department.id === departmentId) &&
      scopedDepartmentVisible(auth, department, list, new Set([record.stationId]), field);
  }

  function offlineReferenceChoices(auth: AuthContext, config: ReturnType<typeof configFor>, departments: readonly Department[]): OfflineWorkLogReferences {
    const result: OfflineWorkLogReferences = { fields: Object.create(null), lists: [] };
    const staff = db.listCollection('users').map(row => row.d as User);
    const stations = referenceStations(auth, auth);
    const stationNames = new Map(stations.map(station => [station.id, station.name]));
    const allowedStations = new Set(stationNames.keys());
    const sameStation = new Set(stations.filter(station => station.id === auth.user.stationId).map(station => station.id));
    const departmentNames = new Map(departments.map(department => [department.id, department.name]));
    const choices = new Map<string, number>();
    let focusCategories: ReturnType<typeof readFocusCategories> | undefined;
    for (const template of config.templates) {
      const fields: Record<string, number> = Object.create(null);
      for (const field of template.fields) {
        const kind = field.referenceKind;
        if (field.managerOnly || !['reference', 'referenceList'].includes(field.kind) || (kind !== 'employee' && kind !== 'department' && kind !== 'station' && kind !== 'workFocus')) continue;
        const key = JSON.stringify([kind, field.referenceScope, field.referenceDepartmentIds, field.referenceEmployeeIds]);
        let listIndex = choices.get(key);
        if (listIndex === undefined) {
          const scope = field.referenceScope === 'sameStation' ? sameStation : allowedStations;
          const records: readonly (Department | User)[] = kind === 'employee' ? staff : departments;
          const focusScope = kind === 'workFocus' ? focusChoices(auth, auth, field, settingsForWork()) : undefined;
          if (focusScope) focusCategories ??= readFocusCategories(db);
          const rows = focusScope ? readWorkFocusCatalog(db)
            .filter(focus => focus.state === 'OPEN' && focusScope.maySelect(focus))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .slice(0, WORK_LOG_OFFLINE_REFERENCE_LIMIT)
            .map(focus => {
              const category = focusCategories?.find(item => item.id === focus.categoryId);
              return { id: focus.id, label: focus.title, trail: [category?.name, focusScope.trail(focus)].filter(Boolean).join(' · '),
                focusDates: workLogFocusDates(focus, zone()), ...(category && { focusCategory: { id: category.id, name: category.name } }) };
            })
            : (kind === 'station' ? stations.map(({ id, name }) => ({ id, label: name })) : records.flatMap((record): OfflineWorkLogReferenceRow[] => {
            const allowed = field.referenceScope ? scopedReferenceVisible(auth, auth.user.id, kind, record, departments, scope, field)
              : kind !== 'workFocus' && mayReference(auth, auth, kind, record, departments);
            if (!allowed) return [];
            if ('fullName' in record) {
              const departmentId = findDepartmentId(record, departments);
              return [{ id: record.id, label: referenceTitle(record, record.id), departmentId,
                trail: [departmentNames.get(departmentId ?? ''), stationNames.get(record.stationId ?? '')].filter(Boolean).join(' · ') }];
            }
            const trail = departmentStationIds(record, departments)?.map(id => stationNames.get(id)).filter(Boolean).join('، ');
            return [{ id: record.id, label: record.name, trail }];
          })).sort((a, b) => a.label.localeCompare(b.label, 'ar')).slice(0, WORK_LOG_OFFLINE_REFERENCE_LIMIT);
          listIndex = result.lists.push(rows) - 1;
          choices.set(key, listIndex);
        }
        fields[field.id] = listIndex;
      }
      if (Object.keys(fields).length) result.fields[template.id] = fields;
    }
    return result;
  }

  function prepareFields(auth: AuthContext, employeeAuth: AuthContext, templateSnapshot: WorkLogTemplate,
    raw: Record<string, WorkLogFieldValue>, list: readonly Department[], mode: 'submit' | 'review', workDate: string, previous?: StoredReferenceFields,
    catalog?: readonly WorkFocus[]) {
    const findFocus = makeWorkFocusLookup(db, catalog);
    const values: Record<string, WorkLogFieldValue> = Object.create(null);
    const referenceLabels: Record<string, string> = Object.create(null);
    const referenceListLabels: Record<string, Record<string, string>> = Object.create(null);
    const stationIdsByScope = new Map<WorkLogField["referenceScope"], Set<string>>();
    for (const field of templateSnapshot.fields ?? []) {
      if (!!field.managerOnly !== (mode === 'review') || !workLogFieldVisible(field, raw)) continue;
      if (field.kind === 'duration') {
        const clockFields = templateSnapshot.fields.filter(item => item.id === field.durationFrom || item.id === field.durationTo);
        const duration = clockFields.every(item => workLogFieldVisible(item, raw)) ? workLogDurationValue(field, raw) : undefined;
        if (duration !== undefined) values[field.id] = duration;
        continue;
      }
      if (!Object.hasOwn(raw, field.id)) continue;
      const value = raw[field.id];
      if (field.kind === 'reference' && field.allowNoReference && value === WORK_LOG_NO_REFERENCE) {
        values[field.id] = value;
        referenceLabels[field.id] = WORK_LOG_NO_REFERENCE_LABEL;
        continue;
      }
      if (field.kind === 'attachment' || field.kind === 'reference' || field.kind === 'referenceList') {
        const selectedDepartment = workLogReferenceDepartment(templateSnapshot, field, raw);
        if (previous?.values && Object.hasOwn(previous.values, field.id) &&
          workLogReferenceDepartment(templateSnapshot, field, previous.values) === selectedDepartment &&
          JSON.stringify(previous.values[field.id]) === JSON.stringify(value)) {
          values[field.id] = value;
          const label = previous.referenceLabels?.[field.id];
          const labels = previous.referenceListLabels?.[field.id];
          if (label) referenceLabels[field.id] = label;
          if (labels) referenceListLabels[field.id] = { ...labels };
          continue;
        }
        const kind = field.kind === 'attachment' ? 'media' : field.referenceKind;
        if (!kind) continue;
        const recordIds = Array.isArray(value) ? value : typeof value === 'string' && value.trim() ? [value] : [];
        if (!recordIds.length) continue;
        const labels: Record<string, string> = Object.create(null);
        const focusScope = kind === 'workFocus' ? focusChoices(auth, employeeAuth, field, settingsForWork()) : undefined;
        for (const recordId of recordIds) {
          if (kind === 'workFocus') {
            const focus = findFocus(recordId);
            if (!focus || focus.state !== 'OPEN' || workDate < focus.startsOn || workDate > focus.endsOn ||
              !focusScope?.maySelect(focus)) {
              return { error: 'المحدد المختار غير متاح أو غير سارٍ في تاريخ الإنجاز.' };
            }
            labels[recordId] = focus.title;
            continue;
          }
          const record = lookupReference(kind, recordId, list);
          let stations = stationIdsByScope.get(field.referenceScope);
          if (field.referenceScope && !stations) {
            stations = new Set(workLogFieldStations(auth, employeeAuth, field).map(station => station.id));
            stationIdsByScope.set(field.referenceScope, stations);
          }
          const allowed = stations
            ? scopedReferenceVisible(auth, employeeAuth.user.id, kind, record, list, stations, field, selectedDepartment)
            : mayReference(auth, employeeAuth, kind, record, list, templateSnapshot.profile);
          if (!allowed) return {
            error: kind === 'media' && field.kind === 'attachment' ? 'اختر مرفقاً متاحاً من مكتبة الوسائط.' : 'المرجع المختار غير متاح.',
          };
          labels[recordId] = referenceTitle(record, recordId);
        }
        if (field.kind === 'reference' || field.kind === 'attachment') referenceLabels[field.id] = labels[recordIds[0]];
        if (field.kind === 'referenceList') referenceListLabels[field.id] = labels;
      }
      values[field.id] = field.kind === 'tags' && Array.isArray(value) ? normalizeWorkLogTags(value) : value;
    }
    return { values, referenceLabels, referenceListLabels };
  }

  function redactReferenceFields<T extends StoredReferenceFields>(auth: AuthContext, entry: T, list: readonly Department[],
    findFocus: ReturnType<typeof makeWorkFocusLookup>, monitoring?: WorkLogMonitoring): T {
    if (!entry.values || !entry.templateSnapshot?.fields?.some(field =>
      field.managerOnly || field.kind === 'attachment' || field.kind === 'reference' || field.kind === 'referenceList')) return entry;
    const values = { ...entry.values };
    const referenceLabels = { ...entry.referenceLabels };
    const referenceListLabels = { ...entry.referenceListLabels };
    const canReadReview = auth.user.id !== entry.employeeId && !!entry.departmentId &&
      moduleAllowed(auth, 'tasks', entryStation(entry, list)) &&
      canManage(auth, { departmentId: entry.departmentId, stationId: entry.stationId }, list);
    const historicalAccess = entry.employeeId === auth.user.id || entry.recordedById === auth.user.id;

    const stationIdsByScope = new Map<WorkLogField["referenceScope"], Set<string>>();
    function mayReadReference(kind: WorkLogReferenceKind, recordId: string, snapshotLabel?: string, field?: WorkLogField) {
      if (kind === 'workFocus') {
        const focus = findFocus(recordId);
        return !!focus && focusChoices(auth, auth, field, settingsForWork(), entry.stationId).maySelect(focus);
      }
      const record = lookupReference(kind, recordId, list);
      if (monitoring?.rule) {
        if (kind === 'station' && !monitoring.stations.some(s => s.id === recordId)) return false;
        if (kind === 'department' && !monitoring.departments.some(d => d.id === recordId)) return false;
        if (kind === 'employee' && (!record || !monitoring.allows(record))) return false;
        if (record?.stationId && !monitoring.stations.some(s => s.id === record.stationId)) return false;
      }
      if (!record || record.deletedAt || record.archived) return !!snapshotLabel && historicalAccess && !monitoring?.rule;
      if (field?.referenceScope) {
        let stations = stationIdsByScope.get(field.referenceScope);
        if (!stations) {
          stations = new Set(workLogFieldStations(auth, auth, field, entry.stationId ?? '').map(station => station.id));
          stationIdsByScope.set(field.referenceScope, stations);
        }
        return scopedReferenceVisible(auth, entry.employeeId, kind, record, list, stations, field,
          workLogReferenceDepartment(entry.templateSnapshot, field, entry.values ?? {}));
      }
      if (kind === 'department' || kind === 'station') return mayReference(auth, auth, kind, record, list);
      if (kind === 'employee') {
        return record.stationId === entry.stationId && findDepartmentId(record, list) === entry.departmentId &&
          (historicalAccess || canReadReview) && moduleAllowed(auth, 'tasks', entryStation(entry, list));
      }
      return mayLink(auth, auth, sourceCollections[kind], record);
    }

    for (const field of entry.templateSnapshot.fields) {
      if (field.managerOnly && !canReadReview) {
        delete values[field.id];
        delete referenceLabels[field.id];
        delete referenceListLabels[field.id];
        continue;
      }
      const value = values[field.id];
      const labels = referenceListLabels[field.id];
      if (field.kind === 'reference' && field.allowNoReference && value === WORK_LOG_NO_REFERENCE) continue;
      if (field.kind === 'reference' || field.kind === 'attachment') {
        const kind = field.kind === 'attachment' ? 'media' : field.referenceKind;
        const label = Object.hasOwn(referenceLabels, field.id) ? referenceLabels[field.id] : undefined;
        if (typeof value !== 'string' || !kind || !mayReadReference(kind, value, label, field)) {
          delete values[field.id];
          delete referenceLabels[field.id];
        } else if (field.kind === 'attachment' && !label) {
          const record = lookupReference('media', value, list);
          if (record) referenceLabels[field.id] = referenceTitle(record, value);
        }
      }
      if (field.kind === 'referenceList' && field.referenceKind && Array.isArray(value)) {
        const kind = field.referenceKind;
        const visibleIds = value.filter(recordId => mayReadReference(kind, recordId,
          labels && Object.hasOwn(labels, recordId) ? labels[recordId] : undefined, field));
        if (visibleIds.length) {
          values[field.id] = visibleIds;
          referenceListLabels[field.id] = Object.fromEntries(visibleIds.flatMap(recordId =>
            labels && Object.hasOwn(labels, recordId) ? [[recordId, labels[recordId]]] : []));
        } else {
          delete values[field.id];
          delete referenceListLabels[field.id];
        }
      }
    }
    return { ...entry, workFocusIds: undefined, templateSnapshot: workLogFormTemplate(entry.templateSnapshot), values, referenceLabels, referenceListLabels };
  }

  const zone = () => stationTimeZone(settingsForWork()?.defaultTimezone) || 'UTC';
  const completions = (auth: AuthContext, allows: CompletionAccess, showsPhoto?: (id: string) => boolean) =>
    reportCompletions(db, auth, allows, showsPhoto);
  // Settings administrators can diagnose a prospective review without reading anyone's work log.
  router.get('/scope-check', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const caller = req.auth;
    if (!caller?.can('system.settings') || !caller.can('users.view') ||
        !canOpenScreen('users', findUserRole(caller.user, caller.roles), caller.can, caller.user.role === 'SUPER_ADMIN')) {
      res.status(403).json({ error: 'لا تملك صلاحية فحص نطاق المراجعة.' }); return;
    }
    const parsed = z.strictObject({ managerId: id, employeeId: id }).safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'اختر مديرًا وموظفًا للفحص.' }); return;
    }
    const visibleUser = (userId: string) => {
      const user = lookup('users', userId) as User | undefined;
      return user?.id === userId && user.isActive && !user.deletedAt && canRead(caller, 'users', user, lookup) ? user : undefined;
    };
    const manager = visibleUser(parsed.data.managerId);
    const employee = visibleUser(parsed.data.employeeId);
    if (!manager || !employee) {
      res.status(404).json({ error: 'تعذّر فحص الحسابين المحدّدين.' }); return;
    }
    const reply = (result: 'review' | 'approved-only' | 'outside' | 'self' | 'no-department' | 'station-mismatch' |
      'module' | 'restricted' | 'no-access' | 'oversight', reason: string) => { res.json({ result, reason }); };
    if (manager.id === employee.id) return reply('self', 'لا يستطيع المدير مراجعة إنجازه الشخصي.');
    const settings = settingsForWork();
    const list = departmentsOf(settings);
    const department = activeDepartment(employee, list);
    if (!department) return reply('no-department', 'الموظف غير مرتبط بقسم إداري نشط.');
    const stationId = departmentMemberStation(employee.stationId, department, list);
    const stations = departmentStationIds(department, list);
    if (stations && (!stationId || !stations.includes(stationId))) {
      return reply('station-mismatch', 'محطة الموظف غير محددة أو لا تتبع نطاق قسمه الإداري.');
    }
    const reviewer = actorContext(db, manager, '', caller.roles, settings);
    if (!reviewer.can('tasks.view')) return reply('no-access', 'المدير لا يملك صلاحية عرض المهام اللازمة لمراجعة الإنجازات.');
    if (!reviewer.can('workLog.view')) return reply('no-access', 'عرض سجلات الموظفين غير متاح لهذا الحساب.');
    if (!moduleAllowed(reviewer, 'tasks') || !moduleAllowed(reviewer, 'tasks', stationId)) {
      return reply('module', 'وحدة المهام غير متاحة للمدير على حسابه أو في محطة الإنجاز.');
    }
    if (!stationInAccountScope(manager, stationId, settings)) {
      return reply('restricted', 'محطة الموظف خارج نطاق الإشراف المحدد لحساب المدير.');
    }
    const entry = { employeeId: employee.id, departmentId: department.id, stationId };
    const monitoring = workLogMonitoring(db, reviewer);
    if (monitoring.rule) {
      if (!monitoring.rule.active) {
        return reply('restricted', 'تفويض متابعة سجل العمل غير فعّال. راجع تفعيله وعضوية المشرف والمحطات المتاحة له.');
      }
      if (!monitoring.enabled) {
        return reply('no-access', 'لا يستطيع هذا الحساب عرض التقارير الإدارية. راجع صلاحياته وإتاحة شاشة التقارير له.');
      }
      // The reporting boundary is historical. Do not infer a station for an employee without one.
      if (!monitoring.allows({stationId:employee.stationId, departmentId:department.id})) {
        return reply('outside', 'محطة الموظف أو قسمه خارج نطاق متابعة سجل العمل المفوّض حاليًا.');
      }
      if (!reviewable(reviewer, entry, list)) {
        return reply('oversight', 'تتاح قراءة السجل بالإشراف الوظيفي ضمن المحطة والقسم. هذا التفويض لا يمنح الاعتماد أو الإرجاع أو التعديل.');
      }
    }
    if (reviewable(reviewer, entry, list)) {
      const { canApprove, canReturn } = reviewActions(reviewer, entry, list);
      if (!canApprove && !canReturn) return reply('restricted', 'تتاح مشاهدة السجل دون اعتماد الإنجاز أو إعادته.');
      if (!canApprove) return reply('review', 'يستطيع المدير إعادة الإنجاز للتعديل دون اعتماده.');
      if (!canReturn) return reply('review', 'يستطيع المدير اعتماد الإنجاز دون إعادته للتعديل.');
      return reply('review', 'يستطيع المدير مراجعة إنجاز جديد ينتظر الاعتماد في قسم الموظف ومحطته الحاليين.');
    }
    if (sharedChildDepartment(reviewer, entry, list, settings)) {
      const actions = childWorkActions(reviewer);
      if (actions.approve || actions.return) {
        const decision = actions.approve && actions.return ? 'اعتماد الإنجاز أو إعادته' : actions.approve ? 'اعتماد الإنجاز' : 'إعادة الإنجاز للتعديل';
        return reply('review', 'تسمح صلاحيات القسم الفرعي للمدير بـ' + decision + ' عند انتظار المراجعة.');
      }
      if (actions.edit) return reply('restricted', 'يستطيع المدير تعديل الحقول المتاحة في القسم الفرعي دون اعتماد الإنجاز أو إعادته.');
      return reply('approved-only', 'يستطيع المدير الاطلاع على الإنجازات المعتمدة فقط في هذا القسم الفرعي.');
    }
    if (assignedWorkOnly(reviewer.can)) return reply('restricted', 'حساب المدير مقيّد بالعمل المسند إليه ولا يتيح مراجعة هذا الإنجاز.');
    return reply('outside', 'قسم الموظف ومحطته الحاليان خارج نطاق مراجعة المدير.');
  });

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.auth || !moduleAllowed(req.auth, 'tasks') || !req.auth.can('tasks.view')) {
      // Bind the personal workspace even when this account cannot read the work log.
      if (req.auth && req.method === 'GET' && req.path === '/' && req.query.metadataOnly === '1' && req.query.offlineReferences === '1') {
        res.json({ userId: req.auth.user.id, dbId: db.dbId, timeZone: zone(), configuration: null });
        return;
      }
      res.status(403).json({ error: 'سجل العمل غير متاح لهذا الحساب.' });
      return;
    }
    next();
  });
  registerDailyAchievementAudit(router, db, (auth, now) => {
    const list = departments();
    const timeZone = zone();
    const day = stationWall(now, timeZone).date;
    const own = (item: { employeeId: string; departmentId?: string; stationId?: string }) =>
      item.employeeId === auth.user.id && moduleAllowed(auth, 'tasks', entryStation(item, list));
    const findFocus = makeWorkFocusLookup(db);
    type Candidate = DailyAchievementRow & { activityAt?: string; sourceVersion: number };
    const rows: Candidate[] = [
      ...db.listCollection('workLogEntries').flatMap(({ d, v }) => {
        if (!own(d) || d.workDate !== day || !['approved', 'recorded'].includes(d.status)) return [];
        const entry = redactReferenceFields(auth, d, list, findFocus);
        return [{ key: 'entry:' + entry.id, title: workLogEntryTitle(entry), employeeId: entry.employeeId,
          workDate: day, kind: 'manual' as const, status: entry.status, entry, activityAt: entry.createdAt, sourceVersion: v }];
      }),
      ...completions(auth, own).flatMap(completion => {
        if (completionDate(completion, timeZone) !== day) return [];
        const { kind, id } = completion.source;
        const sourceVersion = kind === 'productionCard' ? db.getRow('productionCards', id)?.v : db.getRow('tasks', id)?.v;
        return [{ key: completion.id, title: completion.title, employeeId: completion.employeeId, workDate: day,
          kind: kind === 'cgDaily' || kind === 'cgBulletin' || kind === 'task' ? kind : 'productionCard' as const,
          status: completion.reviewStatus ?? 'completed', completion, activityAt: completion.completedAt, sourceVersion: sourceVersion ?? 0 }];
      }),
    ].sort((a, b) => compareWorkLogRows('recent', a, b) || a.key.localeCompare(b.key));
    const max = 200;
    const limited = rows.slice(0, max);
    return {
      day, facts: dailyAchievementFacts(limited, auth.user.id, day), partial: rows.length > max,
      provenance: limited.map(({ key, sourceVersion }) => [key, sourceVersion]),
    };
  }, changed);
  type ChildEntryScope = Pick<Parameters<typeof directChildWorkLogDepartment>[1], 'departmentId' | 'stationId' | 'employeeId'> & { deletedAt?: string };
  function sharedChildDepartment(auth: AuthContext, entry: ChildEntryScope, list: Department[], settings: SystemSettings) {
    if (entry.deletedAt || !moduleAllowed(auth, 'tasks', entry.stationId)) return;
    const child = directChildWorkLogDepartment(auth, entry, list, settings);
    if (!child) return;
    const employee = lookup('users', entry.employeeId) as User | undefined;
    return employee?.isActive && !employee.deletedAt ? child : undefined;
  }

  /** Do not use the normal title resolver: it can resolve a source reference or older undeclared field. */
  function sharedChildTitle(entry: { templateSnapshot?: WorkLogTemplate; values?: Record<string, WorkLogFieldValue> }) {
    const snapshot = entry.templateSnapshot;
    const field = snapshot?.fields?.find(item => item.id === snapshot.titleFieldId &&
      (item.kind === 'text' || item.kind === 'choice') && sharedChildFieldVisible(item, snapshot.fields, entry.values ?? {}));
    const value = field && entry.values?.[field.id];
    const text = typeof value === 'string' && value.trim() ? value : snapshot?.title;
    return typeof text === 'string' && text.trim() ? text.trim().replace(/\s+/g, ' ').slice(0, 160) : 'إنجاز';
  }

  function childWorkActions(auth: AuthContext) {
    return {
      approve: auth.can('workLog.approve') && auth.can(CHILD_WORK_LOG_APPROVE),
      edit: auth.can('workLog.correct') && auth.can(CHILD_WORK_LOG_EDIT),
      return: auth.can('workLog.return') && auth.can(CHILD_WORK_LOG_RETURN),
    };
  }

  function childWorkStatusVisible(status: unknown, actions: ReturnType<typeof childWorkActions>) {
    return status === 'approved' || status === 'pending' && (actions.approve || actions.edit || actions.return);
  }

  function sharedChildRecord(auth: AuthContext, row: { id: string; d?: ChildEntryScope & { id: string; workDate: string; status: WorkLogReviewStatus } },
    list: Department[], settings: SystemSettings) {
    if (!row.d || row.id !== row.d.id || !z.iso.date().safeParse(row.d.workDate).success ||
        !childWorkStatusVisible(row.d.status, childWorkActions(auth))) return;
    return sharedChildDepartment(auth, row.d, list, settings);
  }

  function sharedChildFieldVisible(field: WorkLogField, fields: WorkLogField[], values: Record<string, WorkLogFieldValue>) {
    if (field.managerOnly) return false;
    if (!field.visibleWhen) return true;
    const controller = fields.find(item => item.id === field.visibleWhen?.fieldId);
    return !!controller && !controller.managerOnly && !controller.visibleWhen &&
      ['choice', 'multiChoice', 'checkbox'].includes(controller.kind) && workLogFieldVisible(field, values);
  }

  function childEditFields(entry: { templateSnapshot?: WorkLogTemplate; values?: Record<string, WorkLogFieldValue> }) {
    const fields = entry.templateSnapshot?.fields ?? [];
    const values = entry.values ?? {};
    return fields.flatMap(field => {
      if ((field.kind !== 'text' && field.kind !== 'longText') || !sharedChildFieldVisible(field, fields, values) ||
          fields.some(item => item.visibleWhen?.fieldId === field.id || item.referenceDepartmentField === field.id)) return [];
      const value = values[field.id];
      return [{ id: field.id, label: field.label, kind: field.kind, required: !!field.required,
        value: typeof value === 'string' ? value : '' }];
    });
  }

  router.get('/child-achievements', (req, res) => {
    const auth = req.auth!;
    if (!auth.can('workLog.view') || !auth.can(CHILD_WORK_LOG_VIEW) || assignedWorkOnly(auth.can)) {
      res.status(403).json({ error: 'إنجازات الأقسام الفرعية غير متاحة لهذا الحساب.' }); return;
    }
    const parsed = z.strictObject({ page: paging.page }).safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'رقم الصفحة غير صالح.' }); return;
    }
    const settings = settingsForWork();
    const list = departmentsOf(settings);
    const actions = childWorkActions(auth);
    const items = db.listCollection('workLogEntries').flatMap(row => {
      const entry = row.d;
      const child = sharedChildRecord(auth, row, list, settings);
      if (!child) return [];
      const employee = lookup('users', entry.employeeId) as User;
      return [{ id: row.id, version: row.v, employeeName: employee.fullName, departmentName: child.name, workDate: entry.workDate as string,
        title: sharedChildTitle(entry), status: entry.status as 'approved' | 'pending',
        canApprove: actions.approve && entry.status === 'pending',
        canEdit: actions.edit && childEditFields(entry).length > 0,
        canReturn: actions.return && entry.status === 'pending' }];
    }).sort((a, b) => b.workDate.localeCompare(a.workDate) || a.id.localeCompare(b.id));
    res.json(workLogPage(items, parsed.data.page ?? 1, 25));
  });

  router.get('/child-achievements/:id/edit', (req, res) => {
    const auth = req.auth!;
    const settings = settingsForWork();
    const row = db.getRow('workLogEntries', String(req.params.id));
    if (!row || !childWorkActions(auth).edit || !sharedChildRecord(auth, row, departmentsOf(settings), settings)) {
      res.status(404).json({ error: 'الإنجاز غير متاح للتعديل.' }); return;
    }
    res.json({ version: row.v, fields: childEditFields(row.d) });
  });

  router.get('/recipients', (req, res) => {
    const auth = req.auth!;
    const settings = settingsForWork();
    const list = departmentsOf(settings);
    const stationNames = new Map(stationsOf(settings).map(station => [station.id, station.name]));
    const term = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
    const rows = [];
    for (const { d: employee } of db.listCollection('users')) {
      const match = recipient(auth, employee as User, list, settings);
      if (!match) continue;
      const { department } = match;
      const stationName = match.stationId ? stationNames.get(match.stationId) : undefined;
      if (!matchesQuery(term, employee.fullName, department.name, stationName)) continue;
      rows.push(recipientSummary(match, stationName));
      if (rows.length === 30) break;
    }
    res.json({ rows });
  });
  router.get('/recipients/:id', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const employeeId = id.safeParse(req.params.id);
    const settings = settingsForWork();
    const match = employeeId.success && recipient(req.auth!, lookup('users', employeeId.data),
      departmentsOf(settings), settings);
    if (!match) { res.status(404).json({ error: 'الموظف غير متاح للتسجيل بالنيابة.' }); return; }
    const stationName = match.stationId ? stationsOf(settings).find(station => station.id === match.stationId)?.name : undefined;
    res.json({ configuration: formConfig(match.department), recipient: recipientSummary(match, stationName) });
  });
  router.get('/sources', (req, res) => {
    const auth = req.auth!;
    const filters = z.object({ kind: referenceKind, employeeId: id.optional(), q: z.string().max(160).optional(),
      context: z.literal('photography').optional(), templateId: id.optional(), fieldId: id.optional(), entryId: id.optional(),
      departmentId: id.optional(), stationId: id.optional(),
      workDate: z.iso.date().optional(), categoryId: id.optional(), focusPeriod: z.enum(WORK_LOG_FOCUS_PERIODS).optional(),
      createdFrom: z.iso.date().optional(), createdTo: z.iso.date().optional(),
    }).refine(value => !value.createdFrom || !value.createdTo || value.createdFrom <= value.createdTo).refine(value => !(value.templateId || value.fieldId || value.entryId || value.departmentId || value.stationId) ||
      Boolean(value.templateId && value.fieldId)).safeParse(req.query);
    if (!filters.success) { res.status(400).json({ error: 'مرشحات المرجع غير صالحة.' }); return; }
    const { kind, employeeId, q, context, templateId, fieldId, entryId, departmentId, stationId,
      workDate, categoryId, focusPeriod = 'active', createdFrom, createdTo } = filters.data;
    const settings = settingsForWork();
    const list = departmentsOf(settings);
    let employeeAuth = auth;
    let templateSnapshot: WorkLogTemplate | undefined;
    let entryDate: string | undefined;
    if (entryId) {
      const row = db.getRow('workLogEntries', entryId);
      if (!row || !moduleAllowed(auth, 'tasks', entryStation(row.d, list)) ||
        (row.d.employeeId !== auth.user.id && !canManage(auth, row.d, list))) {
        res.status(404).json({ error: 'الإنجاز غير متاح.' }); return;
      }
      const employee = lookup('users', row.d.employeeId);
      if (!employee || employee.deletedAt || employee.isActive === false) {
        res.status(404).json({ error: 'الموظف غير متاح.' }); return;
      }
      if (employee.id !== auth.user.id) employeeAuth = buildAuthContext(db, employee, auth.sessionId);
      templateSnapshot = row.d.templateSnapshot;
      entryDate = row.d.workDate;
    } else if (employeeId && employeeId !== auth.user.id) {
      const match = recipient(auth, lookup('users', employeeId), list, settings);
      if (!match) { res.status(404).json({ error: 'الموظف غير متاح للتسجيل بالنيابة.' }); return; }
      employeeAuth = buildAuthContext(db, match.employee, auth.sessionId);
    }
    let scopedStations: ReturnType<typeof referenceStations> | undefined;
    let scopedField: WorkLogField | undefined;
    if (templateId) {
      const own = activeDepartment(employeeAuth.user, list);
      const template = templateSnapshot ?? (!entryId && own ? configFor(own).templates.find(item => item.id === templateId) : undefined);
      const field = template?.id === templateId && template.fields?.find(item => item.id === fieldId);
      if (!field || (!field.referenceScope && kind !== 'workFocus') || field.referenceKind !== kind ||
        (field.managerOnly && (!entryId || employeeAuth === auth))) {
        res.status(404).json({ error: 'حقل المرجع غير متاح.' }); return;
      }
      scopedField = field;
      scopedStations = workLogFieldStations(auth, employeeAuth, field);
    }
    if (kind === 'workFocus') {
      if (!scopedField) { res.status(404).json({ error: 'حقل المحدد غير متاح.' }); return; }
      const scope = focusChoices(auth, employeeAuth, scopedField, settings);
      const date = entryDate ?? workDate ?? scope.today;
      const eligible = readWorkFocusCatalog(db).filter(focus => focus.state === 'OPEN' && scope.maySelect(focus) &&
        (!stationId || !focus.stationIds.length || focus.stationIds.includes(stationId)) &&
        (!departmentId || !focus.departmentIds.length || focus.departmentIds.includes(departmentId)));
      const categories = readFocusCategories(db).filter(category => eligible.some(item => item.categoryId === category.id));
      const labels = new Map(categories.map(category => [category.id, category.name]));
      const rows = eligible.filter(focus => !categoryId || focus.categoryId === categoryId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .flatMap(focus => {
          const trail = [focus.categoryId && labels.get(focus.categoryId), scope.trail(focus)].filter(Boolean).join(' · ');
          return workLogFocusMatches(workLogFocusDates(focus, zone()), date, scope.today, focusPeriod, createdFrom, createdTo) &&
            matchesQuery(q || '', focus.title, trail) ? [{ id: focus.id, title: focus.title, trail, path: workLogReferencePath(kind, focus.id) }] : [];
        }).slice(0, 30);
      res.json({ rows, options: { stations: scope.allowedStations.map(({ id, name }) => ({ id, name })),
        categories: categories.map(({ id, name }) => ({ id, name })),
        departments: scope.employeeDepartments.filter(department => !scopedField.referenceDepartmentIds?.length ||
          scopedField.referenceDepartmentIds.includes(department.id)) } });
      return;
    }
    const selectedStations = new Set(scopedStations?.filter(station => !stationId || station.id === stationId).map(station => station.id));
    const locationChoices = kind === 'department' || kind === 'employee' ? referenceStations(auth, employeeAuth) : [];
    const scopeNames = new Map(locationChoices.map(station => [station.id, stationPlacementLabel(station.id, locationChoices)]));
    const records = kind === 'department' ? list.map(d => ({ id: d.id, d })) :
      kind === 'station' ? referenceStations(auth, employeeAuth).map(d => ({ id: d.id, d })) : db.listCollection(sourceCollections[kind]);
    const rows = [];
    const dated = workLogReferenceHasPeriod(kind);
    const timeZone = zone();
    const today = dated ? stationWall(Date.now(), timeZone).date : '';
    const creationDate = (createdAt: unknown) => typeof createdAt === 'string' && Number.isFinite(Date.parse(createdAt))
      ? stationWall(Date.parse(createdAt), timeZone).date : undefined;
    for (const row of records) {
      const allowed = scopedField ? scopedReferenceVisible(auth, employeeAuth.user.id, kind, row.d, list, selectedStations, scopedField, departmentId)
        : mayReference(auth, employeeAuth, kind, row.d, list, context);
      if (!allowed || dated && !workLogCreationMatches(creationDate(row.d.createdAt), today, focusPeriod, createdFrom, createdTo)) continue;
      const title = referenceTitle(row.d, row.id);
      const department = scopedStations && kind === 'employee' ? activeDepartment(row.d, list) : undefined;
      const trail = department ? [department.name, scopeNames.get(row.d.stationId)].filter(Boolean).join(' · ')
        : kind === 'department' ? departmentStationIds(row.d, list)?.map(id => scopeNames.get(id)).filter(Boolean).join('، ') ?? 'كل المحطات'
          : kind === 'bulletinStory' ? lookup('bulletins', row.d.bulletinId)?.title : dated ? creationDate(row.d.createdAt) : undefined;
      if (!matchesQuery(q || '', title, trail)) continue;
      const prefill = context === 'photography' && (kind === 'task' || kind === 'productionCard')
        ? photographyPrefill(row.d, title) : kind === 'task' || kind === 'media' ? { title } : undefined;
      rows.push({ id: row.id, title, prefill, trail, path: workLogReferencePath(kind, row.id, row.d.bulletinId) });
      if (rows.length === 30) break;
    }
    res.json({ rows, ...(scopedStations && scopedField && { options: {
      stations: scopedStations.map(station => ({ id: station.id, name: station.name + (station.kind === 'field' ? ' · نقطة' : '') })),
      departments: list.filter(department => scopedDepartmentVisible(auth, department, list, selectedStations, scopedField))
        .map(({ id, name }) => ({ id, name })),
    } }) });
  });
  router.get('/mine', (req, res) => {
    const auth = req.auth!;
    const filters = personalQuery.safeParse(req.query);
    if (!filters.success) {
      res.status(400).json({ error: 'اختر نطاقًا صالحًا للتاريخ أو الوقت في التقرير.' });
      return;
    }
    const { source, status, sort = 'recent', page, pageSize } = filters.data;
    const timeZone = zone();
    const allItems: PersonalWorkLogItem[] = [];
    const items: PersonalWorkLogItem[] = [];
    const provenance = new WeakMap<PersonalWorkLogItem, Pick<WorkLogReportEntry, 'source' | 'delivery' | 'stationId' | 'departmentId'>>();
    const list = departments();
    const findFocus = makeWorkFocusLookup(db);
    if (!source || source === 'manual') {
      for (const { d: stored } of db.listCollection('workLogEntries', { employeeId: auth.user.id })) {
        if (stored.deletedAt || stored.employeeId !== auth.user.id) continue;
        const entry = redactReferenceFields(auth, stored, list, findFocus);
        const item: PersonalWorkLogItem = {
          id: entry.id, title: workLogEntryTitle(entry),
          workDate: entry.workDate, activityAt: entry.createdAt, status: entry.status, kind: 'manual',
          profile: entry.templateSnapshot?.profile, minutes: typeof entry.values?.duration === 'number' ? entry.values.duration : undefined,
        };
        provenance.set(item, { source: entry.source, stationId: entryStation(entry, list), departmentId: entry.departmentId });
        allItems.push(item);
        if (workLogListMatches(item, filters.data, timeZone, item.title, entry.templateSnapshot?.title,
          Object.values(entry.values || {}), Object.values(entry.referenceLabels || {}), workLogListReferenceLabels(entry))) items.push(item);
      }
    }
    if (source !== 'manual') {
      const photoIds = new Set(items.filter(item => !status || status === item.status).map(item => item.id));
      const mine = completions(auth, entry => entry.employeeId === auth.user.id, id => photoIds.has(id));
      for (const entry of mine) {
        const kind: string = entry.source.kind;
        const isCg = kind === 'cgBulletin' || kind === 'cgDaily';
        if (source && (source === 'cg') !== isCg) continue;
        const item: PersonalWorkLogItem = {
          id: entry.id, title: entry.title, workDate: completionDate(entry, timeZone), activityAt: entry.completedAt,
          status: entry.reviewStatus ?? 'recorded', kind: isCg ? kind : kind === 'task' ? 'task' : 'productionCard',
        };
        provenance.set(item, { source: entry.source, stationId: entryStation(entry, list), departmentId: entry.departmentId ?? '',
          delivery: { completedAt: entry.completedAt, stepId: entry.stepId } });
        allItems.push(item);
        if (workLogListMatches(item, filters.data, timeZone, item.title)) items.push(item);
      }
    }
    if (!source || source === 'cg') {
      for (const { d: task } of db.listCollection('tasks')) {
        const item = pendingCgWorkLog(task);
        if (item?.employeeId !== auth.user.id) continue;
      const pending = { ...item, status: 'pending' as const };
      allItems.push(pending);
      if (workLogListMatches(item, filters.data, timeZone, item.title)) items.push(pending);
      }
    }
    const matching = items.filter(item => !status || item.status === status);
    const summaries = new Map(allItems.map(item => [item, {
      ...item, employeeId: auth.user.id, departmentId: '', templateId: item.kind, ...provenance.get(item),
    }] as const));
    if (filters.data.totalsOnly) {
      res.set('Cache-Control', 'private, no-store').json({
        totals: workLogReportTotals(matching.map(item => summaries.get(item)!), [...summaries.values()]),
      });
      return;
    }
    const sorted = matching.sort((a, b) => compareWorkLogRows(sort, a, b) || a.id.localeCompare(b.id));
    const { totals, days } = workLogReport(sorted.map(item => summaries.get(item)!), {}, [...summaries.values()]);
    const result = page || pageSize ? workLogPage(sorted, page ?? 1, pageSize ?? 25) : { items: sorted };
    res.json({ ...result, totals, days: days.map(({ id, counted }) => ({ id, counted })), cgCount: sorted.filter(item => item.status !== 'pending' && (item.kind === 'cgBulletin' || item.kind === 'cgDaily')).length });
  });
  function reviewable(auth: AuthContext, entry: { employeeId: string; departmentId: string; stationId?: string }, list: Department[]) {
    return entry.employeeId !== auth.user.id && moduleAllowed(auth, 'tasks', entryStation(entry, list)) && canManage(auth, entry, list);
  }

  function reviewActions(auth: AuthContext, entry: Parameters<typeof reviewable>[1], list: Department[]) {
    const inScope = reviewable(auth, entry, list);
    const canApprove = inScope && auth.can('workLog.approve');
    const canReturn = inScope && auth.can('workLog.return');
    return { canApprove, canReturn, canReview: canApprove || canReturn };
  }

  function canChangeEntry(auth: AuthContext, entry: {
    employeeId: string; recordedById?: string; departmentId: string; stationId?: string;
    status: WorkLogReviewStatus;
  }, list: readonly Department[]) {
    if (!moduleAllowed(auth, 'tasks', entryStation(entry, list)) || entry.status === 'approved') return false;
    if (entry.employeeId === auth.user.id) return true;
    return entry.recordedById === auth.user.id && auth.can('workLog.correct') && canManage(auth, entry, list);
  }

  function canCorrectEntry(auth: AuthContext, entry: { employeeId: string; departmentId: string; stationId?: string }, list: Department[]) {
    if (!auth.can('workLog.correct')) return false;
    if (entry.employeeId !== auth.user.id) return reviewable(auth, entry, list);
    return ['SUPER_ADMIN', 'ADMIN'].includes(auth.user.role) && moduleAllowed(auth, 'tasks', entryStation(entry, list));
  }

  type ManualEntry = Parameters<typeof reviewable>[1] & { status: WorkLogReviewStatus; deletedAt?: string };
  function duplicateScope(auth: AuthContext, entry: ManualEntry, list: Department[]) {
    return auth.can('workLog.delete_duplicate') && !!entry.employeeId && !!entry.departmentId &&
      !entry.deletedAt && reviewable(auth, entry, list);
  }
  function removable(entry: ManualEntry) {
    return entry.status === 'recorded' || entry.status === 'pending' || entry.status === 'returned';
  }
  function matchingOriginal(auth: AuthContext, target: EntityRow, candidate: EntityRow, list: Department[]) {
    return candidate.id !== target.id && candidate.d.employeeId === target.d.employeeId &&
      candidate.d.departmentId === target.d.departmentId &&
      entryStation(candidate.d, list) === entryStation(target.d, list) &&
      (candidate.d.status === 'approved' || removable(candidate.d)) && duplicateScope(auth, candidate.d, list);
  }

  function correctionDepartmentAllowed(auth: AuthContext, department: Department, stationId: string | undefined, list: Department[]) {
    const stations = departmentStationIds(department, list);
    return !department.archived && (!stations || !!stationId && stations.includes(stationId)) &&
      canManage(auth, { departmentId: department.id, stationId }, list);
  }

  router.get('/entries/:id/correction', (req, res) => {
    const auth = req.auth!;
    const list = departments();
    const row = db.getRow('workLogEntries', String(req.params.id));
    if (!row || !canCorrectEntry(auth, row.d, list)) {
      res.status(404).json({ error: 'الإنجاز غير متاح للتصحيح.' }); return;
    }
    const { departmentId, stationId, employeeId } = row.d;
    const stations = stationsOf(settingsForWork());
    const eligible = list.filter(department => correctionDepartmentAllowed(auth, department, stationId, list));
    const employee = lookup('users', employeeId);
    const currentDepartmentId = findDepartmentId(employee, list);
    res.json({
      departmentId, departmentName: list.find(department => department.id === departmentId)?.name ?? 'قسم سابق',
      stationName: stations.find(station => station.id === stationId)?.name,
      suggestedDepartmentId: currentDepartmentId !== departmentId && employee?.stationId === stationId &&
        eligible.some(department => department.id === currentDepartmentId) ? currentDepartmentId : undefined,
      departments: eligible.map(department => ({ id: department.id, label: departmentOptionLabel(department, list, stations, []) }))
        .sort((a, b) => a.label.localeCompare(b.label, 'ar')),
    });
  });

  router.get('/assignments', (req, res) => {
    if (req.query.view !== 'personal' && req.query.view !== 'team') {
      res.status(400).json({ error: 'اختر عرض أعمالي أو أعمال الفريق.' }); return;
    }
    const data = readWorkLogWork(db, req.auth!, req.query.view === 'team');
    if (!data) { res.status(403).json({ error: 'لا توجد أعمال فريق في نطاق المتابعة لحسابك.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data });
  });

  /** Current profile names must not follow transferred employees into a historical scope. */
  function reportName(auth:AuthContext, scope:WorkLogMonitoring | undefined, id:string, historical?:string) {
    const user=lookup('users',id);
    if(!scope?.rule)return user?.fullName;
    const permitted=user?.isActive&&!user.deletedAt&&auth.can('users.view')&&
      scope.allows({stationId:user.stationId,departmentId:findDepartmentId(user,scope.departments)})&&
      canRead(auth,'users',user,lookup);
    return permitted?user.fullName:historical||'حساب تاريخي';
  }

  router.get('/rows', (req, res) => {
    const auth = req.auth!;
    const parsed = rowQuery.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: 'مرشحات سجل العمل غير صالحة.' }); return; }
    const list = departments();
    const timeZone = zone();
    const filters = parsed.data;
    const reportMode = filters.view === 'reports';
    const monitoring=reportMode?workLogMonitoring(db,auth):undefined;
    const reportRule=monitoring?.rule;
    if (reportMode && (!auth.can('workLog.view') || (reportRule && !monitoring!.permitsFilter(filters)))) {
      res.status(403).json({ error: 'عرض سجلات الموظفين غير متاح ضمن هذا النطاق.' }); return;
    }
    const employeeId = reportMode ? filters.employeeId : filters.employeeId ?? auth.user.id;
    if (!reportMode && employeeId !== auth.user.id &&
      !recipient(auth, lookup('users', employeeId!), list, settingsForWork())) {
      res.status(404).json({ error: 'سجل الموظف غير متاح.' }); return;
    }
    const isAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(auth.user.role);
    const allowed = (entry: { employeeId: string; departmentId?: string; stationId?: string }) => {
      if (employeeId && entry.employeeId !== employeeId) return false;
      if (reportRule) return monitoring!.allows(entry);
      if (entry.employeeId === auth.user.id) return true;
      if (entry.departmentId) return reviewable(auth, { ...entry, departmentId: entry.departmentId }, list);
      return isAdmin && moduleAllowed(auth, 'tasks', entryStation(entry, list));
    };
    const requested = filters.entryId ? db.getRow('workLogEntries', filters.entryId) : undefined;
    const manual = (filters.entryId ? requested && !requested.d.deletedAt ? [requested] : [] : db.listCollection('workLogEntries'))
      .filter(row => (!reportMode || !row.d.deletedAt) && allowed(row.d));
    const hasPhotography = manual.some(({ d }) => d.templateSnapshot?.profile === 'photography');
    const name = (id: string) => reportName(auth, monitoring, id);
    const rowKind = (item: CompletedWorkLogItem) => {
      const kind = item.source.kind;
      return kind === 'task' || kind === 'cgBulletin' || kind === 'cgDaily' ? kind : 'productionCard';
    };
    const linkable = (source?: { kind: string; id: string }) => {
      if (source?.kind !== 'task' && source?.kind !== 'productionCard') return false;
      const collection = sourceCollections[source.kind];
      return mayLink(auth, auth, collection, lookup(collection, source.id));
    };
    const settings = settingsForWork();
    const graphics = filters.entryId ? [] : db.listCollection('tasks').flatMap(({d: task}) => {
      const item = pendingCgWorkLog(task);
      if (!item || !allowed(item)) return [];
      const canApprove = reportMode && mayLink(auth, auth, 'tasks', task) &&
        cgWorkDecision(auth, task, list, settings) === 'approve';
      return [{
        key: 'cg-review:' + createHash('sha256').update(item.id).digest('hex'), title: item.title, subtitle: name(item.employeeId),
        workDate: item.workDate, activityAt: item.activityAt, kind: item.kind, status: 'pending' as const,
        employeeId: item.employeeId, departmentId: item.departmentId, stationId: item.stationId, templateId: item.kind,
        linkable: canApprove, ...(canApprove && { reviewSource: { kind: item.kind, id: item.id } }),
      }];
    });
    const pending = manual.filter(({ d }) => d.status === 'pending' && reviewActions(auth, d, list).canReview).length +
      graphics.filter(row => row.reviewSource).length;
    const findFocus = makeWorkFocusLookup(db);
    const rows = [
      ...manual.map(({ d: stored, v: version }) => {
        const entry = redactReferenceFields(auth, stored, list, findFocus, monitoring);
        const duplicate = reportMode && duplicateScope(auth, stored, list);
        return { key: 'entry:' + entry.id, title: workLogEntryTitle(entry), subtitle: entry.employeeName,
          workDate: entry.workDate, activityAt: entry.createdAt, kind: 'manual' as const, status: entry.status,
          employeeId: entry.employeeId, departmentId: entry.departmentId, stationId: entry.stationId, templateId: entry.templateId,
          linkable: linkable(entry.source), entry: { ...entry, version, own: entry.employeeId === auth.user.id,
            ...reviewActions(auth, entry, list), canChange: canChangeEntry(auth, entry, list),
            canDeleteDuplicate: duplicate && removable(stored),
            canReturnDuplicate: duplicate && stored.status === 'approved' && auth.can('workLog.return'),
            canCorrect: reportMode && canCorrectEntry(auth, stored, list) } };
      }),
      ...(filters.entryId ? [] : completions(auth, allowed)).map(completion => {
        const {source} = completion;
        const isGraphics = source.kind === 'cgDaily' || source.kind === 'cgBulletin';
        const task = isGraphics && lookup('tasks', source.id);
        const accessible = isGraphics
          ? !!task && task.cgOrigin === source.kind && taskAssigneeId(task) === completion.employeeId && mayLink(auth, auth, 'tasks', task)
          : linkable(source);
        return {
          key: 'automatic:' + completion.id, title: completion.title, subtitle: name(completion.employeeId),
          workDate: completionDate(completion, timeZone), activityAt: completion.completedAt, kind: rowKind(completion),
          status: completion.reviewStatus ?? 'completed' as const, employeeId: completion.employeeId,
          departmentId: completion.departmentId, stationId: completion.stationId, templateId: source.kind,
          linkable: accessible, ...((!isGraphics || accessible) && { completion }),
        };
      }),
      ...graphics,
    ];
    const filtered = rows.filter(row => {
      const entry = 'entry' in row ? row.entry : undefined;
      return (!filters.kind || row.kind === filters.kind) && (!filters.status || row.status === filters.status) &&
        (!filters.departmentId || row.departmentId === filters.departmentId) &&
        (!filters.stationId || row.stationId === filters.stationId) && (!filters.templateId || row.templateId === filters.templateId) &&
        (!filters.photography || entry?.templateSnapshot?.profile === 'photography') &&
        (!filters.review || (entry?.canReview && entry.status === 'pending') || ('reviewSource' in row && row.reviewSource)) &&
        workLogListMatches(row, filters, timeZone, row.title, row.subtitle, entry?.recordedByName, entry?.templateSnapshot?.title,
          WORK_LOG_ROW_LABELS[row.kind], Object.values(entry?.values ?? {}), Object.values(entry?.referenceLabels ?? {}),
          entry && workLogListReferenceLabels(entry));
    }).sort((a, b) => compareWorkLogRows(filters.sort ?? 'recent', a, b) || a.key.localeCompare(b.key));
    res.json({ ...workLogPage(filtered, filters.page ?? 1, filters.pageSize ?? 25), pending, hasPhotography,
      ...(reportMode && { delegated: !!reportRule }) });
  });

  const reportRequest: RequestHandler = async (req, res) => {
    const auth = req.auth!;
    const settings = settingsForWork();
    const list = departmentsOf(settings);
    const monitoring=workLogMonitoring(db,auth);
    const {rule,allows:mayReport,departments:reportDepartments,canExport}=monitoring;
    const excel = req.method === 'POST' ? excelRequest.safeParse(req.body) : undefined;
    if (excel && !canExport) {
      res.status(403).json({ error: 'تصدير سجل العمل متاح لمديري التقارير ضمن نطاقهم.' }); return;
    }
    if (excel && !excel.success) { res.status(400).json({ error: 'خيارات تقرير Excel غير صالحة.' }); return; }
    const filters = query.safeParse(excel?.data ? { ...excel.data.filters, includeRows: '0', metadataOnly: undefined } : req.query);
    if (!filters.success) { res.status(400).json({ error: 'مرشحات السجل غير صالحة.' }); return; }
    if (rule && filters.data.metadataOnly !== '1' &&
        (excel || filters.data.includeRows==='0' || filters.data.stationId || filters.data.departmentId) &&
        !monitoring.permitsFilter(filters.data)) {
      res.status(403).json({error:'الفترة أو النطاق المحدد غير متاح لتقرير سجل العمل.'}); return;
    }
    const own = activeDepartment(auth.user, list);
    const directory = db.listCollection('users');
    const canRecordForOthers = directory.some(({ d }) => recipient(auth, d as User, list, settings));
    const team = monitoredWorkTeam(db,auth,monitoring);
    const canViewAssignments = monitoring.available && (!team || directory.some(({d})=>team.member(d)));
    const manageable = workLogDepartments(auth, list, settingsForWork(), true);
    const userScope = {
      configuration: own ? formConfig(own) : null,
      timeZone: zone(),
      canRecordForOthers,
      canReport: monitoring.available, delegated: !!rule, canViewAssignments,
      canExport,
      reportDepartments: reportDepartments.map(department => ({ departmentId: department.id, name: department.name })),
    };
    if (filters.data.metadataOnly === '1') {
      res.json({ ...userScope, userId: auth.user.id, dbId: db.dbId, manageable: [], entries: [], completed: [], pendingCg: [],
        ...(own && filters.data.offlineReferences === '1' && { offlineReferences: offlineReferenceChoices(auth, configFor(own), list) }),
        reportEmployees: [], reportStations: [], report: workLogReport([], {}) });
      return;
    }
    const allowed = (entry: { employeeId: string; departmentId: string; stationId?: string }) =>
      moduleAllowed(auth, 'tasks', entryStation(entry, list)) &&
      ((!rule && entry.employeeId === auth.user.id) || mayReport(entry));
    const { fieldId, departmentId, templateId, includeRows } = filters.data;
    const indexed = fieldId && departmentId && templateId;
    const candidates = indexed ? db.listWorkLogEntriesWithField(departmentId, templateId, fieldId) : db.listCollection('workLogEntries');
    const findFocus = makeWorkFocusLookup(db);
    const entries = candidates.map(row => row.d).filter(entry => !entry.deletedAt && allowed(entry))
      .map(entry => redactReferenceFields(auth, entry, list, findFocus, monitoring));
    const isAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(auth.user.role);
    const timeZone = zone();
    const manualReportRows = entries.filter(entry => moduleAllowed(auth, 'tasks', entryStation(entry, list)) && mayReport(entry))
      .map(entry => ({ ...entry, countStationId: entryStation(entry, list) }));
    const photoIds = new Set(filterWorkLogReportEntries(manualReportRows, filters.data).filter(entry =>
      entry.templateSnapshot?.profile === 'photography' && workLogListMatches({ workDate: entry.workDate, activityAt: entry.createdAt },
        filters.data, timeZone, entry.title, entry.employeeName || reportName(auth,monitoring,entry.employeeId), entry.templateSnapshot?.title,
        Object.values(entry.values || {}), Object.values(entry.referenceLabels || {}), workLogListReferenceLabels(entry)))
      .map(entry => entry.id));
    const completed = indexed && includeRows === '0' ? [] : completions(auth, entry =>
      moduleAllowed(auth, 'tasks', entryStation(entry, list)) &&
      ((!rule && entry.employeeId === auth.user.id) || (
        entry.departmentId ? mayReport({ departmentId: entry.departmentId, stationId: entry.stationId }) : !rule && isAdmin && auth.can('workLog.view')
      )), id => photoIds.has(id));
    const automaticReportRows = completed.filter(entry => entry.departmentId &&
      moduleAllowed(auth, 'tasks', entryStation(entry, list)) &&
      mayReport({ departmentId: entry.departmentId, stationId: entry.stationId })).map(entry => ({
      ...entry, departmentId: entry.departmentId!, status: entry.reviewStatus ?? 'recorded' as const,
      countStationId: entryStation(entry, list),
      delivery: { completedAt: entry.completedAt, stepId: entry.stepId },
      templateId: entry.source.kind, workDate: completionDate(entry, timeZone), activityAt: entry.completedAt,
    }));
    const families = managesWorkLogFamilies(auth.user) ? [...DEFAULT_DEPARTMENTS, { id: 'photography', name: 'التصوير' }, { id: 'general', name: 'عام' }].map(department => {
      const departmentId = familyPrefix + department.id;
      return { ...(config(departmentId) ?? { graceDays: 2, templates: [departmentWorkLogStarter({ ...department, workLogType: department.id === 'photography' ? 'photography' : undefined })] }),
        departmentId, name: 'قالب المؤسسة · ' + department.name };
    }) : [];
    const pendingCg = db.listCollection('tasks').flatMap(row => {
      const item = pendingCgWorkLog(row.d);
      return item && (!row.d.deletedAt && ((!rule && item.employeeId === auth.user.id) || (item.departmentId &&
        moduleAllowed(auth, 'tasks', item.stationId) && mayReport({ departmentId: item.departmentId, stationId: item.stationId })))) ? [item] : [];
    });
    const pendingReportRows = pendingCg.flatMap(item => item.departmentId &&
      moduleAllowed(auth, 'tasks', item.stationId) &&
      mayReport({ departmentId: item.departmentId, stationId: item.stationId }) ? [{
      ...item, departmentId: item.departmentId, status: 'pending' as const, templateId: item.kind,
      source: { kind: item.kind, id: item.id },
    }] : []);
    const reportRows = indexed ? manualReportRows : [...manualReportRows, ...automaticReportRows, ...pendingReportRows];
    const reportEmployeeIds = new Set<string>(reportRows.map(entry => entry.employeeId));
    const scopedDepartments = new Set(reportDepartments.map(department => department.id));
    const historicalNames = new Map<string,string>();
    for(const entry of manualReportRows)if(entry.employeeName)historicalNames.set(entry.employeeId,entry.employeeName);
    for (const { d: employee } of directory) {
      if(rule&&(!employee.isActive||!auth.can('users.view')||!canRead(auth,'users',employee,lookup)))continue;
      const departmentId = findDepartmentId(employee, list);
      if (employee.deletedAt || !departmentId || !scopedDepartments.has(departmentId) ||
        !moduleAllowed(auth, 'tasks', employee.stationId) || !mayReport({ departmentId, stationId: employee.stationId })) continue;
      reportEmployeeIds.add(employee.id);
    }
    const reportEmployees = [...reportEmployeeIds].map(employeeId => ({ employeeId,
      name: reportName(auth,monitoring,employeeId,historicalNames.get(employeeId)) || employeeId }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    const employeeNameById = new Map(reportEmployees.map(employee => [employee.employeeId, employee.name]));
    // Keep retired templates selectable for historical results. Scope both sources before combining.
    const reportTemplates = new Map<string, WorkLogReportTemplate>();
    const addReportTemplate = (departmentId: string, template: WorkLogTemplate) => {
      const key = JSON.stringify([departmentId, template.id]);
      const fields = new Map(reportTemplates.get(key)?.fields.map(field => [field.id, field]));
      for (const { id, label } of template.fields ?? []) fields.set(id, { id, label });
      reportTemplates.set(key, { departmentId, id: template.id, title: template.title, fields: [...fields.values()] });
    };
    for (const entry of manualReportRows) {
      if (entry.templateSnapshot) addReportTemplate(entry.departmentId, entry.templateSnapshot);
    }
    for (const department of reportDepartments) {
      for (const template of configFor(department).templates) addReportTemplate(department.id, template);
    }
    const matchedRows = reportRows.filter(entry => {
      const dated = { workDate: entry.workDate, activityAt: entry.activityAt ?? entry.createdAt };
      if (fieldId) {
        // Authorization and reference redaction already ran. Index membership alone does not grant access.
        const value = entry.values?.[fieldId];
        if (value === undefined || value === '' || Array.isArray(value) && !value.length) return false;
        const field = (entry.templateSnapshot as WorkLogTemplate | undefined)?.fields?.find(item => item.id === fieldId);
        if (!field) return false;
        const label = entry.referenceLabels?.[fieldId];
        const labels = Object.values(entry.referenceListLabels?.[fieldId] ?? {});
        if (field.kind === 'referenceList' && !labels.length) return false;
        const singleReference = field.kind === 'reference' || field.kind === 'attachment';
        if (singleReference && !label) return false;
        const searchable = field.kind === 'referenceList' ? labels : singleReference ? label
          : typeof value === 'boolean' ? (value ? 'نعم' : 'لا') : value;
        return workLogListMatches(dated, filters.data, timeZone, searchable);
      }
      return workLogListMatches(dated, filters.data, timeZone, entry.title, entry.employeeName || employeeNameById.get(entry.employeeId),
        entry.templateSnapshot?.title, Object.values(entry.values || {}), Object.values(entry.referenceLabels || {}), workLogListReferenceLabels(entry));
    });
    if (excel?.data) {
      const rows = filterWorkLogReportEntries(matchedRows, filters.data);
      const selected = departmentId && templateId ? reportTemplates.get(JSON.stringify([departmentId, templateId])) : undefined;
      if (rows.length > 10_000) {
        res.status(422).json({ error: 'التقرير يتجاوز 10,000 إنجاز. ضيّق الفترة أو نطاق التقرير ثم أعد التصدير.' }); return;
      }
      const columns = [...new Set(excel.data.columns ?? WORK_LOG_EXCEL_DEFAULT_COLUMNS)];
      const catalog = workLogExcelFields(rows);
      let availableFields = catalog;
      if (excel.data.fieldKeys !== undefined) {
        const keys = new Set(excel.data.fieldKeys);
        availableFields = catalog.filter(field => keys.has(field.key));
        if (excel.data.fields !== undefined || keys.size !== availableFields.length) {
          res.status(400).json({ error: 'تغيّرت الحقول المتاحة. حدّث التقرير وراجع الأعمدة المختارة.' }); return;
        }
      } else if (excel.data.fields !== undefined || excel.data.columns !== undefined) {
        // Older clients select field ids within one explicitly filtered template.
        const ids = new Set(excel.data.fields ?? []);
        if (ids.size && (!selected || [...ids].some(id => !selected.fields.some(field => field.id === id)))) {
          res.status(400).json({ error: 'اختر أعمدة التقرير من الحقول المتاحة للنموذج المحدد.' }); return;
        }
        availableFields = catalog.filter(field => ids.has(field.id));
      }
      if (!columns.length && !availableFields.length) {
        res.status(400).json({ error: 'اختر عمودًا واحدًا على الأقل.' }); return;
      }
      const stationNames = new Map(stationsOf(settings).filter(station => reportDepartments.some(department =>
        moduleAllowed(auth, 'tasks', station.id) && mayReport({ departmentId: department.id, stationId: station.id })))
        .map(station => [station.id, station.name]));
      const departmentNames = new Map(reportDepartments.map(department => [department.id, department.name]));
      const sheet = await makeWorkLogExport(rows, columns, availableFields, { ...filters.data,
        departmentName: departmentId ? departmentNames.get(departmentId) ?? 'القسم المحدد' : undefined,
        templateName: templateId ? selected?.title ?? 'النموذج المحدد' : undefined,
        stationName: filters.data.stationId ? stationNames.get(filters.data.stationId) ?? 'المحطة المحددة' : undefined,
        employeeName: filters.data.employeeId ? employeeNameById.get(filters.data.employeeId) ?? 'الموظف المحدد' : undefined,
      }, { stations: stationNames, departments: departmentNames, employees: employeeNameById }, reportRows);
      if (rule) {
        const current = currentBusinessActor(db, { userId: auth.user.id, sessionId: auth.sessionId }, true);
        const latest = current && workLogMonitoring(db,current);
        if (!latest?.canExport || !latest.rule || latest.rule.version !== rule.version ||
            rows.some(item => !latest.allows(item))) {
          res.status(403).json({ error: 'تغيّر نطاق تقرير سجل العمل. حدّثه قبل التصدير.' }); return;
        }
      }
      if (!sheet) { res.status(422).json({ error: 'محتوى التقرير كبير. قلّل الفترة أو عدد الأعمدة النصية ثم أعد التصدير.' }); return; }
      res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment('madar-work-log.xlsx').send(sheet);
      return;
    }
    res.json({
      ...userScope,
      manageable: [...families, ...manageable.map(department => ({ ...configFor(department), name: department.name }))],
      entries: filters.data.includeRows === '0' ? [] : entries.map(entry => ({
        ...entry, own: entry.employeeId === auth.user.id, ...reviewActions(auth, entry, list),
      })), completed: filters.data.includeRows === '0' ? [] : completed,
      pendingCg: rule && filters.data.includeRows === '0' ? [] : pendingCg,
      reportEmployees, reportTemplates: [...reportTemplates.values()],
      reportStations: monitoring.stations.map(({id,name})=>({id,name})),
      report: workLogReport(matchedRows, filters.data, reportRows),
    });
  };
  router.get('/', reportRequest);
  router.post('/report/excel', reportRequest);
  function canEditConfiguration(auth: AuthContext, departmentId: string, list: readonly Department[]) {
    return departmentId.startsWith(familyPrefix)
      ? managesWorkLogFamilies(auth.user) && isWorkLogStarterFamily(departmentId.slice(familyPrefix.length))
      : workLogDepartments(auth, list, settingsForWork(), true).some(department => department.id === departmentId);
  }

  router.get('/configuration/directory', (req, res) => {
    const auth = req.auth!;
    const departmentId = id.safeParse(req.query.departmentId);
    const list = departments();
    if (!departmentId.success || !canEditConfiguration(auth, departmentId.data, list)) {
      res.status(403).json({ error: 'لا تملك صلاحية إدارة نماذج هذا القسم.' }); return;
    }
    const visibleStations = referenceStations(auth, auth);
    const stations = new Map(visibleStations.map(station => [station.id, stationPlacementLabel(station.id, visibleStations)]));
    const stationIds = new Set(stations.keys());
    const editableDepartments = list.filter(department => {
      const assigned = departmentStationIds(department, list);
      return !department.archived && (assigned ? assigned.some(station => stationIds.has(station)) : stationIds.size > 0);
    });
    const names = new Map(editableDepartments.map(department => [department.id, department.name]));
    const employees = db.listCollection('users').flatMap(row => {
      const user = row.d as User;
      const departmentId = findDepartmentId(user, list);
      if (user.deletedAt || user.isActive === false || !user.stationId || !stations.has(user.stationId) ||
        !departmentId || !names.has(departmentId)) return [];
      return [{ id: row.id, name: user.fullName, departmentId, station: stations.get(user.stationId) }];
    });
    res.json({
      departments: editableDepartments.map(department => ({
        id: department.id, name: department.name,
        stations: departmentStationIds(department, list)?.map(id => stations.get(id)).filter(Boolean).join('، '),
      })),
      employees: employees.sort((a, b) => a.name.localeCompare(b.name, 'ar')),
    });
  });

  router.put('/configuration', (req, res) => {
    const auth = req.auth!;
    const parsed = configuration.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'إعداد النموذج غير صالح.' }); return; }
    const value = parsed.data;
    const list = departments();
    if (!canEditConfiguration(auth, value.departmentId, list)) {
      res.status(403).json({ error: 'لا تملك صلاحية إدارة نماذج هذا القسم.' }); return;
    }
    db.writeRow('workLogConfigs', value.departmentId, value, 0, auth.user.id);
    const configAuditId = newId('aud');
    db.writeRow('auditLogs', configAuditId, {
      id: configAuditId, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role,
      actionType: 'WORK_LOG_CONFIG', targetEntity: 'WORK_LOG', targetId: value.departmentId, severity: 'INFO',
      details: `تحديث نماذج سجل العمل (${value.templates.length} نموذج)`,
      ipAddress: req.ip || 'unknown', timestamp: new Date().toISOString(),
    }, db.positionBounds('auditLogs').min - 1, auth.user.id);
    changed();
    res.json({ success: true });
  });
  router.post('/entries', (req, res) => {
    const auth = req.auth!;
    const parsed = batch.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'دفعة الإنجازات غير صالحة.' }); return; }
    const { workDate, entries, employeeId, offline } = parsed.data;
    if (offline && (offline.userId !== auth.user.id || employeeId && employeeId !== auth.user.id)) {
      res.status(403).json({ error: 'سجّل الدخول إلى حساب صاحب الإنجاز قبل المزامنة.' }); return;
    }
    if (offline && offline.dbId !== db.dbId) {
      res.status(409).json({ error: 'تغيّرت قاعدة البيانات منذ تجهيز السجل على الجهاز.' }); return;
    }
    const requestKey = offline ? 'work-log:submission:' + createHash('sha256').update(auth.user.id + ':' + offline.id).digest('hex') : null;
    const fingerprint = offline ? createHash('sha256').update(JSON.stringify(parsed.data)).digest('hex') : '';
    type Receipt = { fingerprint: string; batchId: string; pendingCount: number; entryIds?: string[] };
    const existingReceipt = requestKey && db.getMeta(requestKey);
    const sendReceipt = (receipt: Receipt) => {
      if (receipt.fingerprint !== fingerprint) { res.status(409).json({ error: 'سبق استخدام معرّف هذه الدفعة مع بيانات أخرى.' }); return; }
      res.json({ batchId: receipt.batchId, pendingCount: receipt.pendingCount, entryIds: receipt.entryIds });
    };
    if (existingReceipt) { sendReceipt(JSON.parse(existingReceipt)); return; }
    const settings = settingsForWork();
    const list = departmentsOf(settings);
    const delegated = employeeId && employeeId !== auth.user.id;
    const target = delegated ? recipient(auth, lookup('users', employeeId), list, settings)
      : { employee: auth.user, department: activeDepartment(auth.user, list) };
    if (!target) { res.status(404).json({ error: 'الموظف غير متاح للتسجيل بالنيابة.' }); return; }
    const { employee, department } = target;
    if (!department) { res.status(400).json({ error: 'قسم الموظف غير صالح.' }); return; }
    const stationId = departmentMemberStation(employee.stationId, department, list);
    if (!moduleAllowed(auth, 'tasks', stationId)) {
      res.status(403).json({ error: 'سجل العمل غير متاح في محطة القسم.' }); return;
    }
    if (offline && offline.departmentId !== department.id) {
      res.status(409).json({ error: 'تغيّر قسم الحساب بعد تجهيز النسخة المحلية. راجع البيانات مع مدير القسم.' }); return;
    }
    const current = configFor(department);
    const templates = current.templates;
    const zone = stationTimeZone(settings?.defaultTimezone) || 'UTC';
    const error = workLogDateError(workDate, current.graceDays, zone, new Date()) ??
      workLogEntriesError(entries, templates);
    if (error) { res.status(400).json({ error }); return; }
    const employeeAuth = delegated ? buildAuthContext(db, employee, auth.sessionId) : auth;
    const checkedEntries = [];
    for (const entry of entries) {
      if (entry.source) {
        const collection = sourceCollections[entry.source.kind];
        if (!mayLink(auth, employeeAuth, collection, lookup(collection, entry.source.id))) {
          res.status(403).json({ error: 'السجل المرتبط غير متاح.' }); return;
        }
      }
      const templateSnapshot = templates.find(value => value.id === entry.templateId)!;
      if (templateSnapshot.fields.some(field => field.managerOnly && Object.hasOwn(entry.values, field.id))) {
        res.status(403).json({ error: 'حقول المراجعة متاحة فقط للمشرف عند اعتماد الإنجاز.' }); return;
      }
      const prepared = prepareFields(auth, employeeAuth, templateSnapshot, entry.values, list, 'submit', workDate);
      if ('error' in prepared) { res.status(403).json({ code: 'work_log_reference_unavailable', error: prepared.error }); return; }
      checkedEntries.push({ entry, templateSnapshot, ...prepared });
    }
    const supervisorId = departmentHead(department.id, list);
    const supervisor = supervisorId && lookup('users', supervisorId);
    const eligibleSupervisor = supervisor && supervisor.isActive !== false && !supervisor.deletedAt ? supervisor : undefined;
    const batchId = newId('worklog');
    const result = db.transaction(() => {
      const prior = requestKey && db.lockMeta(requestKey, '');
      if (prior) return { receipt: JSON.parse(prior) as Receipt, replay: true };
      const keys = checkedEntries.flatMap(({ entry }) => entry.source && ['task', 'media'].includes(entry.source.kind)
        ? [JSON.stringify([entry.templateId, entry.source.kind, entry.source.id])] : []);
      if (keys.length) {
        db.lockMeta('work-log:source:' + JSON.stringify([employee.id, workDate]), '');
        const unique = new Set(keys);
        if (unique.size !== keys.length || db.listCollection('workLogEntries').some(({ d }) =>
          d.employeeId === employee.id && d.departmentId === department.id && d.stationId === stationId && d.workDate === workDate &&
          !d.deletedAt && d.status !== 'returned' && d.source && !d.delivery &&
          unique.has(JSON.stringify([d.templateId, d.source.kind, d.source.id])))) return { duplicate: true } as const;
      }
      const taskLinks = checkedEntries.filter(item => item.templateSnapshot.profile === 'photography' && item.entry.source?.kind === 'task')
        .map(item => item.entry.source!.id);
      if (taskLinks.length) {
        const uniqueLinks = new Set(taskLinks);
        if (uniqueLinks.size !== taskLinks.length || db.listCollection('workLogEntries').some(({ d }) =>
          d.employeeId === employee.id && d.workDate === workDate && d.status !== 'returned' && d.templateSnapshot?.profile === 'photography' &&
          d.source?.kind === 'task' && uniqueLinks.has(d.source.id))) return null;
      }
      const hasFocus = checkedEntries.some(item => workLogFocusIds(item.templateSnapshot, item.values).length);
      if (hasFocus) {
        const catalog = readWorkFocusCatalog(db, true);
        for (const item of checkedEntries) {
          const verified = prepareFields(auth, employeeAuth, item.templateSnapshot, item.values, list, 'submit', workDate, undefined, catalog);
          if ('error' in verified) return { focusError: verified.error } as const;
        }
      }
      let pending = 0;
      const entryIds: string[] = [];
      for (const { entry, templateSnapshot, values, referenceLabels, referenceListLabels } of checkedEntries) {
        const status: WorkLogReviewStatus = current.requireApproval || templateSnapshot.reviewRequired ||
          templateSnapshot.fields.some(field => field.managerOnly) ? 'pending' : 'recorded';
        if (status === 'pending') pending++;
        const entryId = newId('work');
        entryIds.push(entryId);
        const focusIds = workLogFocusIds(templateSnapshot, values);
        db.writeRow('workLogEntries', entryId, { ...entry, values, ...(focusIds.length && { workFocusIds: focusIds }),
          ...(Object.keys(referenceLabels).length && { referenceLabels }),
          ...(Object.keys(referenceListLabels).length && { referenceListLabels }), id: entryId, batchId, status, workDate,
          stationId, departmentId: department.id, employeeId: employee.id,
          employeeName: employee.fullName, recordedById: auth.user.id, recordedByName: auth.user.fullName,
          supervisorId: eligibleSupervisor?.id, supervisorName: eligibleSupervisor?.fullName,
          createdAt: new Date().toISOString(), templateSnapshot }, 0, auth.user.id);
      }
      if (pending) {
        const batchLabel = 'بنود بانتظار الاعتماد: ' + pending + ' · ' + workDate;
        notifyWorkLogReviewers(db, { departmentId: department.id, stationId,
          employeeId: employee.id, employeeName: employee.fullName }, 'إنجازات بانتظار اعتماد القسم', batchLabel,
          entryIds.length === 1 ? { entryId: entryIds[0] } : undefined);
        if (delegated) notifyWorkLogPending(db, employee.id, batchLabel);
      }
      const entryAuditId = newId('aud');
      db.writeRow('auditLogs', entryAuditId, {
        id: entryAuditId, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role,
        actionType: 'WORK_LOG_CREATE', targetEntity: 'WORK_LOG', targetId: batchId, severity: 'INFO',
        details: `توثيق ${checkedEntries.length} إنجاز لـ ${employee.fullName} بتاريخ ${workDate}`,
        ipAddress: req.ip || 'unknown', timestamp: new Date().toISOString(),
      }, db.positionBounds('auditLogs').min - 1, auth.user.id);
      const receipt = { fingerprint, batchId, pendingCount: pending, entryIds };
      if (requestKey) db.setMeta(requestKey, JSON.stringify(receipt));
      return { receipt, replay: false };
    });
    if (result === null) { res.status(409).json({ error: 'هذه المهمة مرتبطة بإنجاز تصوير لهذا الموظف في التاريخ نفسه.' }); return; }
    if ('duplicate' in result) { res.status(409).json({ error: 'تكرّر المصدر نفسه في نموذج الموظف لهذا اليوم. راجع الإنجازات المسجّلة.' }); return; }
    if ('focusError' in result) { res.status(409).json({ error: result.focusError }); return; }
    if (result.replay) { sendReceipt(result.receipt); return; }
    changed();
    res.status(201).json({ batchId, pendingCount: result.receipt.pendingCount, entryIds: result.receipt.entryIds });
  });
  const entryVersion = z.number().int().positive();
  const childEditPayload = z.strictObject({
    version: entryVersion,
    reason: z.string().trim().min(1).max(500),
    values: z.record(id, z.string().max(WORK_LOG_LONG_TEXT_MAX))
      .refine(values => Object.keys(values).length > 0 && Object.keys(values).length <= WORK_LOG_MAX_FIELDS),
  });

  router.patch('/child-achievements/:id/edit', (req, res) => {
    const { user, sessionId } = req.auth!;
    const parsed = childEditPayload.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'اكتب سبب التعديل وحدّد نسخة الإنجاز والحقول المعدّلة.' }); return; }
    const { version, reason, values } = parsed.data;
    const result = db.transaction(() => {
      const auth = currentBusinessActor(db, { userId: user.id, sessionId }, true);
      if (!auth || !moduleAllowed(auth, 'tasks') || !auth.can('tasks.view') || !childWorkActions(auth).edit) return { code: 404 };
      const settings = settingsForWork();
      const row = db.getRow('workLogEntries', String(req.params.id));
      if (!row || !sharedChildRecord(auth, row, departmentsOf(settings), settings)) return { code: 404 };
      if (row.v !== version) return { code: 409 };
      const stored = row.d;
      const snapshot = stored.templateSnapshot as WorkLogTemplate | undefined;
      if (!snapshot?.id || !Array.isArray(snapshot.fields)) return { code: 409 };
      const fields = childEditFields(stored);
      const allowed = new Map(fields.map(field => [field.id, field]));
      const pairs = Object.entries(values).map(([key, value]) => [key, value.trim()] as const);
      if (pairs.some(([key, value]) => {
        const field = allowed.get(key);
        return !field || (field.required && !value) || (field.kind === 'text' && value.length > 4_000);
      })) return { code: 400, error: 'عدّل حقول النص الظاهرة فقط، وأكمل الحقول المطلوبة.' };
      const changes = pairs.filter(([key, value]) => allowed.get(key)!.value !== value);
      if (!changes.length) return { code: 400, error: 'لم يتغير أي حقل.' };
      const nextValues = { ...stored.values, ...Object.fromEntries(changes) };
      if (workLogEntriesError([{ templateId: snapshot.id, values: nextValues }], [snapshot])) {
        return { code: 400, error: 'تعذّر التحقق من حقول الإنجاز. راجع القسم المختص.' };
      }
      const now = new Date().toISOString();
      const next = { ...stored, values: nextValues, updatedAt: now, status: 'pending',
        note: undefined, reviewedBy: undefined, reviewedByName: undefined, reviewedAt: undefined };
      db.recordHistory('workLogEntries', row.id, row.v, stored, auth.user.id, auth.user.fullName);
      db.writeRow('workLogEntries', row.id, next, row.p, auth.user.id);
      const summary = [snapshot.title, stored.workDate].filter(Boolean).join(' · ');
      if (stored.status === 'approved') notifyWorkLogReviewers(db, next, 'إنجاز مصحّح بانتظار الاعتماد', summary, { entryId: row.id });
      writeNotification(db, { userId: stored.employeeId, senderId: auth.user.id, title: 'تم تصحيح إنجازك',
        message: summary, category: 'assignment', linkUrl: '/work-log' });
      const auditId = newId('aud');
      db.writeRow('auditLogs', auditId, {
        id: auditId, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role,
        actionType: 'WORK_LOG_CORRECTED', targetEntity: 'WORK_LOG', targetId: row.id, severity: 'INFO',
        details: `تعديل إنجاز من رئيس القسم الرئيسي بالنيابة · ${changes.map(([key]) => allowed.get(key)!.label).join('، ')} · ${reason}`,
        ipAddress: req.ip || 'unknown', timestamp: now,
      }, db.positionBounds('auditLogs').min - 1, auth.user.id);
      return { code: 200 };
    });
    if (result.code === 200) changed();
    res.status(result.code).json(result.code === 200 ? { success: true, pending: true } : {
      error: result.error ?? (result.code === 409 ? 'تغيّر الإنجاز. حدّث السجل وأعد المحاولة.' : 'الإنجاز غير متاح للتعديل.'),
    });
  });

  const saveEntry = z.object({ version: entryVersion, values: fieldValues });
  const deleteEntry = z.object({ version: entryVersion,reason:z.string().trim().max(500).optional() });
  function prepareEntryChanges(auth: AuthContext, stored: StoredReferenceFields & { workDate: string },
    snapshot: WorkLogTemplate, values: Record<string, WorkLogFieldValue>, list: Department[], allowInactive = false) {
    if (Object.keys(values).some(key => !snapshot.fields.some(field => field.id === key && !field.managerOnly && field.kind !== 'duration'))) {
      return { code: 400, error: 'عدّل حقول الإدخال في النموذج فقط.' };
    }
    const merged = { ...stored.values, ...values };
    const error = workLogEntriesError([{ templateId: snapshot.id, values: merged }], [snapshot]);
    if (error) return { code: 400, error };
    const employee = lookup('users', stored.employeeId);
    if (!employee || (!allowInactive && (employee.deletedAt || employee.isActive === false))) return { code: 409, error: 'حساب الموظف غير متاح.' };
    const employeeAuth = employee.id === auth.user.id ? auth : buildAuthContext(db, employee, auth.sessionId);
    const catalog = workLogFocusIds(snapshot, merged).length ? readWorkFocusCatalog(db, true) : undefined;
    const prepared = prepareFields(auth, employeeAuth, snapshot, merged, list, 'submit', stored.workDate, stored, catalog);
    if ('error' in prepared) return { code: 403, error: prepared.error };
    for (const field of snapshot.fields) {
      if (!field.managerOnly || workLogReferenceDepartment(snapshot, field, stored.values ?? {}) !== workLogReferenceDepartment(snapshot, field, merged)) continue;
      if (Object.hasOwn(stored.values ?? {}, field.id)) prepared.values[field.id] = stored.values[field.id];
      if (Object.hasOwn(stored.referenceLabels ?? {}, field.id)) prepared.referenceLabels[field.id] = stored.referenceLabels[field.id];
      if (Object.hasOwn(stored.referenceListLabels ?? {}, field.id)) prepared.referenceListLabels[field.id] = stored.referenceListLabels[field.id];
    }
    const focusIds = workLogFocusIds(snapshot, prepared.values);
    return { prepared: { ...prepared, workFocusIds: focusIds.length ? focusIds : undefined } };
  }

  function duplicatePhotographyEntry(stored: { status: WorkLogReviewStatus; templateSnapshot?: WorkLogTemplate;
    employeeId: string; workDate: string; source?: { kind: string; id: string } }, rowId: string) {
    return stored.status === 'returned' && stored.templateSnapshot?.profile === 'photography' && stored.source?.kind === 'task' &&
      db.listCollection('workLogEntries').some(({ id, d }) =>
        id !== rowId && d.employeeId === stored.employeeId && d.workDate === stored.workDate && d.status !== 'returned' &&
        d.templateSnapshot?.profile === 'photography' && d.source?.kind === 'task' && d.source.id === stored.source?.id);
  }

  router.patch('/entries/:id', (req, res) => {
    const auth = req.auth!;
    const parsed = saveEntry.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'تعديلات الإنجاز غير صالحة.' }); return; }
    const list = departments();
    const result = db.transaction<{ code: number; error?: string }>(() => {
      const row = db.getRow('workLogEntries', String(req.params.id));
      if (!row || !canChangeEntry(auth, row.d, list)) return { code: 404 };
      if (row.v !== parsed.data.version) return { code: 409 };
      const stored = row.d;
      const snapshot = stored.templateSnapshot as WorkLogTemplate | undefined;
      if (!snapshot) return { code: 409, error: 'تعذّر فتح نموذج الإنجاز المحفوظ.' };
      const values = parsed.data.values;
      const validation = prepareEntryChanges(auth, stored, snapshot, values, list);
      if (!validation.prepared) return { code: validation.code, error: validation.error };
      const { prepared } = validation;
      if (duplicatePhotographyEntry(stored, row.id)) {
        return { code: 409, error: 'هذه المهمة مرتبطة بإنجاز تصوير آخر لهذا الموظف في التاريخ نفسه.' };
      }
      const resubmitted = stored.status === 'returned';
      db.writeRow('workLogEntries', row.id, {
        ...stored, ...prepared, updatedAt: new Date().toISOString(),
        ...(resubmitted && { status: 'pending', note: undefined, reviewedBy: undefined, reviewedByName: undefined, reviewedAt: undefined }),
      }, 0, auth.user.id);
      if (resubmitted) notifyWorkLogReviewers(db, stored, 'إنجاز معاد بانتظار الاعتماد', snapshot.title + ' · ' + stored.workDate, { entryId: row.id });
      return { code: 200 };
    });
    if (result.code === 200) changed();
    res.status(result.code).json(result.code === 200 ? { success: true } : {
      error: result.error ?? (result.code === 409 ? 'تغيّر الإنجاز. حدّث السجل وأعد المحاولة.' : 'الإنجاز غير متاح للتعديل.'),
    });
  });

  const correctionPayload = z.object({
    version: entryVersion, departmentId: id.optional(), values: fieldValues.optional(),
    reason: z.string().trim().min(1).max(500),
  }).strict();

  router.patch('/entries/:id/correction', (req, res) => {
    const { user, sessionId } = req.auth!;
    const parsed = correctionPayload.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'اكتب سبب التصحيح وتحقق من التعديلات.' }); return; }
    const { version, departmentId, values, reason } = parsed.data;
    const result = db.transaction<{ code: number; error?: string; pending?: boolean; departmentName?: string }>(() => {
      const auth = currentBusinessActor(db, { userId: user.id, sessionId }, true);
      if (!auth || !moduleAllowed(auth, 'tasks') || !auth.can('tasks.view')) return { code: 404 };
      const list = departments();
      const row = db.getRow('workLogEntries', String(req.params.id));
      if (!row || !canCorrectEntry(auth, row.d, list)) return { code: 404, error: 'الإنجاز غير متاح للتصحيح.' };
      if (row.v !== version) return { code: 409, error: 'تغيّر الإنجاز. حدّث السجل وأعد المحاولة.' };
      const stored = row.d;
      const snapshot = stored.templateSnapshot as WorkLogTemplate | undefined;
      if (!snapshot) return { code: 409, error: 'تعذّر فتح نموذج الإنجاز المحفوظ.' };
      const moving = !!departmentId && departmentId !== stored.departmentId;
      const destination = moving ? list.find(department => department.id === departmentId) : undefined;
      if (moving && (!destination || !correctionDepartmentAllowed(auth, destination, stored.stationId, list))) {
        return { code: 403, error: 'لا يمكنك نقل الإنجاز إلى هذا القسم ضمن المحطة المسجّلة.' };
      }
      const fieldChanges = Object.fromEntries(Object.entries(values ?? {}).filter(([key, value]) =>
        !Object.hasOwn(stored.values ?? {}, key) || JSON.stringify(stored.values[key]) !== JSON.stringify(value)));
      const hasChanges = Object.keys(fieldChanges).length > 0;
      if (!hasChanges && !destination) return { code: 400, error: 'عدّل حقلًا أو اختر قسمًا آخر قبل الحفظ.' };
      const validation = hasChanges ? prepareEntryChanges(auth, stored, snapshot, fieldChanges, list, true) : undefined;
      if (validation && !validation.prepared) return { code: validation.code, error: validation.error };
      if (duplicatePhotographyEntry(stored, row.id)) {
        return { code: 409, error: 'هذه المهمة مرتبطة بإنجاز تصوير آخر لهذا الموظف في التاريخ نفسه.' };
      }

      const headId = destination && departmentHead(destination.id, list);
      const head = headId ? lookup('users', headId) : undefined;
      const supervisor = head && head.isActive !== false && !head.deletedAt ? head : undefined;
      const pending = stored.status !== 'recorded' || !!destination && (!!configFor(destination).requireApproval ||
        snapshot.reviewRequired || snapshot.fields.some(field => field.managerOnly));
      const now = new Date().toISOString();
      const next = {
        ...stored, ...validation?.prepared, updatedAt: now,
        ...(destination && { departmentId: destination.id, supervisorId: supervisor?.id, supervisorName: supervisor?.fullName }),
        ...(pending && { status: 'pending', note: undefined, reviewedBy: undefined, reviewedByName: undefined, reviewedAt: undefined }),
      };
      db.writeRow('workLogEntries', row.id, next, row.p, auth.user.id);
      const summary = snapshot.title + ' · ' + stored.workDate;
      if (pending) notifyWorkLogReviewers(db, next, 'إنجاز مصحّح بانتظار الاعتماد', summary, { entryId: row.id });
      const employee = lookup('users', stored.employeeId);
      if (employee && employee.id !== auth.user.id && employee.isActive !== false && !employee.deletedAt) {
        writeNotification(db, { userId: employee.id, senderId: auth.user.id, title: 'تم تصحيح إنجازك',
          message: [summary, destination?.name].filter(Boolean).join(' · '), category: 'assignment', linkUrl: '/work-log' });
      }
      const from = list.find(department => department.id === stored.departmentId)?.name ?? stored.departmentId;
      const location = destination ? `${from} (${stored.departmentId}) إلى ${destination.name} (${destination.id})` : from;
      const fieldLabels = snapshot.fields.filter(field => Object.hasOwn(fieldChanges, field.id)).map(field => field.label);
      const changeSummary = [...(fieldLabels.length ? ['الحقول المعدّلة · ' + fieldLabels.join('، ')] : []), reason].join(' · ');
      const auditId = newId('aud');
      db.writeRow('auditLogs', auditId, {
        id: auditId, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role,
        actionType: 'WORK_LOG_CORRECTED', targetEntity: 'WORK_LOG', targetId: row.id, severity: 'INFO',
        details: `تصحيح إنجاز بتاريخ ${stored.workDate} · ${location} · ${changeSummary}`,
        ipAddress: req.ip || 'unknown', timestamp: now,
      }, db.positionBounds('auditLogs').min - 1, auth.user.id);
      return { code: 200, pending, departmentName: destination?.name };
    });
    if (result.code === 200) changed();
    res.status(result.code).json(result.code === 200 ? {
      success: true, pending: result.pending, departmentName: result.departmentName,
    } : { error: result.error });
  });

  const trashScope=(auth:AuthContext,entry:ManualEntry,list:Department[]) =>
    auth.can('workLog.view_duplicate_trash')&&!!entry.employeeId&&!!entry.departmentId&&!entry.deletedAt&&reviewable(auth,entry,list);
  const originalForRestore=(auth:AuthContext,data:ManualEntry,originalId:string,list:Department[])=>{
    const original=db.getRow('workLogEntries',originalId);
    return original&&original.d.employeeId===data.employeeId&&original.d.departmentId===data.departmentId&&
      entryStation(original.d,list)===entryStation(data,list)&&trashScope(auth,original.d,list)&&
      (original.d.status==='approved'||removable(original.d))?original:undefined;
  };
  router.get('/duplicate-trash',(req,res)=>{
    const auth=req.auth!;
    if(!auth.can('workLog.view_duplicate_trash'))return res.status(403).json({error:'سلة الإنجازات غير متاحة لهذا الحساب.'});
    const q=z.object({cursor:z.string().max(1500).optional()}).strict().safeParse(req.query);
    if(!q.success)return res.status(400).json({error:'مؤشر الصفحة غير صالح.'});
    let after=q.data.cursor?readDuplicateTrashCursor(db,auth,q.data.cursor):null;
    if(q.data.cursor&&!after)return res.status(409).json({error:'تغيّر السجل. حدّث السلة.'});
    const list=departments(),findFocus=makeWorkFocusLookup(db);
    const cutoff=new Date(Date.now()-DUPLICATE_TRASH_DAYS*86400000).toISOString();
    const rows=db.workLogTombstonePage(cutoff,after??null,100);
    const items=[];
    let scanned=0;
    for(const row of rows){
      scanned++;after={at:row.deletedAt,id:row.id};
      const d=row.data as ManualEntry;
      if(!d||!trashScope(auth,d,list))continue;
      const proof=verifyDuplicateDeletion(db,row,entryStation(d,list));
      if(!proof)continue;
      const original=originalForRestore(auth,d,proof.originalId,list);
      items.push({id:row.id,version:row.version,status:d.status,workDate:proof.data.workDate,deletedAt:proof.deletedAt,
        title:proof.data.templateSnapshot?workLogEntryTitle(redactReferenceFields(auth,proof.data as Parameters<typeof redactReferenceFields>[1],list,findFocus)):'إنجاز سابق',
        employeeName:proof.data.employeeName||'موظف',reason:proof.reason,departmentId:d.departmentId,
        ...(original&&{originalId:original.id,originalVersion:original.v,
          originalTitle:original.d.templateSnapshot?workLogEntryTitle(redactReferenceFields(auth,original.d,list,findFocus)):'إنجاز أصلي'}),
        canRestore:!!original&&auth.can('workLog.restore_duplicate')});
      if(items.length>=25)break;
    }
    const more=scanned<rows.length||rows.length===100;
    return res.json({items,retentionDays:DUPLICATE_TRASH_DAYS,complete:!more,
      ...(more&&after&&{nextCursor:duplicateTrashCursor(db,auth,after.at,after.id)})});
  });
  const restoreDuplicatePayload=z.object({version:entryVersion,originalVersion:entryVersion,reason:z.string().trim().min(3).max(500)}).strict();
  router.post('/entries/:id/restore-duplicate',(req,res)=>{
    const {user,sessionId}=req.auth!;
    const parsed=restoreDuplicatePayload.safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:'حدّث السجل واكتب سبب الاستعادة من 3 إلى 500 حرف.'});
    const result=db.transaction(()=>{
      const auth=currentBusinessActor(db,{userId:user.id,sessionId},true);
      const unavailable={code:404,error:'الإنجاز غير متاح للاستعادة ضمن نطاقك.'};
      if(!auth||!auth.can('workLog.restore_duplicate')||!moduleAllowed(auth,'tasks'))return unavailable;
      const row=db.getWorkLogTombstone(String(req.params.id));
      if(!row)return unavailable;
      const d=row.data as ManualEntry,list=departments();
      if(!d||!trashScope(auth,d,list)||!removable(d))return unavailable;
      const station=entryStation(d,list);
      const proof=verifyDuplicateDeletion(db,row,station);
      if(!proof||!exactRestorableProof(db,row)||!d.stationId)return unavailable;
      const original=originalForRestore(auth,d,proof.originalId,list);
      if(!original)return unavailable;
      if(row.version!==parsed.data.version||original.v!==parsed.data.originalVersion)return {code:409,error:'تغيّر أحد السجلين. حدّث السلة.'};
      db.lockMeta('work-log:source:'+JSON.stringify([d.employeeId,proof.data.workDate]),'');
      const candidates=db.workLogEntriesForEmployeeDay(d.employeeId,proof.data.workDate);
      if(candidates.length>=201||candidates.some(candidate=>duplicateRestoreConflict(proof.data,candidate.d,station,entryStation(candidate.d,list))))
        return {code:409,error:'توجد إنجازات متعارضة أو تعذر التحقق من عدم التكرار. لم تُستعد المادة.'};
      const employee=lookup('users',d.employeeId),department=employee&&activeDepartment(employee,list);
      if(!employee?.isActive||employee.deletedAt||!department||department.id!==d.departmentId||departmentMemberStation(employee.stationId,department,list)!==station)
        return {code:409,error:'الموظف أو القسم أو المحطة غير متاح حاليًا.'};
      const restored=db.writeRow('workLogEntries',row.id,proof.data,row.position,auth.user.id);
      recordAuditEntry(db,auth.user,'WORK_LOG_DUPLICATE_RESTORED','WORK_LOG',row.id,'INFO',
        ['استعادة '+row.id,'بقي الأصل '+original.id,'من نسخة '+row.version,'إلى نسخة '+restored.v,'سبب الحذف '+proof.reason,'سبب الاستعادة '+parsed.data.reason].join(' · '),req.ip);
      return {code:200,error:undefined};
    });
    if(result.code===200)changed();
    return res.status(result.code).json(result.code===200?{success:true}:{error:result.error});
  });


  const generalTrashScope=(auth:AuthContext,entry:ManualEntry,list:Department[])=>{
    const member=lookup('users',entry.employeeId) as User|undefined;
    const department=member&&activeDepartment(member,list);
    const station=entryStation(entry,list);
    return auth.can('workLog.view_trash')&&!assignedWorkOnly(auth.can)&&!entry.deletedAt&&!!member?.isActive&&!member.deletedAt&&
      !!department&&department.id===entry.departmentId&&!!station&&departmentMemberStation(member.stationId,department,list)===station&&
      moduleAllowed(auth,'tasks',station)&&stationInAccountScope(auth.user,station,settingsForWork())&&(entry.employeeId===auth.user.id||reviewable(auth,entry,list));
  };
  const verifiedTrash=(auth:AuthContext,row:NonNullable<ReturnType<NewsroomDatabase['getWorkLogTombstone']>>,list:Department[])=>{
    const d=row.data as ManualEntry;
    if(!d||!removable(d))return;
    const general=generalTrashScope(auth,d,list),legacy=trashScope(auth,d,list);
    const station=entryStation(d,list);
    if(general){
      const ordinary=verifyOrdinaryDeletion(db,row,station);
      if(ordinary)return {kind:'ordinary' as const,proof:ordinary,original:undefined,canRestore:ordinary.restorable&&!!d.stationId&&auth.can('workLog.restore_trash')};
    }
    if(!general&&!legacy)return;
    const duplicate=verifyDuplicateDeletion(db,row,station);
    if(!duplicate)return;
    const original=db.getRow('workLogEntries',duplicate.originalId);
    const readable=original&&original.d.employeeId===d.employeeId&&original.d.departmentId===d.departmentId&&entryStation(original.d,list)===station&&
      (generalTrashScope(auth,original.d,list)||trashScope(auth,original.d,list))&&(original.d.status==='approved'||removable(original.d))?original:undefined;
    return {kind:'duplicate' as const,proof:{...duplicate,deletedByName:db.listAuditEntriesForTarget('WORK_LOG',row.id,20).find(r=>r.d.actionType==='WORK_LOG_DUPLICATE_DELETED')?.d.userName??null},
      original:readable,canRestore:!!readable&&!!d.stationId&&exactRestorableProof(db,row)&&(general&&auth.can('workLog.restore_trash')||legacy&&auth.can('workLog.restore_duplicate'))};
  };
  router.get('/trash',(req,res)=>{
    const auth=req.auth!;
    if(!auth.can('workLog.view_trash')&&!auth.can('workLog.view_duplicate_trash'))return res.status(403).json({error:'سلة الإنجازات غير متاحة لهذا الحساب.'});
    const q=z.object({cursor:z.string().max(1500).optional(),employeeId:id.optional(),departmentId:id.optional(),stationId:id.optional(),
      from:z.iso.date().optional(),to:z.iso.date().optional(),kind:z.enum(['ordinary','duplicate']).optional()}).strict()
      .refine(f=>!f.from||!f.to||f.from<=f.to).safeParse(req.query);
    if(!q.success)return res.status(400).json({error:'مرشحات المحذوفات غير صالحة.'});
    const f=q.data;let after=f.cursor?readDuplicateTrashCursor(db,auth,f.cursor):null;
    if(f.cursor&&!after)return res.status(409).json({error:'تغيّر السجل. حدّث السلة.'});
    const list=departments(),findFocus=makeWorkFocusLookup(db);
    const rows=db.workLogTombstonePage(new Date(Date.now()-DUPLICATE_TRASH_DAYS*86400000).toISOString(),after??null,100);
    const items=[];let scanned=0;
    for(const row of rows){
      scanned++;after={at:row.deletedAt,id:row.id};
      const proof=verifiedTrash(auth,row,list);if(!proof)continue;
      const d=proof.proof.data,station=entryStation(d as ManualEntry,list);
      const day=stationWall(Date.parse(row.deletedAt),zone()).date;
      if(f.employeeId&&f.employeeId!==d.employeeId||f.departmentId&&f.departmentId!==d.departmentId||f.stationId&&f.stationId!==station||
        f.kind&&f.kind!==proof.kind||f.from&&day<f.from||f.to&&day>f.to)continue;
      const original=proof.original;
      items.push({id:row.id,version:row.version,kind:proof.kind,status:d.status,workDate:d.workDate,deletedAt:row.deletedAt,
        title:d.templateSnapshot?workLogEntryTitle(redactReferenceFields(auth,d as Parameters<typeof redactReferenceFields>[1],list,findFocus)):'إنجاز سابق',
        reason:proof.proof.reason,deletedBy:proof.proof.deletedBy,deletedByName:proof.proof.deletedByName,
        employeeId:d.employeeId,employeeName:d.employeeName||'موظف',departmentId:d.departmentId,stationId:station,
        ...(original&&{originalId:original.id,originalVersion:original.v,originalTitle:original.d.templateSnapshot?workLogEntryTitle(redactReferenceFields(auth,original.d,list,findFocus)):'إنجاز أصلي'}),
        canRestore:proof.canRestore});
      if(items.length>=25)break;
    }
    const more=scanned<rows.length||rows.length===100;
    const scopedEmployees=db.listCollection('users').map(r=>r.d as User).flatMap(employee=>{
      const department=activeDepartment(employee,list),station=department&&departmentMemberStation(employee.stationId,department,list);
      if(!employee.isActive||employee.deletedAt||!department||!station)return [];
      const entry={employeeId:employee.id,departmentId:department.id,stationId:station,status:'recorded' as const};
      if(!generalTrashScope(auth,entry,list)&&!trashScope(auth,entry,list))return [];
      return [{id:employee.id,name:employee.fullName,departmentId:department.id,stationId:station}];
    }).sort((a,b)=>a.name.localeCompare(b.name,'ar')||a.id.localeCompare(b.id));
    const departmentsInScope=new Set(scopedEmployees.map(e=>e.departmentId)),stationsInScope=new Set(scopedEmployees.map(e=>e.stationId));
    const options={employees:scopedEmployees.slice(0,500),departments:list.filter(d=>departmentsInScope.has(d.id)).map(d=>({id:d.id,name:d.name})),
      stations:stationsOf(settingsForWork()).filter(s=>stationsInScope.has(s.id)).map(s=>({id:s.id,name:s.name})),partial:scopedEmployees.length>500};
    res.json({items,options,retentionDays:DUPLICATE_TRASH_DAYS,complete:!more,...(more&&after&&{nextCursor:duplicateTrashCursor(db,auth,after.at,after.id)})});
  });
  const restoreGeneral=z.object({version:entryVersion,originalVersion:entryVersion.optional(),reason:z.string().trim().min(3).max(500)}).strict();
  router.post('/entries/:id/restore',(req,res)=>{
    const parsed=restoreGeneral.safeParse(req.body),{user,sessionId}=req.auth!;
    if(!parsed.success)return res.status(400).json({error:'حدّث السجل واكتب سبب الاستعادة.'});
    const result=db.transaction(()=>{
      const unavailable={code:404,error:'الإنجاز غير متاح للاستعادة ضمن نطاقك.'};
      const auth=currentBusinessActor(db,{userId:user.id,sessionId},true);
      if(!auth||!moduleAllowed(auth,'tasks'))return unavailable;
      const row=db.getWorkLogTombstone(String(req.params.id)),list=departments();
      if(!row)return unavailable;
      const proof=verifiedTrash(auth,row,list);
      if(!proof||!proof.canRestore||!generalTrashScope(auth,proof.proof.data as ManualEntry,list)&&proof.kind==='ordinary')return unavailable;
      if(row.version!==parsed.data.version||proof.kind==='duplicate'&&proof.original?.v!==parsed.data.originalVersion)return {code:409,error:'تغيّر السجل أو الأصل. حدّث السلة.'};
      const d=proof.proof.data,station=entryStation(d as ManualEntry,list);
      const employee=lookup('users',d.employeeId) as User|undefined,department=employee&&activeDepartment(employee,list);
      if(!employee?.isActive||employee.deletedAt||!department||department.id!==d.departmentId||!station||
        departmentMemberStation(employee.stationId,department,list)!==station)return {code:409,error:'تغير نطاق الموظف أو القسم أو المحطة.'};
      db.lockMeta('work-log:source:'+JSON.stringify([d.employeeId,d.workDate]),'');
      const candidates=db.workLogEntriesForEmployeeDay(d.employeeId,d.workDate);
      if(candidates.length>=201||candidates.some(c=>duplicateRestoreConflict(d,c.d,station,entryStation(c.d,list))))return {code:409,error:'توجد إنجازات متعارضة أو لا يمكن التحقق من عدم التكرار.'};
      const restored=db.writeRow('workLogEntries',row.id,d,row.position,auth.user.id);
      recordAuditEntry(db,auth.user,proof.kind==='duplicate'?'WORK_LOG_DUPLICATE_RESTORED':'WORK_LOG_RESTORED','WORK_LOG',row.id,'INFO',
        ['استعادة '+row.id,'من نسخة '+row.version,'إلى نسخة '+restored.v,'سبب الاستعادة '+parsed.data.reason].join(' · '),req.ip);
      return {code:200,error:undefined};
    });
    if(result.code===200)changed();
    res.status(result.code).json(result.code===200?{success:true}:{error:result.error});
  });

  // The supervisor selects the surviving entry. No guessed match and no automatic or bulk deletion.
  router.get('/entries/:id/duplicate-candidates', (req, res) => {
    const auth = req.auth!;
    const list = departments();
    const target = db.getRow('workLogEntries', String(req.params.id));
    if (!target || !duplicateScope(auth, target.d, list)) {
      res.status(404).json({ error: 'الإنجاز غير متاح لحذف التكرار.' }); return;
    }
    if (!removable(target.d)) {
      res.status(409).json({ error: 'أعد الإنجاز المعتمد للتعديل أولًا.' }); return;
    }
    const findFocus = makeWorkFocusLookup(db);
    const items = db.workLogEntriesForEmployee(target.d.employeeId, target.d.departmentId)
      .filter(row => matchingOriginal(auth, target, row, list))
      .map(({ id, v, d }) => ({
        id, version: v, workDate: d.workDate, createdAt: d.createdAt, status: d.status,
        title: d.templateSnapshot ? workLogEntryTitle(redactReferenceFields(auth, d, list, findFocus)) : 'إنجاز سابق',
      }))
      .sort((a, b) => Number(b.workDate === target.d.workDate) - Number(a.workDate === target.d.workDate) ||
        String(b.workDate).localeCompare(String(a.workDate)) || String(b.createdAt).localeCompare(String(a.createdAt)) ||
        a.id.localeCompare(b.id));
    res.json({ items });
  });

  const duplicatePayload = z.object({
    version: entryVersion, originalId: id, originalVersion: entryVersion,
    reason: z.string().trim().min(3).max(500).transform(value => value.replace(/\s+/g, ' ')),
  }).strict();
  router.post('/entries/:id/delete-duplicate', (req, res) => {
    const { user, sessionId } = req.auth!;
    const parsed = duplicatePayload.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'حدّد الإنجاز الأصلي واكتب سبب الحذف من 3 إلى 500 حرف.' }); return;
    }
    const { version, originalId, originalVersion, reason } = parsed.data;
    const result = db.transaction(() => {
      const auth = currentBusinessActor(db, { userId: user.id, sessionId }, true);
      const unavailable = { code: 404, error: 'تعذّر التحقق من السجلين ضمن نطاق إشرافك.' };
      if (!auth || !moduleAllowed(auth, 'tasks') || !auth.can('tasks.view')) return unavailable;
      const list = departments();
      const target = db.getRow('workLogEntries', String(req.params.id));
      if (!target || !duplicateScope(auth, target.d, list)) return unavailable;
      const original = db.getRow('workLogEntries', originalId);
      if (!original || !matchingOriginal(auth, target, original, list)) return unavailable;
      if (target.v !== version || original.v !== originalVersion)
        return { code: 409, error: 'تغيّر أحد السجلين. حدّث القائمة ثم راجع اختيارك.' };
      if (!removable(target.d)) return { code: 409, error: 'أعد الإنجاز المعتمد للتعديل أولًا.' };
      const data = target.d;
      db.recordHistory('workLogEntries', target.id, target.v, data, auth.user.id, auth.user.fullName);
      db.deleteRow('workLogEntries', target.id, auth.user.id);
      const details = [
        'حُذف المكرّر ' + target.id, 'بقي الأصل ' + original.id,
        'الموظف ' + data.employeeId, 'القسم ' + data.departmentId, 'المحطة ' + (entryStation(data, list) || 'غير محدّدة'),
        'تاريخ الإنجاز ' + data.workDate, 'السبب ' + reason,
      ].join(' · ');
      recordAuditEntry(db, auth.user, 'WORK_LOG_DUPLICATE_DELETED', 'WORK_LOG', target.id, 'INFO', details, req.ip);
      return { code: 200, error: undefined };
    });
    if (result.code === 200) changed();
    res.status(result.code).json(result.code === 200 ? { success: true, originalId } : { error: result.error });
  });

  router.delete('/entries/:id', (req, res) => {
    const {user,sessionId} = req.auth!;
    const parsed = deleteEntry.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'تعذّر التحقق من نسخة الإنجاز.' }); return; }
    const list = departments();
    const code = db.transaction(() => {
      const auth=currentBusinessActor(db,{userId:user.id,sessionId},true);
      const row = db.getRow('workLogEntries', String(req.params.id));
      if (!auth||!row || !canChangeEntry(auth, row.d, list)) return 404;
      if (row.v !== parsed.data.version) return 409;
      db.recordHistory('workLogEntries',row.id,row.v,row.d,auth.user.id,auth.user.fullName);
      db.deleteRow('workLogEntries', row.id, auth.user.id);
      recordAuditEntry(db, auth.user, 'WORK_LOG_DELETE', 'WORK_LOG', row.id, 'INFO', parsed.data.reason?'حذف إنجاز '+row.id+' · السبب '+parsed.data.reason:'حذف بند إنجاز: '+row.id, req.ip);
      return 200;
    });
    if (code === 200) changed();
    res.status(code).json(code === 200 ? { success: true } : {
      error: code === 409 ? 'تغيّر الإنجاز. حدّث السجل قبل الحذف.' : 'الإنجاز غير متاح للحذف.',
    });
  });

  router.post('/entries/:id/review', (req, res) => {
    const { user, sessionId } = req.auth!;
    const parsed = z.object({ status: z.enum(['approved', 'returned']), note: z.string().trim().max(2000).optional(),
      values: fieldValues.optional(), version: entryVersion.optional(), reopenDuplicate: z.boolean().optional() }).safeParse(req.body);
    if (!parsed.success || (parsed.data.status === 'returned' && !parsed.data.note)) {
      res.status(400).json({ error: 'حدد القرار واكتب سبب الإرجاع.' }); return;
    }
    const { status, note, values = {}, reopenDuplicate } = parsed.data;
    if (reopenDuplicate && (status !== 'returned' || !parsed.data.version || !note || note.length < 3 || note.length > 500 ||
      Object.keys(values).length)) {
      res.status(400).json({ error: 'اكتب سبب إرجاع الإنجاز المعتمد من 3 إلى 500 حرف دون تغيير الحقول.' }); return;
    }
    const result = db.transaction(() => {
      const auth = currentBusinessActor(db, { userId: user.id, sessionId }, true);
      if (!auth || !moduleAllowed(auth, 'tasks') || !auth.can('tasks.view')) return { code: 404 };
      const settings = settingsForWork();
      const list = departmentsOf(settings);
      const row = db.getRow('workLogEntries', String(req.params.id));
      if (!row) return { code: 404 };
      const delegated = !reviewable(auth, row.d, list);
      if (reopenDuplicate && delegated) return { code: 404 };
      if (reopenDuplicate && !duplicateScope(auth, row.d, list)) {
        return { code: 403, error: 'لا تملك صلاحية إرجاع هذا الإنجاز المكرّر.' };
      }
      if (delegated) {
        const actions = childWorkActions(auth);
        if (!sharedChildRecord(auth, row, list, settings) || !(actions.approve || actions.return)) return { code: 404 };
        if (!(status === 'approved' ? actions.approve : actions.return) || Object.keys(values).length) {
          return { code: 403, error: 'لا تملك صلاحية هذا القرار أو تعديل حقول الإنجاز خلال المراجعة.' };
        }
        if (!note || parsed.data.version === undefined) return { code: 400, error: 'اكتب سبب القرار وحدّث نسخة الإنجاز قبل إرساله.' };
      } else if (!auth.can(status === 'approved' ? 'workLog.approve' : 'workLog.return')) {
        return { code: 403, error: 'لا تملك صلاحية هذا القرار في سجل العمل.' };
      }
      if (row.d.status !== (reopenDuplicate ? 'approved' : 'pending') ||
        (parsed.data.version !== undefined && parsed.data.version !== row.v)) {
        return { code: 409, error: 'تغيّر الإنجاز أو سبق اتخاذ قرار بشأنه. حدّث قائمة المراجعة.' };
      }
      if (reopenDuplicate && !db.workLogEntriesForEmployee(row.d.employeeId, row.d.departmentId)
        .some(other => matchingOriginal(auth, row, other, list))) {
        return { code: 409, error: 'لم نجد إنجازًا أصليًا آخر لهذا الموظف في المحطة والقسم نفسيهما. لم يتغيّر الاعتماد.' };
      }
      const snapshot = row.d.templateSnapshot as WorkLogTemplate;
      if (delegated && !snapshot?.id) return { code: 409, error: 'تعذّر التحقق من نموذج الإنجاز.' };
      const reviewFields = reopenDuplicate || (delegated && status === 'returned') ? [] : (snapshot?.fields ?? []).filter(field => field.managerOnly);
      if (Object.keys(values).some(key => !reviewFields.some(field => field.id === key))) {
        return { code: 403, error: 'يمكن تعديل حقول المراجعة فقط.' };
      }
      const merged = { ...row.d.values, ...values };
      const validationTemplate = status === 'approved' ? snapshot : {
        ...snapshot, fields: reviewFields.map(field => ({ ...field, required: false })),
      };
      if (reviewFields.length) {
        const error = workLogEntriesError([{ templateId: snapshot.id, values: merged }], [validationTemplate], 'review');
        if (error) return { code: 400, error: delegated ? 'يجب إكمال حقول المراجعة المطلوبة لدى القسم قبل الاعتماد.' : error };
      }
      let prepared;
      if (reviewFields.length) {
        const employee = lookup('users', row.d.employeeId);
        if (!employee || employee.deletedAt) return { code: 409, error: 'تعذّر التحقق من حساب الموظف.' };
        prepared = prepareFields(auth, buildAuthContext(db, employee, auth.sessionId), snapshot, merged, list, 'review', row.d.workDate);
        if ('error' in prepared) return { code: 403, error: delegated ? 'تعذّر التحقق من حقول مراجعة القسم.' : prepared.error };
      }
      if (reopenDuplicate || (delegated && status === 'returned')) db.recordHistory('workLogEntries', row.id, row.v, row.d, auth.user.id, auth.user.fullName);
      db.writeRow('workLogEntries', row.id, { ...row.d, status, note, reviewedBy: auth.user.id,
        reviewedByName: auth.user.fullName, ...(!delegated && !reopenDuplicate && {
          values: { ...row.d.values, ...prepared?.values },
          referenceLabels: { ...row.d.referenceLabels, ...prepared?.referenceLabels },
          referenceListLabels: { ...row.d.referenceListLabels, ...prepared?.referenceListLabels },
        }),
        reviewedAt: new Date().toISOString() }, 0, auth.user.id);
      notifyWorkLogDecision(db, row.d.employeeId, auth.user.id, status,
        [snapshot?.title, row.d.workDate, note].filter(Boolean).join(' · '));
      const reviewAuditId = newId('aud');
      db.writeRow('auditLogs', reviewAuditId, {
        id: reviewAuditId, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role,
        actionType: 'WORK_LOG_REVIEW', targetEntity: 'WORK_LOG', targetId: row.id, severity: 'INFO',
        details: `${reopenDuplicate ? 'إرجاع معتمد لفحص تكرار' : delegated ? (status === 'approved' ? 'اعتماد من رئيس القسم الرئيسي بالنيابة' : 'إرجاع من رئيس القسم الرئيسي بالنيابة') : status === 'approved' ? 'اعتماد' : 'إعادة للتعديل'} إنجاز ${row.d.employeeName || ''} (${row.d.workDate})${note ? ` — ${note}` : ''}`,
        ipAddress: req.ip || 'unknown', timestamp: new Date().toISOString(),
      }, db.positionBounds('auditLogs').min - 1, auth.user.id);
      return { code: 200 };
    });
    if (result.code === 200) changed();
    res.status(result.code).json(result.code === 200 ? { success: true } : { error: result.error ?? 'الإنجاز غير متاح للمراجعة.' });
  });
  return router;
}
