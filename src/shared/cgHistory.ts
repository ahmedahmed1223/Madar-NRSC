import { addDaysIso, fromLocalInputValue } from './dates';

export function historyPeriod(from: string | undefined, to: string | undefined, zone: string) {
  return {
    from: from ? fromLocalInputValue(from + 'T00:00', zone) : null,
    to: to ? new Date(Date.parse(fromLocalInputValue(addDaysIso(to, 1) + 'T00:00', zone)) - 1).toISOString() : null,
  };
}

export function historyLocalTime(at: string, zone: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'medium' }).format(new Date(at));
}

export function historyCsv(items: CgHistoryItem[], zone: string) {
  const affiliation = items.some(item => item.actorStationName || item.actorDepartmentName);
  return [
    ['محطة البث', 'التوقيت المحلي · ' + zone, 'UTC', 'المنفذ', 'الفئة', 'العملية', 'النتيجة',
      ...(affiliation ? ['محطة الموظف وقت الأمر', 'القسم وقت الأمر'] : [])],
    ...items.map(item => [item.stationId, historyLocalTime(item.at, zone), item.at, item.actorName, item.category, item.action, item.outcome,
      ...(affiliation ? [item.actorStationName || 'غير متاح', item.actorDepartmentName || 'غير متاح'] : [])]),
  ];
}

export const cgHistoryCategories = ['edit', 'preview', 'send', 'capture'] as const;
export type CgHistoryCategory = typeof cgHistoryCategories[number];
export type CgHistoryOutcome = 'accepted' | 'rejected' | 'uncertain';
export const cgEvidenceSources = { main: 'الخرج الرئيسي', backup: 'الخرج الاحتياطي', recording: 'تسجيل البث' } as const;
export const cgDecisions = { observed: 'رُصد أثر الأمر', absent: 'لم يُرصد أثر الأمر', unresolved: 'تعذّر الحسم' } as const;
export interface CgObservation {
  evidence?: { id: string; sha256: string; at: string };
  source: keyof typeof cgEvidenceSources;
  decision: keyof typeof cgDecisions;
  /** A reviewer explicitly identified the command's material on a single output and layer. */
  display?: { layer: number; shownAt: string; hiddenAt?: string };
}

export interface CgHistoryStamp {
  captureDigest?: string;
  stationId: string;
  actorStationId?: string;
  actorDepartmentId?: string;
  actorStationName?: string;
  actorDepartmentName?: string;
  delivery?: 'local' | 'sent';
  operationId?: string;
  selectedRefs?: string[];
  selectionTruncated?: boolean;
  category: CgHistoryCategory;
  entity: string;
  action: string;
  outcome: CgHistoryOutcome;
  observation?: CgObservation;
}

export interface CgHistoryItem extends CgHistoryStamp {
  id: string;
  actorName: string;
  at: string;
  targetId?: string;
  canReview?: boolean;
  reviewed?: CgObservation & { at: string; by: string };
}

/** Only a single identified material can be confirmed as seen on this output. */
export function cgDisplayCandidate(stamp: CgHistoryStamp, target?: string) {
  return !!target && target !== stamp.stationId && stamp.category === 'send' && stamp.outcome !== 'rejected' &&
    stamp.delivery !== 'local' && ((stamp.entity === '/urgent/manual' && stamp.action === 'show') ||
      (stamp.entity === '/bulletins/playback' && stamp.action === 'start') ||
      (['/graphics/', '/ograf/'].some(prefix => stamp.entity.startsWith(prefix)) && ['take', 'show'].includes(stamp.action)));
}
