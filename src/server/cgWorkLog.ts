import { createHash } from 'node:crypto';
import type { User, EditorialTask } from '../types';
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

export function recordCgWork(db: NewsroomDatabase, actor: User, stationId: string, route: string,
  action: string, payload: Record<string, unknown>, response: Record<string, unknown>, now: Date, counting = defaultCgWorkCounting,
) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const date = stationWall(now, stationTimeZone(settings?.defaultTimezone) || 'UTC').date;
  let kind: 'cgBulletin' | 'cgDaily';
  let subject: string;
  let title: string;
  let done = true;
  let urgent: string | undefined;
  let area: 'urgent' | 'ticker' | 'bulletin';
  let tickerPublished = false;
  if (route === '/bulletins/editor' || route === '/bulletins/paste' || route === '/bulletins/photo-row' || route === '/bulletins/scene-images') {
    if (counting.bulletinCounts === false) return;
    if (route === '/bulletins/editor' && !['create', 'copy', 'add', 'update'].includes(action)) return;
    if (route === '/bulletins/paste' && action !== 'commit') return;
    const saved = response.savedPage && typeof response.savedPage === 'object' ? response.savedPage as Record<string, unknown> : response;
    const item = saved.id ?? payload.id;
    if (typeof item !== 'string' || !item) return;
    kind = 'cgBulletin';
    area = 'bulletin';
    subject = 'bulletin:' + date + ':' + item;
    title = 'إعداد موجز' + (typeof saved.name === 'string' ? ' · ' + saved.name.slice(0, 150) : '');
    done = !['create', 'copy'].includes(action);
  } else if (route === '/urgent/manual' && action === 'show') {
    if (response.sceneConfirmed !== true || typeof payload.itemId !== 'string' || !payload.itemId || payload.itemId.length > 160) return;
    urgent = payload.itemId;
    kind = 'cgDaily';
    area = 'urgent';
    title = 'إدارة العواجل · ' + date;
    subject = 'urgent:' + date;
  } else if ((route === '/ticker' && ['add', 'update', 'remove', 'move', 'up', 'down', 'clear', 'pause', 'resume',
      'apply_paste', 'publish', 'append', 'replace'].includes(action))
      || (route === '/ticker/sheet' && action === 'apply' && payload.target === 'draft')
      || (route === '/ticker/sets' && action === 'load')) {
    if (response.conflict || !counting.tickerCounts) return;
    kind = 'cgDaily';
    area = 'ticker';
    tickerPublished = route === '/ticker' && ['publish', 'append', 'replace'].includes(action);
    title = 'إدارة شريط الأخبار · ' + date;
    subject = 'ticker:' + date;
  } else return;
  const id = 'task-cg-' + createHash('sha256').update(JSON.stringify([kind, stationId, actor.id, subject])).digest('hex').slice(0, 32);
  db.transaction(() => {
    const row = db.getRow('tasks', id, true);
    const previous = row?.d as EditorialTask | undefined;
    if (row?.deleted || previous?.completedAt || (previous && !done)) return;
    const at = now.toISOString();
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
    const task: EditorialTask = {
      ...previous, id, title, priority: 'MEDIUM', status, stationId,
      assigneeId: actor.id, assigneeName: actor.fullName, creatorId: actor.id, creatorName: actor.fullName,
      departmentId: previous?.departmentId || findDepartmentId(actor, departmentsOf(settings)),
      createdAt: previous?.createdAt ?? at, completedAt: done ? at : undefined,
      cgOrigin: kind, cgEvidence: evidence,
      statusHistory: previous?.status === status ? previous.statusHistory :
        [...(previous?.statusHistory ?? []), { status, at, byId: actor.id, reason: 'سجل الجسر تأكيد العملية' }],
    };
    db.writeRow('tasks', id, task, 0, actor.id);
    if (done) recordWorkLogCompletion(db, 'tasks', task);
    if (status === 'IN_REVIEW' && previous?.status !== 'IN_REVIEW' && task.departmentId) {
      notifyWorkLogReviewers(db, { departmentId: task.departmentId, stationId, employeeId: actor.id,
        employeeName: actor.fullName }, 'إنجاز جرافيك بانتظار اعتماد القسم', title);
      notifyWorkLogPending(db, actor.id, title);
    }
  });
}
