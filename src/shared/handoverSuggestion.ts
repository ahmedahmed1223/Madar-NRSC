import type { EditorialTask, NewsItem } from '../types';
import { deskOpen } from './newsWorkflow';
import { onDutyAt, rosterEntryWindow, rosterHours, shiftName, suggestHandoverShifts, type RosterEntry } from './roster';
import type { HandoverRow, HandoverReference } from './shiftHandovers';

type Scope = { userId: string; departmentId: string; stationId?: string };

/** Only suggest a handover between two real roster slots. Manual creation still supports unscheduled shifts. */
export function endingShift(now: Date, zone: string, scope: Scope, entries: readonly RosterEntry[],
  existing: readonly Pick<HandoverRow['d'], 'sourceDate' | 'sourceShift' | 'departmentId' | 'authorId'>[]) {
  const roster = entries.filter(e => e.departmentId === scope.departmentId && !e.deletedAt &&
    (!e.stationId || e.stationId === scope.stationId));
  const active = onDutyAt(roster, +now, scope.departmentId, zone).filter(e => e.userId === scope.userId);
  if (active.length !== 1) return;
  const current = active[0];
  const window = rosterEntryWindow(current, zone);
  if (!window || window.end - +now > 30 * 60_000) return;
  if (existing.some(row => row.authorId === scope.userId && row.departmentId === scope.departmentId &&
    row.sourceDate === current.date && row.sourceShift === current.shift)) return;
  const shifts = suggestHandoverShifts(now, zone, roster, scope.departmentId, scope.userId);
  if (!roster.some(e => e.date === shifts.recipientDate && e.shift === shifts.recipientShift &&
    e.userId !== scope.userId && (rosterEntryWindow(e, zone)?.start ?? 0) >= window.end)) return;
  return {
    shifts,
    end: rosterHours(current)!.end,
    title: `تسليم الوردية ${shiftName(current.shift)} إلى ${shiftName(shifts.recipientShift)} · ${current.date}`,
  };
}

export function suggestedReferences(scope: Scope,
  news: readonly Pick<NewsItem, 'id' | 'deskAssignment' | 'deskReceipt' | 'status' | 'stationId' | 'deletedAt'>[],
  tasks: readonly Pick<EditorialTask, 'id' | 'assigneeId' | 'assignedToId' | 'status' | 'departmentId' | 'stationId'>[]
): HandoverReference[] {
  return [
    ...news.filter(n => n.stationId === scope.stationId && deskOpen(n) &&
      (n.deskAssignment?.userId ?? n.deskReceipt?.userId) === scope.userId)
      .map(n => ({ collection: 'news' as const, id: n.id, note: '' })),
    ...tasks.filter(t => t.stationId === scope.stationId && (!t.departmentId || t.departmentId === scope.departmentId) &&
      (t.assigneeId ?? t.assignedToId) === scope.userId && ['TODO', 'IN_PROGRESS', 'BLOCKED', 'IN_REVIEW'].includes(t.status))
      .map(t => ({ collection: 'tasks' as const, id: t.id, note: '' })),
  ];
}
