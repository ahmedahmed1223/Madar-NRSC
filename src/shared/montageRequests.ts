import type { DeptRequest } from './production';
import { activeStoryRequest, requestStatusName } from './production';

export const copyFilters = [
  ['ALL', 'كل طلبات النص'],
  ['OPEN', 'لم يُستلم'],
  ['LATE', 'متأخر'],
  ['REVIEW', 'بانتظار مراجعتي'],
  ['UPDATED', 'تحديث بانتظار الاطلاع'],
] as const;
export type CopyFilter = typeof copyFilters[number][0];

export function activeCopy(r: DeptRequest) {
  return !!r.storyCopy && activeStoryRequest(r, r.storyCopy.storyId, r.type);
}

export function requestsForBulletin(requests: readonly DeptRequest[], bulletinId: string) {
  const byStory = new Map<string, DeptRequest[]>();
  for (const r of requests) {
    const copy = r.storyCopy;
    if (r.deletedAt || !copy || copy.bulletinId !== bulletinId) continue;
    const rows = byStory.get(copy.storyId) ?? [];
    rows.push(r);
    byStory.set(copy.storyId, rows);
  }
  for (const rows of byStory.values()) {
    rows.sort((a, b) => Number(activeCopy(b)) - Number(activeCopy(a)) || b.updatedAt.localeCompare(a.updatedAt));
  }
  return byStory;
}

export function montageRequestForStory(requests: readonly DeptRequest[], bulletinId: string, storyId: string) {
  return requestsForBulletin(requests, bulletinId).get(storyId)?.[0];
}

export function copyNeedsAck(r: DeptRequest) {
  return r.status === 'ACCEPTED' && !!r.storyCopy && r.storyCopy.acknowledgedRevision !== r.storyCopy.revision;
}

export function copyMatches(r: DeptRequest, filter: CopyFilter, userId: string, now: number) {
  switch (filter) {
    case 'OPEN': return r.status === 'OPEN';
    case 'LATE': return (r.status === 'OPEN' || r.status === 'ACCEPTED') && !!r.dueAt && Date.parse(r.dueAt) < now;
    case 'REVIEW': return r.status === 'DONE' && !r.reviewAccepted && r.requesterId === userId;
    case 'UPDATED': return copyNeedsAck(r);
    default: return true;
  }
}

export function copyProgress(r: DeptRequest, now: number) {
  const name = r.assigneeName || r.addressedToName;
  const status = r.status === 'OPEN' ? 'لم يُستلم' :
    r.status === 'DONE' ? (r.reviewAccepted ? 'قُبل التسليم' : 'بانتظار المراجعة') :
    copyNeedsAck(r) ? 'تحديث بانتظار الاطلاع' : requestStatusName(r.status);
  const minutes = r.dueAt && (r.status === 'OPEN' || r.status === 'ACCEPTED')
    ? (Date.parse(r.dueAt) - now) / 60_000 : NaN;
  const duration = Math.ceil(Math.abs(minutes));
  const remaining = !Number.isFinite(minutes) ? '' : (minutes < 0 ? 'متأخر ' : 'متبقي ') +
    (duration < 60 ? duration + ' د' : Math.floor(duration / 60) + ' س' + (duration % 60 ? ' و' + duration % 60 + ' د' : ''));
  return [r.type === 'MONTAGE' ? 'مونتاج' : 'جرافيك', status, name, remaining].filter(Boolean).join(' · ');
}
