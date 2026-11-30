import { Router } from 'express';
import { z } from 'zod';
import { departmentsOf, findDepartmentId, departmentStationIds } from '../shared/departments';
import { newId } from '../shared/ids';
import { stationTimeZone } from '../shared/dates';
import { stationsOf } from '../shared/stations';
import { stationWall } from '../shared/stationTime';
import { departmentWorkLogStarter, isWorkLogStarterFamily } from '../shared/workLogTemplates';
import { DEFAULT_DEPARTMENTS, type Department } from '../shared/departments';
import { workLogDateError, workLogEntriesError } from '../shared/workLogBatch';
import { workLogReport, type WorkLogReviewStatus } from '../shared/workLogReport';
import type { CollectionName } from '../shared/collections';
import { completedTaskWorkLog, completedCardStepWorkLog } from '../shared/workLogCompletedWork';
import type { NewsroomDatabase } from './db';
import { canRead } from './policy';
import { moduleAllowed } from './moduleAccess';
import { canManageWorkLogScope } from './workLogScope';
import { workLogCompletionKey } from './workLogCompletions';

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
  departmentId: id, graceDays: z.number().int().min(0).max(90),
  templates: z.array(template).min(1).max(30),
}).refine(value => new Set(value.templates.map(item => item.id)).size === value.templates.length);
const batch = z.object({
  workDate: z.string().length(10),
  entries: z.array(z.object({
    templateId: id,
    values: z.record(z.string().max(160), z.union([z.string().max(4000), z.number(), z.boolean(), z.array(z.string().max(120)).max(30)])),
    source: z.object({ kind: sourceKind, id }).optional(),
  })).min(1).max(50),
});
const query = z.object({ from: z.string().optional(), to: z.string().optional(),
  departmentId: id.optional(), stationId: id.optional(), employeeId: id.optional(), templateId: id.optional() });

