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
  return [
    ['المحطة', 'التوقيت المحلي · ' + zone, 'UTC', 'المنفذ', 'الفئة', 'العملية', 'النتيجة'],
    ...items.map(item => [item.stationId, historyLocalTime(item.at, zone), item.at, item.actorName, item.category, item.action, item.outcome]),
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
}

export interface CgHistoryStamp {
  captureDigest?: string;
  stationId: string;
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
