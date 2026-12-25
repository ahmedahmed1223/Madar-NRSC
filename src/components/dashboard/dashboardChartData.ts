import type { NewsItem } from '../../types';
import { addDaysIso } from '../../shared/dates';
import type { ChartPoint, DistributionRow } from '../reports/AnalyticCharts';

/** Uses only material already delivered to this role, never a second unscoped fetch. */
export function dashboardNewsAnalytics(items: readonly NewsItem[], today: string, dayOf: (date?: string) => string): { trend: ChartPoint[]; distribution: DistributionRow[] } {
  const news = [...new Map(items.filter(item => !item.deletedAt).map(item => [item.id,item])).values()];
  if (!news.length) return { trend: [], distribution: [] };
  const days = Array.from({ length: 7 }, (_, i) => addDaysIso(today, i - 6));
  const byDay = new Map(days.map(day => [day, [0,0]]));
  const groups: DistributionRow[] = [
    { id:'writing', label:'مسودات وكتابة وتعديل', value:0, tone:'slate' },
    { id:'review', label:'قيد المراجعة', value:0, tone:'amber' },
    { id:'approved', label:'معتمدة أو مجدولة', value:0, tone:'blue' },
    { id:'published', label:'منشورة', value:0, tone:'emerald' },
    { id:'inactive', label:'مؤرشفة أو مرفوضة أو أُلغي نشرها', value:0, tone:'violet' },
    { id:'other', label:'حالات أخرى', value:0, tone:'rose' },
  ];
  for (const item of news) {
    const creation = byDay.get(dayOf(item.createdAt));
    if (creation) creation[0] += 1;
    // publishDate is recorded publication, not a last-edit or scheduled time.
    const publication = item.status === 'PUBLISHED' && item.publishDate ? byDay.get(dayOf(item.publishDate)) : undefined;
    if (publication) publication[1] += 1;
    const group = ['DRAFT','IN_PROGRESS','NEEDS_REVISION'].includes(item.status) ? 0 : item.status === 'UNDER_REVIEW' ? 1 : ['APPROVED','SCHEDULED'].includes(item.status) ? 2 : item.status === 'PUBLISHED' ? 3 : ['ARCHIVED','REJECTED','UNPUBLISHED'].includes(item.status) ? 4 : 5;
    groups[group].value += 1;
  }
  return { trend: days.map(day => ({ id:day,label:day.slice(8)+'/'+day.slice(5,7),values:byDay.get(day)! })), distribution:groups.filter(group=>group.value > 0) };
}
