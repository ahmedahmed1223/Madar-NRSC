import { workFocusLinkTotals } from '../shared/workFocus';
import { Router } from 'express';
import { z } from 'zod';
import { newId } from '../shared/ids';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { assignedWorkOnly } from '../shared/assignedWork';
import { findUserRole } from '../shared/rbac';
import { canOpenScreen } from '../shared/screens';
import { focusWithinScope, WORK_FOCUS_RECORD_KINDS, WORK_FOCUS_STATES, type WorkFocus, type WorkFocusDraft, type WorkFocusCategory, type WorkFocusRecordLinks } from '../shared/workFocus';
import { readWorkFocusCatalog, WORK_FOCUS_CATALOG_KEY as catalogKey } from './workLogFocus';
import { focusCategoryKey, readFocusCategories, WORK_FOCUS_CATEGORIES_KEY } from './workFocusCategories';
import { focusScope } from './workFocusScope';
import { linksForFocus, recordReader, sourceTarget, targetKey, type FocusTarget } from './workFocusRecords';
import { summarizeWorkFocusUsage } from './workFocusReport';
import { productionFocusInsights } from './productionFocusInsights';
import { moduleAllowed, requireModule } from './moduleAccess';
import type { AuthContext } from './auth';
import { canRead } from './policy';
import type { NewsroomDatabase } from './db';
import { validProductionRef } from '../shared/productionRelations';
import { readProductionRelations, readProductionCalendar, validProductionCalendarRange } from './productionRelations';

const id = z.string().trim().min(1).max(160);
const ids = z.array(id).max(100).refine(values => new Set(values).size === values.length);
const fields = z.object({ title: z.string().trim().min(1).max(140), description: z.string().trim().max(4000).optional(),
  expectedOutcome: z.string().trim().max(2000).optional(), categoryId: id.nullable().optional(), parentId: id.nullable().optional(), stationIds: ids, departmentIds: ids, startsOn: z.iso.date(),
  endsOn: z.iso.date(), priority: z.enum(['NORMAL', 'URGENT']), state: z.enum(WORK_FOCUS_STATES) }).strict();
const patch = fields.partial().extend({ revision: z.number().int().positive(), followUpId: id.optional(),
  closureReason: z.string().trim().min(1).max(1000).optional() }).strict();
