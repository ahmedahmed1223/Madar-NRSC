import { Router } from 'express';
import { affiliationRevision, affiliationRouter, reportAffiliation } from './administrativeAffiliation';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import { rosterDay } from '../shared/roster';
import {
  sourceLabels,
  type ManagementSource,
  type ManagementQuery,
  type ManagementDataset,
  type ManagementPreset,
  type ManagementResult,
  type Breakdown,
} from '../shared/managementReports';
import { USAGE_UNITS } from '../shared/userUsageReport';
import { reportBoundaries, reportEnabled } from './managementScope';
import { enqueueReport, getReportJob, cancelReport } from './managementJobs';
import { graphicsReport } from './graphicsReport';
import { managementProduction, productionUnits } from './managementProduction';
import { usageManagement } from './usageManagement';
import { hasReportRule, reportOversight } from './reportOversight';
import { currentBusinessActor, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';

const sources = Object.keys(sourceLabels) as [ManagementSource, ...ManagementSource[]];
const source = z.enum(sources);
const word = z.string().max(210);
const day = z.string().refine((v) => rosterDay(v));
const group = z.enum(['actor', 'station', 'department', 'administrative']);
const input = z
  .object({
    source,
    from: z.union([z.literal(''), day]),
    to: day,
    stations: z.array(word.min(1)).max(128),
    employeeStations: z.array(word.min(1)).max(128),
    employee: word,
    department: word,
    unit: word,
    group,
    metric: word,
    compare: z.boolean(),
    page: z.number().int().min(1).max(100000),
    asOf: z.string().datetime().optional(),
    fingerprint: z.string().length(64).optional(),
    output: z.boolean().optional(),
    enqueue: z.boolean().optional(),
    job: z.string().uuid().optional(),
    annotation: z
      .object({ row: word.min(1), text: z.string().trim().min(1).max(500) })
      .strict()
      .optional(),
  })
  .strict();
const preset = z
  .object({
    source,
    shared: z.boolean(),
    id: z.string().uuid().optional(),
    version: z.number().int().nonnegative(),
    title: z.string().trim().min(1).max(90),
    group,
    chart: z.enum(['bar', 'line']),
    compare: z.boolean(),
    metrics: z.array(z.string().min(1).max(90)).max(100),
    sections: z
      .array(z.enum(['metrics', 'trend', 'ranking', 'records']))
      .min(1)
      .max(4),
    remove: z.boolean().optional(),
  })
  .strict();
const units = {
  ...productionUnits,
  usage: USAGE_UNITS,
  graphics: { urgent: 'العاجل', ticker: 'الشريط', bulletins: 'الموجز', graphics: 'الجرافيك', ograf: 'OGraf' },
};
const templatesKey = (uid: string, shared: boolean) =>
  'management.layouts.v1.' + (shared ? 'organization' : 'user.' + uid);
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const noteKey = (uid: string, src: ManagementSource, key: string) => 'management.note.' + hash([uid, src, key]);
const allowedSources = (db: NewsroomDatabase, auth: AuthContext) => sources.filter((s) => reportEnabled(db, auth, s));
const allowedToShare = (auth: AuthContext) => auth.can('reports.templates');
const rangeZone = (db: NewsroomDatabase) =>
  stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC';
function timeCounts(rows: ManagementDataset['rows'], zone: string, by: Breakdown) {
  const buckets = new Map<string, number>(),
    rank = new Map<string, number>();
  for (const row of rows) {
    const label = row[by] || 'غير منسوب';
    rank.set(label, (rank.get(label) ?? 0) + 1);
    const at = Date.parse(row.at);
    if (!Number.isFinite(at)) continue;
    const key = stationWall(at, zone).date;
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  return {
    trends: [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([at, value]) => ({ at, value })),
    ranking: [...rank]
      .sort(([a, va], [b, vb]) => vb - va || a.localeCompare(b, 'ar'))
      .map(([label, value]) => ({ label, value })),
  };
}
function dataset(db: NewsroomDatabase, auth: AuthContext, q: ManagementQuery, signal?: AbortSignal) {
  return q.source === 'graphics'
    ? graphicsReport(db, auth, q, signal)
    : q.source === 'usage'
      ? usageManagement(db, auth, q)
      : managementProduction(db, auth, q);
}
async function collect(
  db: NewsroomDatabase,
  auth: AuthContext,
  q: ManagementQuery,
  f: z.infer<typeof input>,
  progress?: (pct: number) => void,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  progress?.(10);
  const current = await dataset(db, auth, q, signal);
  if (q.affiliation || f.group === 'administrative') {
    current.columns.push(q.source === 'usage' ? 'التبعية الإدارية الحالية' : 'التبعية الإدارية وقت السجل');
    for (const row of current.rows) {
      row.administrative ||= 'غير موثّق';
      row.cells.push(row.administrative);
    }
    current.notes.push(q.source === 'usage'
      ? 'التبعية تخص الحساب وقت إعداد التقرير. لا تعيد توزيع العمليات التاريخية على محطته الحالية.'
      : 'تُعرض التبعية المعتمدة بتاريخ السجل مستقلة عن محطة العمل أو البث. غير موثّق يشمل البيانات الناقصة أو خارج النطاق.');
  }
  progress?.(55);
  signal?.throwIfAborted();
  let prior: ManagementDataset | undefined;
  if (f.compare && q.from) {
    const duration = 1 + Math.round((Date.parse(q.to) - Date.parse(q.from)) / 86400000);
    prior = await dataset(db, auth, { ...q, from: addDaysIso(q.from, -duration), to: addDaysIso(q.from, -1) }, signal);
  }
  progress?.(78);
  signal?.throwIfAborted();
  const sorted = current.rows.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  const partial = !!(current.partial || prior?.partial);
  const fingerprint = hash([auth.user.id, q, current, prior?.metrics, partial]);
  const filtered = f.metric ? sorted.filter((r) => r.metrics.includes(f.metric)) : sorted;
  const exportable = current.exportable !== false && prior?.exportable !== false;
  return { current, sorted, filtered, fingerprint, prior, exportable, partial };
}

export function managementRouter(db: NewsroomDatabase, aiEnabled: () => boolean) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  router.use('/affiliations', affiliationRouter(db));
  router.get('/access', (req, res) => {
    const auth = req.auth!;
    const covered = hasReportRule(db, auth.user.id) ? sources.filter((s) => reportOversight(db, auth, s)) : [];
    const permitted = allowedSources(db, auth);
    res.json({ data: { covered, available: permitted.length > 0, sources: permitted } });
  });
  router.delete('/jobs/:id', (req, res) => {
    res.status(cancelReport(db, req.auth!, req.params.id) ? 204 : 404).end();
  });
  router.get('/options', (req, res) => {
    const auth = req.auth!,
      available = allowedSources(db, auth);
    const chosen = req.query.source ?? available[0];
    if (!source.safeParse(chosen).success || !available.includes(chosen as ManagementSource)) {
      res.status(403).json({ error: 'لا توجد تقارير متاحة ضمن هذا النطاق.' });
      return;
    }
    const selected = chosen as ManagementSource;
    const { oversight, ...scope } = reportBoundaries(db, auth, selected);
    const templates = [false, true]
      .flatMap((shared) => JSON.parse(db.getMeta(templatesKey(auth.user.id, shared)) || '[]') as ManagementPreset[])
      .filter((r) => r.source === selected);
    const zone = rangeZone(db);
    res.json({
      data: {
        ...scope,
        sources: available,
        units: units[selected],
        templates,
        zone,
        today: stationWall(Date.now(), zone).date,
        canAnnotate: !!oversight?.annotate,
        canShare: allowedToShare(auth),
        restricted: hasReportRule(db, auth.user.id),
      },
    });
  });
  router.post('/templates', (req, res) => {
    const parsed = preset.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'تحقّق من عنوان القالب وترتيب أقسامه.' });
      return;
    }
    const { remove, ...template } = parsed.data;
    const result = db.transaction(() => {
      const user = req.auth!.user.id;
      const auth = currentBusinessActor(db, { userId: user, sessionId: req.auth!.sessionId }, true);
      if (!auth || !reportEnabled(db, auth, template.source) || (template.shared && !allowedToShare(auth))) return 403;
      const key = templatesKey(user, template.shared);
      const current: ManagementPreset[] = JSON.parse(db.lockMeta(key, '[]')!);
      const stored = current.find((t) => t.id === template.id);
      if (
        (!stored && (template.id || remove)) ||
        (stored?.version ?? 0) !== template.version ||
        (stored && stored.source !== template.source)
      )
        return 409;
      const rest = current.filter((t) => t !== stored);
      if (!remove && rest.length >= 50) return 422;
      const id = template.id ?? randomUUID();
      if (!remove)
        rest.unshift({
          ...template,
          id,
          version: template.version + 1,
          sections: [...new Set(template.sections)],
          metrics: [...new Set(template.metrics)],
        });
      db.setMeta(key, JSON.stringify(rest));
      if (template.shared)
        recordAuditEntry(
          db,
          auth.user,
          'REPORT_TEMPLATE_CHANGED',
          'REPORT',
          id,
          'SECURITY',
          remove ? 'حذف قالب إداري' : 'حفظ قالب إداري',
        );
      return rest.filter((t) => t.source === template.source);
    });
    if (typeof result === 'number') {
      res
        .status(result)
        .json({
          error:
            result === 409
              ? 'تغيّر القالب، أعد تحميله.'
              : result === 422
                ? 'بلغت حد القوالب المحفوظة.'
                : 'لا تملك إذن حفظ هذا القالب.',
        });
      return;
    }
    res.json({ data: result });
  });
  router.post('/query', async (req, res, next) => {
    try {
      const auth = req.auth!,
        parsed = input.safeParse(req.body);
      const deny = () => res.status(403).json({ error: 'هذا النطاق أو الإجراء غير متاح لحسابك.' });
      const stale = () => res.status(409).json({ error: 'تغيّرت النتائج أو الصلاحيات. حدّث المعاينة قبل المتابعة.' });
      if (!parsed.success) {
        res.status(400).json({ error: 'راجع حقول التقرير والفترة.' });
        return;
      }
      const f = parsed.data,
        zone = rangeZone(db);
      const now = Date.now(),
        asOf = f.asOf || new Date(now).toISOString();
      if (
        f.from > f.to ||
        Date.parse(asOf) > now ||
        (!f.from && f.compare) ||
        f.to > stationWall(now, zone).date ||
        (f.unit && !Object.hasOwn(units[f.source], f.unit)) ||
        (f.source !== 'graphics' && f.employeeStations.length)
      ) {
        res.status(400).json({ error: 'راجع الفترة والوحدة ثم أعد المحاولة.' });
        return;
      }
      if (!reportEnabled(db, auth, f.source)) {
        deny();
        return;
      }
      const scope = reportBoundaries(db, auth, f.source);
      const allowed = scope.stations.map((s) => s.id);
      if (
        !allowed.length ||
        [...f.stations, ...f.employeeStations].some((s) => !allowed.includes(s)) ||
        (f.department && !scope.departments.some((d) => d.id === f.department)) ||
        (f.employee && !scope.employees.some((u) => u.id === f.employee)) ||
        (f.output && !scope.canExport) ||
        (f.annotation && !scope.oversight?.annotate)
      ) {
        deny();
        return;
      }
      if ((f.page > 1 || f.output || f.annotation || f.fingerprint) && (!f.fingerprint || !f.asOf)) {
        stale();
        return;
      }
      const revision = db.getMeta(affiliationRevision) || '0';
      const q: ManagementQuery = {
        affiliationRevision: revision,
        affiliation: revision !== '0' ? reportAffiliation(db, scope, zone) : undefined,
        source: f.source,
        from: f.from,
        to: f.to,
        zone,
        asOf,
        department: f.department,
        employee: f.employee,
        unit: f.unit,
        stations: [...new Set(f.stations.length ? f.stations : f.source === 'usage' ? [] : allowed)].sort(),
        employeeStations: [...new Set(f.employeeStations)].sort(),
        oversight: scope.oversight,
        aiEnabled: aiEnabled(),
      };
      const authority = () =>
        hash([
          scope,
          [...auth.permissions].sort(),
          db.getRow('settings', 'singleton')?.v,
          db.getMeta(affiliationRevision),
          db.getMeta('management.oversight.v1.' + auth.user.id),
          aiEnabled(),
        ]);
      const original = authority();
      const authorized = () => {
        const active = currentBusinessActor(db, { userId: auth.user.id, sessionId: auth.sessionId });
        if (
          !active ||
          !reportEnabled(db, active, f.source) ||
          hash(reportBoundaries(db, active, f.source)) !== hash(scope) ||
          hash([...active.permissions].sort()) !== hash([...auth.permissions].sort()) ||
          original !== authority()
        )
          return null;
        return active;
      };
      if (f.enqueue || f.job) {
        if (!f.output || f.annotation || (f.enqueue && f.job) || !authorized()) {
          deny();
          return;
        }
        const key = hash([original, q, f.metric, f.group, f.compare, f.fingerprint]);
        if (f.job) {
          const job = getReportJob(db, auth, f.job);
          if (!job || job.fingerprint !== key) {
            deny();
            return;
          }
          if (!job.result) {
            res.json({ status: job.status, progress: job.progress });
            return;
          }
          // A worker never returns its whole table to a browser in one response.
          const start = (f.page - 1) * 500;
          res.json({
            status: 'ready',
            progress: 100,
            data: { ...job.result, fingerprint: f.fingerprint, rows: job.result.rows.slice(start, start + 500) },
          });
          return;
        }
        const ticket = enqueueReport(db, auth, key, async (signal, progress) => {
          const actor = authorized();
          if (!actor) throw Error('scope');
          const r = await collect(db, actor, q, f, progress, signal);
          if (
            !authorized() ||
            r.fingerprint !== f.fingerprint ||
            !r.exportable ||
            r.partial ||
            (f.metric && !r.current.metrics.some((m) => m.id === f.metric))
          )
            throw Error('stale');
          progress(89);
          return {
            ...r.current,
            rows: r.filtered,
            fingerprint: key,
            asOf,
            zone,
            partial: false,
            exportable: true,
            previous: r.prior?.metrics,
            matching: r.filtered.length,
            total: r.sorted.length,
            annotations: {},
            ...timeCounts(r.filtered, zone, f.group),
          };
        });
        if (!ticket) {
          res.status(429).json({ error: 'طابور التقارير مشغول. أعد المحاولة بعد قليل.' });
          return;
        }
        res.status(202).json(ticket);
        return;
      }
      const read = new AbortController();
      res.once('close', () => read.abort());
      const {
        current,
        sorted,
        filtered,
        fingerprint,
        prior,
        partial,
        exportable: allowedOutput,
      } = await collect(db, auth, q, f, undefined, read.signal);
      if (res.destroyed) return;
      const active = authorized();
      if (!active) {
        deny();
        return;
      }
      const exportable = scope.canExport && allowedOutput;
      if (f.output && !exportable) {
        deny();
        return;
      }
      if (f.output && partial) {
        res.status(422).json({ error: 'التغطية ناقصة. ضيّق الفترة قبل تصدير التقرير.' });
        return;
      }
      if (f.metric && !current.metrics.some((m) => m.id === f.metric)) {
        stale();
        return;
      }
      if (f.fingerprint && f.fingerprint !== fingerprint) {
        stale();
        return;
      }
      if (f.annotation) {
        if (!filtered.some((r) => r.id === f.annotation!.row)) {
          deny();
          return;
        }
        const note = f.annotation;
        db.transaction(() => {
          db.setMeta(noteKey(auth.user.id, q.source, note.row), note.text);
          recordAuditEntry(
            db,
            active.user,
            'REPORT_NOTE',
            'REPORT',
            hash([q.source, note.row]),
            'SECURITY',
            'ملاحظة إشراف خاصة',
          );
        });
      }
      const size = f.output ? 500 : 35;
      const rows = filtered.slice((f.page - 1) * size, f.page * size);
      const annotations: Record<string, string> = {};
      if (scope.oversight?.annotate) {
        const notes = db.metadataForKeys(rows.map((r) => noteKey(auth.user.id, q.source, r.id)));
        for (const row of rows) {
          const text = notes.get(noteKey(auth.user.id, q.source, row.id));
          if (text) annotations[row.id] = text;
        }
      }
      const result: ManagementResult = {
        ...current,
        rows,
        fingerprint,
        asOf,
        zone,
        partial,
        exportable,
        previous: prior?.metrics,
        matching: filtered.length,
        total: sorted.length,
        annotations,
        ...timeCounts(filtered, zone, f.group),
      };
      res.json({ data: result });
    } catch (e) {
      if (res.destroyed) return;
      if (e instanceof Error && e.message === 'scope') {
        res.status(403).json({ error: 'هذه التصفية خارج نطاق حسابك.' });
        return;
      }
      if (e instanceof Error && e.message === 'large') {
        res.status(422).json({ error: 'ضيّق النطاق لتقليل حجم التقرير.' });
        return;
      }
      next(e);
    }
  });
  return router;
}
