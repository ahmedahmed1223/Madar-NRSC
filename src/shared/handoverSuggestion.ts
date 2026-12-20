import type { EditorialTask, Episode, NewsItem } from '../types';
import { deskOpen, isBreakingLive } from './newsWorkflow';
import type { Bulletin } from './bulletins';
import { EPISODE_STATUS_LABELS } from './labels';
import { stationWallTime } from './stationWallTime';
import { taskOverdueMs } from './taskWorkflow';
import { HANDOVER_REFERENCE_LIMIT } from './shiftHandovers';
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

/** Called with the operator's visible rows only. Keep titles and details in permission-checked
 * references, not in the freely shared shift note. Never offer a transfer automatically. */
export function shiftDigest(scope: Scope, now: number, zone: string, news: NewsItem[], tasks: EditorialTask[],
  bulletins: (Bulletin & { stationId?: string })[], episodes: Episode[]) {
  const references = new Map<string, HandoverReference>();
  const add = (entry: HandoverReference) => {
    const key = entry.collection + ':' + entry.id;
    if (!references.has(key)) references.set(key, entry);
  };
  const stationNews = news.filter(n => !n.deletedAt && n.stationId === scope.stationId);
  const active = stationNews.filter(n => isBreakingLive(n, now));
  const reviews = stationNews.filter(n => n.status === 'UNDER_REVIEW');
  const late = tasks.filter(t => t.stationId === scope.stationId && (!t.departmentId || t.departmentId === scope.departmentId)
    && taskOverdueMs(t, now) > 0);
  for (const item of active) add({ collection: 'news', id: item.id, note: 'عاجل نشط' });
  for (const item of reviews) add({ collection: 'news', id: item.id, note: 'بانتظار المراجعة' });
  for (const task of late) add({ collection: 'tasks', id: task.id, note: 'تجاوز موعد التسليم' });
  const shows: { time: number; ref: HandoverReference }[] = [];
  const upcoming = (collection: 'episodes' | 'bulletins', id: string, date: string, start: string, label: string) => {
    const time = stationWallTime(date, start, zone);
    if (time === null || time < now || time > now + 12 * 3600000) return;
    shows.push({ time, ref: { collection, id, note: [label, date, start].join(' · ') } });
  };
  for (const b of bulletins) {
    if (!b.deletedAt && (!b.stationId || b.stationId === scope.stationId) && b.status === 'PLANNING') {
      upcoming('bulletins', b.id, b.date, b.startTime, 'نشرة قيد الإعداد');
    }
  }
  const episodeStates: Record<string, string> = { ...EPISODE_STATUS_LABELS, PREPARING: 'قيد الإعداد', READY: 'جاهزة',
    RECORDING: 'قيد التسجيل', RECORDED: 'مسجلة', EDITING: 'قيد المونتاج' };
  for (const e of episodes) {
    if (!e.deletedAt && e.stationId === scope.stationId && !['ON_AIR', 'BROADCASTED', 'ARCHIVED', 'CANCELLED'].includes(e.status)) {
      upcoming('episodes', e.id, e.broadcastDate, e.startTime, 'حلقة · ' + (episodeStates[e.status] || 'تحتاج مراجعة'));
    }
  }
  for (const show of shows.sort((a, b) => a.time - b.time)) add(show.ref);
  for (const owned of suggestedReferences(scope, stationNews, tasks)) add(owned);
  const included = [...references.values()].slice(0, HANDOVER_REFERENCE_LIMIT);
  const note = [
    'عواجل نشطة (' + active.length + ') · بانتظار المراجعة (' + reviews.length + ') · مهام متأخرة (' + late.length + ')',
    'خلال الساعات الـ١٢ المقبلة بتوقيت المحطة · نشرات (' + shows.filter(s => s.ref.collection === 'bulletins').length +
      ') · حلقات (' + shows.filter(s => s.ref.collection === 'episodes').length + ')',
  ].join('\n');
  return { references: included, note, omitted: references.size - included.length };
}