export function workLogRouter(db: NewsroomDatabase): Router {
  const router = Router();
  const lookup = (collection: CollectionName, recordId: string) => db.getRow(collection, recordId)?.d;
  const config = (departmentId: string) => configuration.safeParse(lookup('workLogConfigs', departmentId)).data;
  const familyPrefix = '@family:';
  const familyOf = (department: Department) => department.workLogType ??
    (isWorkLogStarterFamily(department.id) ? department.id : 'general');
  const configFor = (department: Department) => ({
    ...(config(department.id) ?? config(familyPrefix + familyOf(department)) ??
      { graceDays: 2, templates: [departmentWorkLogStarter(department)] }),
    departmentId: department.id,
  });
  const managesFamilies = (auth: Parameters<typeof canManageWorkLogScope>[0]) =>
    auth.user.role === 'ADMIN' || auth.user.role === 'SUPER_ADMIN' ||
    (auth.user.role === 'GENERAL_MANAGER' && !auth.user.stationId && !auth.user.managedStationIds?.length && !auth.user.managedGroupIds?.length);
  const settingsForWork = () => lookup('settings', 'singleton');
  const departments = () => departmentsOf(settingsForWork());
  const canManage = (auth: Parameters<typeof canManageWorkLogScope>[0],
    scope: Parameters<typeof canManageWorkLogScope>[1], list: ReturnType<typeof departments>) =>
    canManageWorkLogScope(auth, scope, list, settingsForWork());
  function configurationAllowed(auth: Parameters<typeof canManage>[0], departmentId: string, list: ReturnType<typeof departments>) {
    const department = list.find(item => item.id === departmentId && !item.archived);
    if (!department) return false;
    if (auth.user.role === 'ADMIN' || auth.user.role === 'SUPER_ADMIN') return true;
    const stations = departmentStationIds(department, list) ?? stationsOf(settingsForWork()).map(item => item.id);
    return stations.length > 0 && stations.every(stationId => canManage(auth, { departmentId, stationId }, list));
  }
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.auth || !moduleAllowed(req.auth, 'tasks') || !req.auth.can('tasks.view')) {
      res.status(403).json({ error: 'سجل العمل غير متاح لهذا الحساب.' });
      return;
    }
    next();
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
  router.get('/', (req, res) => {
    const auth = req.auth!;
    const list = departments();
    const own = list.find(item => item.id === findDepartmentId(auth.user, list) && !item.archived);
    const manageable = list.filter(department => !department.archived && configurationAllowed(auth, department.id, list));
    const allowed = (entry: { employeeId: string; departmentId: string; stationId?: string }) =>
      entry.employeeId === auth.user.id || canManage(auth, entry, list);
    const entries = db.listCollection('workLogEntries').map(row => row.d).filter(allowed);
    const durable = db.listCollection('workLogCompletions').map(row => row.d);
    const archived = new Set(durable.map(item => item.id));
    const current = [
      ...db.listCollection('tasks').flatMap(row => completedTaskWorkLog(row.d) ?? []),
      ...db.listCollection('productionCards').flatMap(row =>
        (row.d.steps ?? []).flatMap((step: Parameters<typeof completedCardStepWorkLog>[1]) => completedCardStepWorkLog(row.d, step) ?? [])),
    ].filter(entry => !archived.has(workLogCompletionKey(entry)));
    const completed = [...durable, ...current].filter(entry => entry.employeeId === auth.user.id || (
      !!entry.departmentId && canManage(auth, { departmentId: entry.departmentId, stationId: entry.stationId }, list)
    )).filter(entry => {
      const collection = sourceCollections[entry.source.kind];
      const record = lookup(collection, entry.source.id);
      return record ? canRead(auth, collection, record, lookup) : archived.has(entry.id);
    });
    const zone = stationTimeZone(lookup('settings', 'singleton')?.defaultTimezone) || 'UTC';
    const automaticReportRows = completed.filter(entry => entry.departmentId && canManage(auth,
      { departmentId: entry.departmentId, stationId: entry.stationId }, list)).map(entry => ({
      ...entry, departmentId: entry.departmentId!, status: 'recorded' as const,
      templateId: entry.source.kind, workDate: stationWall(Date.parse(entry.completedAt), zone).date,
    }));
    const families = managesFamilies(auth) ? [...DEFAULT_DEPARTMENTS, { id: 'general', name: 'عام' }].map(department => {
      const departmentId = familyPrefix + department.id;
      return { ...(config(departmentId) ?? { graceDays: 2, templates: [departmentWorkLogStarter(department)] }),
        departmentId, name: 'قالب المؤسسة · ' + department.name };
    }) : [];
    const filters = query.safeParse(req.query);
    if (!filters.success) { res.status(400).json({ error: 'مرشحات السجل غير صالحة.' }); return; }
    res.json({
      configuration: own ? configFor(own) : null,
      canReport: list.some(department => stationsOf(settingsForWork()).some(station => canManage(auth, { departmentId: department.id, stationId: station.id }, list))),
      manageable: [...families, ...manageable.map(department => ({ ...configFor(department), name: department.name }))],
      entries: entries.map(entry => ({ ...entry, canReview: entry.employeeId !== auth.user.id &&
        canManage(auth, entry, list) })), completed,
      report: workLogReport([...entries.filter(entry => canManage(auth, entry, list)), ...automaticReportRows], filters.data),
    });
  });
  router.put('/configuration', (req, res) => {
    const auth = req.auth!;
    const parsed = configuration.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'إعداد النموذج غير صالح.' }); return; }
    const value = parsed.data;
    const list = departments();
    const allowed = value.departmentId.startsWith(familyPrefix)
      ? managesFamilies(auth) && isWorkLogStarterFamily(value.departmentId.slice(familyPrefix.length))
      : configurationAllowed(auth, value.departmentId, list);
    if (!allowed) {
      res.status(403).json({ error: 'لا تملك صلاحية إدارة نماذج هذا القسم.' }); return;
    }
    db.writeRow('workLogConfigs', value.departmentId, value, 0, auth.user.id);
    res.json({ success: true });
  });
  router.post('/entries', (req, res) => {
    const auth = req.auth!;
    const list = departments();
    const department = list.find(d => !d.archived && d.id === findDepartmentId(auth.user, list));
    const parsed = batch.safeParse(req.body);
    if (!department || !parsed.success) { res.status(400).json({ error: 'دفعة الإنجازات أو قسم الموظف غير صالح.' }); return; }
    const { workDate, entries } = parsed.data;
    const current = configFor(department);
    const templates = current.templates;
    const settings = lookup('settings', 'singleton');
    const zone = stationTimeZone(settings?.defaultTimezone) || 'UTC';
    const error = workLogDateError(workDate, current.graceDays, zone, new Date()) ??
      workLogEntriesError(entries, templates);
    if (error) { res.status(400).json({ error }); return; }
    for (const entry of entries) {
      if (entry.source) {
        const collection = sourceCollections[entry.source.kind];
        const record = lookup(collection, entry.source.id);
        if (!record || !canRead(auth, collection, record, lookup)) {
          res.status(403).json({ error: 'السجل المرتبط غير متاح.' }); return;
        }
      }
      const form = templates.find(value => value.id === entry.templateId)!;
      for (const field of form.fields) {
        const value = entry.values[field.id];
        if (field.kind !== 'attachment' || !value) continue;
        const media = lookup('media', String(value));
        if (!media || !canRead(auth, 'media', media, lookup)) {
          res.status(403).json({ error: 'اختر مرفقاً متاحاً من مكتبة الوسائط.' }); return;
        }
      }
    }
    const batchId = newId('worklog');
    db.transaction(() => {
      for (const entry of entries) {
        const templateSnapshot = templates.find(value => value.id === entry.templateId)!;
        const status: WorkLogReviewStatus = templateSnapshot.reviewRequired ? 'pending' : 'recorded';
        const entryId = newId('work');
        const values = Object.fromEntries(templateSnapshot.fields
          .filter(field => Object.hasOwn(entry.values, field.id)).map(field => [field.id, entry.values[field.id]]));
        db.writeRow('workLogEntries', entryId, { ...entry, values, id: entryId, batchId, status, workDate,
          stationId: auth.user.stationId, departmentId: department.id, employeeId: auth.user.id,
          employeeName: auth.user.fullName, createdAt: new Date().toISOString(), templateSnapshot }, 0, auth.user.id);
      }
    });
    res.status(201).json({ batchId });
  });
  router.post('/entries/:id/review', (req, res) => {
    const auth = req.auth!;
    const parsed = z.object({ status: z.enum(['approved', 'returned']), note: z.string().trim().max(2000).optional() }).safeParse(req.body);
    if (!parsed.success || (parsed.data.status === 'returned' && !parsed.data.note)) {
      res.status(400).json({ error: 'حدد القرار واكتب سبب الإرجاع.' }); return;
    }
    const result = db.transaction(() => {
      const row = db.getRow('workLogEntries', String(req.params.id));
      if (!row || row.d.employeeId === auth.user.id || !canManage(auth, row.d, departments())) return 404;
      if (row.d.status !== 'pending') return 409;
      db.writeRow('workLogEntries', row.id, { ...row.d, ...parsed.data, reviewedBy: auth.user.id,
        reviewedAt: new Date().toISOString() }, 0, auth.user.id);
      return 200;
    });
    res.status(result).json(result === 200 ? { success: true } : { error: 'الإنجاز غير متاح للمراجعة.' });
  });
  return router;
}
