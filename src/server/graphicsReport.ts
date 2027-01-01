import { setImmediate as yieldTurn } from 'node:timers/promises';
import { assignmentScope } from '../shared/assignmentScope';
import { cgDecisions, cgDisplayCandidate, cgEvidenceSources, historyPeriod, type CgHistoryStamp, type CgObservation } from '../shared/cgHistory';
import { departmentsOf } from '../shared/departments';
import type { ManagementDataset, ManagementQuery, ManagementRow } from '../shared/managementReports';
import { stationsOf } from '../shared/stations';
import type { AuditLog } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { cgActorVisibility } from './cgReportScope';

const pageSize = 2048;
const scanLimit = 60000;
const unavailable = 'غير متاح';
const unitLabels = { urgent: 'العاجل', ticker: 'الشريط', bulletins: 'الموجز', graphics: 'الجرافيك', ograf: 'OGraf' };
const labels = {
  requested: 'طلبات البث والتحكم', accepted: 'قبلها الجسر', rejected: 'مرفوض أو فاشل', uncertain: 'لم تُحسم',
  observed: 'ظهور المادة موثّق', uniqueUrgents: 'عواجل مميّزة في الإظهار المباشر', local: 'رفض محلي قبل الإرسال',
  show: 'إظهار عاجل مباشر', play: 'تشغيل جماعي', selected: 'تشغيل المحدد',
  publish: 'نشر الشريط', tickerChange: 'تعديل الشريط المنشور',
  addBulletin: 'إضافة موعد موجز', confirmBulletin: 'تأكيد إجراء موجز', cancelBulletin: 'إلغاء موعد موجز',
  startBulletin: 'تشغيل موجز', graphics: 'جرافيك مباشر', ograf: 'قوالب OGraf',
  control: 'تحكّم وجدولة أخرى', edit: 'تحرير', preview: 'معاينة', rehearsal: 'تمرين', capture: 'التقاط',
  attempts: 'سجلات المحاولات',
};
type Metric = keyof typeof labels;
type Unit = keyof typeof unitLabels;
const outcomes = { accepted: 'قبله الجسر', rejected: 'مرفوض أو فاشل', uncertain: 'غير محسوم' };
const historic = 'غير موثّق وقت الأمر';

function kind(stamp: CgHistoryStamp): Metric {
  const { entity, action, category } = stamp;
  if (category !== 'send') return category;
  if (entity === '/urgent/manual') return action === 'show' ? 'show' : action === 'rehearse' ? 'rehearsal' : 'control';
  if (entity === '/urgent/playback') return action === 'start-selected' ? 'selected' : action === 'start' ? 'play' : 'control';
  if (entity === '/ticker' && action === 'publish') return 'publish';
  if ((entity === '/ticker' && ['append', 'replace'].includes(action)) ||
      (entity === '/ticker/sheet' && action === 'apply') || (entity === '/ticker/backups' && action === 'restore')) return 'tickerChange';
  if (entity === '/bulletins/schedule') return action === 'add' ? 'addBulletin' : action === 'cancel' ? 'cancelBulletin' : 'control';
  if (entity.startsWith('/bulletins/') && action === 'confirm') return 'confirmBulletin';
  if (entity === '/bulletins/playback' && action === 'start') return 'startBulletin';
  if (['show', 'take', 'start'].includes(action)) {
    if (entity.startsWith('/ograf/')) return 'ograf';
    if (entity.startsWith('/graphics/')) return 'graphics';
  }
  return 'control';
}

export function canReadGraphicsReport(auth: AuthContext) {
  return auth.can('audit.view') && ['cg.view', 'cg.edit', 'cg.air', 'system.settings'].some(right => auth.can(right));
}

type Command = AuditLog & { stationId: string; timestamp: string; cgHistory: CgHistoryStamp };
type Operation = { command: Command; attempts: Command[]; unit: Unit; type: Metric };
const desc = (a: Command, b: Command) => b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id);
function validStamp(d: AuditLog): d is Command {
  const s = d.cgHistory;
  return !!(s && d.stationId && s.stationId === d.stationId && d.timestamp && Number.isFinite(Date.parse(d.timestamp))
    && typeof s.entity === 'string' && typeof s.action === 'string' && Object.hasOwn(outcomes, s.outcome)
    && ['send', 'capture', 'edit', 'preview'].includes(s.category));
}

