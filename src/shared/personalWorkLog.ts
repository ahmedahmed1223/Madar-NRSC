import type { WorkLogReviewStatus, workLogReport } from './workLogReport';

export interface PersonalWorkLogItem {
  id: string;
  title: string;
  workDate: string;
  activityAt?: string;
  status: WorkLogReviewStatus;
  kind: 'manual' | 'task' | 'productionCard' | 'cgBulletin' | 'cgDaily';
}

export interface PersonalWorkLog {
  items: PersonalWorkLogItem[];
  totals: ReturnType<typeof workLogReport>['totals'];
  cgCount: number;
}
