import { Router } from 'express';
import { z } from 'zod';
import { departmentsOf, findDepartmentId } from '../shared/departments';
import { newId } from '../shared/ids';
import { stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import { departmentWorkLogStarter, isWorkLogStarterFamily } from '../shared/workLogTemplates';
import { DEFAULT_DEPARTMENTS, type Department } from '../shared/departments';
import { workLogDateError, workLogEntriesError } from '../shared/workLogBatch';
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
  media: 'media', productionCard: 'productionCards', departmentRequest: 'requests',
} as const satisfies Record<string, CollectionName>;
const sourceKind = z.enum(['task', 'news', 'episode', 'bulletin', 'media', 'productionCard', 'departmentRequest']);
const id = z.string().min(1).max(160);
const field = z.object({
  id, label: z.string().trim().min(1).max(120),
  kind: z.enum(['text', 'number', 'date', 'choice', 'multiChoice', 'checkbox', 'attachment']),
  required: z.boolean().optional(),
  options: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
}).refine(value => !['choice', 'multiChoice'].includes(value.kind) ||
  (!!value.options?.length && new Set(value.options).size === value.options.length));
const template = z.object({
  id, title: z.string().trim().min(1).max(120), reviewRequired: z.boolean(),
  fields: z.array(field).min(1).max(30),
}).refine(value => new Set(value.fields.map(item => item.id)).size === value.fields.length);
const configuration = z.object({
  departmentId: id, graceDays: z.number().int().min(0).max(90), requireApproval: z.boolean().optional(),
  templates: z.array(template).min(1).max(30),
}).refine(value => new Set(value.templates.map(item => item.id)).size === value.templates.length);
const batch = z.object({
  employeeId: id.optional(),
  workDate: z.string().length(10),
  entries: z.array(z.object({
    templateId: id,
    values: z.record(z.string().max(160), z.union([z.string().max(4000), z.number(), z.boolean(), z.array(z.string().max(120)).max(30)])),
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
    const kind = sourceKind.safeParse(req.query.kind);
    if (!kind.success) { res.status(400).json({ error: 'نوع المرجع غير صالح.' }); return; }
    const collection = sourceCollections[kind.data];
    const term = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120).toLocaleLowerCase() : '';
    const rows = [];
    for (const row of db.listCollection(collection)) {
      const title = String(row.d.title || row.d.subject || row.d.fileName || row.id);
      if ((!term || title.toLocaleLowerCase().includes(term)) && canRead(auth, collection, row.d, lookup)) {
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
      for (const { d: entry } of db.listCollection('workLogEntries')) {
        if (entry.employeeId !== auth.user.id) continue;
        const item: PersonalWorkLogItem = {
          id: entry.id, title: [entry.values?.summary, entry.values?.result, entry.values?.subject]
            .find(text => typeof text === 'string' && text.trim()) as string || entry.templateSnapshot.title,
          workDate: entry.workDate, activityAt: entry.createdAt, status: entry.status, kind: 'manual',
        };
        if (workLogListMatches(item, filters.data, timeZone, item.title, entry.templateSnapshot.title,
          Object.values(entry.values || {}))) items.push(item);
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
    const entries = db.listCollection('workLogEntries').map(row => row.d).filter(allowed);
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
        entry.templateSnapshot?.title, Object.values(entry.values || {}))), filters.data),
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
    const canLink = (collection: CollectionName, record: unknown) =>
      canRead(auth, collection, record, lookup) && (employeeAuth === auth || canRead(employeeAuth, collection, record, lookup));
    for (const entry of entries) {
      if (entry.source) {
        const collection = sourceCollections[entry.source.kind];
        const record = lookup(collection, entry.source.id);
        if (!record || !canLink(collection, record)) {
          res.status(403).json({ error: 'السجل المرتبط غير متاح.' }); return;
        }
      }
      const form = templates.find(value => value.id === entry.templateId)!;
      for (const field of form.fields) {
        const value = entry.values[field.id];
        if (field.kind !== 'attachment' || !value) continue;
        const media = lookup('media', String(value));
        if (!media || !canLink('media', media)) {
          res.status(403).json({ error: 'اختر مرفقاً متاحاً من مكتبة الوسائط.' }); return;
        }
      }
    }
    const batchId = newId('worklog');
    const pendingCount = db.transaction(() => {
      let pending = 0;
      for (const entry of entries) {
        const templateSnapshot = templates.find(value => value.id === entry.templateId)!;
        const status: WorkLogReviewStatus = current.requireApproval || templateSnapshot.reviewRequired ? 'pending' : 'recorded';
        if (status === 'pending') pending++;
        const entryId = newId('work');
        const values = Object.fromEntries(templateSnapshot.fields
          .filter(field => Object.hasOwn(entry.values, field.id)).map(field => [field.id, entry.values[field.id]]));
        db.writeRow('workLogEntries', entryId, { ...entry, values, id: entryId, batchId, status, workDate,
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
