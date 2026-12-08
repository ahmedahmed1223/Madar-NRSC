export const cgHistoryCategories = ['edit', 'preview', 'send', 'capture'] as const;
export type CgHistoryCategory = typeof cgHistoryCategories[number];
export type CgHistoryOutcome = 'accepted' | 'rejected' | 'uncertain';

export interface CgHistoryStamp {
  stationId: string;
  category: CgHistoryCategory;
  entity: string;
  action: string;
  outcome: CgHistoryOutcome;
}

export interface CgHistoryItem extends CgHistoryStamp {
  id: string;
  actorName: string;
  at: string;
  targetId?: string;
}
