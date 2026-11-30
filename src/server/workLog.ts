import { Router } from 'express';
import { z } from 'zod';
import { departmentsOf, findDepartmentId } from '../shared/departments';
import { newId } from '../shared/ids';
import { stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import { departmentWorkLogStarter, isWorkLogStarterFamily, WORK_LOG_REFERENCE_KINDS, type WorkLogReferenceKind, type WorkLogTemplate } from '../shared/workLogTemplates';
import { DEFAULT_DEPARTMENTS, type Department } from '../shared/departments';
import { normalizeWorkLogTags, WORK_LOG_LONG_TEXT_MAX, workLogDateError, workLogEntriesError, type WorkLogFieldValue } from '../shared/workLogBatch';
import { workLogEntryTitle } from '../shared/workLogEntryTitle';
import { workLogReport, type WorkLogReviewStatus } from '../shared/workLogReport';
import type { CollectionName } from '../shared/collections';
import { completedTaskWorkLog, completedCardStepWorkLog, pendingCgWorkLog, type CompletedWorkLogItem } from '../shared/workLogCompletedWork';
import { buildAuthContext, type AuthContext } from './auth';
import type { User } from '../types';
import { stationsOf } from '../shared/stations';
import { matchesQuery } from '../shared/search';
import { compareWorkLogRows, workLogListMatches, WORK_LOG_SEARCH_LIMIT, WORK_LOG_SORT_OPTIONS, type WorkLogListFilters } from '../shared/workLogListFilters';
import type { PersonalWorkLogItem } from '../shared/personalWorkLog';
import type { NewsroomDatabase } from './db';
import { canRead } from './policy';
import { moduleAllowed, moduleAllowedForUser } from './moduleAccess';
import { canManageWorkLogScope, managesWorkLogFamilies, workLogDepartments } from '../shared/workLogScope';
import { workLogCompletionKey } from './workLogCompletions';
import { notifyWorkLogDecision, notifyWorkLogPending, notifyWorkLogReviewers } from './workLogNotices';

const sourceCollections = {
  task: 'tasks', news: 'news', episode: 'episodes', bulletin: 'bulletins',
  media: 'media', productionCard: 'productionCards', departmentRequest: 'requests', program: 'programs', guest: 'guests',
} as const satisfies Record<WorkLogReferenceKind, CollectionName>;
const sourceKind = z.enum(['task', 'news', 'episode', 'bulletin', 'media', 'productionCard', 'departmentRequest']);
const referenceKind = z.enum(WORK_LOG_REFERENCE_KINDS);
const id = z.string().min(1).max(160);
const field = z.object({
  id, label: z.string().trim().min(1).max(120),
  kind: z.enum(['text', 'longText', 'number', 'date', 'choice', 'multiChoice', 'checkbox', 'attachment', 'tags', 'reference']),
  required: z.boolean().optional(),
  options: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
  referenceKind: referenceKind.optional(),
}).refine(value => (value.kind !== 'reference' || !!value.referenceKind) &&
  (!['choice', 'multiChoice'].includes(value.kind) ||
    (!!value.options?.length && new Set(value.options).size === value.options.length)));
const fieldPresets = z.array(field).max(30).refine(fields => new Set(fields.map(item => item.id)).size === fields.length);
const template = z.object({
  id, title: z.string().trim().min(1).max(120), reviewRequired: z.boolean(),
  fields: z.array(field).min(1).max(30),
}).refine(value => new Set(value.fields.map(item => item.id)).size === value.fields.length);
const configuration = z.object({
  departmentId: id, graceDays: z.number().int().min(0).max(90), requireApproval: z.boolean().optional(),
  templates: z.array(template).min(1).max(30),
  fieldPresets: fieldPresets.optional(),
}).refine(value => new Set(value.templates.map(item => item.id)).size === value.templates.length);
const batch = z.object({
  employeeId: id.optional(),
  workDate: z.string().length(10),
  entries: z.array(z.object({
    templateId: id,
    values: z.record(z.string().max(160), z.union([z.string().max(WORK_LOG_LONG_TEXT_MAX), z.number(), z.boolean(), z.array(z.string().max(120)).max(30)])),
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
const query = z.object({ ...datesAndSearch, departmentId: id.optional(), stationId: id.optional(),
  employeeId: id.optional(), templateId: id.optional() }).refine(appliesInOrder);
const personalQuery = z.object({ ...datesAndSearch, source: z.enum(['manual', 'assignments', 'cg']).optional(),
  sort: z.enum(WORK_LOG_SORT_OPTIONS).optional() }).refine(appliesInOrder);

type StoredReferenceFields = {
  employeeId: string;
  recordedById?: string;
  templateSnapshot: WorkLogTemplate;
  values?: Record<string, WorkLogFieldValue>;
  referenceLabels?: Record<string, string>;
};

function referenceTitle(record: { title?: string; fullName?: string; name?: string; subject?: string; fileName?: string }, recordId: string) {
  const label = [record.title, record.fullName, record.name, record.subject, record.fileName]
    .find(value => typeof value === 'string' && value.trim());
  return label?.trim().slice(0, 240) || recordId;
}

export function workLogRouter(db: NewsroomDatabase, changed: () => void = () => {}): Router {
  const router = Router();
  const lookup = (collection: CollectionName, recordId: string) => db.getRow(collection, recordId)?.d;
  const config = (departmentId: string) => configuration.safeParse(lookup('workLogConfigs', departmentId)).data;
  const familyPrefix = '@family:';
  const familyOf = (department: Department) => department.workLogType ??
    (isWorkLogStarterFamily(department.id) ? department.id : 'general');
  const configFor = (department: Department): z.infer<typeof configuration> => ({
    ...(config(department.id) ?? config(familyPrefix + familyOf(department)) ??
      { graceDays: 2, templates: [departmentWorkLogStarter(department)] }),
    departmentId: department.id,
  });
  const settingsForWork = () => lookup('settings', 'singleton');
  const departments = () => departmentsOf(settingsForWork());
  const canManage = (auth: Parameters<typeof canManageWorkLogScope>[0],
    scope: Parameters<typeof canManageWorkLogScope>[1], list: ReturnType<typeof departments>) =>
    canManageWorkLogScope(auth, scope, list, settingsForWork());
  const activeDepartment = (employee: User, list: readonly Department[]) =>
    list.find(department => !department.archived && department.id === findDepartmentId(employee, list));
  function recipient(auth: AuthContext, employee: User | undefined, list: readonly Department[],
    settings: ReturnType<typeof settingsForWork>) {
    if (!employee || employee.id === auth.user.id || employee.isActive === false || employee.deletedAt) return null;
    const department = activeDepartment(employee, list);
    const stationId = employee.stationId;
    if (!department || !canManageWorkLogScope(auth, { departmentId: department.id, stationId }, list, settings) ||
      !moduleAllowed(auth, 'tasks', stationId) || !moduleAllowedForUser(db, 'tasks', employee.id, stationId)) return null;
    return { employee, department };
  }
  const mayLink = (auth: AuthContext, employeeAuth: AuthContext, collection: CollectionName, record: { deletedAt?: string } | undefined) =>
    !!record && !record.deletedAt && canRead(auth, collection, record, lookup) &&
    (employeeAuth === auth || canRead(employeeAuth, collection, record, lookup));

  function redactReferenceFields<T extends StoredReferenceFields>(auth: AuthContext, entry: T): T {
    if (!entry.values || !entry.templateSnapshot?.fields?.some(field => field.kind === 'reference')) return entry;
    const values = { ...entry.values };
    const referenceLabels = { ...entry.referenceLabels };
    for (const field of entry.templateSnapshot.fields) {
      if (field.kind !== 'reference') continue;
      const recordId = values[field.id];
      const collection = field.referenceKind && sourceCollections[field.referenceKind];
      const record = collection && typeof recordId === 'string' ? lookup(collection, recordId) : null;
      const historicalAccess = typeof recordId === 'string' && Object.hasOwn(referenceLabels, field.id) &&
        (entry.employeeId === auth.user.id || entry.recordedById === auth.user.id);
      const canView = collection && (record && !record.deletedAt ? mayLink(auth, auth, collection, record) : historicalAccess);
      if (!canView) {
        delete values[field.id];
        delete referenceLabels[field.id];
      }
    }
    return { ...entry, values, referenceLabels };
  }

  const zone = () => stationTimeZone(settingsForWork()?.defaultTimezone) || 'UTC';
  const completionDate = (entry: CompletedWorkLogItem & { workDate?: string }, timeZone: string) =>
    entry.workDate || stationWall(Date.parse(entry.completedAt), timeZone).date;
  const completions = (auth: AuthContext, allows: (item: CompletedWorkLogItem) => boolean) => {
    const durable = db.listCollection('workLogCompletions').map(row => row.d as CompletedWorkLogItem);
    const archived = new Set(durable.map(item => item.id));
    const current = [
      ...db.listCollection('tasks').flatMap(row => completedTaskWorkLog(row.d) ?? []),
      ...db.listCollection('productionCards').flatMap(row =>
        (row.d.steps ?? []).flatMap((step: Parameters<typeof completedCardStepWorkLog>[1]) => completedCardStepWorkLog(row.d, step) ?? [])),
    ].filter(entry => !archived.has(workLogCompletionKey(entry)));
    return [...durable, ...current].filter(allows).filter(entry => {
      const kind = sourceKind.safeParse(entry.source.kind);
      // Bridge completions have no corresponding local entity. Only durable, server-written rows qualify.
      if (!kind.success) return archived.has(entry.id) && ['cgBulletin', 'cgDaily'].includes(entry.source.kind);
      const collection = sourceCollections[kind.data];
      const record = lookup(collection, entry.source.id);
      return record ? canRead(auth, collection, record, lookup) : archived.has(entry.id);
    });
  };
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.auth || !moduleAllowed(req.auth, 'tasks') || !req.auth.can('tasks.view')) {
      res.status(403).json({ error: 'سجل العمل غير متاح لهذا الحساب.' });
      return;
    }
    next();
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
      const stationName = stationNames.get(employee.stationId);
      if (!matchesQuery(term, employee.fullName, department.name, stationName)) continue;
      rows.push({ id: employee.id, name: employee.fullName, departmentName: department.name, stationName });
      if (rows.length === 30) break;
    }
    res.json({ rows });
  });
  router.get('/recipients/:id', (req, res) => {
    const employeeId = id.safeParse(req.params.id);
    const settings = settingsForWork();
    const match = employeeId.success && recipient(req.auth!, lookup('users', employeeId.data),
      departmentsOf(settings), settings);
    if (!match) { res.status(404).json({ error: 'الموظف غير متاح للتسجيل بالنيابة.' }); return; }
    res.json({ configuration: configFor(match.department) });
  });
  router.get('/sources', (req, res) => {
    const auth = req.auth!;
    const filters = z.object({ kind: referenceKind, employeeId: id.optional(), q: z.string().max(160).optional() }).safeParse(req.query);
    if (!filters.success) { res.status(400).json({ error: 'مرشحات المرجع غير صالحة.' }); return; }
    const { kind, employeeId, q } = filters.data;
    let employeeAuth = auth;
    if (employeeId && employeeId !== auth.user.id) {
      const settings = settingsForWork();
      const match = recipient(auth, lookup('users', employeeId), departmentsOf(settings), settings);
      if (!match) { res.status(404).json({ error: 'الموظف غير متاح للتسجيل بالنيابة.' }); return; }
      employeeAuth = buildAuthContext(db, match.employee, auth.sessionId);
    }
    const collection = sourceCollections[kind];
    const rows = [];
    for (const row of db.listCollection(collection)) {
      const title = referenceTitle(row.d, row.id);
      if (matchesQuery(q || '', title) && mayLink(auth, employeeAuth, collection, row.d)) {
        rows.push({ id: row.id, title });
        if (rows.length === 30) break;
      }
    }
    res.json({ rows });
  });
  router.get('/mine', (req, res) => {
    const auth = req.auth!;
    const filters = personalQuery.safeParse(req.query);
    if (!filters.success) {
      res.status(400).json({ error: 'اختر نطاقًا صالحًا للتاريخ أو الوقت في التقرير.' });
      return;
    }
    const { source, sort = 'recent' } = filters.data;
    const timeZone = zone();
    const items: PersonalWorkLogItem[] = [];
    if (!source || source === 'manual') {
      for (const { d: stored } of db.listCollection('workLogEntries')) {
        if (stored.employeeId !== auth.user.id) continue;
        const entry = redactReferenceFields(auth, stored);
        const item: PersonalWorkLogItem = {
          id: entry.id, title: workLogEntryTitle(entry),
          workDate: entry.workDate, activityAt: entry.createdAt, status: entry.status, kind: 'manual',
        };
        if (workLogListMatches(item, filters.data, timeZone, item.title, entry.templateSnapshot?.title,
          Object.values(entry.values || {}), Object.values(entry.referenceLabels || {}))) items.push(item);
      }
    }
    if (source !== 'manual') {
      const mine = completions(auth, entry => entry.employeeId === auth.user.id);
      for (const entry of mine) {
        const kind: string = entry.source.kind;
        const isCg = kind === 'cgBulletin' || kind === 'cgDaily';
        if (source && (source === 'cg') !== isCg) continue;
        const item: PersonalWorkLogItem = {
          id: entry.id, title: entry.title, workDate: completionDate(entry, timeZone), activityAt: entry.completedAt,
          status: entry.reviewStatus ?? 'recorded', kind: isCg ? kind : kind === 'task' ? 'task' : 'productionCard',
        };
        if (workLogListMatches(item, filters.data, timeZone, item.title)) items.push(item);
      }
    }
    if (!source || source === 'cg') {
      for (const { d: task } of db.listCollection('tasks')) {
        const item = pendingCgWorkLog(task);
        if (item?.employeeId === auth.user.id && workLogListMatches(item, filters.data, timeZone, item.title)) items.push({ ...item, status: 'pending' });
      }
    }
    items.sort((a, b) => compareWorkLogRows(sort, a, b));
    const totals = workLogReport(items.map(item => ({
      ...item, employeeId: auth.user.id, departmentId: '', templateId: item.kind,
    })), {}).totals;
    res.json({ items, totals, cgCount: items.filter(item => item.status !== 'pending' && (item.kind === 'cgBulletin' || item.kind === 'cgDaily')).length });
  });
  router.get('/', (req, res) => {
    const auth = req.auth!;
    const settings = settingsForWork();
    const list = departmentsOf(settings);
    const own = activeDepartment(auth.user, list);
    const canRecordForOthers = db.listCollection('users').some(({ d }) => recipient(auth, d as User, list, settings));
    const manageable = workLogDepartments(auth, list, settingsForWork(), true);
    const reportDepartments = workLogDepartments(auth, list, settingsForWork());
    const allowed = (entry: { employeeId: string; departmentId: string; stationId?: string }) =>
      entry.employeeId === auth.user.id || canManage(auth, entry, list);
    const entries = db.listCollection('workLogEntries').map(row => row.d).filter(allowed)
      .map(entry => redactReferenceFields(auth, entry));
    const completed = completions(auth, entry => entry.employeeId === auth.user.id || (
      !!entry.departmentId && canManage(auth, { departmentId: entry.departmentId, stationId: entry.stationId }, list)
    ));
    const timeZone = zone();
    const automaticReportRows = completed.filter(entry => entry.departmentId && canManage(auth,
      { departmentId: entry.departmentId, stationId: entry.stationId }, list)).map(entry => ({
      ...entry, departmentId: entry.departmentId!, status: entry.reviewStatus ?? 'recorded' as const,
      templateId: entry.source.kind, workDate: completionDate(entry, timeZone), activityAt: entry.completedAt,
    }));
    const families = managesWorkLogFamilies(auth.user) ? [...DEFAULT_DEPARTMENTS, { id: 'general', name: 'عام' }].map(department => {
      const departmentId = familyPrefix + department.id;
      return { ...(config(departmentId) ?? { graceDays: 2, templates: [departmentWorkLogStarter(department)] }),
        departmentId, name: 'قالب المؤسسة · ' + department.name };
    }) : [];
    const filters = query.safeParse(req.query);
    if (!filters.success) { res.status(400).json({ error: 'مرشحات السجل غير صالحة.' }); return; }
    const pendingCg = db.listCollection('tasks').flatMap(row => {
      const item = pendingCgWorkLog(row.d);
      return item && (!row.d.deletedAt && (item.employeeId === auth.user.id || (item.departmentId &&
        moduleAllowed(auth, 'tasks', item.stationId) && canManage(auth, { departmentId: item.departmentId, stationId: item.stationId }, list)))) ? [item] : [];
    });
    const pendingReportRows = pendingCg.flatMap(item => item.departmentId &&
      canManage(auth, { departmentId: item.departmentId, stationId: item.stationId }, list) ? [{
      ...item, departmentId: item.departmentId, status: 'pending' as const, templateId: item.kind,
      source: { kind: item.kind, id: item.id },
    }] : []);
    const reportRows = [...entries.filter(entry => canManage(auth, entry, list)), ...automaticReportRows, ...pendingReportRows];
    const reportEmployees = [...new Set<string>(reportRows.map(entry => entry.employeeId))]
      .map(employeeId => ({ employeeId, name: lookup('users', employeeId)?.fullName || employeeId }));
    const employeeNameById = new Map(reportEmployees.map(employee => [employee.employeeId, employee.name]));
    res.json({
      configuration: own ? configFor(own) : null,
      canRecordForOthers,
      canReport: reportDepartments.length > 0,
      reportDepartments: reportDepartments.map(department => ({ departmentId: department.id, name: department.name })),
      manageable: [...families, ...manageable.map(department => ({ ...configFor(department), name: department.name }))],
      entries: entries.map(entry => ({ ...entry, own: entry.employeeId === auth.user.id, canReview: entry.employeeId !== auth.user.id &&
        canManage(auth, entry, list) && moduleAllowed(auth, 'tasks', entry.stationId) })), completed, pendingCg,
      reportEmployees,
      report: workLogReport(reportRows.filter(entry => workLogListMatches({
        workDate: entry.workDate, activityAt: entry.activityAt ?? entry.createdAt,
      }, filters.data, timeZone, entry.title, entry.employeeName || employeeNameById.get(entry.employeeId),
        entry.templateSnapshot?.title, Object.values(entry.values || {}), Object.values(entry.referenceLabels || {}))), filters.data),
    });
  });
  router.put('/configuration', (req, res) => {
    const auth = req.auth!;
    const parsed = configuration.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'إعداد النموذج غير صالح.' }); return; }
    const value = parsed.data;
    const list = departments();
    const allowed = value.departmentId.startsWith(familyPrefix)
      ? managesWorkLogFamilies(auth.user) && isWorkLogStarterFamily(value.departmentId.slice(familyPrefix.length))
      : workLogDepartments(auth, list, settingsForWork(), true).some(department => department.id === value.departmentId);
    if (!allowed) {
      res.status(403).json({ error: 'لا تملك صلاحية إدارة نماذج هذا القسم.' }); return;
    }
    db.writeRow('workLogConfigs', value.departmentId, value, 0, auth.user.id);
    res.json({ success: true });
  });
  router.post('/entries', (req, res) => {
    const auth = req.auth!;
    const parsed = batch.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'دفعة الإنجازات غير صالحة.' }); return; }
    const { workDate, entries, employeeId } = parsed.data;
    const settings = settingsForWork();
    const list = departmentsOf(settings);
    const delegated = employeeId && employeeId !== auth.user.id;
    const target = delegated ? recipient(auth, lookup('users', employeeId), list, settings)
      : { employee: auth.user, department: activeDepartment(auth.user, list) };
    if (!target) { res.status(404).json({ error: 'الموظف غير متاح للتسجيل بالنيابة.' }); return; }
    const { employee, department } = target;
    if (!department) { res.status(400).json({ error: 'قسم الموظف غير صالح.' }); return; }
    const current = configFor(department);
    const templates = current.templates;
    const zone = stationTimeZone(settings?.defaultTimezone) || 'UTC';
    const error = workLogDateError(workDate, current.graceDays, zone, new Date()) ??
      workLogEntriesError(entries, templates);
    if (error) { res.status(400).json({ error }); return; }
    const employeeAuth = delegated ? buildAuthContext(db, employee, auth.sessionId) : auth;
    const checkedEntries: Array<{
      entry: typeof entries[number];
      templateSnapshot: WorkLogTemplate;
      values: Record<string, WorkLogFieldValue>;
      referenceLabels: Record<string, string>;
    }> = [];
    for (const entry of entries) {
      if (entry.source) {
        const collection = sourceCollections[entry.source.kind];
        if (!mayLink(auth, employeeAuth, collection, lookup(collection, entry.source.id))) {
          res.status(403).json({ error: 'السجل المرتبط غير متاح.' }); return;
        }
      }
      const templateSnapshot = templates.find(value => value.id === entry.templateId)!;
      const values: Record<string, WorkLogFieldValue> = Object.create(null);
      const referenceLabels: Record<string, string> = Object.create(null);
      for (const field of templateSnapshot.fields) {
        if (!Object.hasOwn(entry.values, field.id)) continue;
        const value = entry.values[field.id];
        if (field.kind === 'reference' && typeof value === 'string' && !value.trim()) continue;
        if (typeof value === 'string' && value.trim() && (field.kind === 'attachment' || field.kind === 'reference')) {
          const kind = field.kind === 'attachment' ? 'media' : field.referenceKind!;
          const collection = sourceCollections[kind];
          const record = lookup(collection, value);
          if (!mayLink(auth, employeeAuth, collection, record)) {
            res.status(403).json({ error: field.kind === 'attachment' ? 'اختر مرفقاً متاحاً من مكتبة الوسائط.' : 'المرجع المختار غير متاح.' }); return;
          }
          if (field.kind === 'reference') referenceLabels[field.id] = referenceTitle(record, value);
        }
        values[field.id] = field.kind === 'tags' && Array.isArray(value) ? normalizeWorkLogTags(value) : value;
      }
      checkedEntries.push({ entry, templateSnapshot, values, referenceLabels });
    }
    const batchId = newId('worklog');
    const pendingCount = db.transaction(() => {
      let pending = 0;
      for (const { entry, templateSnapshot, values, referenceLabels } of checkedEntries) {
        const status: WorkLogReviewStatus = current.requireApproval || templateSnapshot.reviewRequired ? 'pending' : 'recorded';
        if (status === 'pending') pending++;
        const entryId = newId('work');
        db.writeRow('workLogEntries', entryId, { ...entry, values,
          ...(Object.keys(referenceLabels).length && { referenceLabels }), id: entryId, batchId, status, workDate,
          stationId: employee.stationId, departmentId: department.id, employeeId: employee.id,
          employeeName: employee.fullName, recordedById: auth.user.id, recordedByName: auth.user.fullName,
          createdAt: new Date().toISOString(), templateSnapshot }, 0, auth.user.id);
      }
      if (pending) {
        const batchLabel = 'بنود بانتظار الاعتماد: ' + pending + ' · ' + workDate;
        notifyWorkLogReviewers(db, { departmentId: department.id, stationId: employee.stationId,
          employeeId: employee.id, employeeName: employee.fullName }, 'إنجازات بانتظار اعتماد القسم', batchLabel);
        if (delegated) notifyWorkLogPending(db, employee.id, batchLabel);
      }
      return pending;
    });
    changed();
    res.status(201).json({ batchId, pendingCount });
  });
  router.post('/entries/:id/review', (req, res) => {
    const auth = req.auth!;
    const parsed = z.object({ status: z.enum(['approved', 'returned']), note: z.string().trim().max(2000).optional() }).safeParse(req.body);
    if (!parsed.success || (parsed.data.status === 'returned' && !parsed.data.note)) {
      res.status(400).json({ error: 'حدد القرار واكتب سبب الإرجاع.' }); return;
    }
    const result = db.transaction(() => {
      const row = db.getRow('workLogEntries', String(req.params.id));
      if (!row || row.d.employeeId === auth.user.id || !moduleAllowed(auth, 'tasks', row.d.stationId) ||
        !canManage(auth, row.d, departments())) return 404;
      if (row.d.status !== 'pending') return 409;
      db.writeRow('workLogEntries', row.id, { ...row.d, ...parsed.data, reviewedBy: auth.user.id,
        reviewedAt: new Date().toISOString() }, 0, auth.user.id);
      notifyWorkLogDecision(db, row.d.employeeId, auth.user.id, parsed.data.status,
        [row.d.templateSnapshot.title, row.d.workDate, parsed.data.note].filter(Boolean).join(' · '));
      return 200;
    });
    if (result === 200) changed();
    res.status(result).json(result === 200 ? { success: true } : { error: 'الإنجاز غير متاح للمراجعة.' });
  });
  return router;
}
