import { airingSummary, type BroadcastWithArchive } from '../shared/broadcastArchive';
import { taskAssigneeId } from '../shared/assignedWork';
import { stepStatusName, stepTypesOf, stepTypeName } from '../shared/productionCards';
import { cardWorkflowTrack, workflowAccess } from '../shared/workflowAccess';
import { rosterScope } from '../shared/rosterScope';
import { TASK_STATUS_LABELS } from '../shared/labels';
import { taskSamplePercentiles } from '../shared/operationalTaskMetrics';
import { summarizeOperationalWork, type OperationalWorkRow } from '../shared/operationalReports';
import { confirmedDeliveryKeys, type WorkLogReportEntry } from '../shared/workLogReport';
import { canManageWorkLogScope } from '../shared/workLogScope';
import { SHIFTS } from '../shared/roster';
import { stationWall } from '../shared/stationTime';
import { departmentsOf } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { type ManagementQuery, type ManagementDataset, type ManagementRow } from '../shared/managementReports';
import { type CollectionName } from '../shared/collections';
import { fromLocalInputValue } from '../shared/dates';
import { entryStation, reportCompletions, completionDate } from './workLog';
import { canRead } from './policy';
import { moduleAllowed } from './moduleAccess';
import { reportPageReader, acceptsRow, reportEnabled } from './managementScope';
import { reportOversight } from './reportOversight';
import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';

export const productionUnits = {
  production: {
    news: 'التحرير',
    air: 'خطة البث والتنفيذ',
    stages: 'مراحل الإنتاج',
    achievements: 'الإنجازات حسب التخصص',
  },
  tasks: { tasks: 'المهام', cards: 'خطوات التكليفات' },
  roster: { MORNING: 'صباحية', EVENING: 'مسائية', NIGHT: 'ليلية' },
  workLog: { manual: 'إدخالات سجل العمل', automatic: 'إنجازات مرتبطة' },
};
const decimal = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
const elapsed = (start?: string, end?: string) => {
  const ms = Date.parse(end ?? '') - Date.parse(start ?? '');
  return Number.isFinite(ms) && ms >= 0 ? ms / 60000 : null;
};

