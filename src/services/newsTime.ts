import type { NewsItem } from '../types';
import { basisZone } from '../shared/dateFormat';
import { editorialDefaults } from '../shared/editorialDefaults';
import { newsClocks, periodLabel } from '../shared/newsTime';
import { isBreakingLive } from '../shared/newsWorkflow';
import { apiService } from './api';

export function newsTimeLabel(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'موعد غير محدد';
  return newsClocks(value, apiService.getSettings().defaultTimezone, basisZone() ? 'station' : 'device')[0];
}

export function breakingPeriod(item?: Pick<NewsItem, 'stationId'> | null, stationId?: string) {
  return periodLabel(editorialDefaults(apiService.getSettings(), item?.stationId ?? stationId).breakingDurationHours);
}

export function breakingActionLabel(item: NewsItem, stationId?: string) {
  if (isBreakingLive(item)) return 'إيقاف من شريط العاجل' + (item.breakingUntil ? ' · ينتهي ' + newsTimeLabel(item.breakingUntil) : '');
  return 'إضافة إلى شريط مدار · ' + breakingPeriod(item, stationId);
}
