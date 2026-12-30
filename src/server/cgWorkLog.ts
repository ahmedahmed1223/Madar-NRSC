import { createHash } from 'node:crypto';
import type { User, EditorialTask, SystemSettings } from '../types';
import { taskAssigneeId } from '../shared/assignedWork';
import { assignmentScope } from '../shared/assignmentScope';
import { stationsOf } from '../shared/stations';
import type { AuthContext } from './auth';
import { moduleAllowed } from './moduleAccess';
import { BusinessWriteError } from './postgres/businessCommands';
import { departmentsOf, findDepartmentId } from '../shared/departments';
import { stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import { recordWorkLogCompletion } from './workLogCompletions';
import { notifyWorkLogPending, notifyWorkLogReviewers } from './workLogNotices';
import type { NewsroomDatabase } from './db';

export interface CgWorkCounting {
  mode: 'automatic' | 'manual';
  urgentThreshold: number;
  tickerCounts: boolean;
  bulletinCounts?: boolean;
}

export const defaultCgWorkCounting: CgWorkCounting = { mode: 'automatic', urgentThreshold: 1, tickerCounts: true, bulletinCounts: true };

type AcknowledgedAction =
  | { area: 'urgent'; itemId: string }
  | { area: 'ticker'; published: boolean }
  | { area: 'bulletin'; itemId: string; name?: string; done: boolean };

type CgWorkInput = { stationId: string; at: string; evidence: AcknowledgedAction };

/** Pass only confirmed, creditable evidence to the database worker. */
export function cgWorkEvidenceInput(stationId: string, route: string, action: string, payload: Record<string, unknown>,
  response: Record<string, unknown>, now: Date): CgWorkInput | undefined {
  let evidence: AcknowledgedAction;
  if (route === '/bulletins/editor' || route === '/bulletins/paste' || route === '/bulletins/photo-row' || route === '/bulletins/photo-row/insert' || route === '/bulletins/scene-images') {
    if (route === '/bulletins/editor' && !['create', 'copy', 'add', 'insert', 'update'].includes(action)) return;
    if (route === '/bulletins/paste' && action !== 'commit') return;
    const saved = response.savedPage && typeof response.savedPage === 'object' ? response.savedPage as Record<string, unknown> : response;
    const item = saved.id ?? payload.id;
    if (typeof item !== 'string' || !item) return;
    if (item.length > 160) throw new BusinessWriteError(400, 'معرّف موجز الجرافيك أطول من الحد المسموح.');
    evidence = { area: 'bulletin', itemId: item, name: typeof saved.name === 'string' ? saved.name.slice(0, 150) : undefined,
      done: !['create', 'copy'].includes(action) };
  } else if (route === '/urgent/manual' && action === 'show') {
    if (response.sceneConfirmed !== true || typeof payload.itemId !== 'string' || !payload.itemId || payload.itemId.length > 160) return;
    evidence = { area: 'urgent', itemId: payload.itemId };
  } else if ((route === '/ticker' && ['add', 'insert', 'update', 'remove', 'move', 'up', 'down', 'clear', 'pause', 'resume',
      'apply_paste', 'publish', 'append', 'replace'].includes(action))
      || (route === '/ticker/sheet' && action === 'apply' && payload.target === 'draft')
      || (route === '/ticker/sets' && action === 'load')) {
    if (response.conflict) return;
    evidence = { area: 'ticker', published: route === '/ticker' && ['publish', 'append', 'replace'].includes(action) };
  } else return;
  return { stationId, evidence, at: now.toISOString() };
}

type CgCreditPolicy = { allowAir: boolean; modules: string[]; workCounting?: CgWorkCounting };

/** Called inside the dispatcher transaction, after the remote bridge acknowledged the original operation. */
export function commitCgWork(db: NewsroomDatabase, auth: AuthContext, input: CgWorkInput) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const { stationId, evidence } = input;
  const configs: Record<string, CgCreditPolicy> = JSON.parse(db.getMeta('integrations.cg.credentials') || '{}');
  const config = configs[stationId];
  const air = evidence.area === 'urgent' || (evidence.area === 'ticker' && evidence.published);
  const module = evidence.area === 'bulletin' ? 'bulletins' : evidence.area;
  if (!stationsOf(settings).some(station => station.id === stationId) || !assignmentScope(auth.user, settings).stations.has(stationId)
      || !moduleAllowed(auth, 'news', stationId) || !config?.modules.includes(module)
      || (air ? !auth.can('cg.air') || !config.allowAir : !(auth.can('cg.edit') || auth.can('cg.air')))) {
    throw new BusinessWriteError(403, 'لم تعد صلاحيات المحطة تتيح توثيق هذه العملية.');
  }
  return applyCgWork(db, auth.user, input, settings, config.workCounting ?? defaultCgWorkCounting);
}

