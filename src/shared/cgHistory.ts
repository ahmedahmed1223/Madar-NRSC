export const cgHistoryCategories = ['edit', 'preview', 'send', 'capture'] as const;
export type CgHistoryCategory = typeof cgHistoryCategories[number];
export type CgHistoryOutcome = 'accepted' | 'rejected' | 'uncertain';
export const cgEvidenceSources = { main: 'الخرج الرئيسي', backup: 'الخرج الاحتياطي', recording: 'تسجيل البث' } as const;
export const cgDecisions = { observed: 'رُصد أثر الأمر', absent: 'لم يُرصد أثر الأمر', unresolved: 'تعذّر الحسم' } as const;
export interface CgObservation {
  source: keyof typeof cgEvidenceSources;
  decision: keyof typeof cgDecisions;
}

export interface CgHistoryStamp {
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
