import { Router } from 'express';
import { z } from 'zod';
import { newId } from '../shared/ids';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { WORK_FOCUS_RECORD_KINDS, WORK_FOCUS_STATES, type WorkFocus, type WorkFocusRecordLinks } from '../shared/workFocus';
import { readWorkFocusCatalog, WORK_FOCUS_CATALOG_KEY as catalogKey } from './workLogFocus';
import { focusScope } from './workFocusScope';
import { linkTotals, recordReader, sourceTarget, targetKey, type FocusTarget } from './workFocusRecords';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';

const id = z.string().trim().min(1).max(160);
const ids = z.array(id).max(100).refine(values => new Set(values).size === values.length);
const fields = z.object({ title: z.string().trim().min(1).max(140), description: z.string().trim().max(4000).optional(),
  expectedOutcome: z.string().trim().max(2000).optional(), stationIds: ids, departmentIds: ids, startsOn: z.iso.date(),
  endsOn: z.iso.date(), priority: z.enum(['NORMAL', 'URGENT']), state: z.enum(WORK_FOCUS_STATES) }).strict();
const patch = fields.partial().extend({ revision: z.number().int().positive() }).strict();
const ref = z.object({ kind: z.enum(WORK_FOCUS_RECORD_KINDS), recordId: id.regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..') }).strict();
const linksKey = (id: string) => 'work-focus:v1:links:' + id;
const inverseKey = (target: FocusTarget) => 'work-focus:v1:record:' + targetKey(target);

export function workFocusRouter(db: NewsroomDatabase, error: (status: number, message: string) => Error) {
  const router = Router();
  const read = <T>(key: string): T[] => JSON.parse(db.getMeta(key) || '[]');
  const catalog = (locked = false) => readWorkFocusCatalog(db, locked);
  const fail = (status: number, message: string): never => { throw error(status, message); };
  const request = (auth: AuthContext) => {
    const scope = focusScope(auth, db.getRow('settings', 'singleton')?.d);
    const record = recordReader(db, auth, scope);
    const identified = (focus: WorkFocus): WorkFocus => ({ ...focus, canManage: scope.manages(focus) });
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
    return { scope, record, identified, covers, acceptsLinks, find, forRecord, targetRecord };
  };
  const targetOf = (input: unknown) => ref.safeParse(input).data ?? fail(400, 'نوع السجل أو معرّفه غير صالح');
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.get('/', (req, res) => {
    const { scope, identified } = request(req.auth!);
    res.json({ items: catalog().filter(scope.visible).map(identified), canManage: scope.canManage, stations: scope.stations, departments: scope.choices });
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
      const now = new Date().toISOString();
      const focus: WorkFocus = { ...draft, id: newId('wf'), revision: 1, ownerId: auth.user.id, createdAt: now, updatedAt: now };
      db.setMeta(catalogKey, JSON.stringify([focus, ...all]));
      return focus;
    });
    res.status(201).json(identified(focus));
  });
  router.patch('/:id', (req, res) => {
    const { scope, identified, find } = request(req.auth!);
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
      if (next.startsOn > next.endsOn || !scope.valid(next)) return fail(400, 'النطاق أو الفترة غير صالحين');
      if (!scope.manages(next)) return fail(403, 'النطاق الجديد يتجاوز المحطات أو الأقسام التي تديرها');
      db.setMeta(catalogKey, JSON.stringify(all.map(item => item.id === old.id ? next : item)));
      return next;
    });
    res.json(identified(focus));
  });
  router.get('/records/:kind/:id', (req, res) => {
    res.json(request(req.auth!).forRecord(targetOf({ kind: req.params.kind, recordId: req.params.id })));
  });
  router.get('/:id', (req, res) => {
    const { scope, identified, find, record, covers } = request(req.auth!);
    const focus = find(catalog(), req.params.id);
    const direct = read<FocusTarget>(linksKey(focus.id));
    const visible = new Set<string>();
    const links = direct.flatMap(target => {
      const item = record(target)?.view(focus);
      if (!item) return [];
      visible.add(targetKey(target));
      return [item];
    });
    for (const row of db.workLogEntriesForFocusField(focus.id)) {
      const target = { kind: 'workLogEntries', recordId: row.id } as const;
      if (visible.has(targetKey(target))) continue;
      const item = record(target, row.d)?.view(focus, false, true);
      if (!item) continue;
      visible.add(targetKey(target));
      links.push(item);
    }
    if (visible.size && direct.some(target => target.kind !== 'workLogEntries' && visible.has(targetKey(target)))) {
      for (const row of db.workLogEntriesForFocusSources(direct.filter(target => visible.has(targetKey(target))).map(target => target.recordId))) {
        const original = sourceTarget(row.d.source);
        const target = { kind: 'workLogEntries', recordId: row.id } as const;
        if (!original || !visible.has(targetKey(original)) || visible.has(targetKey(target)) || !covers(focus, row.d.workDate)) continue;
        const item = record(target, row.d)?.view(focus, true);
        if (item) links.push(item);
      }
    }
    res.json({ focus: identified(focus), links, totals: linkTotals(links, scope.today) });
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