const ref = z.object({ kind: z.enum(WORK_FOCUS_RECORD_KINDS), recordId: id.regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..') }).strict();
const reportQuery = z.object({
  days: z.enum(['7', '30', '90', '365']).default('30').transform(Number),
  station: id.optional(), department: id.optional(), category: id.optional(),
  kind: z.enum(WORK_FOCUS_RECORD_KINDS).optional(), state: z.enum(WORK_FOCUS_STATES).optional(),
  query: z.string().trim().max(140).optional(),
}).strict();
const categoryName = z.string().trim().min(1).max(90).refine(name => !!focusCategoryKey(name));
const categoryCreate = z.object({ name: categoryName, stationIds: ids.default([]), departmentIds: ids.default([]) }).strict();
const categoryPatch = z.object({
  name: categoryName.optional(), stationIds: ids.optional(), departmentIds: ids.optional(), archived: z.boolean().optional(), revision: z.number().int().positive(),
}).strict().refine(value => value.name !== undefined || value.archived !== undefined || value.stationIds !== undefined || value.departmentIds !== undefined);
type Scope = Pick<WorkFocus, 'stationIds' | 'departmentIds'>;
const categoryScope = (category: Partial<Scope>): Scope => ({
  stationIds: category.stationIds ?? [], departmentIds: category.departmentIds ?? [],
});
const fitsTopic = (child: WorkFocusDraft, parent: WorkFocusDraft) =>
  focusWithinScope(child, parent) && child.startsOn >= parent.startsOn && child.endsOn <= parent.endsOn;
const linksKey = (id: string) => 'work-focus:v1:links:' + id;
const exceptionKey = (id: string) => 'work-focus:v1:exception:' + id;
const inverseKey = (target: FocusTarget) => 'work-focus:v1:record:' + targetKey(target);

export function workFocusRouter(db: NewsroomDatabase, error: (status: number, message: string) => Error) {
  const router = Router();
  const read = <T>(key: string): T[] => JSON.parse(db.getMeta(key) || '[]');
  const covered = (children: WorkFocus[]) => new Set(children
    .filter(child => child.state !== 'OPEN' && child.closureReason && child.followUpId)
    .flatMap(child => read<string>(exceptionKey(child.id))));
  const catalog = (locked = false) => readWorkFocusCatalog(db, locked);
  const fail = (status: number, message: string): never => { throw error(status, message); };
  const validateCategory = (draft: WorkFocusDraft, previousId?: string | null) => {
    if (!draft.categoryId) return;
    const category = readFocusCategories(db, true).find(item => item.id === draft.categoryId);
    if (!category || (!focusWithinScope(draft, category)) || (category.archived && category.id !== previousId))
      fail(422, 'اختر تصنيفًا نشطًا ومتاحًا لنطاق المحدد');
  };
  const validateTopic = (scope: ReturnType<typeof focusScope>, all: WorkFocus[], next: WorkFocus, previous?: WorkFocus) => {
    const children = all.filter(item => item.parentId === next.id);
    if (next.parentId) {
      if (next.parentId === next.id || children.length) return fail(422, 'يمكن استخدام مستوى واحد من المحددات الفرعية');
      const parent = all.find(item => item.id === next.parentId && scope.visible(item));
      if (!parent || parent.parentId || (parent.state !== 'OPEN' && next.parentId !== previous?.parentId))
        return fail(422, 'اختر موضوعًا رئيسيًا مفتوحًا');
      if (!fitsTopic(next, parent)) return fail(422, 'نطاق المحدد الفرعي وفترته يجب أن يقعا ضمن الموضوع الرئيسي');
    }
    if (children.some(child => !fitsTopic(child, next) || (child.state === 'OPEN' && next.state !== 'OPEN')))
      return fail(422, 'راجع نطاق المحددات الفرعية وفتراتها وأغلق الفروع المفتوحة قبل إغلاق الموضوع');
  };
  const request = (auth: AuthContext) => {
    const scope = focusScope(auth, db.getRow('settings', 'singleton')?.d);
    const record = recordReader(db, auth, scope);
    const categories = readFocusCategories(db).filter(category => scope.visible(categoryScope(category)))
      .map(category => ({ ...category, canManage: scope.manages(categoryScope(category)) }));
    const byCategory = new Map(categories.map(category => [category.id, category]));
    let visibleTopics: Set<string> | undefined;
    const canSeeTopic = (id: string) => (visibleTopics ??= new Set(catalog().filter(scope.visible).map(item => item.id))).has(id);
    const identified = (focus: WorkFocus): WorkFocus => ({ ...focus, canManage: scope.manages(focus),
      ...(focus.parentId && !canSeeTopic(focus.parentId) && { parentId: undefined }),
      ...(focus.categoryId && { category: byCategory.get(focus.categoryId) }),
    });
    const covers = (focus: WorkFocus, date: string) => date >= focus.startsOn && date <= focus.endsOn;
    const acceptsLinks = (focus: WorkFocus, date = scope.today) => focus.state === 'OPEN' && covers(focus, date);
    const find = (all: WorkFocus[], id: string) => all.find(item => item.id === id && scope.visible(item)) ?? fail(404, 'المحدد غير متاح');
    const targetRecord = (target: FocusTarget) => record(target) ?? fail(404, 'السجل غير متاح');
    function forRecord(target: FocusTarget, entry = targetRecord(target), all = catalog()): WorkFocusRecordLinks {
      const date = target.kind === 'workLogEntries' ? entry.data.workDate : scope.today;
      const direct = new Set(read<string>(inverseKey(target)));
      const fieldLinks = new Set<string>(target.kind === 'workLogEntries' ? entry.data.workFocusIds ?? [] : []);
      const source = target.kind === 'workLogEntries' ? sourceTarget(entry.data.source) : undefined;
      const original = source && record(source);
      const inherited = new Set(original && source ? read<string>(inverseKey(source)) : []);
      const result: WorkFocusRecordLinks = { linked: [], available: [], canChange: entry.canChange };
      for (const focus of all) {
        const fieldLink = fieldLinks.has(focus.id);
        if (!scope.visible(focus) || !entry.view(focus, false, fieldLink)) continue;
        const item = identified(focus);
        if (direct.has(focus.id) || fieldLink || (inherited.has(focus.id) && covers(focus, date) && original?.view(focus))) {
          result.linked.push({ ...item, canUnlink: !fieldLink && direct.has(focus.id) && entry.canChange && acceptsLinks(focus, date) });
        } else if (entry.canChange && acceptsLinks(focus, date)) result.available.push(item);
      }
      return result;
    }
    return { scope, record, identified, categories, covers, acceptsLinks, find, forRecord, targetRecord };
  };
  const targetOf = (input: unknown) => ref.safeParse(input).data ?? fail(400, 'نوع السجل أو معرّفه غير صالح');
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.get('/', (req, res) => {
    const { scope, identified, categories, acceptsLinks } = request(req.auth!);
    if (req.query.view === 'ticker') {
      const items = catalog().filter(item => scope.visible(item) && acceptsLinks(item))
        .sort((a, b) => Number(b.priority === 'URGENT') - Number(a.priority === 'URGENT') ||
          b.updatedAt.localeCompare(a.updatedAt))
        .map(({ id, title }) => ({ id, title }));
      return res.json({ items });
    }
    res.json({ items: catalog().filter(scope.visible).map(identified), canManage: scope.canManage,
      canManageCategories: scope.canManage, categories, stations: scope.stations, departments: scope.choices });
  });
  const changeCategory = (auth: AuthContext, changes: Partial<Scope> & { name?: string; archived?: boolean; revision?: number }, editId?: string) => {
    const scope = focusScope(auth, db.getRow('settings', 'singleton')?.d);
    if (!scope.canManage) return fail(403, 'إدارة التصنيفات تتطلب إدارة محددات القسم أو المحطة');
    return db.transaction(() => {
      const focuses = editId ? catalog(true) : [];
      const all = readFocusCategories(db, true);
      const previous = editId ? all.find(item => item.id === editId) : undefined;
      if (editId && (!previous || !scope.visible(categoryScope(previous)))) return fail(404, 'التصنيف غير متاح');
      if (previous && !scope.manages(categoryScope(previous))) return fail(403, 'التصنيف خارج نطاق إدارتك');
      if (previous && previous.revision !== changes.revision) return fail(409, 'تغيّر التصنيف. حدّث القائمة ثم أعد المحاولة');
      if (!editId && all.length >= 80) return fail(409, 'بلغت التصنيفات الحد الأقصى');
      const boundary = categoryScope({ ...previous, ...changes });
      if (!scope.valid(boundary)) return fail(400, 'المحطات والأقسام المحددة غير متوافقة');
      if (!scope.manages(boundary)) return fail(403, 'اختر المحطات والأقسام التي تديرها');
      if (previous && focuses.some(focus => focus.categoryId === previous.id && !focusWithinScope(focus, boundary)))
        return fail(422, 'النطاق الجديد يستبعد محددات مرتبطة بالتصنيف');
      const label = changes.name ?? previous!.name;
      const key = focusCategoryKey(label);
      const duplicate = all.find(item => item.id !== previous?.id && focusCategoryKey(item.name) === key);
      if (duplicate) return fail(409, scope.visible(categoryScope(duplicate))
        ? 'يوجد تصنيف بهذا الاسم: ' + duplicate.name + (duplicate.archived ? ' (مؤرشف)' : '') : 'اسم التصنيف مستخدم بالفعل');
      const saved: WorkFocusCategory = {
        ...boundary, id: previous?.id ?? newId('wfc'), name: label,
        archived: changes.archived ?? previous?.archived, revision: (previous?.revision ?? 0) + 1,
      };
      db.setMeta(WORK_FOCUS_CATEGORIES_KEY, JSON.stringify(previous ? all.map(item => item.id === saved.id ? saved : item) : [...all, saved]));
      return { ...saved, canManage: true };
    });
  };
  router.post('/categories', (req, res) => {
    const data = categoryCreate.safeParse(req.body).data;
    if (!data) return fail(400, 'أدخل اسمًا ونطاقًا صالحين للتصنيف');
    res.status(201).json(changeCategory(req.auth!, data));
  });
  router.patch('/categories/:id', (req, res) => {
    const data = categoryPatch.safeParse(req.body).data;
    if (!data) return fail(400, 'تعديلات التصنيف غير صالحة');
    res.json(changeCategory(req.auth!, data, req.params.id));
  });
  router.post('/', (req, res) => {
    const auth = req.auth!;
    const { scope, identified } = request(auth);
    if (!scope.canManage) return fail(403, 'إنشاء المحددات لمسؤولي المحطة أو القسم');
    const draft = fields.safeParse(req.body).data;
    if (!draft || draft.startsOn > draft.endsOn || !scope.valid(draft)) return fail(400, 'تحقق من عنوان المحدد ونطاقه وتاريخ بدايته ونهايته');
    if (!scope.manages(draft)) return fail(403, 'اختر المحطات والأقسام التي تديرها');
    const focus = db.transaction(() => {
      const all = catalog(true);
      if (all.length >= 2000) return fail(409, 'بلغت المحددات العدد الأقصى');
      validateCategory(draft);
      const now = new Date().toISOString();
      const focus: WorkFocus = { ...draft, id: newId('wf'), revision: 1, ownerId: auth.user.id, createdAt: now, updatedAt: now };
      validateTopic(scope, all, focus);
      db.setMeta(catalogKey, JSON.stringify([focus, ...all]));
      return focus;
    });
    res.status(201).json(identified(focus));
  });
  router.patch('/:id', (req, res) => {
    const { scope, identified, find, record } = request(req.auth!);
    const changes = patch.safeParse(req.body).data;
    if (!changes) return fail(400, 'بيانات تعديل المحدد أو رقم النسخة غير صالحة');
    const focus = db.transaction(() => {
      const all = catalog(true);
      const old = find(all, req.params.id);
      if (!scope.manages(old)) return fail(403, 'لست مخولاً بتعديل هذا المحدد');
      if (old.revision !== changes.revision) return fail(409, 'عدّل زميل هذا المحدد. حمّل النسخة الحالية ثم أعد المحاولة');
      if (old.state === 'ARCHIVED' || (old.state === 'CLOSED' && (changes.state !== 'ARCHIVED' ||
        Object.entries(changes).some(([key, value]) => key !== 'state' && key !== 'revision' && JSON.stringify(old[key as keyof WorkFocus]) !== JSON.stringify(value))))) {
        return fail(409, 'المحدد مقفل. يمكن أرشفة المحدد المغلق');
      }
      const next = { ...old, ...changes, revision: old.revision + 1, updatedAt: new Date().toISOString() };
      if (changes.closureReason && changes.state !== 'CLOSED') return fail(400, 'سبب الاستثناء خاص بإغلاق المحدد');
      if (changes.followUpId) {
        const user = db.getRow('users', changes.followUpId)?.d;
        if (!user || user.deletedAt || user.isActive === false || !canRead(req.auth!, 'users', user)
          || (next.stationIds.length && !next.stationIds.includes(user.stationId))) return fail(422, 'اختر مسؤول متابعة متاحًا للمحطة');
      }
      if (changes.state === 'CLOSED' && old.state === 'OPEN') {
        const branches = all.filter(child => child.parentId === old.id && scope.visible(child));
        const documented = covered(branches);
        const links = [old, ...branches]
          .flatMap(focus => linksForFocus(db, record, focus, read<FocusTarget>(linksKey(focus.id))));
        const unresolved = links.filter(link => !documented.has(targetKey(link)) && workFocusLinkTotals([link], scope.today).overdue);
        if (unresolved.length && (!changes.closureReason || !next.followUpId))
          return fail(422, 'حدّد مسؤول متابعة وسبب إغلاق المحدد رغم وجود سجلات متأخرة');
        if (unresolved.length) db.setMeta(exceptionKey(old.id), JSON.stringify([...new Set(unresolved.map(targetKey))]));
        next.closedById = req.auth!.user.id;
      }
      if (next.startsOn > next.endsOn || !scope.valid(next)) return fail(400, 'النطاق أو الفترة غير صالحين');
      if (!scope.manages(next)) return fail(403, 'النطاق الجديد يتجاوز المحطات أو الأقسام التي تديرها');
      validateCategory(next, old.categoryId);
      validateTopic(scope, all, next, old);
      db.setMeta(catalogKey, JSON.stringify(all.map(item => item.id === old.id ? next : item)));
      return next;
    });
    res.json(identified(focus));
  });
  router.get('/production-calendar', async (req, res) => {
    const q = z.object({ from: z.string(), to: z.string(), scope: z.enum(['personal', 'department']), department: id.optional() }).strict().safeParse(req.query);
    if (!q.success || !validProductionCalendarRange(q.data.from, q.data.to)) return fail(400, 'فترة التقويم غير صالحة أو تتجاوز ستة أسابيع');
    const result = await readProductionCalendar(db, req.auth!, q.data);
    if (result.kind === 'denied') return fail(403, 'التقويم خارج نطاق صلاحياتك');
    if (result.kind === 'stale') return fail(409, 'تغيّرت البيانات؛ أعد تحميل التقويم');
    res.json(result.data);
  });
  router.get('/records/:kind/:id/production', (req, res) => {
    const target = validProductionRef(req.params.kind, req.params.id);
    const cursor = req.query.cursor;
    if (!target || (cursor !== undefined && typeof cursor !== 'string') || Object.keys(req.query).some(key => key !== 'cursor'))
      return fail(400, 'نوع السجل أو مؤشر الصفحة غير صالح');
    const result = readProductionRelations(db, req.auth!, target, typeof cursor === 'string' ? cursor : undefined);
    if (result.kind === 'missing') return fail(404, 'السجل غير متاح');
    if (result.kind === 'stale') return fail(409, 'تغيّرت البيانات؛ أعد فتح العناصر المرتبطة');
    res.json(result.data);
  });
  router.get('/records/:kind/:id', (req, res) => {
    res.json(request(req.auth!).forRecord(targetOf({ kind: req.params.kind, recordId: req.params.id })));
  });
  router.get('/report', requireModule('reports'), (req, res) => {
    const auth = req.auth!;
    if (assignedWorkOnly(auth.can) || !canOpenScreen('reports', findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN')) {
      return fail(403, 'لا تملك صلاحية عرض التقارير');
    }
    const filters = reportQuery.safeParse(req.query).data ?? fail(400, 'فلاتر تقرير المحددات غير صالحة');
    const { scope, record, identified, categories } = request(auth);
    const stationAllowed = (id?: string) => moduleAllowed(auth, 'reports', id);
    if (filters.station && (!scope.stations.some(station => station.id === filters.station) || !stationAllowed(filters.station)) ||
      filters.department && !scope.choices.some(department => department.id === filters.department) ||
      filters.category && !categories.some(category => category.id === filters.category)) {
      return fail(403, 'اختر محطة أو قسمًا أو تصنيفًا ضمن نطاقك');
    }
    const focuses = catalog().filter(item => scope.visible(item) && (!item.stationIds.length || item.stationIds.some(stationAllowed))).map(identified);
    const report = summarizeWorkFocusUsage(db, scope, record, focuses, focusId => read<FocusTarget>(linksKey(focusId)), { ...filters, days: filters.days ?? 30 }, stationAllowed);
    res.json({ ...report, canExportWorkLog: auth.can('workLog.export'), stations: report.stations.filter(station => stationAllowed(station.id)),
      categories: categories.map(({ id, name }) => ({ id, name })) });
  });
  router.get('/:id/production-insights', (req,res) => {
    const { find, record, scope }=request(req.auth!);
    const current=find(catalog(),req.params.id);
    if (!scope.manages(current))
      return fail(403,'عرض مؤشرات الإنتاج لإدارة المحدد');
    const links=linksForFocus(db,record,current,read<FocusTarget>(linksKey(current.id)));
    res.json(productionFocusInsights(db,req.auth!,record,links));
  });
  router.get('/:id', (req, res) => {
    const { scope, identified, find, record } = request(req.auth!);
    const all = catalog();
    const current = find(all, req.params.id);
    const linksFor = (focus: WorkFocus) => linksForFocus(db, record, focus, read<FocusTarget>(linksKey(focus.id)));
    const links = linksFor(current);
    const parent = current.parentId ? all.find(item => item.id === current.parentId && scope.visible(item)) : undefined;
    const children = all.filter(item => item.parentId === current.id && scope.visible(item));
    const combined = new Map(links.map(link => [targetKey(link), link]));
    for (const child of children) {
      for (const link of linksFor(child)) combined.set(targetKey(link), link);
    }
    const documented = covered(children);
    const unresolved = [...combined.values()].filter(link => !documented.has(targetKey(link)));
    res.json({ focus: identified(current), links, canExportWorkLog: req.auth!.can('workLog.export'), totals: workFocusLinkTotals(links, scope.today),
      unresolvedOverdue: workFocusLinkTotals(unresolved, scope.today).overdue,
      ...((parent || children.length) && { topic: { ...(parent && { parent: identified(parent) }),
        children: children.map(child => ({ ...identified(child), totals: workFocusLinkTotals(linksFor(child), scope.today) })), totals: workFocusLinkTotals([...combined.values()], scope.today) } }),
    });
  });
  function change(auth: AuthContext, focusId: string, target: FocusTarget, attach: boolean) {
    const { find, acceptsLinks, targetRecord, forRecord } = request(auth);
    return db.transaction(() => {
      const all = catalog(true);
      const focus = find(all, focusId);
      const entry = targetRecord(target);
      if (!entry.canChange) return fail(403, 'يلزم امتلاك صلاحية التعامل مع السجل لتغيير ارتباطه');
      if (!entry.view(focus)) return fail(403, 'السجل خارج نطاق المحدد');
      if (!acceptsLinks(focus, target.kind === 'workLogEntries' ? entry.data.workDate : undefined)) return fail(409, 'يجب أن يكون المحدد مفتوحاً وأن يقع تاريخ العمل ضمن فترته');
      const key = targetKey(target);
      const targets = read<FocusTarget>(linksKey(focusId));
      const present = targets.some(candidate => targetKey(candidate) === key);
      if (present !== attach) {
        if (attach && targets.length >= 2000) return fail(409, 'بلغت روابط المحدد العدد الأقصى');
        const inverse = read<string>(inverseKey(target));
        db.setMeta(linksKey(focusId), JSON.stringify(attach ? [...targets, target] : targets.filter(candidate => targetKey(candidate) !== key)));
        db.setMeta(inverseKey(target), JSON.stringify(attach ? [...new Set([...inverse, focusId])] : inverse.filter(id => id !== focusId)));
      }
      return forRecord(target, entry, all);
    });
  }
  router.post('/:id/links', (req, res) => res.json(change(req.auth!, req.params.id, targetOf(req.body), true)));
  router.delete('/:id/links/:kind/:recordId', (req, res) => res.json(change(req.auth!, req.params.id, targetOf({ kind: req.params.kind, recordId: req.params.recordId }), false)));
  return router;
}