export function managementProduction(db: NewsroomDatabase, auth: AuthContext, q: ManagementQuery): ManagementDataset {
  const settings = db.getRow('settings', 'singleton')?.d,
    teams = departmentsOf(settings);
  const stations = new Map(stationsOf(settings).map((s) => [s.id, s.name]));
  const teamNames = new Map(teams.map((d) => [d.id, d.name]));
  const reader = reportPageReader(db);
  const dateOnly = new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeZone: q.zone });
  const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeStyle: 'short', timeZone: q.zone });
  const midnights = new Map<string, string>();
  const midnight = (day: string) => {
    if (!midnights.has(day)) midnights.set(day, fromLocalInputValue(day + 'T00:00', q.zone));
    return midnights.get(day)!;
  };
  const lookup = (c: CollectionName, id: string) => db.getRow(c, id)?.d;
  const people = new Map<string, string>();
  const namedActors = new Set<string>();
  const person = (id?: string) => {
    if (!id) return 'غير منسوب';
    if (!people.has(id)) {
      const u = lookup('users', id);
      const named =
        u &&
        !u.deletedAt &&
        (auth.user.role === 'SUPER_ADMIN' || id === auth.user.id || !['ADMIN', 'SUPER_ADMIN'].includes(u.role)) &&
        (auth.can('users.view') || id === auth.user.id) &&
        canRead(auth, 'users', u, lookup) &&
        (!q.oversight || q.oversight.allows(u.stationId, u.departmentId));
      if (named) namedActors.add(id);
      people.set(id, named ? u.fullName : 'عضو الفريق');
    }
    return people.get(id)!;
  };
  const result: ManagementDataset = {
    metrics: [],
    notes: [],
    rows: [],
    columns: ['المادة أو السجل', 'المرحلة', 'الموظف', 'المحطة', 'القسم', 'الوقت المحلي', 'الدقائق'],
  };
  const measure = (id: string, label: string, value?: number | null, unit?: string, note?: string) => {
    result.metrics.push({
      id,
      label,
      value: value === undefined ? result.rows.filter((r) => r.metrics.includes(id)).length : value,
      unit,
      note,
    });
  };
  const day = (at: string) =>
    /^\d{4}-\d\d-\d\d$/.test(at) ? at : Number.isFinite(Date.parse(at)) ? stationWall(Date.parse(at), q.zone).date : '';
  const period = (at?: string) => {
    if (!at || !Number.isFinite(Date.parse(at))) return false;
    const date = day(at);
    return date >= q.from && date <= q.to && (at.length === 10 || Date.parse(at) <= Date.parse(q.asOf));
  };
  const within = (s?: string, d?: string, e?: string) => acceptsRow(q, s, d, e);
  const add = (
    id: string,
    title: string,
    stage: string,
    at: string,
    s: string,
    d: string | undefined,
    e: string | undefined,
    metrics: string[],
    duration?: number | null,
    actorDepartment?: string,
  ) => {
    const station = stations.get(s) || 'غير منسوب',
      department = teamNames.get(d || '') || 'غير منسوب',
      actor = person(e);
    const instant = at.length === 10 ? midnight(at) : at;
    const time = Number.isFinite(Date.parse(instant))
      ? (at.length === 10 ? dateOnly : dateTime).format(new Date(instant))
      : 'غير متاح';
    const row: ManagementRow = {
      id,
      at: instant,
      // Only a recorded actor department can supply the historical fallback.
      administrative: e && namedActors.has(e) ? q.affiliation?.(at, e, actorDepartment) : undefined,
      actor,
      station,
      department,
      metrics,
      cells: [title || 'دون عنوان', stage, actor, station, department, time, decimal(duration ?? null) ?? '—'],
    };
    result.rows.push(row);
  };
  const samples = (id: string, name: string, times: number[], excluded: number) => {
    const note = 'العينة ' + times.length + ' · توقيت ناقص أو غير صالح ' + excluded;
    measure(
      id + 'Mean',
      'متوسط ' + name,
      decimal(times.length ? times.reduce((a, b) => a + b, 0) / times.length : null),
      'دقيقة',
      note,
    );
    measure(id + 'Median', 'وسيط ' + name, decimal(taskSamplePercentiles([...times]).p50), 'دقيقة', note);
  };
  const unit = (key: string) => !q.unit || q.unit === key;
  const achievements = q.source === 'production' && unit('achievements');
  if (q.source === 'workLog' || (achievements && reportEnabled(db, auth, 'workLog'))) {
    const workScope = reportOversight(db, auth, 'workLog');
    if (!auth.can('workLog.export') || (workScope && !workScope.exportable)) result.exportable = false;
    type Entry = WorkLogReportEntry & { id: string; title?: string; createdAt?: string };
    const allowed = (item: { employeeId: string; departmentId?: string; stationId?: string }) => {
      if (!item.departmentId) return false;
      const s = entryStation(item, teams);
      return (
        within(s, item.departmentId, item.employeeId) &&
        moduleAllowed(auth, 'tasks', s) &&
        (workScope
          ? workScope.allows(s, item.departmentId)
          : canManageWorkLogScope(auth, { stationId: s, departmentId: item.departmentId }, teams, settings))
      );
    };
    const source = {
      productionCards: [...reader.read('productionCards')],
      tasks: [...reader.read('tasks')],
      workLogEntries: [...reader.read('workLogEntries')],
      workLogCompletions: [...reader.read('workLogCompletions')],
    };
    const manual: Entry[] = source.workLogEntries
      .map((row) => row.d)
      .filter(
        (item) =>
          allowed(item) && period(item.workDate) && (!item.createdAt || Date.parse(item.createdAt) <= Date.parse(q.asOf)),
      )
      .map((item) => ({ ...item, countStationId: entryStation(item, teams) }));
    const photos = new Set(manual.filter((e) => e.templateSnapshot?.profile === 'photography').map((e) => e.id));
    const entries: Entry[] = [
      ...manual,
      ...reportCompletions(db, auth, allowed, (id) => photos.has(id), source)
        .filter((e) => allowed(e) && period(completionDate(e, q.zone)) && Date.parse(e.completedAt) <= Date.parse(q.asOf))
        .map((e) => ({
          ...e,
          departmentId: e.departmentId!,
          status: e.reviewStatus ?? ('recorded' as const),
          workDate: completionDate(e, q.zone),
          countStationId: entryStation(e, teams),
          delivery: { completedAt: e.completedAt, stepId: e.stepId },
          templateId: e.source.kind,
        })),
    ];
    const keys = confirmedDeliveryKeys(entries),
      seen = new Set<string>();
    for (const e of entries) {
      const type = e.delivery ? 'automatic' : 'manual';
      if (!achievements && !unit(type)) continue;
      const key = keys.get(e);
      const counted = (e.status === 'approved' || e.status === 'recorded') && (!key || !seen.has(key));
      if (key) seen.add(key);
      if (achievements && !counted) continue;
      const family =
        e.templateSnapshot?.profile === 'photography'
          ? 'photography'
          : /^starter-(newsroom|montage|photography|graphics)$/.exec(e.templateSnapshot?.id || e.templateId || '')?.[1] ||
            'other';
      add(
        type + ':' + e.id,
        e.title || e.templateSnapshot?.title || 'إنجاز',
        { pending: 'معلّق', returned: 'معاد', recorded: 'مسجّل', approved: 'معتمد' }[e.status],
        e.workDate,
        e.countStationId!,
        e.departmentId,
        e.employeeId,
        ['total', e.status, ...(counted ? ['counted', 'family-' + family] : [])],
        undefined,
        // Automatic completion scope can come from the owning desk or today's membership.
        e.delivery ? undefined : e.departmentId,
      );
    }
    measure('counted', 'إنجازات محتسبة');
    if (achievements) {
      for (const [category, title] of Object.entries({
        newsroom: 'التحرير',
        montage: 'المونتاج',
        photography: 'التصوير',
        graphics: 'الجرافيك',
        other: 'غير مصنّفة',
      })) {
        measure('family-' + category, 'إنجازات ' + title);
      }
      result.notes.push('التخصص من قالب الإنجاز المسجّل. لا يُستنتج من قسم الموظف الحالي ولا تُجمع الخطوات مع الإنجازات.');
    } else {
      measure('total', 'كل السجلات');
      measure('pending', 'معلّقة');
      measure('returned', 'معادة');
    }
    result.notes.push('يُحتسب التسليم المرتبط مرة واحدة. لا يضيف الإشراف الوظيفي أي صلاحية لاتخاذ قرار بشأن الإنجاز.');
  }
  if (q.source === 'roster') {
    const roster = rosterScope(auth.user, auth.can, settings);
    const unique = new Set<string>();
    for (const { d: r, id } of reader.read('roster')) {
      if (
        !period(r.date) ||
        !unit(r.shift) ||
        !within(r.stationId, r.departmentId, r.userId) ||
        !moduleAllowed(auth, 'planning', r.stationId)
      )
        continue;
      if (!q.oversight && !roster.canManageMember(r.departmentId, lookup('users', r.userId), false)) continue;
      const metrics = ['shifts', r.shift];
      if (!unique.has(r.userId)) {
        metrics.push('people');
        unique.add(r.userId);
      }
      add(
        id,
        r.shiftLabel || SHIFTS.find((s) => s.id === r.shift)?.name || 'وردية',
        'مجدولة',
        r.date,
        r.stationId,
        r.departmentId,
        r.userId,
        metrics,
        undefined,
        r.departmentId,
      );
    }
    measure('shifts', 'ورديات مجدولة');
    measure('people', 'موظفون في الجدول');
    result.notes.push('الجدول يصف المناوبات المخططة. لا يثبت الحضور الفعلي.');
  }
  if (q.source === 'production' && unit('news') && auth.can('news.view')) {
    const reviews: number[] = [],
      approvals: number[] = [];
    for (const { d: n, id } of reader.read('news')) {
      if (
        !within(n.stationId, n.departmentId, n.authorId) ||
        !moduleAllowed(auth, 'news', n.stationId) ||
        !canRead(auth, 'news', n, lookup)
      )
        continue;
      for (const [key, label, at] of [
        ['produced', 'إنشاء', n.createdAt],
        ['review', 'تدقيق', n.qualityCheck?.at],
        ['approval', 'اعتماد', n.approvedAt],
      ]) {
        if (!period(at)) continue;
        const ms = key === 'produced' ? null : elapsed(n.createdAt, at);
        const metrics = [key];
        if (ms !== null) {
          (key === 'review' ? reviews : approvals).push(ms);
          metrics.push(key + 'Mean', key + 'Median');
        }
        add(key + ':' + id, n.title, label, at, n.stationId, n.departmentId, n.authorId, metrics, ms);
      }
    }
    measure('produced', 'أخبار أُنشئت');
    measure('review', 'تدقيق موثّق');
    measure('approval', 'اعتماد موثّق');
    samples('review', 'الوصول للتدقيق', reviews, result.metrics.find((m) => m.id === 'review')!.value! - reviews.length);
    samples(
      'approval',
      'الوصول للاعتماد',
      approvals,
      result.metrics.find((m) => m.id === 'approval')!.value! - approvals.length,
    );
    result.notes.push('يُنسب الخبر إلى كاتبه. تظهر آخر مراجعة واعتماد لهما توقيت محفوظ. لا يُعد نشر الخبر دليل بث.');
  }
  if (q.source === 'production' && unit('air')) {
    const distinct = new Set<string>();
    let incomplete = 0,
      prepared = 0,
      aired = 0;
    for (const { d: raw, id } of reader.read('onAir')) {
      const state = raw as BroadcastWithArchive;
      if (state.status !== 'ENDED' || !period(state.startedAt) || !canRead(auth, 'onAir', raw, lookup)) continue;
      if (!state.archivedPlan) {
        incomplete++;
        continue;
      }
      const accepted = (item: NonNullable<BroadcastWithArchive['archivedPlan']>[number]) =>
        item.countsForOutput !== false &&
        within(item.stationId, item.departmentId, state.operatorId) &&
        moduleAllowed(auth, 'air', item.stationId);
      const bySegment = new Map<string, typeof state.log>();
      const events = new Set<string>();
      for (const event of state.log ?? []) {
        const key = JSON.stringify([event.segmentId, event.startedAt]);
        if (!(Date.parse(event.startedAt) <= Date.parse(q.asOf)) || events.has(key)) continue;
        events.add(key);
        const plays = bySegment.get(event.segmentId) ?? [];
        plays.push(event);
        bySegment.set(event.segmentId, plays);
      }
      const plan = [...new Map(state.archivedPlan.filter(accepted).map((item) => [item.id, item])).values()];
      const groups = airingSummary([{ ...state, archivedPlan: plan, log: [...bySegment.values()].flat() }], () => true);
      for (const group of groups) {
        prepared += group.prepared;
        aired += group.aired;
      }
      for (const item of plan) {
        const actual = bySegment.get(item.id) ?? [];
        const key = item.newsId ? 'news:' + item.newsId : id + ':' + item.id;
        const caption = actual.length
          ? 'أُذيعت'
          : item.disposition === 'DEFERRED'
            ? 'مؤجلة'
            : item.disposition === 'KILLED'
              ? 'مسقطة'
              : 'لم تُذع';
        const flags = ['prepared', actual.length ? 'aired' : 'unplayed'];
        if (actual.length && !distinct.has(key)) {
          flags.push('unique');
          distinct.add(key);
        }
        add(
          'air:' + id + ':' + item.id,
          item.title,
          caption,
          state.startedAt,
          item.stationId!,
          item.departmentId,
          state.operatorId,
          flags,
        );
        actual.forEach((a, i) =>
          add(
            'take:' + id + ':' + item.id + ':' + i,
            item.title,
            'مرّة عرض',
            a.startedAt || state.startedAt,
            item.stationId!,
            item.departmentId,
            state.operatorId,
            ['plays'],
            elapsed(a.startedAt, a.endedAt),
          ),
        );
      }
    }
    measure('prepared', 'فقرات مخططة', prepared);
    measure('aired', 'منفّذة من الخطة', aired);
    measure('unique', 'مواد مميزة أُذيعت');
    measure('plays', 'مرات العرض');
    measure('unplayed', 'لم تُذع');
    result.notes.push(
      'النطاق ببدء الجلسات المنتهية ومشغّلها. تُستبعد الفواصل. تُدمج المادة عبر النشرات بمعرّف الخبر الموثق فقط.',
    );
    if (incomplete) result.notes.push('بعض الجلسات بلا خطة مؤرشفة ولا يمكن مطابقتها.');
  }
  if (q.source === 'tasks' || (q.source === 'production' && unit('stages'))) {
    const scope = reportOversight(db, auth, 'tasks');
    if (scope && !scope.exportable) result.exportable = false;
    const stageTimes = new Map<string, number[]>(),
      steps: OperationalWorkRow[] = [];
    const unique = new Set<string>();
    const record = (
      id: string,
      title: string,
      stage: string,
      actor: string,
      s: string,
      d: string,
      raw: OperationalWorkRow,
    ) => {
      if (!within(s, d, actor) || (scope && !scope.allows(s, d)) || unique.has(id)) return;
      const done = ['COMPLETED', 'DONE'].includes(raw.status);
      const at = (done ? raw.end : raw.createdAt) || raw.start;
      if (!period(at) || ['CANCELLED', 'CANCELED', 'SKIPPED'].includes(raw.status)) return;
      unique.add(id);
      steps.push(raw);
      const minutes = done ? elapsed(raw.start, raw.end) : null;
      const tags = ['actions', done ? 'done' : 'backlog'];
      if (
        raw.due &&
        Number.isFinite(Date.parse(raw.due)) &&
        (raw.due.length === 10
          ? day(done ? raw.end! : q.asOf) > raw.due
          : Date.parse(done ? raw.end! : q.asOf) > Date.parse(raw.due))
      )
        tags.push('late');
      if (minutes !== null) {
        tags.push('elapsedMean', 'elapsedMedian');
        const times = stageTimes.get(stage) ?? [];
        times.push(minutes);
        stageTimes.set(stage, times);
      }
      add(
        id,
        title,
        stage + ' · ' + (TASK_STATUS_LABELS[raw.status] || stepStatusName(raw.status)),
        at!,
        s,
        d,
        actor,
        tags,
        minutes,
      );
    };
    if (q.source === 'tasks' && unit('tasks') && auth.can('tasks.view')) {
      for (const { d: t, id } of reader.read('tasks')) {
        if (!moduleAllowed(auth, 'tasks', t.stationId) || !canRead(auth, 'tasks', t, lookup)) continue;
        record('task:' + id, t.title, 'مهمة', taskAssigneeId(t) || '', t.stationId, t.departmentId, {
          id,
          status: t.status,
          category: 'task',
          departmentId: t.departmentId,
          start: t.execution?.startedAt,
          end: t.completedAt,
          due: t.dueDate,
          createdAt: t.createdAt,
        });
      }
    }
    if ((q.source === 'production' || unit('cards')) && auth.can('cards.view')) {
      const types = stepTypesOf(settings);
      const rights = { view: auth.can('cards.view'), manage: auth.can('cards.manage'), work: auth.can('cards.work') };
      for (const { d: card, id } of reader.read('productionCards')) {
        if (
          !canRead(auth, 'productionCards', card, lookup) ||
          !workflowAccess(auth.user, cardWorkflowTrack(card), rights).view
        )
          continue;
        for (const step of card.steps ?? []) {
          if (!step.id || !moduleAllowed(auth, 'assignments', step.stationId)) continue;
          if (step.executionTrack && !workflowAccess(auth.user, step.executionTrack, rights).view) continue;
          record(
            'stage:' + id + ':' + step.id,
            card.title,
            stepTypeName(types, step.type),
            step.doneById || step.assigneeId,
            step.stationId,
            step.departmentId,
            {
              id,
              status: step.status,
              category: step.type,
              departmentId: step.departmentId,
              start: step.startedAt,
              end: step.doneAt,
              due: step.dueAt || card.dueDate,
              createdAt: step.createdAt || card.createdAt,
            },
          );
        }
      }
    }
    const summary = summarizeOperationalWork(steps);
    measure('actions', 'المهام والخطوات', summary.total);
    measure('done', 'مكتملة', summary.completed);
    measure('backlog', 'تراكم مفتوح');
    measure('late', 'تجاوز الموعد');
    const all = [...stageTimes.values()].flat();
    samples('elapsed', 'التنفيذ', all, summary.completed - all.length);
    for (const [stage, times] of stageTimes)
      result.notes.push(
        stage +
          ' · عينة ' +
          times.length +
          ' · متوسط ' +
          decimal(times.reduce((a, b) => a + b, 0) / times.length) +
          ' · وسيط ' +
          decimal(taskSamplePercentiles(times).p50) +
          ' دقيقة',
      );
    result.notes.push('الفترة بتاريخ الإكمال للمكتمل والإنشاء للمفتوح. التأخير بحسب الموعد الموثّق.');
  }
  if (!result.metrics.length) result.notes.push('لا توجد بيانات مسموح بها لهذا المصدر.');
  result.partial = reader.partial;
  return result;
}