export function recordCgWork(db: NewsroomDatabase, actor: User, stationId: string, route: string,
  action: string, payload: Record<string, unknown>, response: Record<string, unknown>, now: Date, counting = defaultCgWorkCounting,
) {
  const input = cgWorkEvidenceInput(stationId, route, action, payload, response, now);
  if (input) db.transaction(() => applyCgWork(db, actor, input, db.getRow('settings', 'singleton')?.d, counting));
}

function applyCgWork(db: NewsroomDatabase, actor: User, { stationId, evidence: incoming, at }: CgWorkInput,
  settings: SystemSettings | undefined, counting: CgWorkCounting) {
  const date = stationWall(new Date(at), stationTimeZone(settings?.defaultTimezone) || 'UTC').date;
  const area = incoming.area;
  if ((area === 'bulletin' && counting.bulletinCounts === false) || (area === 'ticker' && !counting.tickerCounts)) return;
  const kind = area === 'bulletin' ? 'cgBulletin' : 'cgDaily';
  const subject = incoming.area === 'bulletin' ? 'bulletin:' + date + ':' + incoming.itemId : area + ':' + date;
  const title = incoming.area === 'bulletin' ? 'إعداد موجز' + (incoming.name ? ' · ' + incoming.name : '')
    : (area === 'urgent' ? 'إدارة العواجل · ' : 'إدارة شريط الأخبار · ') + date;
  let done = incoming.area !== 'bulletin' || incoming.done;
  const urgent = incoming.area === 'urgent' ? incoming.itemId : undefined;
  const tickerPublished = incoming.area === 'ticker' && incoming.published;
  const id = 'task-cg-' + createHash('sha256').update(JSON.stringify([kind, stationId, actor.id, subject])).digest('hex').slice(0, 32);
  db.serializeEditLock('tasks:' + id);
  const row = db.getRow('tasks', id, true);
  const previous = row?.d as (EditorialTask & { deletedAt?: string }) | undefined;
  if (row?.deleted || previous?.deletedAt || previous?.completedAt) return;
  if (previous && (!done || ['CANCELLED', 'DONE', 'COMPLETED'].includes(previous.status) ||
      previous.cgOrigin !== kind || taskAssigneeId(previous) !== actor.id || previous.stationId !== stationId)) return;
  const oldEvidence = previous?.cgEvidence;
  const evidence = {
    date, area,
    urgentIds: [...new Set([...(oldEvidence?.urgentIds ?? []), ...(urgent ? [urgent] : [])])].slice(0, 100),
    tickerPublished: Boolean(tickerPublished || oldEvidence?.tickerPublished),
    manual: !!oldEvidence?.manual || counting.mode === 'manual',
  };
  const ready = area === 'urgent' ? evidence.manual || evidence.urgentIds.length >= counting.urgentThreshold : done;
  const status = ready ? evidence.manual ? 'IN_REVIEW' : 'COMPLETED' : area === 'bulletin' ? 'TODO' : 'IN_PROGRESS';
  done = status === 'COMPLETED';
  if (previous?.status === status && oldEvidence && oldEvidence.manual === evidence.manual
    && oldEvidence.urgentIds.length === evidence.urgentIds.length && oldEvidence.tickerPublished === evidence.tickerPublished) return;
  const titleEdited = previous?.cgTitleEdited || previous?.editHistory?.some(entry => entry.fields.includes('title'));
  const task: EditorialTask = {
    ...previous, id, title: previous && titleEdited ? previous.title : title,
    cgTitleEdited: titleEdited ? true : undefined,
    priority: previous?.priority ?? 'MEDIUM', status, stationId,
    assigneeId: actor.id, assigneeName: actor.fullName, creatorId: actor.id, creatorName: actor.fullName,
    departmentId: previous?.departmentId || findDepartmentId(actor, departmentsOf(settings)),
    createdAt: previous?.createdAt ?? at, completedAt: done ? at : undefined,
    cgOrigin: kind, cgEvidence: evidence,
    statusHistory: previous?.status === status ? previous.statusHistory :
      [...(previous?.statusHistory ?? []), { status, at, byId: actor.id, reason: 'سجل الجسر تأكيد العملية' }],
  };
  db.writeRow('tasks', id, task, row?.p ?? 0, actor.id);
  if (done) recordWorkLogCompletion(db, 'tasks', task);
  if (status === 'IN_REVIEW' && previous?.status !== 'IN_REVIEW' && task.departmentId) {
    notifyWorkLogReviewers(db, { departmentId: task.departmentId, stationId, employeeId: actor.id,
      employeeName: actor.fullName }, 'إنجاز جرافيك بانتظار اعتماد القسم', title, { task });
    notifyWorkLogPending(db, actor.id, title);
  }
}
