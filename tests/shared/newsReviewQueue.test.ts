import { describe, expect, it } from 'vitest';
import { approvalCandidates, reviewRoute, sameReviewTarget } from '../../src/shared/newsReviewQueue';
import { contentSignature } from '../../src/shared/newsWorkflow';
import type { NewsItem } from '../../src/types';

const at = '2026-11-30T10:00:00Z';
const now = Date.parse(at);
const row = (id: string, extra: Partial<NewsItem> = {}) => ({
  id, title: id, authorId: 'author', status: 'UNDER_REVIEW', content: 'خبر تجريبي', updatedAt: at, ...extra,
} as NewsItem);
const checked = row('checked', { qualityCheck: { byId: 'me', byName: 'مراجعة', at, signature: contentSignature(row('checked')) } });
const current = row('current');
const review = (key: string) => key === 'news.review';
const approve = (key: string) => key === 'news.approve';
const pending = (id: string) => id === 'pending';
const assigned = (userId: string) => ({ userId, userName: userId, at });

describe('news review handoff', () => {
  it('rechecks permission, ownership, quality, claims and pending writes before wrapping around', () => {
    const rows = [row('available'), current, row('own', { authorId: 'me' }), row('pending'), checked,
      row('claimed', { reviewClaim: assigned('other') }), row('closed', { status: 'APPROVED' })];
    const ids = [...rows.map(item => item.id), 'no-longer-visible'];
    expect(reviewRoute(ids, current.id, 'ALL', 'me', review, rows, pending, now)).toEqual({ next: 'available', position: '2 من 2' });
    expect(reviewRoute(ids, current.id, 'ALL', 'me', () => false, rows, pending, now)).toEqual({});
    expect(reviewRoute(ids, current.id, 'ALL', 'me', review, rows.slice(1), pending, now)).toEqual({});
    expect(reviewRoute(ids, current.id, 'ALL', 'me', review, [current, { ...checked, title: 'تغير النص' }], pending, now).next).toBe('checked');
  });
  it('keeps the chosen lane for approvers', () => {
    const rows = [current, checked, row('available'), row('mine', { reviewClaim: assigned('me') })];
    const ids = rows.map(item => item.id);
    expect(reviewRoute(ids, current.id, 'QUALITY', 'me', approve, rows, pending, now).next).toBe('available');
    expect(reviewRoute(ids, current.id, 'DECISION', 'me', approve, rows, pending, now).next).toBe('checked');
    expect(reviewRoute(ids, current.id, 'MINE', 'me', approve, rows, pending, now).next).toBe('mine');
  });
  it('only approves rows under review and invalidates an older cancellation when the schedule changes', () => {
    const scheduled = row('scheduled', { status: 'SCHEDULED', scheduledDate: at });
    expect(approvalCandidates(['current', 'scheduled', 'missing', 'withdrawn'], [current, scheduled, row('withdrawn', { status: 'DRAFT' })])).toEqual(['current']);
    expect(sameReviewTarget(scheduled, { ...scheduled })).toBe(true);
    expect(sameReviewTarget(scheduled, { ...scheduled, scheduledDate: '2027-01-01T12:00:00Z' })).toBe(false);
    expect(sameReviewTarget(current, { ...current, status: 'SCHEDULED' })).toBe(false);
    expect(sameReviewTarget(current, { ...current, updatedAt: '2026-11-30T10:01:00Z' })).toBe(false);
    expect(sameReviewTarget(current)).toBe(false);
  });
});
