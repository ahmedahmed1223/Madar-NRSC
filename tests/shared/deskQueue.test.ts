import { it, expect } from 'vitest';
import { deskQueues } from '../../src/shared/deskQueue';
import { fieldIntake, awaitsMyReview } from '../../src/shared/newsWorkflow';
import { approvalCandidates, reviewRoute } from '../../src/shared/newsReviewQueue';
import { selectReviewDeadlines } from '../../src/shared/reviewDeadlines';
import type { NewsItem } from '../../src/types';
import type { Bulletin, BulletinStory } from '../../src/shared/bulletins';

const now = Date.parse('2026-12-15T10:00:00Z');
const stamp = { userName: 'المحرر', userId: 'desk', at: new Date(now - 180000).toISOString() };
const field = { id: 'a', status: 'UNDER_REVIEW', title: 'افتتاح المركز العام', authorId: 'reporter',
  summary: 'فتح المركز الجديد', content: '', deskAlertCount: 0, breakingRequest: { byId: 'reporter', byName: 'مراسل', at: stamp.at } } as NewsItem;
const ready = { ...field, id: 'b', content: 'افتتح المركز الجديد اليوم أبوابه لاستقبال الزائرين من جميع أنحاء المدينة منذ الصباح' };

it('separates intake from review, next, approval and deadline queues without changing status', () => {
  expect(fieldIntake(field)).toBe(true);
  expect(fieldIntake({ ...field, breakingRequest: undefined })).toBe(true);
  expect(fieldIntake(ready)).toBe(false);
  expect(awaitsMyReview(() => true, 'desk', field)).toBe(false);
  expect(approvalCandidates(['a', 'b'], [field, ready])).toEqual(['b']);
  expect(reviewRoute(['x', 'a', 'b'], 'x', 'ALL', 'desk', () => true, [field, ready], () => false)).toMatchObject({ next: 'b' });
  expect(selectReviewDeadlines([field, ready], [], [], [], 'UTC', now).map(x => x.newsId)).toEqual(['b']);
  expect(field.status).toBe('UNDER_REVIEW');
});

it('counts pending ownership, late appointments and selective returns for visible open stories', () => {
  const returned = { ...ready, id: 'c', status: 'NEEDS_REVISION', revisionFollowup: { ...stamp, userId: 'reporter', requestedById: 'chief', note: 'المصدر' } } as NewsItem;
  const q = deskQueues([field, { ...ready, deskAssignment: stamp, deskReceipt: { ...stamp, at: new Date(now).toISOString() } },
    returned, { ...field, id: 'deleted', deletedAt: stamp.at }], [], 'desk', { deskBackupMinutes: 2 }, now);
  expect(q.filters.get('fresh')).toEqual(new Set(['a']));
  expect(q.filters.get('late')).toEqual(new Set(['a', 'c']));
  expect(q.filters.get('mine')).toEqual(new Set(['b']));
  expect(q.filters.get('reporter')).toEqual(new Set(['c']));
  expect(q.averageSeconds).toBe(180);
});

it('E09 keeps one shared news row and advances its readiness deadline to the weekly issue when daily closes', () => {
  const daily = { id: 'daily', title: 'اليومية', date: '2026-12-15', startTime: '09:30', status: 'PLANNING' } as Bulletin;
  const weekly = { ...daily, id: 'weekly', title: 'الأسبوعية', date: '2026-12-19' };
  const stories = [daily, weekly].map(b => ({ id: b.id + '-story', bulletinId: b.id, newsId: ready.id } as BulletinStory));
  const before = selectReviewDeadlines([ready], [weekly, daily], stories, [], 'UTC', now);
  expect(before).toMatchObject([{ newsId: 'b', overdue: true, destination: { id: 'daily' } }]);
  expect(selectReviewDeadlines([ready], [weekly, { ...daily, status: 'DONE' }], stories, [], 'UTC', now))
    .toMatchObject([{ newsId: 'b', overdue: false, destination: { id: 'weekly' } }]);
});
