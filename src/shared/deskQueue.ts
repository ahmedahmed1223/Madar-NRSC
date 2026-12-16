import type { NewsItem, SystemSettings } from '../types';
import { editorialDefaults } from './editorialDefaults';
import { deskOpen, fieldIntake, isQualityPassed } from './newsWorkflow';
import type { ReviewDeadline } from './reviewDeadlines';

export const deskLabels = {
  field: 'وارد الميدان', fresh: 'وارد جديد', unread: 'غير مستلم', unassigned: 'غير مسند',
  mine: 'مسند إليّ', late: 'متأخر', reporter: 'بانتظار المراسل', editing: 'قيد التحرير',
  quality: 'بانتظار التدقيق', decision: 'بانتظار القرار',
};
export type DeskFilter = keyof typeof deskLabels;

/** The input is already restricted to visible stories. A story can need several actions. */
export function deskQueues(items: NewsItem[], deadlines: ReviewDeadline[], userId: string, settings: Partial<SystemSettings>, now: number) {
  const filters = new Map<DeskFilter, Set<string>>();
  for (const key of Object.keys(deskLabels) as DeskFilter[]) filters.set(key, new Set());
  const overdue = new Set(deadlines.filter(d => d.overdue).map(d => d.newsId));
  const load = new Map<string, { userId: string; name: string; count: number; ids: Set<string> }>();
  const backupDelay = new Map<string, number>();
  let elapsed = 0, received = 0;
  for (const item of items) {
    if (!deskOpen(item)) continue;
    const add = (filter: DeskFilter) => filters.get(filter)!.add(item.id);
    const intake = fieldIntake(item);
    const correction = item.revisionFollowup?.completedAt ? undefined : item.revisionFollowup;
    const editor = correction ?? item.deskAssignment ?? item.deskReceipt;
    const incoming = !!(item.breakingRequest || item.deskAlertCount != null);
    if (!incoming && !editor && item.status === 'DRAFT') continue;
    if (intake) add('field');
    if (intake && !editor) add('fresh');
    const waiting = correction ? !correction.receivedAt : !item.deskReceipt && (incoming || !!item.deskAssignment);
    if (waiting) add('unread');
    if (!editor) add('unassigned');
    if (editor?.userId === userId) add('mine');
    if (editor) {
      const ids = load.get(editor.userId)?.ids ?? new Set<string>();
      ids.add(item.id);
      load.set(editor.userId, { userId: editor.userId, name: editor.userName, count: ids.size, ids });
    }
    if (correction?.userId === item.authorId || (!correction && !item.revisionFollowup && incoming && item.status === 'NEEDS_REVISION')) add('reporter');
    if (intake && editor || item.status === 'IN_PROGRESS') add('editing');
    if (item.status === 'UNDER_REVIEW' && !intake) add(isQualityPassed(item) ? 'decision' : 'quality');
    const station = item.stationId ?? '';
    if (!backupDelay.has(station)) backupDelay.set(station, editorialDefaults(settings, item.stationId).deskBackupMinutes * 60_000);
    const sentAt = Date.parse(correction?.at ?? item.deskAssignment?.at ?? item.breakingRequest?.at ?? '');
    const takenAt = Date.parse((correction ? correction.receivedAt : item.deskReceipt?.at) ?? '');
    if (takenAt >= sentAt) { elapsed += takenAt - sentAt; received++; }
    if (overdue.has(item.id) || (waiting && now - sentAt >= backupDelay.get(station)!)) add('late');
  }
  return { filters, load: [...load.values()].sort((a, b) => b.count - a.count),
    averageSeconds: received ? Math.round(elapsed / received / 1000) : null, received };
}