/** All projections, including export, operate on the same authorized command set, never on live output. */
export async function graphicsReport(db: NewsroomDatabase, auth: AuthContext, query: ManagementQuery, signal?: AbortSignal): Promise<ManagementDataset> {
  signal?.throwIfAborted();
  if (!canReadGraphicsReport(auth) || query.source !== 'graphics' || (query.unit && !Object.hasOwn(unitLabels, query.unit))) {
    throw Error('تقرير تشغيل الجرافيك غير متاح لهذا الحساب أو الوحدة.');
  }
  const settings = db.getRow('settings', 'singleton')?.d;
  const stations = new Map(stationsOf(settings).map(s => [s.id, s.name]));
  const departments = new Map(departmentsOf(settings).map(d => [d.id, d.name]));
  const allowed = new Set([...assignmentScope(auth.user, settings).stations]
    .filter(s => moduleAllowed(auth, 'news', s) && moduleAllowed(auth, 'reports', s)));
  const all = auth.can('audit.view_all');
  const stationActivity = auth.can('audit.view_station') ? 1 : 0;
  if (!allowed.size || [...query.stations, ...query.employeeStations].some(s => !allowed.has(s))
    || (!all && query.employee && query.employee !== auth.user.id)) throw Error('مرشّحات الجرافيك خارج النطاق المتاح.');
  const targets = [...new Set(query.stations.length ? query.stations : allowed)];
  const range = historyPeriod(query.from || undefined, query.to, query.zone);
  const filters = { stations: targets, actor: all ? null : auth.user.id, stationActivity,
    from: range.from, to: range.to ?? query.asOf, asOf: query.asOf };
  const operations = new Map<string, Operation>();
  const reviews = new Map<string, CgObservation>();
  const seen = new Set<string>();
  let after: { position: number; id: string } | undefined;
  let scanned = 0, missingLinks = 0, incomplete = 0, clipped = false;
  while (scanned <= scanLimit) {
    const limit = Math.min(pageSize, scanLimit + 1 - scanned);
    const page = db.cgReportPage({ ...filters, after, limit });
    for (const { id, entry: d } of page) {
      if (++scanned > scanLimit) break;
      if (seen.has(id)) continue;
      seen.add(id);
      if (!validStamp(d) || d.id !== id) { incomplete++; continue; }
      const stamp = d.cgHistory;
      if (d.actionType === 'CG_OBSERVATION') {
        const observation = stamp.observation;
        if (d.targetId && observation && Object.hasOwn(cgEvidenceSources, observation.source)
          && Object.hasOwn(cgDecisions, observation.decision)) {
          const key = JSON.stringify([d.stationId, d.targetId]);
          if (!reviews.has(key)) reviews.set(key, observation);
        }
        continue;
      }
      if (query.oversight && !query.oversight.allows(d.stationId, stamp.actorDepartmentId)) continue;
      const { identified, affiliation: visibleAffiliation } = cgActorVisibility(auth, allowed, stations.size, query.oversight, d.userId, stamp);
      if ((query.employee && (!identified || d.userId !== query.employee)) ||
        (query.department && (!visibleAffiliation || query.department !== stamp.actorDepartmentId)) ||
        (query.employeeStations.length && (!visibleAffiliation || !stamp.actorStationId || !query.employeeStations.includes(stamp.actorStationId)))) continue;
      const segment = stamp.entity.split('/')[1];
      const unit = Object.hasOwn(unitLabels, segment) ? segment as Unit : 'graphics';
      if (query.unit && query.unit !== unit) continue;
      const type = kind(stamp);
      const linked = typeof stamp.operationId === 'string' && !!stamp.operationId;
      if (!linked) missingLinks++;
      const opKey = linked ? JSON.stringify([d.stationId, d.userId, stamp.category, stamp.entity, stamp.action, stamp.operationId]) : id;
      const previous = operations.get(opKey);
      if (previous) {
        previous.attempts.push(d);
        if (desc(d, previous.command) < 0) previous.command = d;
      } else operations.set(opKey, { command: d, attempts: [d], unit, type });
    }
    if (page.length < limit || !page.length) break;
    const last = page[page.length - 1];
    after = { position: last.position, id: last.id };
    // Let interactive requests and cancellation run before the next bounded read.
    await yieldTurn();
    signal?.throwIfAborted();
  }
  const counter = new Map<Metric, number>();
  const distinct = new Set<string>();
  const rows: ManagementRow[] = [];
  const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: query.zone, dateStyle: 'short', timeStyle: 'medium' });
  const local = (at: string) => clock.format(new Date(at));
  const notes = ['محطة البث هي وجهة الأمر في مدار. لا يثبت عنوان جسر مشترك استقلال المخارج.',
    'تجمع طلبات البث والتحكم أوامر الإرسال باستثناء التمرين. تظهر أوامر التحكم منفصلة عن الإظهار والتحرير.',
    'قبول الجسر ورصد أثر أمر لا يؤكدان ظهور المادة. يتطلّب الظهور تحديد المادة ومصدر المشاهدة والطبقة.'];
  for (const {command: d, attempts, unit, type} of [...operations.values()].sort((a,b) => desc(a.command,b.command))) {
    if (rows.length && rows.length % 512 === 0) {
      await yieldTurn();
      signal?.throwIfAborted();
    }
    const s = d.cgHistory;
    const { identified, affiliation: visible } = cgActorVisibility(auth, allowed, stations.size, query.oversight, d.userId, s);
    const ids: Metric[] = [];
    const count = (key: Metric, amount = 1) => {
      ids.push(key);
      counter.set(key, (counter.get(key) ?? 0) + amount);
    };
    count(type);
    count('attempts', attempts.length);
    if (s.category === 'send' && type !== 'rehearsal') {
      count('requested');
      count(s.outcome);
      if (s.delivery === 'local' && s.outcome === 'rejected') count('local');
    }
    const ref = identified && d.targetId && d.targetId !== d.stationId ? d.targetId : '';
    if (type === 'show' && ref) {
      const key = JSON.stringify([d.stationId, ref]);
      if (!distinct.has(key)) { distinct.add(key); count('uniqueUrgents'); }
    }
    const station = stations.get(d.stationId) || historic;
    const actor = identified ? d.userName || 'حساب بلا اسم محفوظ' : 'عضو الفريق';
    const base = visible && s.actorStationId ? s.actorStationName || stations.get(s.actorStationId) || historic : visible ? historic : unavailable;
    const department = visible && s.actorDepartmentId ? s.actorDepartmentName || departments.get(s.actorDepartmentId) || historic : visible ? historic : unavailable;
    let evidence = unavailable, shown = unavailable, hidden = unavailable, seconds: number | string = unavailable;
    const checks: string[] = [];
    for (const attempt of attempts.sort(desc)) {
      const review = reviews.get(JSON.stringify([attempt.stationId, attempt.id]));
      if (!review) continue;
      checks.push(cgEvidenceSources[review.source] + ' · ' + cgDecisions[review.decision]);
      const display = review.display;
      if (shown !== unavailable || review.decision !== 'observed' || review.source === 'backup' ||
        !cgDisplayCandidate(attempt.cgHistory, attempt.targetId) || !display || !Number.isInteger(display.layer)
        || display.layer < 0 || !Number.isFinite(Date.parse(display.shownAt)) || Date.parse(display.shownAt) > Date.parse(query.asOf)) continue;
      count('observed');
      shown = local(display.shownAt);
      evidence = cgEvidenceSources[review.source] + ' · طبقة ' + display.layer;
      if (display.hiddenAt && Date.parse(display.hiddenAt) > Date.parse(display.shownAt) && Date.parse(display.hiddenAt) <= Date.parse(query.asOf)) {
        hidden = local(display.hiddenAt);
        seconds = (Date.parse(display.hiddenAt) - Date.parse(display.shownAt)) / 1000;
      }
    }
    if (s.selectionTruncated) clipped = true;
    const material = identified && Array.isArray(s.selectedRefs) && s.selectedRefs.length
      ? s.selectedRefs.join('، ') + (s.selectionTruncated ? '…' : '') : ref || unavailable;
    const result = s.delivery === 'local' && s.outcome === 'rejected' ? labels.local : outcomes[s.outcome];
    const history = attempts.length === 1 ? (s.operationId ? 'محاولة واحدة' : 'سجل بلا معرّف ربط') :
      attempts.map(a => a.timestamp + ' · ' + outcomes[a.cgHistory.outcome]).join(' | ');
    const administrative = visible ? query.affiliation?.(d.timestamp, d.userId, s.actorDepartmentId) : undefined;
    rows.push({ id: d.id, at: d.timestamp, actor, station, department, administrative, metrics: ids, cells: [
      local(d.timestamp), d.timestamp, actor, station, base, department, unitLabels[unit], labels[type], s.action, material,
      result, attempts.length, history, checks.join(' | ') || unavailable, evidence, shown, hidden, seconds,
    ] });
  }
  if (missingLinks) notes.push('تُحسب السجلات التي لا تحمل معرّف عملية موثوقًا منفردة. عددها ' + missingLinks + '.');
  if (clipped) notes.push('يعرض أمر تشغيل المحدد أول مئة مرجع محفوظ فقط.');
  if (incomplete) notes.push('استُبعدت سجلات ناقصة لا تسمح بالمطابقة.');
  if (scanned > scanLimit) notes.push('تجاوزت القراءة حد 60 ألف سجل. ضيّق الفترة أو المحطات لاستكمالها.');
  return {
    columns: ['الوقت المحلي', 'الوقت UTC', 'المنفّذ', 'محطة البث', 'محطة الموظف وقت الأمر', 'القسم وقت الأمر', 'الوحدة', 'الفئة',
      'الإجراء', 'المرجع أو المحدد', 'النتيجة', 'المحاولات', 'تفاصيل المحاولات', 'المراجعة', 'إثبات العرض', 'بداية العرض', 'الإخفاء', 'المدة بالثواني'],
    rows, notes, partial: scanned > scanLimit || incomplete > 0,
    metrics: (Object.keys(labels) as Metric[]).map(id => ({ id, label: labels[id], value: counter.get(id) ?? (id === 'observed' || id === 'ograf' || id === 'graphics' ? null : 0) })),
  };
}
