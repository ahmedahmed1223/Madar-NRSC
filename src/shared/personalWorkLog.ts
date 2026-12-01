import type { WorkLogPage } from './workLogListFilters';
import type { WorkLogReviewStatus, workLogReport } from './workLogReport';

export interface PersonalWorkLogItem {
  id: string;
  title: string;
  workDate: string;
  activityAt?: string;
  profile?: 'photography';
  minutes?: number;
  status: WorkLogReviewStatus;
  kind: 'manual' | 'task' | 'productionCard' | 'cgBulletin' | 'cgDaily';
}

export interface PersonalWorkLog {
  items: PersonalWorkLogItem[];
  totals: ReturnType<typeof workLogReport>['totals'];
  cgCount: number;
  days?: { id: string; counted: number }[];
  pagination?: WorkLogPage;
}
